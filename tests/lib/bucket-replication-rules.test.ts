import test from "node:test"
import assert from "node:assert/strict"
import {
  replicationDiscoveryDenied,
  isSiteReplicationRule,
  replicationTargetChoices,
  replicationFilter,
  unchangedRuleIndex,
} from "../../lib/bucket-replication-rules"

const arn = "arn:rustfs:replication::peer:archive"
const rule = { ID: "invoices", Destination: { Bucket: arn }, Priority: 2 }

test("site-managed rules require a matching deployment ARN and ID, not a user-chosen prefix", () => {
  assert.equal(isSiteReplicationRule({ ...rule, ID: "site-repl-peer" }), true)
  assert.equal(isSiteReplicationRule({ ...rule, ID: "site-repl-user" }), false)
  assert.equal(isSiteReplicationRule({ ID: "site-repl-peer", Destination: { Bucket: "arn:aws:s3:::archive" } }), false)
})

test("a rule-only operator can reuse the existing destination without listing targets", () => {
  assert.deepEqual(replicationTargetChoices([rule], []), [{ arn, ruleId: "invoices" }])
})

test("target options do not include managed, duplicate, or secret-bearing entries", () => {
  const target = { arn, endpoint: "secondary", targetbucket: "archive", credentials: { accessKey: "unused" } }
  const managed = { ID: "site-repl-peer", Destination: { Bucket: "arn:minio:replication:us-east-1:peer:remote" } }
  assert.deepEqual(replicationTargetChoices([rule, managed], [target, { arn: managed.Destination.Bucket }]), [
    { arn, endpoint: "secondary", targetbucket: "archive" },
  ])
})

test("a prefix and a tag use one AND filter, retaining an empty tag value", () => {
  assert.deepEqual(replicationFilter("images/", [{ key: "label", value: "" }]), {
    And: { Prefix: "images/", Tags: [{ Key: "label", Value: "" }] },
  })
  assert.deepEqual(replicationFilter("", [{ key: "x", value: "y" }]), { Tag: { Key: "x", Value: "y" } })
  assert.equal(replicationFilter("", []), undefined)
})

test("a concurrent change or duplicated rule ID requires a reload instead of a destructive update", () => {
  assert.equal(unchangedRuleIndex([rule], rule), 0)
  assert.equal(unchangedRuleIndex([{ ...rule, Priority: 1 }], rule), -1)
  assert.equal(unchangedRuleIndex([rule, rule], rule), -1)
  assert.equal(unchangedRuleIndex([], rule), -1)
})

test("only an explicit discovery denial defers the decision to the scoped resource operations", () => {
  assert.equal(replicationDiscoveryDenied({ status: 403, code: "AccessDenied" }), true)
  for (const error of [
    null,
    new Error("offline"),
    { status: 403 },
    { status: 403, code: "SignatureDoesNotMatch" },
    { status: 500, code: "AccessDenied" },
  ]) {
    assert.equal(replicationDiscoveryDenied(error), false)
  }
})
