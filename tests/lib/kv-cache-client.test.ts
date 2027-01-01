import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { Readable } from "node:stream"
import { createHash } from "node:crypto"
import { S3Client } from "@aws-sdk/client-s3"
import { ApiClient } from "../fixtures/legacy/data-client"
import { resolveAwsEndpoint } from "../../lib/api-prefix"
import { addApiPrefixMiddleware } from "../../lib/api-prefix-middleware"
import { AwsClient } from "../../lib/aws4fetch"
import { createKvClient, isKvMissing, kvEndpoint } from "../fixtures/legacy/kv-client"
import { logger } from "../../lib/logger"
import { addS3ErrorMiddleware } from "../../lib/s3-error-middleware"

const bucket = "cache-east"
const endpoint = "https://objects.example.test:9443/s3"
const credentials = {
  accessKeyId: "test-access",
  secretAccessKey: "test-secret",
  sessionToken: "test-token",
}
const region = "ap-southeast-1"
const placement = `{"version":18446744073709551615,"hash":"xxh3-64-rendezvous-v1","replicas":1,"nodes":[{"node":"host:9000","drives":4,"online":true}]}`

type Reply = { body?: string | Readable; status?: number; headers?: Record<string, string> }

function harness(t: TestContext, ...results: Reply[]) {
  const requests: Request[] = []
  const sdk: { method: string; path: string; query: Record<string, unknown>; headers: Record<string, string> }[] = []
  const next = () => {
    const result = results.shift()
    assert.ok(result, "Unexpected network operation")
    return result
  }
  const route = resolveAwsEndpoint(endpoint, endpoint)
  const s3 = new S3Client({
    region,
    credentials,
    endpoint: route.endpoint,
    forcePathStyle: true,
    maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED",
    requestHandler: {
      async handle(request: (typeof sdk)[number]) {
        sdk.push(request)
        const { status = 200, headers = {}, body = "" } = next()
        return {
          response: {
            statusCode: status,
            headers,
            body: typeof body === "string" ? new TextEncoder().encode(body) : body,
          },
        }
      },
    },
  })
  t.after(() => s3.destroy())
  addApiPrefixMiddleware(s3, route)
  addS3ErrorMiddleware(s3, () => {})
  const expired = t.mock.fn(async () => {})
  const forbidden = t.mock.fn(async () => {})
  const signer = new AwsClient({ ...credentials, region, service: "s3" })
  const api = new ApiClient(
    {
      async fetch(input, options) {
        requests.push(await signer.sign(input, options))
        const { status = 200, body = "" } = next()
        assert.equal(typeof body, "string")
        return new Response(String(body), { status })
      },
    },
    {
      baseUrl: "https://admin.example.test/rustfs/admin/v3",
      errorHandler: {
        handle401: expired,
        handle403: forbidden,
        handleServerError: async () => {},
        handleByStatus: async () => {},
      },
    },
  )
  return { kv: createKvClient(s3, api), s3, sdk, requests, expired, forbidden }
}

test("KV requests sign the S3 endpoint with the session, retaining u64 placement and key order", async (t) => {
  const logs = t.mock.method(logger, "log", () => {})
  const prev = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/gateway/"
  t.after(() => {
    if (prev === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = prev
  })
  const query = { hits: 1, present: [true, false, true] }
  const { kv, requests, s3 } = harness(t, { body: placement }, { body: JSON.stringify(query) })
  assert.equal(await kvEndpoint(s3), "https://objects.example.test:9443/s3/gateway")
  const view = await kv.placement(bucket)
  assert.equal(view.version, "18446744073709551615")
  assert.equal(view.raw, placement)
  assert.deepEqual(view.nodes, [{ node: "host:9000", drives: 4 }])
  const keys = [" 钥匙 ", "private-cache-key", " 钥匙 "]
  assert.deepEqual(await kv.query(bucket, keys), query)
  assert.equal(requests.length, 2)
  for (const [i, operation] of ["placement-view", "prefix-query"].entries()) {
    const req = requests[i]
    assert.equal(req.method, "POST")
    assert.equal(req.url, `https://objects.example.test:9443/s3/gateway/${bucket}?x-rustfs-engine-op=${operation}`)
    assert.match(
      req.headers.get("authorization") ?? "",
      /AWS4-HMAC-SHA256 Credential=test-access\/\d+\/ap-southeast-1\/s3\/aws4_request/,
    )
    assert.equal(req.headers.get("x-amz-security-token"), credentials.sessionToken)
    const text = await req.text()
    assert.equal(req.headers.get("x-amz-content-sha256"), createHash("sha256").update(text).digest("hex"))
    if (i === 1) assert.equal(text, JSON.stringify({ keys }))
  }
  assert.doesNotMatch(JSON.stringify(logs.mock.calls.map((c) => c.arguments)), /private-cache-key/)
  assert.match(JSON.stringify(logs.mock.calls.map((c) => c.arguments)), /REDACTED/)
})

test("unsupported, inaccessible and malformed placement replies cannot confirm a KV bucket", async (t) => {
  const invalid = [
    "",
    "{}",
    "<html>wrong route</html>",
    placement.replace("18446744073709551615", "18446744073709551616"),
    placement.replace('"drives":4', '"drives":0'),
  ]
  const { kv, forbidden, expired } = harness(
    t,
    { status: 501, body: "<Error><Code>NotImplemented</Code></Error>" },
    { status: 403, body: "<Error><Code>AccessDenied</Code></Error>" },
    { status: 403, body: "<Error><Code>ExpiredToken</Code></Error>" },
    ...invalid.map((body) => ({ body })),
  )
  await assert.rejects(kv.placement(bucket), { status: 501 })
  await assert.rejects(kv.placement(bucket), { status: 403 })
  assert.equal(forbidden.mock.callCount(), 0)
  await assert.rejects(kv.placement(bucket), { code: "ExpiredToken" })
  assert.equal(expired.mock.callCount(), 1)
  for (let i = 0; i < invalid.length; i++) await assert.rejects(kv.placement(bucket))
})

test("query rejects invalid size before sending and inconsistent hits instead of manufacturing misses", async (t) => {
  const { kv, requests } = harness(
    t,
    { body: '{"hits":1,"present":[false,true]}' },
    { body: '{"hits":1,"present":[true]}' },
    { body: '{"hits":0,"present":[0,1]}' },
  )
  for (const keys of [[], Array(4097).fill("k"), Array(1024).fill("值".repeat(350))]) {
    await assert.rejects(kv.query(bucket, keys))
  }
  assert.equal(requests.length, 0)
  for (let i = 0; i < 3; i++) await assert.rejects(kv.query(bucket, ["a", "b"]))
})

test("only KV creation and explicitly forced bucket deletion sign extension headers", async (t) => {
  const { kv, sdk } = harness(t, {}, { status: 204 }, { status: 204 })
  await kv.create(bucket)
  await kv.remove(bucket)
  await kv.remove(bucket, true)
  assert.deepEqual(
    sdk.map((r) => r.method),
    ["PUT", "DELETE", "DELETE"],
  )
  assert.equal(sdk[0].headers["x-rustfs-bucket-engine"], "kv-cache")
  assert.match(sdk[0].headers.authorization, /x-rustfs-bucket-engine/)
  assert.equal(sdk[1].headers["x-rustfs-force-delete"], undefined)
  assert.equal(sdk[2].headers["x-rustfs-force-delete"], "true")
  assert.match(sdk[2].headers.authorization, /x-rustfs-force-delete/)
})

test("a disabled engine never falls back to an ordinary bucket, and missing buckets remain errors", async (t) => {
  const missing = { status: 404, body: "<Error><Code>NoSuchBucket</Code></Error>" }
  const { kv, sdk, requests } = harness(
    t,
    {
      status: 400,
      body: "<Error><Code>InvalidArgument</Code><Message>engine kv-cache is not available on this node</Message></Error>",
    },
    missing,
    missing,
    missing,
  )
  await assert.rejects(kv.create(bucket), { name: "InvalidArgument" })
  assert.equal(sdk.length, 1)
  await assert.rejects(kv.placement(bucket), { status: 404, code: "NoSuchBucket" })
  await assert.rejects(kv.list(bucket), { name: "NoSuchBucket" })
  await assert.rejects(kv.remove(bucket), { name: "NoSuchBucket" })
  assert.equal(requests.length, 1)
  assert.deepEqual(
    sdk.map((r) => r.method),
    ["PUT", "GET", "DELETE"],
  )
})

test("KV lists retain the prefix, opaque continuation and key names for HEAD and single-key DELETE", async (t) => {
  const { kv, sdk } = harness(
    t,
    {
      body: "<ListBucketResult><Name>cache-east</Name><Contents><Key>x%2Fy%20</Key><Size>0</Size></Contents><EncodingType>url</EncodingType><KeyCount>1</KeyCount><IsTruncated>true</IsTruncated><NextContinuationToken>t%2F</NextContinuationToken></ListBucketResult>",
    },
    { headers: { "content-length": "0", etag: '"test"' } },
    { status: 204 },
  )
  const page = await kv.list(bucket, { prefix: "x/", limit: 4, token: "previous+" })
  assert.equal(sdk[0].query.prefix, "x/")
  assert.equal(sdk[0].query["continuation-token"], "previous+")
  assert.equal(sdk[0].query["max-keys"], "4")
  assert.equal(page.items[0].key, "x/y ")
  assert.equal(page.items[0].size, 0)
  assert.equal(page.nextToken, "t%2F")
  const info = await kv.head(bucket, "x/y ")
  assert.equal(info.size, 0)
  assert.equal(info.etag, '"test"')
  await kv.deleteEntry(bucket, info.key)
  assert.equal(sdk[1].path, "/s3/cache-east/x/y%20")
  assert.equal(sdk[2].method, "DELETE")
  assert.equal(sdk[2].path, sdk[1].path)
})

test("a missing listing or a stalled continuation is not an empty KV bucket", async (t) => {
  const { kv } = harness(
    t,
    { body: "" },
    {
      body: "<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>same</NextContinuationToken></ListBucketResult>",
    },
  )
  await assert.rejects(kv.list(bucket))
  await assert.rejects(kv.list(bucket, { token: "same" }), /continuation/)
})

test("KV rejects ambiguous or out-of-scope list rows and ignores continuations on a final page", async (t) => {
  const page = (...keys: string[]) => ({
    body: `<ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((key) => `<Contents><Key>${key}</Key></Contents>`).join("")}<NextContinuationToken>stale</NextContinuationToken></ListBucketResult>`,
  })
  const { kv } = harness(t, page("x", "x"), page("y"), page("x", "y"), page("x"))
  await assert.rejects(kv.list(bucket), /Invalid KV listing/)
  await assert.rejects(kv.list(bucket, { prefix: "x" }), /Invalid KV listing/)
  await assert.rejects(kv.list(bucket, { limit: 1 }), /Invalid KV listing/)
  assert.equal((await kv.list(bucket)).nextToken, undefined)
})

test("KV exact operations refuse dot segments before the browser can normalize to another key", async (t) => {
  const { kv, sdk } = harness(t)
  await assert.rejects(kv.deleteEntry(bucket, "x/../other"))
  await assert.rejects(kv.head(bucket, "./other"))
  await assert.rejects(kv.verify(bucket, "."))
  await assert.rejects(kv.remove("bad/path", true))
  assert.equal(sdk.length, 0)
})

test("KV engine queries retain keys that cannot be used for S3 operations or prefix filtering", async (t) => {
  const keys = ["x\0y", "x/../y", "界".repeat(342)]
  const result = { hits: 0, present: [false, false, false] }
  const { kv, requests, sdk } = harness(t, { body: JSON.stringify(result) })
  for (const key of keys) {
    await assert.rejects(kv.list(bucket, { prefix: key }), /Invalid cache key prefix/)
    await assert.rejects(kv.head(bucket, key), /Invalid cache key path/)
    await assert.rejects(kv.verify(bucket, key), /Invalid cache key path/)
    await assert.rejects(kv.deleteEntry(bucket, key), /Invalid cache key path/)
  }
  assert.equal(sdk.length, 0)
  assert.deepEqual(await kv.query(bucket, keys), result)
  assert.deepEqual(await requests[0].json(), { keys })
})

test("verification streams to completion, distinguishes empty values and fails on partial reads", async (t) => {
  const readable = Readable.from([Buffer.from("part"), Buffer.from("two")])
  const { kv, sdk } = harness(
    t,
    { body: readable, headers: { "content-length": "7" } },
    { body: Readable.from([]), headers: { "content-length": "0" } },
    { body: Readable.from([Buffer.from("short")]), headers: { "content-length": "21" } },
    { status: 404, body: "<Error><Code>NoSuchKey</Code></Error>" },
    { status: 404, body: "<Error><Code>NoSuchBucket</Code></Error>" },
    { status: 403, body: "<Error><Code>AccessDenied</Code></Error>" },
    { status: 404 },
  )
  assert.equal(await kv.verify(bucket, "k"), "readable")
  assert.equal(readable.readableEnded, true)
  assert.equal(sdk[0].headers["cache-control"], "no-cache, no-store")
  assert.equal(await kv.verify(bucket, "k"), "readable")
  await assert.rejects(kv.verify(bucket, "k"))
  assert.equal(await kv.verify(bucket, "k"), "missing")
  await assert.rejects(kv.verify(bucket, "k"), { name: "NoSuchBucket" })
  await assert.rejects(kv.verify(bucket, "k"), { name: "AccessDenied" })
  await assert.rejects(kv.head(bucket, "k"), isKvMissing)
})

test("runtime KV operations and connection details use only the explicit data mount", async (t) => {
  const saved = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/management"
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = saved
  })
  const s3 = new S3Client({ endpoint, region, credentials })
  t.after(() => s3.destroy())
  assert.equal(await kvEndpoint(s3, true), endpoint)
  const api = new ApiClient(new AwsClient({ ...credentials, region, service: "s3" }), { directDataEndpoint: true })
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(request.url, endpoint + "/" + bucket + "?x-rustfs-engine-op=placement-view")
    assert.ok(request.headers.has("Authorization"))
    return new Response(placement)
  })
  assert.equal((await createKvClient(s3, api).placement(bucket)).version, "18446744073709551615")
})
