import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import {
  CAP_S3_EXPRESS_DIRECTORY_READ_V1,
  CAP_S3_EXPRESS_DIRECTORY_WRITE_V1,
  DEFAULT_RUSTFS_ACCOUNT_ID,
  DIRECTORY_SESSION_TTL_SECONDS,
  MAX_APPEND_CHUNK_BYTES,
  S3_EXPRESS_POLICY_TEMPLATES,
  appendDirectoryObject,
  buildAccessPointAlias,
  buildDirectoryBucketArn,
  buildDirectoryBucketName,
  classifyExpressObjectError,
  clearBucketKindCache,
  computeEffectivePresignMaxSeconds,
  computeExpressChecksumHeader,
  createDirectoryBucket,
  createExpressSession,
  createS3ExpressCallerTransport,
  createS3ExpressZonalSessionManager,
  detectBucketKindFromHead,
  encodeDirectoryRenameSource,
  getCachedBucketKind,
  getDirectoryBucketBaseNameError,
  getDirectoryBucketNameError,
  headDirectoryBucket,
  isValidAccessPointAlias,
  isValidClientToken,
  isValidDirectoryBucketName,
  isValidZoneId,
  listAllDirectoryBuckets,
  mergeGeneralAndDirectoryBuckets,
  normalizeS3ExpressCapabilities,
  normalizeS3ExpressPath,
  parseAccessPointAlias,
  parseDirectoryBucketName,
  parseS3ExpressArn,
  primeBucketKindCache,
  redactS3ExpressSecrets,
  redactSensitiveUrl,
  renameDirectoryObject,
  sendS3ExpressRequest,
} from "../../lib/s3-express"
import { redactRequestOptionsForLog } from "../../lib/api-request-log"
import { getBucketNavigationItems } from "../../lib/bucket-navigation"
import { getLifecycleActions } from "../../lib/lifecycle-display"

test("directory bucket naming validator enforces 3-63 chars, format, charset, and reserved prefixes", () => {
  assert.equal(isValidDirectoryBucketName("analytics--use1-az4--x-s3"), true)
  assert.deepEqual(parseDirectoryBucketName("analytics--use1-az4--x-s3"), {
    baseName: "analytics",
    zoneId: "use1-az4",
    fullName: "analytics--use1-az4--x-s3",
  })

  const zone = "use1-az4"
  const suffixLen = `--${zone}--x-s3`.length
  const exact63 = buildDirectoryBucketName("a".repeat(63 - suffixLen), zone)
  const tooLong64 = buildDirectoryBucketName("a".repeat(64 - suffixLen), zone)
  assert.equal(exact63.length, 63)
  assert.equal(isValidDirectoryBucketName(exact63), true)
  assert.equal(tooLong64.length, 64)
  assert.match(getDirectoryBucketNameError(tooLong64) ?? "", /3-63/)

  assert.match(getDirectoryBucketNameError("Upper--use1-az4--x-s3") ?? "", /uppercase/)
  assert.match(getDirectoryBucketNameError("my.bucket--use1-az4--x-s3") ?? "", /lowercase letters/)
  assert.match(getDirectoryBucketNameError("-bad--use1-az4--x-s3") ?? "", /start and end/)
  assert.match(getDirectoryBucketNameError("xn--bad--use1-az4--x-s3") ?? "", /reserved prefixes/)
  assert.match(getDirectoryBucketNameError("sthree-abc--use1-az4--x-s3") ?? "", /reserved prefixes/)
  assert.match(getDirectoryBucketNameError("amzn-s3-demo-1--use1-az4--x-s3") ?? "", /reserved prefixes/)
  assert.match(getDirectoryBucketNameError("plain-general-bucket") ?? "", /<base>--<az-id>--x-s3/)
  assert.match(getDirectoryBucketBaseNameError("bad--base", "use1-az4") ?? "", /double hyphens/)
  assert.match(getDirectoryBucketBaseNameError("good", "") ?? "", /Availability Zone/)
  assert.equal(isValidZoneId("use1-az4"), true)
  assert.equal(isValidZoneId("bad--az"), false)
})

test("access point alias builder and parser enforce --<az-id>--xa-s3 format", () => {
  const alias = buildAccessPointAlias("ml-reader", "usw2-az1")
  assert.equal(alias, "ml-reader--usw2-az1--xa-s3")
  assert.deepEqual(parseAccessPointAlias(alias), {
    baseName: "ml-reader",
    zoneId: "usw2-az1",
    alias,
  })
  assert.equal(isValidAccessPointAlias(alias, "usw2-az1"), true)
  assert.equal(isValidAccessPointAlias(alias, "use1-az4"), false)
  assert.equal(isValidAccessPointAlias("ml-reader--usw2-az1--x-s3"), false)
})

test("S3 Express capability detection normalizes capabilities and degrades cleanly on older servers", () => {
  const legacy = normalizeS3ExpressCapabilities({ replication: { contract_version: 1 } }, {})
  assert.equal(legacy.readEnabled, false)
  assert.equal(legacy.writeEnabled, false)
  assert.equal(legacy.supported, false)
  assert.equal(legacy.canCreateDirectoryBuckets, false)
  assert.deepEqual(legacy.zones, [])

  const readOnly = normalizeS3ExpressCapabilities({
    s3_express: {
      fields: [
        { name: CAP_S3_EXPRESS_DIRECTORY_READ_V1, state: "supported" },
        { name: CAP_S3_EXPRESS_DIRECTORY_WRITE_V1, state: "unsupported" },
      ],
      zones: [{ zone_id: "use1-az4", pool_ids: ["0"], available: true }],
    },
  })
  assert.equal(readOnly.readEnabled, true)
  assert.equal(readOnly.writeEnabled, false)
  assert.equal(readOnly.canCreateDirectoryBuckets, false)
  assert.equal(readOnly.zones.length, 1)

  const full = normalizeS3ExpressCapabilities(
    {
      capabilities: [CAP_S3_EXPRESS_DIRECTORY_READ_V1, CAP_S3_EXPRESS_DIRECTORY_WRITE_V1],
      s3_express: {
        zones: [{ zone_id: "use1-az4", pool_ids: ["0"], available: true, region: "us-east-1" }],
      },
    },
    {
      info: {
        pools: [
          { id: "1", zone_id: "use1-az4", status: "active" },
          { id: "2", zone_id: "use1-az6", status: "offline" },
        ],
      },
    },
  )
  assert.equal(full.readEnabled, true)
  assert.equal(full.writeEnabled, true)
  assert.equal(full.canCreateDirectoryBuckets, true)
  assert.deepEqual(full.zones, [
    { zoneId: "use1-az4", poolIds: ["0", "1"], available: true, region: "us-east-1", status: "active" },
    { zoneId: "use1-az6", poolIds: ["2"], available: false, status: "offline" },
  ])

  const rustfsSchema = normalizeS3ExpressCapabilities({
    s3_express: {
      directory_read_v1: true,
      directory_write_v1: false,
      status: "supported",
      zones: [{ zone_id: "use1-az4", pool_indices: [0, 1], pool_uuids: ["u0"] }],
      available_zones: ["use1-az4", "use1-az5"],
    },
  })
  assert.equal(rustfsSchema.readEnabled, true)
  assert.equal(rustfsSchema.writeEnabled, false)
  assert.equal(rustfsSchema.canCreateDirectoryBuckets, false)
  assert.deepEqual(rustfsSchema.zones, [
    { zoneId: "use1-az4", poolIds: ["0", "1", "u0"], available: true },
    { zoneId: "use1-az5", poolIds: [], available: true },
  ])
})

test("CreateBucket signs pure XML S3 Express Location and Directory Bucket configuration", async () => {
  const sent: Array<{ method: string; url: string; body: string; auth: string | null }> = []
  const transport = createS3ExpressCallerTransport({
    endpoint: "https://s3.example.test",
    region: "us-east-1",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "SECRETEXAMPLE",
    fetchImpl: async (input) => {
      const req = input as Request
      sent.push({
        method: req.method,
        url: req.url,
        body: await req.text(),
        auth: req.headers.get("authorization"),
      })
      return new Response(null, {
        status: 200,
        headers: {
          "x-amz-bucket-arn": buildDirectoryBucketArn("fast--use1-az4--x-s3"),
          location: "/fast--use1-az4--x-s3",
        },
      })
    },
  })

  const res = await createDirectoryBucket(transport, {
    bucket: "fast--use1-az4--x-s3",
    zoneId: "use1-az4",
  })
  assert.equal(DEFAULT_RUSTFS_ACCOUNT_ID, "123456789012")
  assert.equal(res.BucketArn, "arn:aws:s3express:us-east-1:123456789012:bucket/fast--use1-az4--x-s3")
  assert.deepEqual(parseS3ExpressArn("arn:aws:s3express:ap-southeast-1:987654321098:bucket/fast--apse1-az1--x-s3"), {
    region: "ap-southeast-1",
    accountId: "987654321098",
    resourceType: "bucket",
    resourceName: "fast--apse1-az1--x-s3",
  })
  assert.deepEqual(parseS3ExpressArn("arn:aws:s3express:*:*:accesspoint/ap--use1-az4--xa-s3"), {
    resourceType: "accesspoint",
    resourceName: "ap--use1-az4--xa-s3",
  })
  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.method, "PUT")
  assert.equal(sent[0]?.url, "https://s3.example.test/fast--use1-az4--x-s3")
  assert.match(sent[0]?.auth ?? "", /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\//)
  assert.match(sent[0]?.body ?? "", /<Location><Type>AvailabilityZone<\/Type><Name>use1-az4<\/Name><\/Location>/)
  assert.match(
    sent[0]?.body ?? "",
    /<Bucket><DataRedundancy>SingleAvailabilityZone<\/DataRedundancy><Type>Directory<\/Type><\/Bucket>/,
  )

  await assert.rejects(
    createDirectoryBucket(transport, { bucket: "fast--use1-az4--x-s3", zoneId: "usw2-az1" }),
    /match the selected Availability Zone/,
  )
  assert.equal(sent.length, 1)
})

test("ListDirectoryBuckets paginates cleanly over XML transport and merge preserves legacy --x-s3 general buckets", async () => {
  const urlsSeen: string[] = []
  const transport = createS3ExpressCallerTransport({
    endpoint: "https://s3.example.test",
    region: "us-east-1",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "SECRETEXAMPLE",
    fetchImpl: async (input) => {
      const req = input as Request
      urlsSeen.push(req.url)
      const url = new URL(req.url)
      if (!url.searchParams.get("continuation-token")) {
        return new Response(
          `<ListAllMyDirectoryBucketsResult><Buckets><Bucket><Name>dir-a--use1-az4--x-s3</Name></Bucket></Buckets><ContinuationToken>page-2</ContinuationToken></ListAllMyDirectoryBucketsResult>`,
          { status: 200 },
        )
      }
      return new Response(
        `<ListAllMyDirectoryBucketsResult><Buckets><Bucket><Name>dir-b--usw2-az1--x-s3</Name></Bucket></Buckets></ListAllMyDirectoryBucketsResult>`,
        { status: 200 },
      )
    },
  })

  const dirResult = await listAllDirectoryBuckets(transport)
  assert.equal(urlsSeen.length, 2)
  assert.match(urlsSeen[0] ?? "", /max-directory-buckets=1000&x-id=ListDirectoryBuckets$/)
  assert.match(urlsSeen[1] ?? "", /continuation-token=page-2/)
  assert.equal(dirResult.Buckets?.length, 2)

  await assert.rejects(
    listAllDirectoryBuckets(async () => ({ $metadata: {}, ContinuationToken: "loop-token" })),
    /repeated continuation token/,
  )

  const merged = mergeGeneralAndDirectoryBuckets(
    [{ Name: "ordinary" }, { Name: "legacy-gen--use1-az4--x-s3" }],
    dirResult.Buckets ?? [],
  )
  const byName = new Map(merged.map((b) => [b.Name, b]))
  assert.equal(byName.get("ordinary")?.bucketKind, "general")
  assert.equal(byName.get("legacy-gen--use1-az4--x-s3")?.bucketKind, "general")
  assert.equal(byName.get("legacy-gen--use1-az4--x-s3")?.legacyExpressSuffix, true)
  assert.equal(byName.get("dir-a--use1-az4--x-s3")?.bucketKind, "directory")
  assert.equal(byName.get("dir-a--use1-az4--x-s3")?.zoneId, "use1-az4")
  assert.match(byName.get("dir-a--use1-az4--x-s3")?.bucketArn ?? "", /^arn:aws:s3express:/)

  assert.equal(
    detectBucketKindFromHead({
      $metadata: {},
      BucketLocationType: "AvailabilityZone",
      BucketLocationName: "use1-az4",
      BucketArn: "arn:aws:s3express:us-east-1:000000000000:bucket/dir-a--use1-az4--x-s3",
    }).bucketKind,
    "directory",
  )
  assert.equal(detectBucketKindFromHead({ $metadata: {} }).bucketKind, "general")
})

test("CreateSession never leaks raw SecretAccessKey or SessionToken in summaries or JSON", async () => {
  const rawSecret = "SUPER_SECRET_ACCESS_KEY_999"
  const rawToken = "EXPOSED_RAW_S3EXPRESS_SESSION_TOKEN_XYZ"
  let modeHeader: string | null = null
  const transport = createS3ExpressCallerTransport({
    endpoint: "https://s3.example.test",
    region: "us-east-1",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "SECRETEXAMPLE",
    fetchImpl: async (input) => {
      const req = input as Request
      modeHeader = req.headers.get("x-amz-create-session-mode")
      const exp = new Date(Date.now() + 290_000).toISOString()
      return new Response(
        `<CreateSessionResult><Credentials><AccessKeyId>ASIA1234567890EXAMPLE</AccessKeyId><SecretAccessKey>${rawSecret}</SecretAccessKey><SessionToken>${rawToken}</SessionToken><Expiration>${exp}</Expiration></Credentials></CreateSessionResult>`,
        { status: 200, headers: { "x-amz-server-side-encryption": "AES256" } },
      )
    },
  })

  const inspected = await createExpressSession(transport, "dir-a--use1-az4--x-s3", "ReadOnly")
  const serialized = JSON.stringify(inspected)
  assert.equal(modeHeader, "ReadOnly")
  assert.equal(inspected.summary.mode, "ReadOnly")
  assert.equal(inspected.summary.accessKeyIdPrefix, "ASIA12...")
  assert.equal(serialized.includes(rawSecret), false)
  assert.equal(serialized.includes(rawToken), false)
  assert.equal(String(inspected.credentialsMeta), "[REDACTED_S3_EXPRESS_SESSION]")
})

test("createS3ExpressZonalSessionManager attaches x-amz-s3session-token, omits x-amz-security-token, and invalidates on ReadWrite <-> ReadOnly switches", async () => {
  let clockMs = Date.UTC(2027, 0, 2, 8, 0, 0)
  let mintedCount = 0
  const recorded: Array<{
    method: string
    url: string
    createSessionMode: string | null
    s3SessionToken: string | null
    securityToken: string | null
    authorization: string | null
    writeOffset: string | null
    renameSource: string | null
  }> = []

  const regionalTransport = createS3ExpressCallerTransport({
    endpoint: "https://s3.example.test",
    region: "us-east-1",
    accessKeyId: "ASIAPARENTCALLER",
    secretAccessKey: "PARENT_CALLER_SECRET",
    // Parent caller has an STS sessionToken (x-amz-security-token) that MUST NEVER leak onto zonal object calls!
    sessionToken: "PARENT_STS_SECURITY_TOKEN",
    fetchImpl: async (input) => {
      const req = input as Request
      recorded.push({
        method: req.method,
        url: req.url,
        createSessionMode: req.headers.get("x-amz-create-session-mode"),
        s3SessionToken: req.headers.get("x-amz-s3session-token"),
        securityToken: req.headers.get("x-amz-security-token"),
        authorization: req.headers.get("authorization"),
        writeOffset: req.headers.get("x-amz-write-offset-bytes"),
        renameSource: req.headers.get("x-amz-rename-source"),
      })

      const url = new URL(req.url)
      if (url.search === "?session") {
        mintedCount += 1
        const mode = req.headers.get("x-amz-create-session-mode") ?? "ReadWrite"
        const ak = `ASIA_${mode.toUpperCase()}_${mintedCount}`
        const tok = `ZONAL_${mode.toUpperCase()}_TOKEN_${mintedCount}`
        const exp = new Date(clockMs + 300_000).toISOString()
        return new Response(
          `<CreateSessionResult><Credentials><AccessKeyId>${ak}</AccessKeyId><SecretAccessKey>ZONAL_SECRET_${mintedCount}</SecretAccessKey><SessionToken>${tok}</SessionToken><Expiration>${exp}</Expiration></Credentials></CreateSessionResult>`,
          { status: 200 },
        )
      }

      if (req.method === "GET" && url.searchParams.get("list-type") === "2") {
        return new Response(
          `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>epoch-1/shard.bin</Key><Size>12</Size><LastModified>2027-01-02T08:00:00Z</LastModified><ETag>"e1"</ETag></Contents></ListBucketResult>`,
          { status: 200 },
        )
      }

      if (req.method === "HEAD") {
        return new Response(null, {
          status: 200,
          headers: { "content-length": "12", "content-type": "application/octet-stream", etag: '"e1"' },
        })
      }

      if (req.method === "GET") {
        return new Response("hello-express", {
          status: 200,
          headers: { "content-length": "13", "content-type": "text/plain" },
        })
      }

      return new Response(null, { status: 200, headers: { etag: '"e2"', "x-amz-object-size": "17" } })
    },
  })

  const manager = createS3ExpressZonalSessionManager({
    bucket: "train--use1-az4--x-s3",
    getRegionalTransport: async () => regionalTransport,
    now: () => clockMs,
  })

  // 1. Initial zonal operations mint ONE ReadWrite session and reuse it across zonal calls.
  const listed = await manager.listObjects({ prefix: "epoch-1/" })
  assert.equal(listed.Contents.length, 1)
  assert.equal(listed.Contents[0]?.Key, "epoch-1/shard.bin")

  await manager.headObject("epoch-1/shard.bin")
  const blobRes = await manager.getObjectBlob("epoch-1/shard.bin")
  assert.equal(await blobRes.blob.text(), "hello-express")
  await manager.createFolder("checkpoints")
  await manager.putObject({ key: "epoch-1/new.bin", body: "abc", checksumAlgorithm: "CRC32C" })
  await manager.appendObject({ key: "epoch-1/shard.bin", body: "more", writeOffsetBytes: 12 })
  await manager.renameObject({ sourceKey: "epoch-1/new.bin", targetKey: "epoch-1/final.bin", clientToken: "tok-1" })
  await manager.deleteObject("epoch-1/final.bin")
  await manager.deleteObjects(["epoch-1/a.bin", "epoch-1/b.bin"])

  assert.equal(mintedCount, 1, "expected all ReadWrite zonal calls to reuse the single active ReadWrite session")
  // First recorded request is CreateSession using parent caller credentials + x-amz-security-token
  const createRwReq = recorded[0]!
  assert.equal(createRwReq.createSessionMode, "ReadWrite")
  assert.equal(createRwReq.securityToken, "PARENT_STS_SECURITY_TOKEN")
  assert.equal(createRwReq.s3SessionToken, null)
  assert.match(createRwReq.authorization ?? "", /Credential=ASIAPARENTCALLER\//)

  // Every subsequent zonal object call (requests 1..10) MUST carry x-amz-s3session-token and OMIT x-amz-security-token!
  const rwZonalCalls = recorded.slice(1)
  assert.equal(rwZonalCalls.length, 10)
  for (const call of rwZonalCalls) {
    assert.equal(call.s3SessionToken, "ZONAL_READWRITE_TOKEN_1")
    assert.equal(call.securityToken, null, `zonal call ${call.method} ${call.url} must omit x-amz-security-token`)
    assert.match(call.authorization ?? "", /Credential=ASIA_READWRITE_1\//)
    assert.match(call.authorization ?? "", /SignedHeaders=[^,]*x-amz-s3session-token/)
  }

  // 2. Mode switch ReadWrite -> ReadOnly MUST immediately drop ReadWrite session and re-mint ReadOnly!
  const roSummary = await manager.inspectSession("ReadOnly")
  assert.equal(roSummary.mode, "ReadOnly")
  assert.equal(manager.getMode(), "ReadOnly")
  assert.equal(mintedCount, 2)

  await manager.listObjects()
  const roListCall = recorded.at(-1)!
  assert.equal(roListCall.s3SessionToken, "ZONAL_READONLY_TOKEN_2")
  assert.equal(roListCall.securityToken, null)
  assert.match(roListCall.authorization ?? "", /Credential=ASIA_READONLY_2\//)

  // 3. Mode switch ReadOnly -> ReadWrite MUST immediately drop ReadOnly session and re-mint ReadWrite!
  const rwSummary2 = await manager.inspectSession("ReadWrite")
  assert.equal(rwSummary2.mode, "ReadWrite")
  assert.equal(manager.getMode(), "ReadWrite")
  assert.equal(mintedCount, 3)

  await manager.headObject("epoch-1/shard.bin")
  const rwHeadCall = recorded.at(-1)!
  assert.equal(rwHeadCall.s3SessionToken, "ZONAL_READWRITE_TOKEN_3")
  assert.equal(rwHeadCall.securityToken, null)
  assert.match(rwHeadCall.authorization ?? "", /Credential=ASIA_READWRITE_3\//)

  // 4. Advancing clock into refresh skew window automatically re-mints before expiry.
  clockMs += 290_000 // 10s left (< 15s refreshSkewMs)
  await manager.headObject("epoch-1/shard.bin")
  assert.equal(mintedCount, 4)
  assert.equal(recorded.at(-1)?.s3SessionToken, "ZONAL_READWRITE_TOKEN_4")
  assert.equal(recorded.at(-1)?.securityToken, null)
})

test("RenameObject and Append Data sign pure HTTP headers, compute checksums, and validate bounds", async () => {
  const sent: Array<{ method: string; url: string; headers: Headers }> = []
  const transport = createS3ExpressCallerTransport({
    endpoint: "https://s3.example.test",
    region: "us-east-1",
    accessKeyId: "AKIAEXAMPLE",
    secretAccessKey: "SECRETEXAMPLE",
    fetchImpl: async (input) => {
      const req = input as Request
      sent.push({ method: req.method, url: req.url, headers: req.headers })
      return new Response(null, { status: 200, headers: { "x-amz-object-size": "15" } })
    },
  })

  assert.equal(encodeDirectoryRenameSource("logs/a b+c.txt"), "/logs/a%20b%2Bc.txt")
  assert.equal(encodeDirectoryRenameSource("/leading/a.txt"), "//leading/a.txt")
  assert.equal(isValidClientToken("tok-123_!~"), true)
  assert.equal(isValidClientToken("has space"), false)
  assert.equal(isValidClientToken("x".repeat(65)), false)

  for (const alg of ["CRC32C", "CRC32", "CRC64NVME", "SHA256", "SHA1"] as const) {
    const computed = computeExpressChecksumHeader(new TextEncoder().encode("rustfs"), alg)
    assert.equal(computed.headerName, `x-amz-checksum-${alg.toLowerCase()}`)
    assert.ok(computed.value.length > 0)
  }

  await renameDirectoryObject(transport, {
    bucket: "dir--use1-az4--x-s3",
    sourceKey: "logs/old.log",
    targetKey: "logs/new.log",
    ifNoneMatch: "*",
    clientToken: "idem-token-01",
  })

  assert.equal(sent.length, 1)
  assert.equal(sent[0]?.method, "PUT")
  assert.equal(
    sent[0]?.url,
    "https://dir--use1-az4--x-s3.s3express-use1-az4.us-east-1.s3.example.test/logs/new.log?renameObject",
  )
  assert.equal(sent[0]?.headers.get("x-amz-rename-source"), "/logs/old.log")
  assert.equal(sent[0]?.headers.get("if-none-match"), "*")
  assert.equal(sent[0]?.headers.get("x-amz-client-token"), "idem-token-01")

  await renameDirectoryObject(
    { ...transport, endpoint: "http://127.0.0.1:19000" },
    {
      bucket: "dir--use1-az4--x-s3",
      sourceKey: "logs/old.log",
      targetKey: "logs/new.log",
    },
  )
  assert.equal(
    sent.at(-1)?.url,
    "http://dir--use1-az4--x-s3.s3express-use1-az4.us-east-1.localhost:19000/logs/new.log?renameObject",
  )

  await renameDirectoryObject(
    { ...transport, endpoint: "http://10.20.30.40:9000" },
    {
      bucket: "dir--use1-az4--x-s3",
      sourceKey: "logs/old.log",
      targetKey: "logs/new.log",
    },
  )
  assert.equal(sent.at(-1)?.url, "http://10.20.30.40:9000/dir--use1-az4--x-s3/logs/new.log?renameObject")

  await assert.rejects(
    renameDirectoryObject(transport, {
      bucket: "dir--use1-az4--x-s3",
      sourceKey: "folder/",
      targetKey: "folder2",
    }),
    /ending with '\/'/,
  )
  await assert.rejects(
    renameDirectoryObject(transport, {
      bucket: "dir--use1-az4--x-s3",
      sourceKey: "a.txt",
      targetKey: "b.txt",
      clientToken: "bad token with space",
    }),
    /visible ASCII/,
  )

  const appendOut = await appendDirectoryObject(transport, {
    bucket: "dir--use1-az4--x-s3",
    key: "stream.log",
    body: "hello",
    writeOffsetBytes: 10,
  })
  assert.equal(appendOut.Size, 15)
  assert.equal(sent.at(-1)?.headers.get("x-amz-write-offset-bytes"), "10")

  await assert.rejects(
    appendDirectoryObject(transport, {
      bucket: "dir--use1-az4--x-s3",
      key: "stream.log",
      body: "hello",
      writeOffsetBytes: -1,
    }),
    /non-negative integer/,
  )

  const hugeBlob = { size: MAX_APPEND_CHUNK_BYTES + 1 } as Blob
  await assert.rejects(
    appendDirectoryObject(transport, {
      bucket: "dir--use1-az4--x-s3",
      key: "stream.log",
      body: hugeBlob,
      writeOffsetBytes: 0,
    }),
    /5 GiB/,
  )

  assert.equal(classifyExpressObjectError({ Code: "InvalidWriteOffset" }), "invalidWriteOffset")
  assert.equal(classifyExpressObjectError({ Code: "TooManyParts" }), "tooManyParts")
  assert.equal(classifyExpressObjectError({ $metadata: { httpStatusCode: 412 } }), "preconditionFailed")
  assert.equal(classifyExpressObjectError({ Code: "IdempotentParameterMismatch" }), "idempotentMismatch")
  assert.equal(classifyExpressObjectError({ $metadata: { httpStatusCode: 403 } }), "accessDenied")
  assert.equal(classifyExpressObjectError({ Code: "EncryptionTypeMismatch" }), "encryptionMismatch")
})

test("presigned URL expiration caps directory buckets at Express session lifetime and redacts tokens/signatures", () => {
  const now = Date.UTC(2026, 0, 1, 12, 0, 0)
  const dirCap = computeEffectivePresignMaxSeconds({
    isDirectoryBucket: true,
    sessionExpirationIso: new Date(now + 3600_000).toISOString(),
    nowMs: now,
  })
  assert.equal(dirCap.maxSeconds, DIRECTORY_SESSION_TTL_SECONDS)
  assert.equal(dirCap.cappedBySession, true)

  const shortParentCap = computeEffectivePresignMaxSeconds({
    isDirectoryBucket: true,
    sessionExpirationIso: new Date(now + 90_000).toISOString(),
    nowMs: now,
  })
  assert.equal(shortParentCap.maxSeconds, 90)

  const signedUrl =
    "https://bucket--use1-az4--x-s3.s3express-use1-az4.us-east-1.example.com/obj?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA%2F2026&X-Amz-S3session-Token=SECRET_TOK_123&X-Amz-Signature=deadbeef999"
  const redactedUrl = redactSensitiveUrl(signedUrl)
  assert.equal(redactedUrl.includes("SECRET_TOK_123"), false)
  assert.equal(redactedUrl.includes("deadbeef999"), false)
  assert.equal(redactedUrl.includes("REDACTED"), true)

  const redactedPayload = redactS3ExpressSecrets({
    SessionToken: "RAW_SESSION_TOKEN",
    SecretAccessKey: "RAW_SECRET_KEY",
    headers: { "x-amz-s3session-token": "HEADER_TOKEN", Authorization: "AWS4-HMAC-SHA256 sig" },
    nestedUrl: signedUrl,
  })
  const dumped = JSON.stringify(redactedPayload)
  assert.equal(dumped.includes("RAW_SESSION_TOKEN"), false)
  assert.equal(dumped.includes("RAW_SECRET_KEY"), false)
  assert.equal(dumped.includes("HEADER_TOKEN"), false)
  assert.equal(dumped.includes("deadbeef999"), false)

  const logRedacted = redactRequestOptionsForLog({
    headers: { "x-amz-s3session-token": "HDR_TOK" },
    url: signedUrl,
  })
  const logDumped = JSON.stringify(logRedacted)
  assert.equal(logDumped.includes("HDR_TOK"), false)
  assert.equal(logDumped.includes("deadbeef999"), false)

  const combinedLeak = `url=${signedUrl} xml=<Credentials><SessionToken>XML_SESS_SECRET</SessionToken><SecretAccessKey>XML_KEY_SECRET</SecretAccessKey></Credentials> SessionToken=KV_SESS_SECRET`
  const combinedRedacted = String(redactS3ExpressSecrets(combinedLeak))
  assert.equal(combinedRedacted.includes("SECRET_TOK_123"), false)
  assert.equal(combinedRedacted.includes("deadbeef999"), false)
  assert.equal(combinedRedacted.includes("XML_SESS_SECRET"), false)
  assert.equal(combinedRedacted.includes("XML_KEY_SECRET"), false)
  assert.equal(combinedRedacted.includes("KV_SESS_SECRET"), false)
  assert.match(combinedRedacted, /<SessionToken>\[REDACTED\]<\/SessionToken>/)
  assert.match(combinedRedacted, /<SecretAccessKey>\[REDACTED\]<\/SecretAccessKey>/)
})

test("sendS3ExpressRequest normalizes directory and access-point paths without premature CreateSession", async () => {
  assert.equal(normalizeS3ExpressPath("/mybucket--use1-az4--x-s3//"), "/mybucket--use1-az4--x-s3")
  assert.equal(
    normalizeS3ExpressPath("/mybucket--use1-az4--x-s3//dir/file.txt"),
    "/mybucket--use1-az4--x-s3/dir/file.txt",
  )
  assert.equal(
    normalizeS3ExpressPath("/mybucket--use1-az4--x-s3///leading.txt"),
    "/mybucket--use1-az4--x-s3//leading.txt",
  )
  assert.equal(normalizeS3ExpressPath("/ap--use1-az4--xa-s3//obj.bin"), "/ap--use1-az4--xa-s3/obj.bin")
  assert.equal(normalizeS3ExpressPath("/general-bucket//obj.txt"), "/general-bucket//obj.txt")

  const seen: Array<{
    method: string
    pathname: string
    renameSource: string | null
    auth: string | null
    contentSha256: string | null
  }> = []
  const transport = createS3ExpressCallerTransport({
    endpoint: "http://127.0.0.1:9000",
    region: "us-east-1",
    accessKeyId: "test",
    secretAccessKey: "test",
    fetchImpl: async (input) => {
      const req = input as Request
      seen.push({
        method: req.method,
        pathname: new URL(req.url).pathname,
        renameSource: req.headers.get("x-amz-rename-source"),
        auth: req.headers.get("authorization"),
        contentSha256: req.headers.get("x-amz-content-sha256"),
      })
      return new Response(null, { status: 200 })
    },
  })

  await createDirectoryBucket(transport, { bucket: "mybucket--use1-az4--x-s3", zoneId: "use1-az4" })
  await headDirectoryBucket(transport, "mybucket--use1-az4--x-s3")
  await sendS3ExpressRequest(transport, { method: "GET", path: "/mybucket--use1-az4--x-s3//dir/file.txt" })
  await renameDirectoryObject(transport, {
    bucket: "mybucket--use1-az4--x-s3",
    sourceKey: "logs/a.txt",
    targetKey: "logs/b.txt",
  })

  for (const item of seen) {
    assert.match(item.auth ?? "", /\/us-east-1\/s3express\/aws4_request,/)
    assert.match(item.contentSha256 ?? "", /^[0-9a-f]{64}$/)
  }
  assert.deepEqual(
    seen.map(({ method, pathname, renameSource }) => ({ method, pathname, renameSource })),
    [
      { method: "PUT", pathname: "/mybucket--use1-az4--x-s3", renameSource: null },
      { method: "HEAD", pathname: "/mybucket--use1-az4--x-s3", renameSource: null },
      { method: "GET", pathname: "/mybucket--use1-az4--x-s3/dir/file.txt", renameSource: null },
      { method: "PUT", pathname: "/logs/b.txt", renameSource: "/logs/a.txt" },
    ],
  )
})

test("bucket kind cache, UI guards, and directory bucket exclusions stay consistent", () => {
  clearBucketKindCache()
  primeBucketKindCache([
    {
      Name: "dir--use1-az4--x-s3",
      bucketKind: "directory",
      zoneId: "use1-az4",
      bucketArn: "arn:aws:s3express:us-east-1:123456789012:bucket/dir--use1-az4--x-s3",
    },
    {
      Name: "legacy--use1-az4--x-s3",
      bucketKind: "general",
    },
  ])
  assert.equal(getCachedBucketKind("dir--use1-az4--x-s3")?.bucketKind, "directory")
  assert.equal(getCachedBucketKind("legacy--use1-az4--x-s3")?.bucketKind, "general")
  clearBucketKindCache("dir--use1-az4--x-s3")
  assert.equal(getCachedBucketKind("dir--use1-az4--x-s3"), undefined)
  clearBucketKindCache()

  const useExpressSrc = fs.readFileSync("hooks/use-s3-express.ts", "utf8")
  assert.match(useExpressSrc, /bucketKind:\s*bucketName\s*\?\s*"unknown"\s*:\s*"general"/)
  assert.match(useExpressSrc, /bucketKindKnown:\s*currentInfo\.bucketKind\s*!==\s*"unknown"/)
  assert.match(useExpressSrc, /setLoading\(Boolean\(bucketName\)\)/)
  assert.match(useExpressSrc, /parseS3ExpressArn\(resolvedArn\)/)
  assert.match(useExpressSrc, /createS3ExpressZonalSessionManager\(/)

  const apTabSrc = fs.readFileSync("components/buckets/access-points-tab.tsx", "utf8")
  assert.match(apTabSrc, /code === "NoSuchAccessPointPolicy" \|\| code === "NoSuchConfiguration"/)
  assert.match(apTabSrc, /code !== "NoSuchAccessPointScope" && code !== "NoSuchConfiguration"/)

  const objectListSrc = fs.readFileSync("components/object/list.tsx", "utf8")
  assert.match(objectListSrc, /const canBulkDownload =\s*!isDirectoryBucket &&/)
  assert.match(objectListSrc, /if \(bucketKindUnknown\)/)

  const infoSrc = fs.readFileSync("components/buckets/info.tsx", "utf8")
  assert.match(infoSrc, /\{t\("KMS Key ID"\)\}/)
})

test("navigation, lifecycle display, and IAM policy templates support S3 Express semantics", () => {
  const dirNav = getBucketNavigationItems("dir--use1-az4--x-s3", () => true, { isDirectoryBucket: true })
  assert.deepEqual(
    dirNav.map((item) => item.route),
    ["/browser", "/buckets", "/lifecycle"],
  )

  const actions = getLifecycleActions({
    ID: "abort-mpu",
    Status: "Enabled",
    AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
  })
  assert.deepEqual(actions, [
    {
      type: "Abort Incomplete Multipart Upload",
      version: "Multipart Upload",
      days: 7,
    },
  ])

  assert.equal(S3_EXPRESS_POLICY_TEMPLATES.length, 3)
  assert.deepEqual(
    S3_EXPRESS_POLICY_TEMPLATES.map((t) => t.id),
    ["directory-readonly", "directory-readwrite", "directory-control-admin"],
  )
  assert.equal(
    S3_EXPRESS_POLICY_TEMPLATES[0].policy.Statement.some((s) => s.Action.includes("s3express:CreateSession")),
    true,
  )
})

test("all 16 i18n locales translate S3 Express UI keys with matching placeholders and RTL-safe identifiers", () => {
  const localeDir = path.resolve("i18n/locales")
  const localeFiles = fs
    .readdirSync(localeDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
  assert.equal(localeFiles.length, 16)

  const enUS = JSON.parse(fs.readFileSync(path.join(localeDir, "en-US.json"), "utf8")) as Record<string, string>
  const coreKeys = [
    "Append Data",
    "Immutable SSE-KMS Key Binding",
    "Session-Capped Presigned URL",
    "Directory Bucket Lifecycle Restrictions",
    "Directory Bucket (S3 Express One Zone)",
    "Daily",
    "Weekly",
    "KMS Key ID",
    "Target object key cannot be empty or end with '/'",
    "S3 Express One Zone is disabled or unavailable on this cluster",
    "S3 Express One Zone capabilities are unavailable on this server.",
    "S3 Express One Zone capabilities are not reported by this server.",
    "S3 Express One Zone write capability is disabled or cluster is in a mixed-version state.",
    "Directory bucket presigned URLs are capped by the S3 Express session lifetime (max {seconds}s).",
    "Object reached the maximum append part limit ({maxParts}). Copy the object to consolidate parts before appending more data.",
  ]

  for (const file of localeFiles) {
    const data = JSON.parse(fs.readFileSync(path.join(localeDir, file), "utf8")) as Record<string, string>
    for (const key of coreKeys) {
      assert.ok(data[key], `${file} missing key: ${key}`)
      if (file !== "en-US.json") {
        assert.notEqual(data[key], enUS[key], `${file} left key untranslated: ${key}`)
      }
    }
  }

  for (const file of [
    "app/(dashboard)/s3-express/page.tsx",
    "components/s3-express/zonal-objects-panel.tsx",
    "components/s3-express/bucket-settings-panels.tsx",
    "components/buckets/name-cell.tsx",
    "components/buckets/new-form.tsx",
    "components/buckets/access-points-tab.tsx",
    "components/s3-express/append-dialog.tsx",
  ]) {
    const src = fs.readFileSync(file, "utf8")
    assert.match(src, /<bdi dir="ltr">/, `${file} should isolate technical LTR identifiers for RTL locales`)
  }
})

test("normalizeS3ExpressCapabilities parses additive account_id and general bucket listing stays separated from ListDirectoryBuckets", () => {
  const caps = normalizeS3ExpressCapabilities({
    s3_express: {
      contract_version: 1,
      account_id: "987654321098",
      status: "supported",
      directory_read_v1: true,
      directory_write_v1: true,
      available_zones: ["use1-az1"],
      zones: [{ zone_id: "use1-az1", pool_indices: [0] }],
    },
  })
  assert.equal(caps.accountId, "987654321098")
  assert.equal(caps.supported, true)
  assert.equal(caps.canCreateDirectoryBuckets, true)

  const legacyCaps = normalizeS3ExpressCapabilities({
    s3_express: {
      contract_version: 1,
      status: "supported",
      directory_read_v1: true,
      directory_write_v1: true,
      available_zones: ["use1-az1"],
    },
  })
  assert.equal(legacyCaps.accountId, undefined)

  const useBucketPageSrc = fs.readFileSync("hooks/use-bucket-page.ts", "utf8")
  assert.doesNotMatch(
    useBucketPageSrc,
    /listAllDirectoryBuckets/,
    "General-purpose bucket listing must stay strictly separated from ListDirectoryBuckets",
  )
})
