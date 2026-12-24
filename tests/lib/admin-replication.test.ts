import assert from "node:assert/strict"
import { test } from "node:test"
import { bucketReplicationSnapshot, replicationTargetPage } from "../../lib/admin-replication"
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
