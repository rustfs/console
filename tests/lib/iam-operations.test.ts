import test from "node:test"
import assert from "node:assert/strict"
import { readImportReport } from "../../lib/iam-import"
import { assignUserAccess } from "../../lib/user-assignments"
import { isBuiltInPolicy, countPolicyStatements } from "../../lib/user-policy"
import { buildCreateUserServiceAccountRequest, userKeyCreationCapability } from "../../lib/user-service-account-api"
import { capabilityCheckGroups, capabilityDecision } from "../../lib/permission-capabilities"

test("an HTTP-success IAM import can include failures and skips without leaking server errors", () => {
  const report = readImportReport({
    added: { users: ["new-user"], userPolicies: [{ "new-user": ["readonly"] }], serviceAccounts: ["new-key"] },
    skipped: { groups: ["existing"] },
    removed: { policies: ["retired"] },
    failed: {
      groups: [{ name: "ops", error: "sensitive content" }],
      groupPolicies: [{ name: "ops", policies: ["readonly"], error: "sensitive content" }],
    },
  })
  assert.deepEqual(report?.failed, [
    { kind: "User Groups", names: ["ops"] },
    { kind: "Group policies", names: ["ops"] },
  ])
  assert.deepEqual(report?.skipped, [{ kind: "User Groups", names: ["existing"] }])
  assert.deepEqual(report?.added[1], { kind: "User policies", names: ["new-user"] })
  assert.deepEqual(report?.added[2], { kind: "Access Keys", names: ["new-key"] })
  assert.deepEqual(report?.removed, [{ kind: "IAM Policies", names: ["retired"] }])
  assert.doesNotMatch(JSON.stringify(report), /sensitive content/)
})

test("missing, partial and malformed IAM reports never imply a successful import", () => {
  const empty = { failed: {}, added: {}, skipped: {}, removed: {} }
  assert.deepEqual(readImportReport(empty), { failed: [], added: [], skipped: [], removed: [] })
  for (const value of [
    null,
    undefined,
    {},
    { added: {} },
    { ...empty, failed: { groups: ["bad"] } },
    { ...empty, failed: { newKind: [{ name: "x" }] } },
    { ...empty, skipped: { users: null } },
  ]) {
    assert.equal(readImportReport(value), null)
  }
})

test("retry after creating a user only replays unsuccessful assignments", async () => {
  const calls: string[] = []
  const pending = await assignUserAccess(
    { groups: ["ops", "sales"], policies: ["readonly"] },
    async () => {
      throw new Error("Policy failed")
    },
    async (group) => {
      calls.push(group)
      if (group === "sales") throw new Error("Group failed")
    },
  )
  assert.deepEqual(pending, { groups: ["sales"], policies: ["readonly"] })
  const remaining = await assignUserAccess(
    pending,
    async (policies) => calls.push(...policies),
    async (group) => calls.push(group),
  )
  assert.deepEqual(remaining, { groups: [], policies: [] })
  assert.deepEqual(calls, ["ops", "sales", "readonly", "sales"])
})

test("built-in policy protection matches the eight case-sensitive names in RustFS", () => {
  for (const name of [
    "consoleAdmin",
    "diagnostics",
    "readwrite",
    "readonly",
    "writeonly",
    "KMSKeyAdministrator",
    "KMSKeyUser",
    "KMSAuditor",
  ]) {
    assert.equal(isBuiltInPolicy(name), true)
  }
  assert.equal(isBuiltInPolicy("ReadOnly"), false)
  assert.equal(isBuiltInPolicy("custom"), false)
  assert.equal(countPolicyStatements({ Statement: [{ Action: "s3:GetObject" }] }), 1)
  assert.equal(countPolicyStatements({ Statement: [] }), 0)
  assert.equal(countPolicyStatements({}), null)
})

test("own and delegated keys use independent checks and cannot change owners in the payload", () => {
  assert.equal(userKeyCreationCapability("bob", "bob"), "accessKeys.create")
  for (const self of ["alice", null, undefined]) {
    const capability = userKeyCreationCapability("bob", self)
    assert.equal(capability, "accessKeys.delegate")
    const groups = capabilityCheckGroups(capability)
    assert.deepEqual(
      groups[0].checks.map((check) => check.action),
      ["admin:CreateServiceAccount", "admin:CreateServiceAccountForUser"],
    )
    assert.equal(groups[0].mode, "all")
    for (const check of groups[0].checks) {
      assert.equal(
        capabilityDecision(groups, (item) => (item === check ? { decision: "denied" } : { decision: "allowed" })),
        "denied",
      )
      assert.equal(
        capabilityDecision(groups, (item) =>
          item === check ? { decision: "unknown", potential: true } : { decision: "allowed" },
        ),
        "unknown",
      )
    }
  }
  const request = buildCreateUserServiceAccountRequest("bob", { targetUser: "alice", expiration: "2030-01-01" })
  assert.deepEqual(request.body, { targetUser: "bob", expiration: "2030-01-01" })
})

test("KMS lookup always forwards the concrete key ID", () => {
  assert.deepEqual(capabilityCheckGroups("kms.describe", { keyId: "archive-key" })[0].checks, [
    { action: "kms:DescribeKey", context: { keyId: "archive-key" } },
  ])
})
