import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import {
  CreateBucketCommand,
  CreateSessionCommand,
  HeadBucketCommand,
  ListDirectoryBucketsCommand,
  PutObjectCommand,
  RenameObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3"
import {
  CAP_S3_EXPRESS_DIRECTORY_READ_V1,
  CAP_S3_EXPRESS_DIRECTORY_WRITE_V1,
  DEFAULT_RUSTFS_ACCOUNT_ID,
  DIRECTORY_SESSION_TTL_SECONDS,
  MAX_APPEND_CHUNK_BYTES,
  S3_EXPRESS_POLICY_TEMPLATES,
  addS3ExpressPathMiddleware,
  appendDirectoryObject,
  buildAccessPointAlias,
  buildDirectoryBucketArn,
  buildDirectoryBucketName,
  classifyExpressObjectError,
  clearBucketKindCache,
  computeEffectivePresignMaxSeconds,
  createDirectoryBucket,
  createExpressSession,
  detectBucketKindFromHead,
  encodeDirectoryRenameSource,
  getCachedBucketKind,
  getDirectoryBucketBaseNameError,
  getDirectoryBucketNameError,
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

  // Exact 63-char boundary valid; 64-char invalid
  const zone = "use1-az4"
  const suffixLen = `--${zone}--x-s3`.length // 16
  const exact63 = buildDirectoryBucketName("a".repeat(63 - suffixLen), zone)
  const tooLong64 = buildDirectoryBucketName("a".repeat(64 - suffixLen), zone)
  assert.equal(exact63.length, 63)
  assert.equal(isValidDirectoryBucketName(exact63), true)
  assert.equal(tooLong64.length, 64)
  assert.match(getDirectoryBucketNameError(tooLong64) ?? "", /3-63/)

  // Invalid characters, uppercase, dots, reserved prefixes, double hyphens in base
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
  // Older server without s3_express capabilities -> fail closed
  const legacy = normalizeS3ExpressCapabilities({ replication: { contract_version: 1 } }, {})
  assert.equal(legacy.readEnabled, false)
  assert.equal(legacy.writeEnabled, false)
  assert.equal(legacy.supported, false)
  assert.equal(legacy.canCreateDirectoryBuckets, false)
  assert.deepEqual(legacy.zones, [])

  // Mixed-version read-only cluster -> write disabled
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

  // Full capability + merged zones from /info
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

  // RustFS /rustfs/admin/v4/runtime/capabilities schema:
  // directory_read_v1 / directory_write_v1 must take precedence over status, and pool_indices/pool_uuids/available_zones are parsed.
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

test("CreateBucket sends native S3 Express Location and Directory Bucket configuration", async () => {
  const sent: unknown[] = []
  const mockClient = {
    send: async (cmd: unknown) => {
      sent.push(cmd)
      return { BucketArn: buildDirectoryBucketArn("fast--use1-az4--x-s3") }
    },
  } as unknown as S3Client

  const res = await createDirectoryBucket(mockClient, {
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
  assert.ok(sent[0] instanceof CreateBucketCommand)
  assert.deepEqual((sent[0] as CreateBucketCommand).input, {
    Bucket: "fast--use1-az4--x-s3",
    CreateBucketConfiguration: {
      Location: { Type: "AvailabilityZone", Name: "use1-az4" },
      Bucket: { DataRedundancy: "SingleAvailabilityZone", Type: "Directory" },
    },
  })

  // Mismatched AZ rejected before network call
  await assert.rejects(
    createDirectoryBucket(mockClient, { bucket: "fast--use1-az4--x-s3", zoneId: "usw2-az1" }),
    /match the selected Availability Zone/,
  )
})

test("ListDirectoryBuckets paginates cleanly and merge preserves legacy --x-s3 general buckets", async () => {
  const tokensSeen: Array<string | undefined> = []
  const dirResult = await listAllDirectoryBuckets(async (cmd) => {
    assert.ok(cmd instanceof ListDirectoryBucketsCommand)
    tokensSeen.push(cmd.input.ContinuationToken)
    if (!cmd.input.ContinuationToken) {
      return {
        $metadata: {},
        Buckets: [{ Name: "dir-a--use1-az4--x-s3" }],
        ContinuationToken: "page-2",
      }
    }
    return {
      $metadata: {},
      Buckets: [{ Name: "dir-b--usw2-az1--x-s3" }],
    }
  })

  assert.deepEqual(tokensSeen, [undefined, "page-2"])
  assert.equal(dirResult.Buckets?.length, 2)

  // Reject repeated continuation token
  await assert.rejects(
    listAllDirectoryBuckets(async () => ({ $metadata: {}, ContinuationToken: "loop-token" })),
    /repeated continuation token/,
  )

  // Merge preserves legacy --x-s3 general buckets as General Purpose!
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

  // HeadBucket detection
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
  const mockClient = {
    send: async (cmd: unknown) => {
      assert.ok(cmd instanceof CreateSessionCommand)
      assert.equal(cmd.input.SessionMode, "ReadOnly")
      return {
        $metadata: {},
        ServerSideEncryption: "AES256",
        Credentials: {
          AccessKeyId: "ASIA1234567890EXAMPLE",
          SecretAccessKey: rawSecret,
          SessionToken: rawToken,
          Expiration: new Date(Date.now() + 290_000),
        },
      }
    },
  } as unknown as S3Client

  const inspected = await createExpressSession(mockClient, "dir-a--use1-az4--x-s3", "ReadOnly")
  const serialized = JSON.stringify(inspected)
  assert.equal(inspected.summary.mode, "ReadOnly")
  assert.equal(inspected.summary.accessKeyIdPrefix, "ASIA12...")
  assert.equal(serialized.includes(rawSecret), false)
  assert.equal(serialized.includes(rawToken), false)
  assert.equal(String(inspected.credentialsMeta), "[REDACTED_S3_EXPRESS_SESSION]")
})

test("RenameObject sends native RenameObjectCommand and validates keys and ClientToken", async () => {
  const sent: unknown[] = []
  const mockClient = {
    send: async (cmd: unknown) => {
      sent.push(cmd)
      return { $metadata: {} }
    },
  } as unknown as S3Client

  assert.equal(encodeDirectoryRenameSource("logs/a b+c.txt"), "/logs/a%20b%2Bc.txt")
  assert.equal(encodeDirectoryRenameSource("/leading/a.txt"), "//leading/a.txt")
  assert.equal(isValidClientToken("tok-123_!~"), true)
  assert.equal(isValidClientToken("has space"), false)
  assert.equal(isValidClientToken("x".repeat(65)), false)

  await renameDirectoryObject(mockClient, {
    bucket: "dir--use1-az4--x-s3",
    sourceKey: "logs/old.log",
    targetKey: "logs/new.log",
    ifNoneMatch: "*",
    clientToken: "idem-token-01",
  })

  assert.equal(sent.length, 1)
  assert.ok(sent[0] instanceof RenameObjectCommand)
  assert.deepEqual((sent[0] as RenameObjectCommand).input, {
    Bucket: "dir--use1-az4--x-s3",
    Key: "logs/new.log",
    RenameSource: "/logs/old.log",
    DestinationIfNoneMatch: "*",
    ClientToken: "idem-token-01",
  })

  await assert.rejects(
    renameDirectoryObject(mockClient, {
      bucket: "dir--use1-az4--x-s3",
      sourceKey: "folder/",
      targetKey: "folder2",
    }),
    /ending with '\/'/,
  )
  await assert.rejects(
    renameDirectoryObject(mockClient, {
      bucket: "dir--use1-az4--x-s3",
      sourceKey: "a.txt",
      targetKey: "b.txt",
      clientToken: "bad token with space",
    }),
    /visible ASCII/,
  )
})

test("Append Data sends PutObjectCommand with WriteOffsetBytes and enforces bounds and error classification", async () => {
  const sent: unknown[] = []
  const mockClient = {
    send: async (cmd: unknown) => {
      sent.push(cmd)
      return { $metadata: {}, Size: 15 }
    },
  } as unknown as S3Client

  await appendDirectoryObject(mockClient, {
    bucket: "dir--use1-az4--x-s3",
    key: "stream.log",
    body: "hello",
    writeOffsetBytes: 10,
  })

  assert.equal(sent.length, 1)
  assert.ok(sent[0] instanceof PutObjectCommand)
  assert.equal((sent[0] as PutObjectCommand).input.WriteOffsetBytes, 10)

  await assert.rejects(
    appendDirectoryObject(mockClient, {
      bucket: "dir--use1-az4--x-s3",
      key: "stream.log",
      body: "hello",
      writeOffsetBytes: -1,
    }),
    /non-negative integer/,
  )

  const hugeBlob = { size: MAX_APPEND_CHUNK_BYTES + 1 } as Blob
  await assert.rejects(
    appendDirectoryObject(mockClient, {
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

  // Redaction of presigned URLs, Express session tokens, and secret keys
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

  // Combined string containing BOTH a presigned URL AND XML / key-value secrets must redact ALL of them (no early return)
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

test("S3Client with disableS3ExpressSessionAuth and path normalizer avoids premature CreateSession and double slashes", async () => {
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

  const seen: Array<{ method: string; path: string; renameSource?: string }> = []
  const client = new S3Client({
    endpoint: "http://127.0.0.1:9000",
    region: "us-east-1",
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    disableS3ExpressSessionAuth: true,
    credentials: { accessKeyId: "test", secretAccessKey: "test" },
    requestHandler: {
      async handle(request: { method: string; path: string; headers?: Record<string, string> }) {
        seen.push({
          method: request.method,
          path: request.path,
          renameSource: request.headers?.["x-amz-rename-source"],
        })
        return { response: { statusCode: 200, headers: {}, body: new Uint8Array() } }
      },
    },
  })
  addS3ExpressPathMiddleware(client)

  await createDirectoryBucket(client, { bucket: "mybucket--use1-az4--x-s3", zoneId: "use1-az4" })
  await client.send(new HeadBucketCommand({ Bucket: "mybucket--use1-az4--x-s3" }))
  await renameDirectoryObject(client, {
    bucket: "mybucket--use1-az4--x-s3",
    sourceKey: "logs/a.txt",
    targetKey: "logs/b.txt",
  })
  client.destroy()

  assert.deepEqual(seen, [
    { method: "PUT", path: "/mybucket--use1-az4--x-s3", renameSource: undefined },
    { method: "HEAD", path: "/mybucket--use1-az4--x-s3", renameSource: undefined },
    { method: "PUT", path: "/mybucket--use1-az4--x-s3/logs/b.txt", renameSource: "/logs/a.txt" },
  ])

  const s3ContextSrc = fs.readFileSync("contexts/s3-context.tsx", "utf8")
  assert.match(s3ContextSrc, /disableS3ExpressSessionAuth:\s*true/)
  assert.match(s3ContextSrc, /addS3ExpressPathMiddleware\(client\)/)
})

test("bucket kind cache, presign clamping, UI guards, and directory bucket exclusions stay consistent", () => {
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

  const useObjectSrc = fs.readFileSync("hooks/use-object.ts", "utf8")
  assert.match(useObjectSrc, /Math\.min\(expiresIn,\s*DIRECTORY_SESSION_TTL_SECONDS\)/)

  const useExpressSrc = fs.readFileSync("hooks/use-s3-express.ts", "utf8")
  assert.match(useExpressSrc, /bucketKind:\s*bucketName\s*\?\s*"unknown"\s*:\s*"general"/)
  assert.match(useExpressSrc, /bucketKindKnown:\s*currentInfo\.bucketKind\s*!==\s*"unknown"/)
  assert.match(useExpressSrc, /setLoading\(Boolean\(bucketName\)\)/)
  assert.match(useExpressSrc, /parseS3ExpressArn\(resolvedArn\)/)

  const apTabSrc = fs.readFileSync("components/buckets/access-points-tab.tsx", "utf8")
  assert.match(apTabSrc, /code === "NoSuchAccessPointPolicy" \|\| code === "NoSuchConfiguration"/)
  assert.match(apTabSrc, /code !== "NoSuchAccessPointScope" && code !== "NoSuchConfiguration"/)

  const objectListSrc = fs.readFileSync("components/object/list.tsx", "utf8")
  assert.match(objectListSrc, /const canBulkDownload =\s*!isDirectoryBucket &&/)

  const transferSrc = fs.readFileSync("components/object/transfer-dialog.tsx", "utf8")
  assert.match(transferSrc, /const \{ listBuckets \} = useBucket\(\)/)

  const infoSrc = fs.readFileSync("components/buckets/info.tsx", "utf8")
  assert.match(infoSrc, /isDirectoryBucket \? Promise\.resolve\(null\) : read\("s3:GetBucketQuota", getBucketQuota\)/)
  assert.match(infoSrc, /\{t\("KMS Key ID"\)\}/)

  const listSrc = fs.readFileSync("components/buckets/list.tsx", "utf8")
  assert.match(listSrc, /bucket\.bucketKind !== "directory"/)

  const browserPageSrc = fs.readFileSync("app/(dashboard)/browser/page.tsx", "utf8")
  assert.match(browserPageSrc, /bucket\.bucketKind !== "directory"/)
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

test("all 15 i18n locales translate S3 Express UI keys with matching placeholders and RTL-safe identifiers", () => {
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

  // Verify RTL-safe bdi direction isolation in key Express UI surfaces
  for (const file of [
    "app/(dashboard)/s3-express/page.tsx",
    "components/s3-express/zonal-objects-panel.tsx",
    "components/s3-express/bucket-settings-panels.tsx",
    "components/buckets/name-cell.tsx",
    "components/buckets/new-form.tsx",
    "components/buckets/access-points-tab.tsx",
    "components/object/append-dialog.tsx",
  ]) {
    const src = fs.readFileSync(file, "utf8")
    assert.match(src, /<bdi dir="ltr">/, `${file} should isolate technical LTR identifiers for RTL locales`)
  }
})

test("normalizeS3ExpressCapabilities parses additive account_id and AWS-separated useBucket avoids ListDirectoryBuckets", () => {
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

  const useBucketSrc = fs.readFileSync("hooks/use-bucket.ts", "utf8")
  assert.doesNotMatch(
    useBucketSrc,
    /listAllDirectoryBuckets/,
    "General-purpose useBucket().listBuckets must stay strictly separated from ListDirectoryBuckets",
  )
})
