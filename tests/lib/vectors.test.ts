import { ApiClient } from "../../lib/api-client"
import { AwsClient } from "../../lib/aws4fetch"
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
import { vectorAccess } from "../../lib/vectors/access"
import { sampleVectors } from "../../lib/vectors/examples"
import {
  bucketArn,
  checkName,
  checkedRecords,
  checkedVector,
  deleteVectorBucket,
  enabledFields,
  existingKeys,
  listVectorPage,
  makeQuery,
  parseObject,
  previewKeys,
  score,
  vectorCreationTags,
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
function vectors(base: string) {
  const signer = new AwsClient({ ...creds, service: "s3" })
  return createVectorClient(
    new ApiClient(signer, { management: true, baseUrl: base + "/rustfs/admin/v5" }),
    creds.region,
  )
}
const client = vectors("https://example.test")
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
    [{ ...sample, key: "\uD800" }],
    [{ ...sample, key: "🔑".repeat(1025) }],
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
    assert.equal(new URL(r.url).pathname, "/rustfs/admin/consoleVectors/GetVectors")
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
    assert.equal(r.url, "https://example.test/rustfs/api/rustfs/admin/consoleVectors/PutVectors")
    assert.equal(r.method, "POST")
    const body = await r.text()
    assert.deepEqual(JSON.parse(body), input)
    assert.equal(r.headers.get("x-amz-content-sha256"), createHash("sha256").update(body).digest("hex"))
    assert.equal(r.headers.get("x-amz-security-token"), creds.sessionToken)
    assert.match(r.headers.get("authorization") ?? "", /us-east-1\/s3\/aws4_request/)
    return Response.json({})
  })
  await vectors("https://example.test/rustfs/api").call("PutVectors", input)
})
test("tag requests distinguish literal plus signs from spaces", async (t) => {
  t.mock.method(globalThis, "fetch", async (r: Request) => {
    assert.equal(new URL(r.url).pathname, "/rustfs/admin/consoleVectors/UntagResource")
    assert.equal(r.method, "POST")
    assert.equal(new URL(r.url).search, "")
    assert.deepEqual(await r.json(), { resourceArn: index.indexArn, tagKeys: ["a b", "a+b"] })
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

test("optional creation tags reject malformed input before submitting", () => {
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

test("admin and S3 wildcards do not grant Vector access", () => {
  for (const action of ["admin:*", "*", "s3:*"]) {
    assert.equal(
      hasConsoleScopes([{ Effect: "Allow", Action: [action], Resource: ["*"] }], PAGE_PERMISSIONS["/vectors"]),
      false,
    )
  }
})

test("deny-all overrides Vector page and resource grants", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      { Effect: "Allow", Action: ["s3vectors:*"], Resource: ["*"] },
      { Effect: "Deny", Action: ["*"], Resource: ["*"] },
    ],
  }
  assert.equal(hasConsoleScopes(policy, PAGE_PERMISSIONS["/vectors"]), false)
  assert.equal(hasConsoleActionPotential(policy, "s3vectors:GetVectors", index.indexArn), false)
  assert.equal(hasConsoleActionPotential(policy, "s3vectors:CreateVectorBucket"), false)
})

test("an index wildcard does not authorize listing buckets or creating indexes in a different bucket", () => {
  const arn = bucketArn("us-east-1", scope.vectorBucketName)
  const access = vectorAccess(false, {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: ["s3vectors:*"], Resource: [arn + "/index/team-*"] }],
  })
  assert.equal(access.can("ListVectorBuckets"), false)
  assert.equal(access.canCreateIndex(arn), true)
  assert.equal(access.canCreateIndex(arn + "-other"), false)
  assert.equal(access.can("CreateIndex", arn + "/index/team-docs"), true)
  assert.equal(access.can("CreateIndex", index.indexArn), false)
  assert.equal(vectorAccess(true, null).can("ListVectorBuckets"), true)
})

test("index links and tabs reflect independent data, query and settings grants", () => {
  for (const [action, expected] of [
    ["ListIndexes", []],
    ["QueryVectors", ["query"]],
    ["ListVectors", ["data"]],
    ["GetVectors", ["data"]],
    ["PutVectors", ["data"]],
    ["GetIndex", ["settings"]],
    ["DeleteIndex", ["settings"]],
    ["ListTagsForResource", ["settings"]],
  ] as const) {
    const access = vectorAccess(false, {
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: ["s3vectors:" + action], Resource: ["*"] }],
    })
    const grants = access.index(index.indexArn)
    assert.deepEqual(
      (["data", "query", "settings"] as const).filter((tab) => grants[tab]),
      expected,
      action,
    )
  }
})

test("opening by name validates the trimmed bucket and optional index with the creation rules", () => {
  for (const name of ["my-bucket", "analytics-lake"]) assert.equal(checkName(name, "bucket"), name)
  for (const name of ["docs.v1", "docs.zh"]) {
    assert.equal(checkName(name, "index"), name)
    assert.throws(() => checkName(name, "bucket"), VectorInputError)
  }
  const invalid = ["", "   ", "ab", "-abc", "a".repeat(64), "data/index", "docs/2026", "docs with spaces", "bucket*"]
  for (const name of invalid) {
    assert.throws(() => checkName(name, "index"), VectorInputError)
    assert.throws(() => checkName(name, "bucket"), VectorInputError)
  }
})

test("bucket and index creation check the resource type, region and name pattern", () => {
  const arn = bucketArn("us-east-1", scope.vectorBucketName)
  const access = vectorAccess(false, {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: ["s3vectors:*"], Resource: [arn + "/index/doc-??"] }],
  })
  assert.equal(access.canCreateBucket("us-east-1"), false)
  assert.equal(access.canCreateIndex(arn), true)
  assert.equal(access.can("CreateIndex", arn + "/index/doc-12"), true)
  assert.equal(access.can("CreateIndex", arn + "/index/doc-1"), false)
  assert.equal(access.canCreateIndex(bucketArn("us-west-2", scope.vectorBucketName)), false)
})

test("NotAction grants stay in their service and an explicit Vector exception remains accessible", () => {
  const other: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", NotAction: ["s3:GetObject"], Resource: ["*"] }],
  }
  assert.equal(hasConsoleScopes(other, PAGE_PERMISSIONS["/vectors"]), false)
  assert.equal(vectorAccess(false, other).can("PutVectors", index.indexArn), false)
  const policy: ConsolePolicy = {
    ...other,
    Statement: [
      { Effect: "Allow", Action: ["s3vectors:*"], Resource: ["*"] },
      { Effect: "Deny", NotAction: ["s3vectors:GetVectors"], Resource: ["*"] },
    ],
  }
  assert.equal(hasConsoleScopes(policy, PAGE_PERMISSIONS["/vectors"]), true)
  assert.equal(vectorAccess(false, policy).can("GetVectors", index.indexArn), true)
  assert.equal(vectorAccess(false, policy).can("PutVectors", index.indexArn), false)
})

test("bucket deletion explains pending index cleanup and preserves other service errors", async (t) => {
  const conflict = Object.assign(new Error("Vector operation failed"), { status: 409 })
  const denied = Object.assign(new Error("Access denied"), { status: 403 })
  const call = t.mock.method(client, "call", async () => {
    throw conflict
  })
  await assert.rejects(deleteVectorBucket(client, scope.vectorBucketName), /finish cleaning up the bucket/)
  call.mock.mockImplementation(async () => {
    throw denied
  })
  await assert.rejects(deleteVectorBucket(client, scope.vectorBucketName), (error) => error === denied)
})

test("listing vector buckets needs the service resource even when no bucket has been selected", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: ["s3vectors:ListVectorBuckets"], Resource: [index.indexArn] }],
  }
  assert.equal(hasConsoleScopes(policy, PAGE_PERMISSIONS["/vectors"]), false)
  policy.Statement[0].Resource = ["*"]
  assert.equal(hasConsoleScopes(policy, PAGE_PERMISSIONS["/vectors"]), true)
  assert.equal(vectorAccess(false, policy).can("ListVectorBuckets"), true)
})

test("index creation and index navigation use separate permissions", () => {
  const bucket = bucketArn("us-east-1", scope.vectorBucketName)
  const access = vectorAccess(false, {
    Version: "2012-10-17",
    Statement: [
      { Effect: "Allow", Action: ["s3vectors:ListIndexes"], Resource: [bucket] },
      { Effect: "Allow", Action: ["s3vectors:CreateIndex"], Resource: [bucket + "/index/*"] },
    ],
  })
  assert.equal(access.canCreateIndex(bucket), true)
  assert.equal(access.index(index.indexArn).open, false)
})

test("opening a query by URL allows RustFS to evaluate bucket grants without inferring write access", () => {
  for (const action of ["admin:*", "s3vectors:ListVectors", "s3vectors:GetIndex"]) {
    const access = vectorAccess(false, {
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow", Action: [action], Resource: ["*"] }],
    })
    assert.equal(access.index(index.indexArn).query, false)
    const direct = access.index(index.indexArn, "query")
    assert.equal(direct.query, true)
    assert.equal(direct.write || direct.remove || direct.deleteVectors, false)
  }
  const queryOnly = vectorAccess(false, {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: ["s3vectors:QueryVectors"], Resource: ["*"] }],
  })
  assert.equal(queryOnly.index(index.indexArn, "query").manualKey, true)
  assert.equal(queryOnly.index(index.indexArn, "query").read, false)
  const denied = vectorAccess(false, {
    Version: "2012-10-17",
    Statement: [{ Effect: "Deny", Action: ["s3vectors:QueryVectors"], Resource: [index.indexArn] }],
  })
  assert.equal(denied.index(index.indexArn, "query").open, false)
})

test("a rejected GetIndex leaves independent query and tag grants available", () => {
  const access = vectorAccess(false, {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3vectors:GetIndex"],
        Resource: ["*"],
        Condition: { StringEquals: { "aws:ResourceTag/team": "docs" } },
      },
      { Effect: "Allow", Action: ["s3vectors:QueryVectors"], Resource: ["*"] },
      { Effect: "Allow", Action: ["s3vectors:ListTagsForResource"], Resource: [index.indexArn] },
    ],
  })
  const queryOnly = access.index(index.indexArn + "2", "query", true)
  assert.equal(queryOnly.query, true)
  assert.equal(queryOnly.settings, false)
  assert.equal(access.index(index.indexArn, "settings", true).settings, true)
})

test("listing keys retries a rejected metadata request on the same page", async (t) => {
  const signal = new AbortController().signal
  const call = t.mock.method(client, "call", async (_action: string, input: { returnMetadata: boolean }) => {
    if (input.returnMetadata) throw Object.assign(new Error("Forbidden"), { status: 403 })
    return { vectors: [{ key: "doc-001" }], nextToken: "second" }
  })
  const page = await listVectorPage(client, index, "first", true, signal)
  assert.deepEqual(page, { items: [{ key: "doc-001" }], nextToken: "second", keysOnly: true })
  assert.deepEqual(
    call.mock.calls.map((c) => c.arguments),
    [true, false].map((returnMetadata) => [
      "ListVectors",
      { ...scope, returnMetadata, maxResults: 100, nextToken: "first" },
      signal,
    ]),
  )
})

test("listing keys preserves service errors and never retries a keys-only denial", async (t) => {
  const signal = new AbortController().signal
  const failure = Object.assign(new Error("Unavailable"), { status: 503 })
  const call = t.mock.method(client, "call", async () => {
    throw failure
  })
  await assert.rejects(listVectorPage(client, index, undefined, true, signal), (e) => e === failure)
  failure.status = 403
  await assert.rejects(listVectorPage(client, index, undefined, false, signal), (e) => e === failure)
  assert.equal(call.mock.callCount(), 2)
})

test("one authorized preview sends only literal keys and maps positions in the original order", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("unexpected native read or write"))
  for (const count of [1, 100, 101, 500]) {
    const rows = Array.from({ length: count }, (_, i) => ({ ...sample, key: i === 0 ? "🔑".repeat(1024) : "doc " + i }))
    const check = t.mock.fn(async (target: typeof scope, keys: string[]) => {
      assert.deepEqual(target, scope)
      assert.deepEqual(
        keys,
        rows.map((v) => v.key),
      )
      return keys.map((_, i) => i === 0 || i === 100 || i === 499)
    })
    const matches = await previewKeys(client, check, index, checkedRecords(rows, index), true)
    assert.deepEqual(
      matches,
      rows.filter((_, i) => i === 0 || i === 100 || i === 499).map((v) => v.key),
    )
    assert.equal(check.mock.callCount(), 1)
  }
  assert.deepEqual(await previewKeys(client, async () => [false], index, [sample], true), [])
})

test("write-only and declined previews stay unknown, other failures do not replay a native request", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("unexpected native read or write"))
  const denied = t.mock.fn(async () => {
    throw Object.assign(new Error("denied"), { status: 403 })
  })
  assert.equal(await previewKeys(client, denied, index, [sample], false), null)
  assert.equal(denied.mock.callCount(), 0)
  assert.equal(await previewKeys(client, denied, index, [sample], true), null)
  assert.equal(denied.mock.callCount(), 1)
  for (const status of [401, 404, 501, 503]) {
    const rejected = t.mock.fn(async () => {
      throw Object.assign(new Error("rejected"), { status })
    })
    await assert.rejects(previewKeys(client, rejected, index, [sample], true), { status })
    assert.equal(rejected.mock.callCount(), 1)
  }
})

test("a preview without a negotiated check uses the original 100-key native batches", async (t) => {
  const received: string[][] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(new URL(request.url).pathname, "/rustfs/admin/consoleVectors/GetVectors")
    const body = await request.json()
    assert.deepEqual(body, { ...scope, keys: body.keys })
    received.push(body.keys)
    return Response.json({ vectors: [{ key: body.keys[0] }] })
  })
  const rows = Array.from({ length: 500 }, (_, i) => ({ ...sample, key: String(i) }))
  assert.deepEqual(await previewKeys(client, async () => undefined, index, rows, true), [
    "0",
    "100",
    "200",
    "300",
    "400",
  ])
  assert.deepEqual(
    received.map((keys) => keys.length),
    [100, 100, 100, 100, 100],
  )
  assert.deepEqual(
    received.flat(),
    rows.map((v) => v.key),
  )
})

test("only an existing vector key negotiates a server query; hybrid input omits numeric values", async (t) => {
  const native = t.mock.method(client, "call", async () => assert.fail("unexpected source read"))
  const load = t.mock.fn(async () => ({ items: [] }))
  const byKey = t.mock.fn(async (_scope: typeof scope, body: { key: string; topK: number }) => ({ body, load }))
  for (const mode of ["vector", "text", "hybrid"] as const) {
    const numeric = { ...form, mode, ...(mode === "text" && { key: "ignored" }) }
    assert.deepEqual(await makeQuery(client, index, numeric, undefined, byKey), await makeQuery(client, index, numeric))
  }
  assert.equal(byKey.mock.callCount(), 0)
  const keyed = { ...form, key: sample.key, mode: "hybrid" as const, filter: '{"lang":"zh"}' }
  await assert.rejects(makeQuery(client, index, { ...keyed, field: "body" }, undefined, byKey), VectorInputError)
  assert.equal(byKey.mock.callCount(), 0)
  const result = await makeQuery(client, index, keyed, undefined, byKey)
  assert.ok("load" in result)
  assert.deepEqual(result.body, {
    key: sample.key,
    topK: form.topK,
    text: { metadataKey: "title", text: form.text },
    filter: { lang: "zh" },
    returnMetadata: false,
  })
  assert.equal(byKey.mock.callCount(), 1)
  assert.deepEqual(byKey.mock.calls[0].arguments[0], scope)
  await result.load()
  assert.equal(load.mock.callCount(), 1)
  assert.equal(native.mock.callCount(), 0)
})

test("a missing key-query capability keeps the native route, while denial and cancellation never trigger it", async (t) => {
  const native = t.mock.method(client, "call", async () => ({ vectors: [sample] }))
  const input = { ...form, key: sample.key }
  for (const status of [401, 403, 404, 503]) {
    const denied = async () => {
      throw Object.assign(new Error("failed"), { status })
    }
    await assert.rejects(makeQuery(client, index, input, undefined, denied), { status })
  }
  const controller = new AbortController()
  await assert.rejects(
    makeQuery(client, index, input, controller.signal, async () => {
      controller.abort()
      return undefined
    }),
    { name: "AbortError" },
  )
  assert.equal(native.mock.callCount(), 0)
  const query = await makeQuery(client, index, input, undefined, async () => undefined)
  assert.ok("queryVector" in query)
  assert.deepEqual(query.queryVector, sample.data)
  assert.deepEqual(native.mock.calls[0].arguments, [
    "GetVectors",
    { ...scope, keys: [sample.key], returnData: true },
    undefined,
  ])
})

test("vector writes stay on the configured management prefix", async (t) => {
  const saved = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/management"
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = saved
  })
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(request.url, "https://console.example.test/management/rustfs/admin/consoleVectors/PutVectors")
    assert.match(request.headers.get("authorization") ?? "", /us-east-1\/s3\/aws4_request/)
    return Response.json({})
  })
  await vectors("https://console.example.test/management").call("PutVectors", {
    ...scope,
    vectors: [sample],
  })
})

test("subpath Console endpoints keep the host path before the proxy prefix", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/proxy"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const serverHost = "https://console.example.test/tenant"
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(request.url, "https://console.example.test/tenant/proxy/rustfs/admin/consoleVectors/ListVectorBuckets")
    assert.match(request.headers.get("authorization") ?? "", /us-east-1\/s3\/aws4_request/)
    return Response.json({ vectorBuckets: [] })
  })
  await vectors(serverHost + "/proxy").call("ListVectorBuckets", {})
})

test("standalone vector reads use the selected management endpoint", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/console-api"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(request.url, "https://console.example.test/console-api/rustfs/admin/consoleVectors/ListVectorBuckets")
    return Response.json({ vectorBuckets: [] })
  })
  await vectors("https://console.example.test/console-api").call("ListVectorBuckets", {})
})
