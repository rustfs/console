import { ApiClient } from "../../lib/api-client"
import { AwsClient } from "../../lib/aws4fetch"
import { test, type TestContext } from "node:test"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { setTimeout as setTimeoutAsync } from "node:timers/promises"
import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createVectorClient } from "../../lib/vectors/client"
import { checkedRecords, existingKeys, makeQuery, score } from "../../lib/vectors/model"
import { sampleVectors } from "../../lib/vectors/examples"

// Set RUSTFS_VECTOR_TEST_BINARY to run against an isolated local RustFS process.
// Index removal can retain Lance data pending server maintenance.
const binary = process.env.RUSTFS_VECTOR_TEST_BINARY

async function localServer(t: TestContext, binary: string) {
  const root = await mkdtemp(join(tmpdir(), "rustfs-vectors-"))
  const volume = join(root, "data")
  await mkdir(volume)
  const reserve = async () => {
    const probe = createServer()
    probe.listen(0, "127.0.0.1")
    await once(probe, "listening")
    const address = probe.address()
    assert.ok(address && typeof address !== "string")
    const host = "127.0.0.1:" + address.port
    return { host, probe }
  }
  const { host, probe } = await reserve()
  const { host: management, probe: adminProbe } = await reserve()
  await Promise.all(
    [probe, adminProbe].map(
      (p) => new Promise<void>((resolve, reject) => p.close((error) => (error ? reject(error) : resolve()))),
    ),
  )
  const accessKeyId = "console-test"
  const secretAccessKey = randomUUID()
  const child = spawn(resolve(binary), ["server", volume], {
    cwd: root,
    stdio: "ignore",
    env: {
      NODE_ENV: "test",
      PATH: process.env.PATH,
      HOME: root,
      RUSTFS_ADDRESS: host,
      RUSTFS_CONSOLE_ENABLE: "true",
      RUSTFS_CONSOLE_ADDRESS: management,
      RUSTFS_ADMIN_LEGACY_ON_S3: "false",
      RUSTFS_S3VECTORS_ENABLE: "true",
      RUSTFS_REGION: "us-east-1",
      RUSTFS_ACCESS_KEY: accessKeyId,
      RUSTFS_SECRET_KEY: secretAccessKey,
    },
  })
  const stopped = new Promise<void>((resolve) => child.once("close", () => resolve()))
  t.after(async () => {
    if (child.kill("SIGTERM")) {
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000)
      await stopped
      clearTimeout(timer)
    }
    await rm(root, { recursive: true, force: true })
  })
  await once(child, "spawn")
  const endpoint = "http://" + host
  for (let i = 0; i < 150 && child.exitCode === null; i++) {
    const ready = await fetch(endpoint + "/health/ready", { signal: AbortSignal.timeout(500) }).then(
      (r) => r.ok,
      () => false,
    )
    if (ready)
      return createVectorClient(
        new ApiClient(new AwsClient({ region: "us-east-1", service: "s3", accessKeyId, secretAccessKey }), {
          management: true,
          baseUrl: "http://" + management + "/rustfs/admin/v5",
        }),
        "us-east-1",
      )
    await setTimeoutAsync(200)
  }
  throw new Error("Local RustFS did not become ready")
}

test("RustFS creates, lists, writes, reads and queries a vector index", { skip: !binary }, async (t) => {
  const client = await localServer(t, binary!)
  const empty = { vectorBucketName: "empty-" + randomUUID() }
  await client.call("CreateVectorBucket", empty)
  await client.call("DeleteVectorBucket", empty)
  assert.deepEqual((await client.call("ListVectorBuckets", { prefix: empty.vectorBucketName })).vectorBuckets, [])
  const vectorBucketName = "console-" + randomUUID()
  const bucket = { vectorBucketName }
  const scope = { ...bucket, indexName: "docs-zh" }
  const { vectorBucketArn } = await client.call("CreateVectorBucket", bucket)
  assert.equal(
    (await client.call("ListVectorBuckets", { prefix: vectorBucketName })).vectorBuckets[0].vectorBucketArn,
    vectorBucketArn,
  )
  assert.equal((await client.call("GetVectorBucket", bucket)).vectorBucket.vectorBucketName, vectorBucketName)
  const { indexArn } = await client.call("CreateIndex", {
    ...scope,
    dataType: "float32",
    dimension: 4,
    distanceMetric: "cosine",
    metadataConfiguration: {
      textSearchConfigurations: [{ metadataKey: "title", language: "zh" }],
      nonFilterableMetadataKeys: ["body"],
    },
  })
  assert.equal((await client.call("ListIndexes", { ...bucket, prefix: "docs" })).indexes[0].indexArn, indexArn)
  const { index } = await client.call("GetIndex", scope)
  assert.equal(index.dimension, 4)
  const vectors = checkedRecords(sampleVectors(index.dimension), index)
  await client.call("PutVectors", { ...scope, vectors })
  const first = await client.call("ListVectors", { ...scope, maxResults: 4, returnMetadata: true })
  assert.equal(first.vectors.length, 4)
  assert.ok(first.nextToken)
  const second = await client.call("ListVectors", {
    ...scope,
    maxResults: 4,
    returnMetadata: true,
    nextToken: first.nextToken,
  })
  assert.equal(new Set([...first.vectors, ...second.vectors].map((v) => v.key)).size, 8)
  const key = vectors[0].key
  assert.deepEqual(await existingKeys(client, scope, [key, "absent"]), [key])
  const {
    vectors: [row],
  } = await client.call("GetVectors", { ...scope, keys: [key], returnData: true, returnMetadata: true })
  assert.equal(row.metadata?.title, vectors[0].metadata?.title)
  for (const mode of ["vector", "text", "hybrid"] as const) {
    const query = await makeQuery(client, index, {
      mode,
      topK: 5,
      key,
      field: "title",
      text: "生命周期",
      filter: '{"lang":"zh"}',
      returnMetadata: true,
    })
    const { vectors: results } = await client.call("QueryVectors", query)
    t.diagnostic(`${mode}: ${results.map((r) => r.key + "=" + score(r, mode)).join(", ")}`)
    assert.ok(results.length > 0 && results.length <= 5)
    assert.ok(results.every((v) => v.metadata?.lang === "zh" && typeof score(v, mode) === "number"))
    assert.ok(results.some((v) => v.key === key))
    if (mode === "vector") assert.equal(results[0].key, key)
  }
  await client.call("DeleteVectors", { ...scope, keys: vectors.map((v) => v.key) })
  assert.deepEqual((await client.call("ListVectors", { ...scope, returnMetadata: false })).vectors, [])
  await client.call("UpdateMetadataConfiguration", {
    ...scope,
    delete: { textSearchConfigurations: [{ metadataKey: "title" }] },
  })
  for (const arn of [vectorBucketArn, indexArn]) {
    await client.tag(arn, { dataset: "docs", "a b": "space", "a+b": "plus" })
    assert.equal((await client.getTags(arn)).tags.dataset, "docs")
    await client.untag(arn, ["dataset", "a b"])
    assert.deepEqual((await client.getTags(arn)).tags, { "a+b": "plus" })
  }
  const policy = JSON.stringify({
    Version: "2012-10-17",
    Statement: [{ Effect: "Deny", Principal: "*", Action: "s3vectors:GetVectorBucket", Resource: vectorBucketArn }],
  })
  await client.call("PutVectorBucketPolicy", { ...bucket, policy })
  assert.deepEqual(JSON.parse((await client.call("GetVectorBucketPolicy", bucket)).policy!), JSON.parse(policy))
  await client.call("DeleteVectorBucketPolicy", bucket)
  // A valid vector batch may be larger than the generic admin JSON limit.
  const large = Array.from({ length: 128 }, (_, i) => ({
    key: "batch-" + i,
    data: { float32: [1, 0, 0, 0] },
    metadata: { body: "v".repeat(10000) },
  }))
  const batch = { ...scope, vectors: large }
  assert.ok(Buffer.byteLength(JSON.stringify(batch)) > 1024 * 1024)
  await client.call("PutVectors", batch)
  const fetched = await client.call("GetVectors", {
    ...scope,
    keys: [large[127].key],
    returnData: true,
    returnMetadata: true,
  })
  assert.equal(fetched.vectors[0].metadata?.body, large[127].metadata.body)
  await client.call("DeleteVectors", { ...scope, keys: large.map((v) => v.key) })
  await client.call("DeleteIndex", scope)
  assert.deepEqual((await client.call("ListIndexes", bucket)).indexes, [])
})
