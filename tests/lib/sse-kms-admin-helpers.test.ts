import assert from "node:assert/strict"
import test from "node:test"
import {
  isValidKmsBundleName,
  buildKmsLocalRestoreDryRunRequest,
  kmsLocalRestorePermitted,
  kmsRestorePermitted,
  parseKmsObservedGeneration,
  parseKmsRestoreId,
} from "../../lib/sse/kms-backup"
import { dashboardActions } from "../../lib/console-permissions"
import { isReservedKmsTagKey, isValidKmsDescription, validateKmsTag } from "../../lib/sse/kms-metadata"

test("KMS bundle names follow the server's single-segment rule", () => {
  for (const valid of ["backup-1", "a.b_c-D", "A", "_x", "-x", "b".repeat(128)]) {
    assert.equal(isValidKmsBundleName(valid), true, valid)
  }
  for (const invalid of ["", ".hidden", "..", ".", "a/b", "a b", "b".repeat(129), "café"]) {
    assert.equal(isValidKmsBundleName(invalid), false, invalid)
  }
})

test("KMS observed generations preserve the complete uint64 range without rounding", () => {
  assert.deepEqual(parseKmsObservedGeneration(""), {})
  assert.deepEqual(parseKmsObservedGeneration("  "), {})
  assert.deepEqual(parseKmsObservedGeneration("0"), { generation: "0" })
  assert.deepEqual(parseKmsObservedGeneration(" 42 "), { generation: "42" })
  assert.deepEqual(parseKmsObservedGeneration("9007199254740991"), { generation: "9007199254740991" })
  assert.deepEqual(parseKmsObservedGeneration("00000000000000000042"), { generation: "42" })
  for (const generation of ["9007199254740992", "18446744073709551615"]) {
    assert.deepEqual(parseKmsObservedGeneration(generation), { generation })
  }
  for (const invalid of ["-1", "1.5", "abc", "1e3", "18446744073709551616", "000000000000000000042", "9".repeat(100)]) {
    assert.deepEqual(parseKmsObservedGeneration(invalid), { invalid: true }, invalid)
  }
})

test("KMS restore dry-run requests omit an untracked generation and preserve zero", () => {
  assert.deepEqual(buildKmsLocalRestoreDryRunRequest("backup-1"), { bundle: "backup-1" })
  assert.deepEqual(buildKmsLocalRestoreDryRunRequest("backup-1", "0"), {
    bundle: "backup-1",
    observed_generation: "0",
  })
})

test("KMS restore preflight permission requires every report section to be empty", () => {
  const report = {
    backup_id: "backup-1",
    target_deployment_identity: "deployment-a",
    blockers: [],
    conflicts: [],
    external_mismatches: [],
  }
  assert.equal(kmsLocalRestorePermitted(report), true)
  assert.equal(
    kmsLocalRestorePermitted({ ...report, blockers: [{ code: "deployment-mismatch", detail: "different" }] }),
    false,
  )
  assert.equal(
    kmsLocalRestorePermitted({
      ...report,
      conflicts: [{ key_id: "key-1", kind: "key-already-exists", detail: "exists" }],
    }),
    false,
  )
  assert.equal(
    kmsLocalRestorePermitted({
      ...report,
      external_mismatches: [{ dependency: "vault", expected: "a", observed: "b" }],
    }),
    false,
  )
})

test("KMS restore ID parser accepts bare UUIDv4, resource name, and operation name", () => {
  const id = "550e8400-e29b-41d4-a716-446655440000"
  assert.equal(parseKmsRestoreId(id), id)
  assert.equal(parseKmsRestoreId(`kmsRestores/${id}`), id)
  assert.equal(parseKmsRestoreId(`operations/create-kms-restore-${id}`), id)
  assert.equal(parseKmsRestoreId(`  operations/create-kms-restore-${id}  `), id)
  for (const invalid of [
    "",
    "not-a-uuid",
    "550E8400-E29B-41D4-A716-446655440000",
    "550e8400-e29b-11d4-a716-446655440000",
    `operations/other-${id}`,
  ]) {
    assert.equal(parseKmsRestoreId(invalid), null, invalid)
  }
})

test("KMS restore preflight permission requires valid:true and no issues", () => {
  assert.equal(
    kmsRestorePermitted({
      valid: true,
      upload: "uploads/kms-restore-550e8400-e29b-41d4-a716-446655440000",
      plan_id: "a".repeat(64),
      expire_time: "2099-01-01T00:00:00Z",
      backup_id: "backup-1",
      observed_generation: "42",
      conflict_policy: "RESTORE_INTO_EMPTY_TARGET",
      issues: [],
    }),
    true,
  )
  assert.equal(
    kmsRestorePermitted({
      valid: false,
      upload: "uploads/kms-restore-550e8400-e29b-41d4-a716-446655440000",
      issues: [{ field: "upload", reason: "KMS_RESTORE_NOT_READY" }],
    }),
    false,
  )
})

test("KMS tag validation mirrors the server's length, reserved-name, and control-character rules", () => {
  assert.equal(validateKmsTag("owner", "ops"), null)
  assert.equal(validateKmsTag("owner", ""), null)
  assert.equal(isReservedKmsTagKey("name"), true)
  assert.equal(isReservedKmsTagKey("Name"), false)
  assert.deepEqual(validateKmsTag("", "ops"), { field: "key", reason: "empty" })
  assert.deepEqual(validateKmsTag("name", "ops"), { field: "key", reason: "reserved" })
  assert.deepEqual(validateKmsTag("a\tb", "ops"), { field: "key", reason: "control" })
  assert.deepEqual(validateKmsTag("k".repeat(129), "ops"), { field: "key", reason: "too_long" })
  assert.deepEqual(validateKmsTag("owner", "a\nb"), { field: "value", reason: "control" })
  assert.deepEqual(validateKmsTag("owner", "v".repeat(257)), { field: "value", reason: "too_long" })
  assert.equal(validateKmsTag("k".repeat(128), "v".repeat(256)), null)
  assert.equal(validateKmsTag("界".repeat(42), "界".repeat(85)), null)
  assert.deepEqual(validateKmsTag("界".repeat(43), "ops"), { field: "key", reason: "too_long" })
  assert.deepEqual(validateKmsTag("owner", "界".repeat(86)), { field: "value", reason: "too_long" })
})

test("KMS descriptions are bounded by UTF-8 bytes", () => {
  assert.equal(isValidKmsDescription(""), true)
  assert.equal(isValidKmsDescription("界".repeat(2730)), true)
  assert.equal(isValidKmsDescription("界".repeat(2731)), false)
  assert.equal(isValidKmsDescription("a".repeat(8192)), true)
  assert.equal(isValidKmsDescription("a".repeat(8193)), false)
})

test("SSE dashboard entry includes backup and restore without granting per-key metadata actions", () => {
  const actions = dashboardActions("/sse") ?? []
  assert.ok(actions.includes("kms:Backup"))
  assert.ok(actions.includes("kms:Restore"))
  assert.equal(actions.includes("kms:UpdateKeyDescription"), false)
  assert.equal(actions.includes("kms:TagResource"), false)
  assert.equal(actions.includes("kms:UntagResource"), false)
})
