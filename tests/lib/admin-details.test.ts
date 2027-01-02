import assert from "node:assert/strict"
import test from "node:test"
import { bucketSettings } from "../../lib/admin-bucket-settings"
import { inspection, objectRequestBody, versionPage } from "../../lib/admin-objects"
import type { GetBucketSettingsResponse, InspectObjectResponse } from "../../lib/admin-v5-contract"

const ready = { state: "AVAILABLE", etag: '"r7"' } as const
const denied = { state: "PERMISSION_DENIED" } as const
const settings: GetBucketSettingsResponse = {
  name: "buckets/photos/settings",
  sections: {
    policy: ready,
    encryption: ready,
    cors: ready,
    tags: ready,
    objectLock: ready,
    versioning: ready,
    quota: ready,
  },
  policy: { Version: "2012-10-17", Statement: [{ Action: "s3:GetObject", Effect: "Allow" }] },
  encryption: { rules: [{ sseAlgorithm: "aws:kms", kmsMasterKeyId: "key", bucketKeyEnabled: false }] },
  cors: { rules: [{ id: "cors", allowedOrigins: ["*"], allowedMethods: ["GET"], maxAgeSeconds: 0 }] },
  tags: [{ key: "team", value: "alpha" }],
  objectLock: { enabled: true, defaultRetention: { mode: "GOVERNANCE", days: 30 } },
  versioning: "ENABLED",
  quota: {
    name: "buckets/photos/quota",
    etag: ready.etag,
    mode: "HARD",
    usageState: "UNKNOWN",
    limitBytes: "9007199254740993",
  },
}

function value<T>(item: PromiseSettledResult<T>) {
  assert.equal(item.status, "fulfilled")
  return item.value
}

test("all seven bucket projections retain AWS field spelling, known absence, large quotas and zero", () => {
  const result = bucketSettings("photos", "all", settings)
  assert.equal(result.view, "all")
  assert.deepEqual(JSON.parse(value(result.policy)!.Policy), settings.policy)
  assert.equal(
    value(result.encryption)!.ServerSideEncryptionConfiguration.Rules[0].ApplyServerSideEncryptionByDefault
      ?.KMSMasterKeyID,
    "key",
  )
  assert.equal(value(result.cors)!.CORSRules[0].MaxAgeSeconds, 0)
  assert.deepEqual(value(result.tags)!.TagSet, [{ Key: "team", Value: "alpha" }])
  assert.equal(value(result.objectLock)!.ObjectLockConfiguration.Rule?.DefaultRetention.Days, 30)
  assert.equal(value(result.versioning)!.Status, "Enabled")
  assert.deepEqual(value(result.quota), { quota: 9007199254740993n, size: null, etag: ready.etag })
  const missing = bucketSettings("photos", "all", {
    ...settings,
    policy: undefined,
    sections: { ...settings.sections, policy: { ...ready, state: "NOT_CONFIGURED" } },
  })
  assert.equal(value(missing.policy), null)
})

test("denied, stale and malformed bucket sections fail locally without hiding readable siblings", () => {
  const result = bucketSettings("photos", "all", {
    ...settings,
    sections: {
      ...settings.sections,
      policy: denied,
      encryption: { state: "AVAILABLE" },
      versioning: { ...ready, stale: true },
      quota: { ...ready, etag: '"other"' },
    },
    objectLock: { enabled: true, defaultRetention: { mode: "COMPLIANCE", days: 1, years: 1 } },
  })
  assert.equal(result.view, "all")
  assert.deepEqual(result.policy, { status: "rejected", reason: { status: 403 } })
  for (const key of ["encryption", "versioning", "quota", "objectLock"] as const)
    assert.equal(result[key].status, "rejected")
  assert.equal(value(result.tags)!.TagSet[0].Key, "team")
  assert.throws(() => bucketSettings("other", "all", settings))
})

test("KV settings require a verified binding when any value is disclosed and never expose unrelated sections", () => {
  assert.throws(() => bucketSettings("photos", "kv", settings), /binding/)
  const kv = bucketSettings("photos", "kv", {
    ...settings,
    bindingEtag: '"kv"',
    sections: { policy: denied, tags: ready },
  })
  assert.equal(kv.view, "kv")
  assert.equal(kv.policy.status, "rejected")
  assert.equal(value(kv.tags)!.TagSet[0].Value, "alpha")
  assert.equal("quota" in kv, false)
})

const key = { object: "目录 +%/item" }
const details: InspectObjectResponse = {
  ...key,
  revision: "object-generation",
  versionId: "null",
  metadata: ready,
  tags: { state: "AVAILABLE", canEdit: false },
  info: { sizeBytes: "9007199254740993", contentEtag: '"content"', userMetadata: { Owner: "abc" } },
  tagSet: [{ key: "team", value: "alpha" }],
  legalHold: { state: "AVAILABLE" },
  legalHoldEnabled: false,
  retention: { state: "AVAILABLE" },
  retentionValue: { mode: "GOVERNANCE", retainUntilTime: "2040-01-01T00:00:00Z" },
}

test("inspection uses one exact generation and accepts read-only tags without inventing a revision", () => {
  const data = inspection({ ...key, versionId: "null" }, details)
  assert.equal(data.metadata.ContentLength, 9007199254740993n)
  assert.equal(data.metadata.Metadata?.Owner, "abc")
  assert.equal(data.legalHold.data, false)
  assert.equal(data.retention.data?.mode, "GOVERNANCE")
  assert.equal(data.tags.data?.etag, undefined)
  assert.equal(data.tags.data?.values[0].Value, "alpha")
  assert.equal(inspection(key, { ...details, tags: ready }).tags.data?.etag, ready.etag)
  assert.throws(() => inspection({ ...key, versionId: "wrong" }, details))
  assert.throws(() => inspection(key, { ...details, object: key.object + "-sibling" }))
  assert.throws(() => inspection(key, { ...details, metadata: denied }))
  assert.throws(() => inspection(key, { ...details, revision: "" }))
})

test("denied or unverified object sections never turn into absent tags, unlocked objects or editable defaults", () => {
  const data = inspection(key, { ...details, tags: denied, legalHold: denied, retention: { state: "UNAVAILABLE" } })
  assert.equal(data.tags.state, "PERMISSION_DENIED")
  assert.equal(data.legalHold.data, undefined)
  assert.equal(data.retention.data, undefined)
  assert.equal(data.tags.data, undefined)
  assert.equal(inspection(key, { ...details, tags: { state: "AVAILABLE" } }).tags.state, "UNAVAILABLE")
  assert.equal(inspection(key, { ...details, legalHoldEnabled: undefined }).legalHold.state, "UNAVAILABLE")
  assert.equal(inspection(key, { ...details, retentionValue: undefined }).retention.state, "UNAVAILABLE")
})

test("object request limits count UTF-8 bytes before transport and preserve literal keys and versions", () => {
  const input = { object: "🐋".repeat(256), versionId: "null" }
  assert.deepEqual(JSON.parse(objectRequestBody("photos", input)), input)
  assert.throws(() => objectRequestBody("photos", { ...input, object: input.object + "a" }))
  for (const bucket of ["..", "/", "%2F", "\\"]) assert.throws(() => objectRequestBody(bucket, key))
  assert.throws(() => objectRequestBody("photos", { ...key, versionId: "" }))
  assert.throws(() => objectRequestBody("photos", { ...key, pageToken: "🐋".repeat(4100) }))
  assert.throws(() => objectRequestBody("photos", { ...key, pageToken: "" }))
})

const version = {
  ...key,
  versionId: "v",
  deleteMarker: false,
  latest: true,
  lastModified: "2026-01-01T00:00:00Z",
  sizeBytes: "0",
}
const marker = { ...version, versionId: "deleted", latest: false, deleteMarker: true, sizeBytes: undefined }
test("version history retains storage order across timestamp ties and rejects cross-key, malformed and replayed pages", () => {
  const page = versionPage(key, {
    objectVersions: [version, marker, { ...version, latest: false, versionId: "null", sizeBytes: "9007199254740993" }],
  })
  assert.deepEqual(
    page.rows.map((row) => [row.VersionId, row.DeleteMarker, row.Size]),
    [
      ["v", false, 0n],
      ["deleted", true, undefined],
      ["null", false, 9007199254740993n],
    ],
  )
  for (const row of [
    { ...version, object: key.object + "-sibling" },
    { ...marker, sizeBytes: "0" },
    { ...version, versionId: "" },
    { ...version, lastModified: "invalid" },
  ])
    assert.throws(() => versionPage(key, { objectVersions: [row] }))
  assert.throws(() => versionPage(key, { objectVersions: [marker, marker] }))
  assert.throws(() =>
    versionPage({ ...key, pageToken: "expired" }, { objectVersions: [marker], nextPageToken: "expired" }),
  )
  assert.throws(() => versionPage({ ...key, pageToken: "next" }, { objectVersions: [version] }))
})
