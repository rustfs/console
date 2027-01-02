import assert from "node:assert/strict"
import crypto from "node:crypto"
import test from "node:test"
import { createS3ExpressCallerTransport } from "../../lib/s3-express"
import {
  DEFAULT_S3_CONTROL_ACCOUNT_ID,
  S3ControlClient,
  S3ControlError,
  deleteBucketInventoryConfiguration,
  deleteBucketMetricsConfiguration,
  escapeXml,
  getBucketInventoryConfiguration,
  getBucketMetricsConfiguration,
  listBucketInventoryConfigurations,
  listBucketMetricsConfigurations,
  parseAccessPointListXml,
  parseAccessPointPolicyXml,
  parseAccessPointScopeXml,
  parseListTagsForResourceXml,
  putBucketInventoryConfiguration,
  putBucketMetricsConfiguration,
  serializeCreateAccessPointXml,
  serializePutAccessPointPolicyXml,
  serializePutAccessPointScopeXml,
  serializeTagResourceXml,
  unescapeXml,
} from "../../lib/s3-control"

test("XML serialization escapes special entities and round-trips cleanly", () => {
  const raw = `{"Condition":{"StringEquals":{"key":"a&b<c>\\"d'e"}}}`
  const escaped = escapeXml(raw)
  assert.equal(escaped.includes("&amp;"), true)
  assert.equal(escaped.includes("&lt;"), true)
  assert.equal(escaped.includes("&gt;"), true)
  assert.equal(unescapeXml(escaped), raw)

  const createXml = serializeCreateAccessPointXml({
    bucket: "logs--use1-az4--x-s3",
    scope: { prefixes: ["app/a&b/"], permissions: ["GetObject", "ListBucket"] },
  })
  assert.match(createXml, /<Bucket>logs--use1-az4--x-s3<\/Bucket>/)
  assert.match(createXml, /<Prefix>app\/a&amp;b\/<\/Prefix>/)
  assert.match(createXml, /<Permission>GetObject<\/Permission>/)

  const policyXml = serializePutAccessPointPolicyXml(raw)
  assert.equal(parseAccessPointPolicyXml(`<GetAccessPointPolicyResult>${policyXml}</GetAccessPointPolicyResult>`), raw)

  const scopeXml = serializePutAccessPointScopeXml({
    prefixes: ["p1/", "p2/"],
    permissions: ["GetObject", "PutObject"],
  })
  assert.deepEqual(parseAccessPointScopeXml(scopeXml), {
    prefixes: ["p1/", "p2/"],
    permissions: ["GetObject", "PutObject"],
  })

  const tagXml = serializeTagResourceXml([{ key: "env", value: "prod&staging" }])
  assert.deepEqual(parseListTagsForResourceXml(tagXml), [{ key: "env", value: "prod&staging" }])
})

test("XML parsers resist injection via escaped tags and preserve leaf whitespace on Prefix and Tag Value", () => {
  const maliciousScopeXml =
    "<GetAccessPointScopeResult><Scope><Prefixes><Prefix>  team/&lt;/Prefix&gt;&lt;Permission&gt;DeleteObject&lt;/Permission&gt;  </Prefix></Prefixes><Permissions><Permission>GetObject</Permission></Permissions></Scope></GetAccessPointScopeResult>"
  const parsedScope = parseAccessPointScopeXml(maliciousScopeXml)
  assert.deepEqual(parsedScope, {
    prefixes: ["  team/</Prefix><Permission>DeleteObject</Permission>  "],
    permissions: ["GetObject"],
  })

  const spacedTagXml =
    "<ListTagsForResourceResult><Tags><Tag><Key>note</Key><Value>  keep spaces &amp; &lt;tags&gt;  </Value></Tag></Tags></ListTagsForResourceResult>"
  assert.deepEqual(parseListTagsForResourceXml(spacedTagXml), [{ key: "note", value: "  keep spaces & <tags>  " }])
})

test("S3ControlClient signs all 13 S3 Control operations with SigV4 and x-amz-account-id", async () => {
  const requests: Array<{
    method: string
    url: string
    accountId: string | null
    authorization: string | null
    body: string
  }> = []

  const responses: Array<{ status: number; body: string }> = [
    // 1. createAccessPoint
    {
      status: 200,
      body: `<CreateAccessPointResult><AccessPointArn>arn:aws:s3express:us-east-1:123456789012:accesspoint/ap--use1-az4--xa-s3</AccessPointArn><Alias>ap--use1-az4--xa-s3</Alias></CreateAccessPointResult>`,
    },
    // 2. getAccessPoint
    {
      status: 200,
      body: `<GetAccessPointResult><Name>ap--use1-az4--xa-s3</Name><Bucket>logs--use1-az4--x-s3</Bucket><Alias>ap--use1-az4--xa-s3</Alias><NetworkOrigin>Internet</NetworkOrigin></GetAccessPointResult>`,
    },
    // 3. listAccessPointsForDirectoryBuckets
    {
      status: 200,
      body: `<ListAccessPointsForDirectoryBucketsResult><AccessPointList><AccessPoint><Name>ap--use1-az4--xa-s3</Name><Bucket>logs--use1-az4--x-s3</Bucket><Alias>ap--use1-az4--xa-s3</Alias></AccessPoint></AccessPointList><NextToken>tok-2</NextToken></ListAccessPointsForDirectoryBucketsResult>`,
    },
    // 4. putAccessPointPolicy
    { status: 200, body: "" },
    // 5. getAccessPointPolicy
    {
      status: 200,
      body: `<GetAccessPointPolicyResult><Policy>{"Version":"2012-10-17"}</Policy></GetAccessPointPolicyResult>`,
    },
    // 6. deleteAccessPointPolicy
    { status: 204, body: "" },
    // 7. putAccessPointScope
    { status: 200, body: "" },
    // 8. getAccessPointScope
    {
      status: 200,
      body: `<GetAccessPointScopeResult><Scope><Prefixes><Prefix>data/</Prefix></Prefixes><Permissions><Permission>GetObject</Permission></Permissions></Scope></GetAccessPointScopeResult>`,
    },
    // 9. deleteAccessPointScope
    { status: 204, body: "" },
    // 10. tagResource
    { status: 200, body: "" },
    // 11. listTagsForResource
    {
      status: 200,
      body: `<ListTagsForResourceResult><Tags><Tag><Key>team</Key><Value>storage</Value></Tag></Tags></ListTagsForResourceResult>`,
    },
    // 12. untagResource
    { status: 204, body: "" },
    // 13. deleteAccessPoint
    { status: 204, body: "" },
  ]

  const client = new S3ControlClient({
    endpoint: "https://s3control.example.test",
    region: "us-east-1",
    accountId: "123456789012",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "SECRETEXAMPLE",
    sessionToken: "SESSION_TOKEN_EXAMPLE",
    fetchImpl: async (input) => {
      const req = input as Request
      const body = req.method === "GET" || req.method === "DELETE" ? "" : await req.text()
      requests.push({
        method: req.method,
        url: req.url,
        accountId: req.headers.get("x-amz-account-id"),
        authorization: req.headers.get("authorization"),
        body,
      })
      const next = responses.shift()!
      return new Response(next.status === 204 ? null : next.body, {
        status: next.status,
        headers: { "content-type": "application/xml" },
      })
    },
  })

  const apName = "ap--use1-az4--xa-s3"
  const bucketArn = "arn:aws:s3express:us-east-1:123456789012:bucket/logs--use1-az4--x-s3"

  const created = await client.createAccessPoint({
    name: apName,
    bucket: "logs--use1-az4--x-s3",
    scope: { prefixes: ["data/"], permissions: ["GetObject"] },
  })
  assert.equal(created.alias, apName)

  const got = await client.getAccessPoint(apName)
  assert.equal(got.name, apName)
  assert.equal(got.networkOrigin, "Internet")

  const listed = await client.listAccessPointsForDirectoryBuckets({
    directoryBucket: "logs--use1-az4--x-s3",
    maxResults: 50,
  })
  assert.equal(listed.accessPoints.length, 1)
  assert.equal(listed.nextToken, "tok-2")

  await client.putAccessPointPolicy(apName, '{"Version":"2012-10-17"}')
  assert.equal(await client.getAccessPointPolicy(apName), '{"Version":"2012-10-17"}')
  await client.deleteAccessPointPolicy(apName)

  await client.putAccessPointScope(apName, { prefixes: ["data/"], permissions: ["GetObject"] })
  assert.deepEqual(await client.getAccessPointScope(apName), { prefixes: ["data/"], permissions: ["GetObject"] })
  await client.deleteAccessPointScope(apName)

  await client.tagResource(bucketArn, [{ key: "team", value: "storage" }])
  assert.deepEqual(await client.listTagsForResource(bucketArn), [{ key: "team", value: "storage" }])
  await client.untagResource(bucketArn, ["team alpha", "env!prod*(1)'"])
  await client.deleteAccessPoint(apName)

  assert.equal(DEFAULT_S3_CONTROL_ACCOUNT_ID, "123456789012")
  assert.equal(requests.length, 13)
  for (const req of requests) {
    assert.equal(req.accountId, "123456789012")
    assert.match(
      req.authorization ?? "",
      /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/\d{8}\/us-east-1\/s3control\/aws4_request/,
    )
  }
  assert.match(
    requests[2].url,
    /\/v20180820\/accesspointfordirectory\?directoryBucket=logs--use1-az4--x-s3&maxResults=50/,
  )
  // Verify multi-tagKeys query uses RFC 3986 percent-encoding (no '+' for spaces, encodes !*'())
  assert.match(
    requests[11].url,
    /\/v20180820\/tags\/arn%3Aaws%3As3express%3Aus-east-1%3A123456789012%3Abucket%2Flogs--use1-az4--x-s3\?tagKeys=team%20alpha&tagKeys=env%21prod%2A%281%29%27$/,
  )
  assert.equal(requests[11].url.includes("+"), false)
})

test("S3ControlClient SigV4 signature matches RustFS single-encode canonical URI and multi-tagKeys query verification", async () => {
  let capturedReq: Request | null = null
  const secretAccessKey = "SECRETEXAMPLE"
  const client = new S3ControlClient({
    endpoint: "https://s3control.example.test",
    region: "us-east-1",
    accountId: "123456789012",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey,
    fetchImpl: async (input) => {
      capturedReq = input as Request
      return new Response(null, { status: 204 })
    },
  })

  const arn = "arn:aws:s3express:us-east-1:123456789012:bucket/logs--use1-az4--x-s3"
  await client.untagResource(arn, ["z key", "a!b*(c)'"])
  assert.ok(capturedReq)
  const req: Request = capturedReq

  const auth = req.headers.get("authorization") ?? ""
  const match =
    /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/(\d{8})\/us-east-1\/s3control\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]{64})$/.exec(
      auth,
    )
  assert.ok(match, `unexpected auth header: ${auth}`)
  const [, dateStamp, signedHeadersStr, actualSig] = match

  const url = new URL(req.url)
  const amzDate = req.headers.get("x-amz-date")!
  // Replicate RustFS s3express_control.rs verify_sigv4_signature canonical request
  const queryPairs = url.search
    .slice(1)
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const idx = pair.indexOf("=")
      return idx >= 0 ? ([pair.slice(0, idx), pair.slice(idx + 1)] as const) : ([pair, ""] as const)
    })
    .sort((a, b) => (a[0] !== b[0] ? (a[0] < b[0] ? -1 : 1) : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  const canonicalQuery = queryPairs.map(([k, v]) => `${k}=${v}`).join("&")
  const signedHeaders = signedHeadersStr.split(";")
  const canonicalHeaders = signedHeaders
    .map((h) => `${h}:${h === "host" ? url.host : (req.headers.get(h) ?? "").trim()}\n`)
    .join("")
  const bodyHash = crypto.createHash("sha256").update("").digest("hex")
  const canonicalRequest = [
    req.method.toUpperCase(),
    url.pathname,
    canonicalQuery,
    canonicalHeaders,
    signedHeadersStr,
    bodyHash,
  ].join("\n")
  const canonicalHash = crypto.createHash("sha256").update(canonicalRequest).digest("hex")
  const scope = `${dateStamp}/us-east-1/s3control/aws4_request`
  const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${canonicalHash}`
  const hmac = (key: string | Buffer, data: string) => crypto.createHmac("sha256", key).update(data).digest()
  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, "us-east-1")
  const kService = hmac(kRegion, "s3control")
  const kSigning = hmac(kService, "aws4_request")
  const expectedSig = hmac(kSigning, stringToSign).toString("hex")

  assert.equal(actualSig, expectedSig)
})

test("S3ControlClient defaults x-amz-account-id to 123456789012 and surfaces redacted XML errors", async () => {
  let capturedAccountId: string | null = null
  const client = new S3ControlClient({
    endpoint: "https://s3control.example.test",
    region: "us-east-1",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "SECRETEXAMPLE",
    fetchImpl: async (input) => {
      capturedAccountId = (input as Request).headers.get("x-amz-account-id")
      return new Response(
        `<Error><Code>AccessDenied</Code><Message>Denied with SessionToken=SENSITIVE_LEAK_TOKEN</Message></Error>`,
        { status: 403, headers: { "content-type": "application/xml" } },
      )
    },
  })

  await assert.rejects(client.getAccessPoint("ap--use1-az4--xa-s3"), (err: unknown) => {
    assert.ok(err instanceof S3ControlError)
    assert.equal(err.status, 403)
    assert.equal(err.code, "AccessDenied")
    assert.equal(err.message.includes("SENSITIVE_LEAK_TOKEN"), false)
    return true
  })
  assert.equal(capturedAccountId, "123456789012")

  const parsedEmpty = parseAccessPointListXml(
    "<ListAccessPointsForDirectoryBucketsResult></ListAccessPointsForDirectoryBucketsResult>",
  )
  assert.deepEqual(parsedEmpty, { accessPoints: [] })
})

test("Bucket Inventory and Metrics CRUD helpers sign pure XML S3 requests via AwsClient", async () => {
  const requests: Array<{ method: string; url: string; body: string }> = []
  let storedInventoryXml = ""
  let storedMetricsXml = ""

  const transport = createS3ExpressCallerTransport({
    endpoint: "https://s3.example.test",
    region: "us-east-1",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "SECRETEXAMPLE",
    fetchImpl: async (input) => {
      const req = input as Request
      const body = req.method === "PUT" ? await req.text() : ""
      requests.push({ method: req.method, url: req.url, body })
      const url = new URL(req.url)
      if (url.search.startsWith("?inventory")) {
        if (req.method === "PUT") {
          storedInventoryXml = body
          return new Response(null, { status: 200 })
        }
        if (req.method === "GET" && url.searchParams.get("id")) {
          return new Response(storedInventoryXml, { status: 200 })
        }
        if (req.method === "GET") {
          return new Response(
            `<ListInventoryConfigurationsResult>${storedInventoryXml}<IsTruncated>false</IsTruncated></ListInventoryConfigurationsResult>`,
            { status: 200 },
          )
        }
        return new Response(null, { status: 204 })
      }
      if (url.search.startsWith("?metrics")) {
        if (req.method === "PUT") {
          storedMetricsXml = body
          return new Response(null, { status: 200 })
        }
        if (req.method === "GET" && url.searchParams.get("id")) {
          return new Response(storedMetricsXml, { status: 200 })
        }
        if (req.method === "GET") {
          return new Response(
            `<ListMetricsConfigurationsResult>${storedMetricsXml}<IsTruncated>false</IsTruncated></ListMetricsConfigurationsResult>`,
            { status: 200 },
          )
        }
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 404 })
    },
  })

  const bucket = "dir--use1-az4--x-s3"
  await putBucketInventoryConfiguration(transport, bucket, {
    Id: "inv-1",
    IsEnabled: true,
    IncludedObjectVersions: "Current",
    Schedule: { Frequency: "Daily" },
    Destination: { S3BucketDestination: { Bucket: "arn:aws:s3:::dest", Format: "CSV" } },
  })
  const invList = await listBucketInventoryConfigurations(transport, bucket)
  const invOne = await getBucketInventoryConfiguration(transport, bucket, "inv-1")
  await deleteBucketInventoryConfiguration(transport, bucket, "inv-1")

  await putBucketMetricsConfiguration(transport, bucket, { Id: "met-1", Filter: { Prefix: "logs/" } })
  const metList = await listBucketMetricsConfigurations(transport, bucket)
  const metOne = await getBucketMetricsConfiguration(transport, bucket, "met-1")
  await deleteBucketMetricsConfiguration(transport, bucket, "met-1")

  assert.equal(invList.length, 1)
  assert.equal(invOne?.Id, "inv-1")
  assert.equal(invOne?.Destination?.S3BucketDestination?.Bucket, "arn:aws:s3:::dest")
  assert.equal(metList.length, 1)
  assert.equal(metOne?.Id, "met-1")
  assert.deepEqual(metOne?.Filter, { Prefix: "logs/" })
  assert.equal(requests.length, 8)
  assert.equal(requests[0]?.method, "PUT")
  assert.match(requests[0]?.url ?? "", /\/dir--use1-az4--x-s3\?inventory&id=inv-1$/)
  assert.equal(requests[3]?.method, "DELETE")
  assert.equal(requests[4]?.method, "PUT")
  assert.match(requests[4]?.url ?? "", /\/dir--use1-az4--x-s3\?metrics&id=met-1$/)
  assert.equal(requests[7]?.method, "DELETE")
})
