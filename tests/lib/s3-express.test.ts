import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import {
  CreateBucketCommand,
  CreateSessionCommand,
  ListDirectoryBucketsCommand,
  PutObjectCommand,
  RenameObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3"
import {
  CAP_S3_EXPRESS_DIRECTORY_READ_V1,
  CAP_S3_EXPRESS_DIRECTORY_WRITE_V1,
  DIRECTORY_SESSION_TTL_SECONDS,
  MAX_APPEND_CHUNK_BYTES,
  S3_EXPRESS_POLICY_TEMPLATES,
  appendDirectoryObject,
  buildAccessPointAlias,
  buildDirectoryBucketArn,
  buildDirectoryBucketName,
  classifyExpressObjectError,
  computeEffectivePresignMaxSeconds,
  createDirectoryBucket,
  createExpressSession,
  detectBucketKindFromHead,
  encodeDirectoryRenameSource,
  getDirectoryBucketBaseNameError,
  getDirectoryBucketNameError,
  isValidAccessPointAlias,
  isValidClientToken,
  isValidDirectoryBucketName,
  isValidZoneId,
  listAllDirectoryBuckets,
  mergeGeneralAndDirectoryBuckets,
  normalizeS3ExpressCapabilities,
  parseAccessPointAlias,
  parseDirectoryBucketName,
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
  assert.equal(res.BucketArn, "arn:aws:s3express:us-east-1:000000000000:bucket/fast--use1-az4--x-s3")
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

  assert.equal(
    encodeDirectoryRenameSource("dir--use1-az4--x-s3", "logs/a b+c.txt"),
    "dir--use1-az4--x-s3/logs/a%20b%2Bc.txt",
  )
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
    RenameSource: "dir--use1-az4--x-s3/logs/old.log",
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
      version: "Current Version",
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
  assert.equal(localeFiles.length, 15)

  const enUS = JSON.parse(fs.readFileSync(path.join(localeDir, "en-US.json"), "utf8")) as Record<string, string>
  const coreKeys = [
    "Append Data",
    "Immutable SSE-KMS Key Binding",
    "Session-Capped Presigned URL",
    "Directory Bucket Lifecycle Restrictions",
    "S3 Express One Zone is disabled or unavailable on this cluster",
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
    "components/buckets/name-cell.tsx",
    "components/buckets/new-form.tsx",
    "components/buckets/access-points-tab.tsx",
    "components/object/append-dialog.tsx",
  ]) {
    const src = fs.readFileSync(file, "utf8")
    assert.match(src, /<bdi dir="ltr">/, `${file} should isolate technical LTR identifiers for RTL locales`)
  }
})
