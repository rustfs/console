import assert from "node:assert/strict"
import { test } from "node:test"
import {
  bucketReplicationSnapshot,
  replicationAdminOrigin,
  replicationRepairPatch,
  replicationRuleInput,
  replicationTargetPage,
} from "../../lib/admin-replication"
import type { GetBucketReplicationResponse, ListReplicationTargetsResponse } from "../../lib/admin-v5-contract"

const bucket = "photos"
const etag = `"${"a".repeat(64)}"`
const arn = "arn:rustfs:replication::remote:archive"
const target: ListReplicationTargetsResponse["replicationTargets"][number] = {
  name: `buckets/${bucket}/replicationTargets/${arn}`,
  arn,
  source: { provider: "S3", endpoint: "https://archive.example", bucket: "archive" },
  state: "UNKNOWN",
  options: { replicationSync: true },
  etag,
}
const snapshot: GetBucketReplicationResponse = {
  name: `buckets/${bucket}/replication`,
  rules: { state: "AVAILABLE", etag, canEdit: false },
  ruleEntries: [
    {
      ruleId: "legacy",
      readOnly: true,
      targetArn: arn,
      rule: {
        id: "legacy",
        status: "Enabled",
        prefix: "logs/",
        destination: { bucket: "arn:aws:s3:::archive" },
      },
    },
  ],
  targets: { state: "AVAILABLE" },
  targetChoices: [],
  referencedTargets: [target],
  capabilities: { state: "PERMISSION_DENIED" },
  nextTargetPageToken: "page-two",
}

test("a legacy Role binding can resolve an authorized target outside the first page", () => {
  const read = bucketReplicationSnapshot(bucket, snapshot)
  assert.equal(read.rules[0]?.targetArn, arn)
  assert.equal(read.rules[0]?.Prefix, "logs/")
  assert.equal(read.targets[0]?.replicationSync, true)
  assert.equal(read.nextPageToken, "page-two")
  assert.equal(read.targets[0]?.adminEndpoint, undefined)
})

test("a target keeps its S3 identity and a separate verified management origin on every page", () => {
  const adminEndpoint = "https://admin.example:9443"
  const row = { ...target, referenceCount: 2, options: { replicationSync: true, adminEndpoint } }
  for (const read of [
    bucketReplicationSnapshot(bucket, { ...snapshot, referencedTargets: [row] }),
    replicationTargetPage(bucket, { replicationTargets: [row] }, "page-two"),
  ]) {
    assert.equal(read.targets[0]?.endpoint, target.source.endpoint)
    assert.equal(read.targets[0]?.adminEndpoint, adminEndpoint)
    assert.equal(read.targets[0]?.referenceCount, 2)
  }
  for (const invalid of ["", "https://user@admin.example", "https://admin.example/path", "file:///tmp"]) {
    const bad = { ...row, options: { ...row.options, adminEndpoint: invalid } }
    assert.throws(() => replicationTargetPage(bucket, { replicationTargets: [bad] }, "page-two"), /Invalid/)
  }
})

test("an optional repair address accepts only an HTTP or HTTPS origin", () => {
  assert.equal(replicationAdminOrigin(""), "")
  assert.equal(replicationAdminOrigin(" https://ADMIN.example:443/ "), "https://admin.example")
  assert.equal(replicationAdminOrigin("http://[::1]:9001"), "http://[::1]:9001")
  for (const invalid of [
    " ",
    "admin:9001",
    "https:host",
    "https://a@host",
    "http://host:0",
    "https://host/path",
    "https://host?",
    "https://host#",
    "https://host/../",
  ]) {
    assert.equal(replicationAdminOrigin(invalid), undefined)
  }
})

test("repair changes bind the target revision and never forward stored credentials", () => {
  const current = { arn, etag, adminEndpoint: "https://old.example" }
  const credentials = { accessKey: "new", secretKey: "replacement" }
  const next = "https://new.example"
  assert.deepEqual(replicationRepairPatch(current, current.adminEndpoint, credentials, false), {})
  assert.deepEqual(replicationRepairPatch(current, "", credentials, false), {
    targetEtag: etag,
    targetPatch: { options: { adminEndpoint: "" } },
  })
  assert.deepEqual(replicationRepairPatch(current, next, credentials, false), {
    targetEtag: etag,
    targetPatch: { options: { adminEndpoint: next }, credentials },
  })
  assert.throws(() => replicationRepairPatch({ arn }, next, credentials, false))
  assert.throws(() => replicationRepairPatch(current, next, { accessKey: "new", secretKey: "" }, false))
  assert.throws(() => replicationRepairPatch({ ...current, referenceCount: 2 }, next, credentials, false))
  assert.equal(
    replicationRepairPatch({ ...current, referenceCount: 2 }, next, credentials, true).confirmSharedChange,
    true,
  )
})

test("a repair-only update preserves absent and zero priorities", () => {
  for (const priority of [undefined, 0, 1]) {
    const rule = replicationRuleInput({ Status: "Enabled", Priority: priority })
    assert.equal(JSON.parse(JSON.stringify(rule)).priority, priority)
  }
})

test("denied target data is absent and a contradictory response fails closed", () => {
  const denied = {
    ...snapshot,
    targets: { state: "PERMISSION_DENIED" as const },
    targetChoices: undefined,
    referencedTargets: undefined,
    nextTargetPageToken: undefined,
  }
  assert.deepEqual(bucketReplicationSnapshot(bucket, denied).targets, [])
  assert.throws(() => bucketReplicationSnapshot(bucket, { ...denied, referencedTargets: [target] }), /Unexpected/)
})

test("a target continuation rejects a different bucket or a repeated cursor", () => {
  assert.throws(() => replicationTargetPage("replacement", { replicationTargets: [target] }, "page-two"), /Invalid/)
  assert.throws(
    () => replicationTargetPage(bucket, { replicationTargets: [target], nextPageToken: "page-two" }, "page-two"),
    /did not advance/,
  )
})
