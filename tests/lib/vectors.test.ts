import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { PAGE_PERMISSIONS } from "../../lib/console-permissions"
import {
  hasConsoleActionPotential,
  hasConsolePermission,
  hasConsoleScopes,
  type ConsolePolicy,
} from "../../lib/console-policy-parser"
import { createVectorClient, type IndexInfo } from "../../lib/vectors/client"
import { sampleVectors } from "../../lib/vectors/examples"
import {
  checkVectorName,
  enabledFields,
  vectorCreationTags,
  checkedRecords,
  checkedVector,
  existingKeys,
  makeQuery,
  parseObject,
  score,
  vectorHref,
  VectorInputError,
  type QueryForm,
} from "../../lib/vectors/model"

const scope = { vectorBucketName: "console-docs", indexName: "docs-v1" }
const index: IndexInfo = {
  ...scope,
  indexArn: "arn:aws:s3vectors:us-east-1::bucket/console-docs/index/docs-v1",
  creationTime: 1,
  dimension: 4,
  distanceMetric: "cosine",
  dataType: "float32",
  metadataConfiguration: {
    nonFilterableMetadataKeys: ["body"],
    textSearchConfigurations: [
      { metadataKey: "title", status: "ACTIVE" },
      { metadataKey: "body", status: "BUILDING" },
    ],
  },
}
const creds = { accessKeyId: "example", secretAccessKey: "test-key", sessionToken: "test-session", region: "us-east-1" }
const client = createVectorClient("https://example.test", creds)
const form: QueryForm = {
  mode: "vector",
  topK: 3,
  values: "[1,0,0,0]",
  text: "生命周期",
  field: "title",
  filter: "",
  returnMetadata: false,
}
const sample = sampleVectors(4)[0]

test("a scoped vector grant exposes the page but does not grant writes or access to other indexes", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: ["s3vectors:QueryVectors"], Resource: [index.indexArn] }],
  }
  assert.ok(hasConsoleScopes(policy, PAGE_PERMISSIONS["/vectors"]))
  assert.ok(hasConsolePermission(policy, "s3vectors:QueryVectors", index.indexArn))
  assert.equal(hasConsolePermission(policy, "s3vectors:QueryVectors", index.indexArn + "2"), false)
  assert.equal(hasConsolePermission(policy, "s3vectors:PutVectors", index.indexArn), false)
})
test("S3-only permissions keep S3 Vectors hidden", () => {
  assert.equal(
    hasConsoleScopes([{ Effect: "Allow", Action: ["s3:*"], Resource: ["*"] }], PAGE_PERMISSIONS["/vectors"]),
    false,
  )
})
test("conditional vector grants suggest only matching resources and leave authorization to RustFS", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3vectors:QueryVectors"],
        Resource: [index.indexArn],
        Condition: { StringEquals: { "s3vectors:ResourceTag/team": "docs" } },
      },
    ],
  }
  assert.equal(hasConsoleActionPotential(policy, "s3vectors:QueryVectors", index.indexArn), true)
  assert.equal(hasConsoleActionPotential(policy, "s3vectors:QueryVectors", index.indexArn + "2"), false)
  assert.equal(hasConsolePermission(policy, "s3vectors:QueryVectors", index.indexArn), false)
})
test("explicit denials override vector wildcards", () => {
  const statements: ConsolePolicy["Statement"] = [
    { Effect: "Allow", Action: ["s3vectors:*"], Resource: ["*"] },
    { Effect: "Deny", Action: ["s3vectors:DeleteVectors"], Resource: [index.indexArn] },
  ]
  assert.ok(hasConsoleScopes(statements, PAGE_PERMISSIONS["/vectors"]))
  assert.equal(hasConsolePermission(statements, "s3vectors:DeleteVectors", index.indexArn), false)
})

test("the route encodes resource names and only carries the bucket, index and tab", () => {
  assert.equal(vectorHref("a&b", "abc.xyz", "query"), "/vectors?bucket=a%26b&index=abc.xyz&tab=query")
})
test("writes reject wrong dimensions, malformed floats, and vectors that become zero in float32", () => {
  for (const input of [
    [1, 2],
    [0, 0, 0, 0],
    [1e-70, 0, 0, 0],
    [0, 0, 0, 1e39],
    [1, null, 0, 0],
    [1, "2", 3, 4],
  ]) {
    assert.throws(() => checkedVector(input, index), VectorInputError)
  }
  assert.deepEqual(checkedVector([0, 0, 0, 0], { ...index, distanceMetric: "euclidean" }), [0, 0, 0, 0])
})
test("batch checks enforce unique keys, batch limits and UTF-8 metadata limits", () => {
  for (const batch of [
    [],
    [sample, sample],
    Array.from({ length: 501 }, (_, n) => ({ ...sample, key: String(n) })),
    [{ ...sample, key: "" }],
    [{ ...sample, metadata: { title: "中".repeat(683) } }],
    [{ ...sample, metadata: { title: { nested: true } } }],
    [{ ...sample, metadata: { body: "a".repeat(102400) } }],
  ]) {
    assert.throws(() => checkedRecords(batch, index), VectorInputError)
  }
  const large = { ...sample, metadata: { body: { nested: "中".repeat(16000) } } }
  assert.deepEqual(checkedRecords([large], index), [large])
})
test("invalid metadata cannot silently turn into a null filter", () => {
  for (const value of ["[1]", "null", "{", '{"cost":1e400}']) assert.throws(() => parseObject(value), VectorInputError)
})
test("examples adapt to the index dimension", () => {
  for (const dimension of [1, 4, 1536, 4096]) {
    const examples = checkedRecords(sampleVectors(dimension), { ...index, dimension })
    assert.equal(examples.length, 8)
    assert.ok(examples.every((v) => v.data.float32.length === dimension))
  }
})

test("custom vectors query without GetVectors, text scoring, or unrequested metadata", async () => {
  assert.deepEqual(await makeQuery(client, index, form), {
    ...scope,
    queryVector: { float32: [1, 0, 0, 0] },
    returnMetadata: false,
    returnDistance: true,
    topK: 3,
  })
})
test("text search ignores the vector input, preserves filters and asks for scores", async () => {
  const result = await makeQuery(client, index, {
    ...form,
    mode: "text",
    key: "unused",
    filter: '{"lang":{"$eq":"zh"}}',
    returnMetadata: true,
  })
  assert.deepEqual(result, {
    ...scope,
    queryTexts: [{ metadataKey: "title", text: form.text }],
    returnScores: true,
    returnMetadata: true,
    filter: { lang: { $eq: "zh" } },
    topK: 3,
  })
})
test("query limits and pending text fields fail before fetching the reference vector", async () => {
  for (const invalid of [
    { topK: 0 },
    { topK: 10001 },
    { topK: 1.2 },
    { field: "body" },
    { text: "a".repeat(1025) },
    { text: "" },
    { filter: "[]" },
  ]) {
    await assert.rejects(
      makeQuery(client, index, { ...form, key: "doc-001", mode: "hybrid", ...invalid }),
      VectorInputError,
    )
  }
})
test("a missing key cannot fall through to a custom vector", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ vectors: [] }))
  await assert.rejects(makeQuery(client, index, { ...form, key: "missing" }), /not found/)
})
test("hybrid requests fetch the selected key and use only its data", async (t) => {
  t.mock.method(globalThis, "fetch", async (r: Request) => {
    assert.equal(new URL(r.url).pathname, "/GetVectors")
    assert.deepEqual(await r.json(), { ...scope, keys: [sample.key], returnData: true })
    return Response.json({ vectors: [sample] })
  })
  const query = await makeQuery(client, index, { ...form, key: sample.key, mode: "hybrid" })
  assert.deepEqual(query.queryVector, sample.data)
  assert.deepEqual(query.queryTexts, [{ metadataKey: "title", text: form.text }])
  assert.ok(query.returnScores && query.returnDistance)
})
test("ranking preserves zero distances, missing scores and server infinity", () => {
  assert.equal(score({ key: "k", distance: 0 }, "vector"), 0)
  assert.equal(score({ key: "k", scores: { fused: 0 } }, "hybrid"), 0)
  assert.equal(score({ key: "k", scores: { vectorDistance: "Infinity" } }, "vector"), "Infinity")
  assert.equal(score({ key: "k" }, "text"), undefined)
})
test("overwrite detection scans all records in groups of 100", async (t) => {
  const sizes: number[] = []
  t.mock.method(globalThis, "fetch", async (r: Request) => {
    const { keys } = await r.json()
    sizes.push(keys.length)
    return Response.json({ vectors: [{ key: keys[0] }] })
  })
  assert.deepEqual(
    await existingKeys(
      client,
      index,
      Array.from({ length: 201 }, (_, n) => String(n)),
    ),
    ["0", "100", "200"],
  )
  assert.deepEqual(sizes, [100, 100, 1])
})
test("SigV4 signs the exact UTF-8 request with the session token and sends the prefix once", async (t) => {
  const prefix = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/rustfs/api/"
  t.after(() => {
    if (prefix === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = prefix
  })
  const input = { ...scope, vectors: [sample] }
  t.mock.method(globalThis, "fetch", async (r: Request) => {
    assert.equal(r.url, "https://example.test/rustfs/api/PutVectors")
    assert.equal(r.method, "POST")
    const body = await r.text()
    assert.deepEqual(JSON.parse(body), input)
    assert.equal(r.headers.get("x-amz-content-sha256"), createHash("sha256").update(body).digest("hex"))
    assert.equal(r.headers.get("x-amz-security-token"), creds.sessionToken)
    assert.match(r.headers.get("authorization") ?? "", /us-east-1\/s3vectors\/aws4_request/)
    return Response.json({})
  })
  await createVectorClient("https://example.test/rustfs/api/", creds).call("PutVectors", input)
})
test("tag requests distinguish literal plus signs from spaces", async (t) => {
  t.mock.method(globalThis, "fetch", async (r: Request) => {
    assert.equal(new URL(r.url).pathname, "/tags/" + encodeURIComponent(index.indexArn))
    assert.equal(new URL(r.url).search, "?tagKeys=a%20b&tagKeys=a%2Bb")
    return new Response(null, { status: 204 })
  })
  await client.untag(index.indexArn, ["a b", "a+b"])
})

test("full-text search exposes only fields explicitly marked active", async () => {
  const partial = {
    ...index,
    metadataConfiguration: {
      textSearchConfigurations: [
        { metadataKey: "title", status: "ACTIVE" },
        { metadataKey: "body", status: "BUILDING" },
        { metadataKey: "missing" },
        { metadataKey: "future", status: "OTHER" },
      ],
    },
  }
  assert.deepEqual(
    enabledFields(partial).map((field) => field.metadataKey),
    ["title"],
  )
  for (const field of ["body", "missing", "future"]) {
    for (const mode of ["text", "hybrid"] as const)
      await assert.rejects(makeQuery(client, partial, { ...form, mode, field, text: "RustFS" }), VectorInputError)
  }
  assert.deepEqual((await makeQuery(client, partial, form)).queryVector?.float32, [1, 0, 0, 0])
})

test("direct vector resources and optional creation tags reject malformed input before submitting", () => {
  checkVectorName("analytics-lake", false)
  checkVectorName("docs.zh", true)
  for (const name of ["", "data/index", "docs with spaces", "bucket*"]) {
    assert.throws(() => checkVectorName(name, true), VectorInputError)
    assert.throws(() => checkVectorName(name, false), VectorInputError)
  }
  assert.equal(vectorCreationTags("", ""), undefined)
  assert.deepEqual(vectorCreationTags(" region ", "华东"), { region: "华东" })
  assert.deepEqual(vectorCreationTags("team", ""), { team: "" })
  for (const [key, value] of [
    ["", "value"],
    ["  ", "value"],
    ["team", "<invalid>"],
    ["x".repeat(129), "a"],
    ["x", "y".repeat(257)],
  ]) {
    assert.throws(() => vectorCreationTags(key, value), VectorInputError)
  }
})
