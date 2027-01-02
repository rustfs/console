import type { KmsRestoreValidationResult, KmsLocalRestoreDryRunRequest, KmsLocalRestoreDryRunReport } from "@/types/kms"

// The backup bundle name becomes a directory under the backup root, so it
// follows the server's single-segment rule exactly.
const BUNDLE_NAME_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const MAX_UINT64 = 0xffff_ffff_ffff_ffffn

export const KMS_BACKUP_ARCHIVE_MAX_BYTES = 64 * 1024 * 1024

export function isValidKmsBundleName(value: string): boolean {
  return typeof value === "string" && BUNDLE_NAME_PATTERN.test(value)
}

export function parseKmsObservedGeneration(value: string): { generation?: string; invalid?: boolean } {
  const trimmed = value.trim()
  if (!trimmed) return {}
  if (!/^\d+$/.test(trimmed) || trimmed.length > 20) return { invalid: true }
  const parsed = BigInt(trimmed)
  if (parsed > MAX_UINT64) return { invalid: true }
  return { generation: parsed.toString() }
}

export function parseKmsRestoreId(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  let raw = trimmed
  if (raw.startsWith("operations/create-kms-restore-")) {
    raw = raw.slice("operations/create-kms-restore-".length)
  } else if (raw.startsWith("kmsRestores/")) {
    raw = raw.slice("kmsRestores/".length)
  }
  return UUID_V4_PATTERN.test(raw) ? raw : null
}

export function kmsRestorePermitted(
  validation: KmsRestoreValidationResult,
): validation is Extract<KmsRestoreValidationResult, { valid: true }> {
  return validation.valid && validation.issues.length === 0
}

export function buildKmsLocalRestoreDryRunRequest(bundle: string, generation?: string): KmsLocalRestoreDryRunRequest {
  return generation === undefined ? { bundle } : { bundle, observed_generation: generation }
}

export function kmsLocalRestorePermitted(report: KmsLocalRestoreDryRunReport): boolean {
  return report.blockers.length === 0 && report.conflicts.length === 0 && report.external_mismatches.length === 0
}
