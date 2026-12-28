import type { KmsRestoreDryRunRequest, KmsRestoreDryRunReport } from "@/types/kms"

// The backup bundle name becomes a directory under the backup root, so it
// follows the server's single-segment rule exactly.
const BUNDLE_NAME_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/
const MAX_SAFE_GENERATION = BigInt(Number.MAX_SAFE_INTEGER)

export function isValidKmsBundleName(value: string): boolean {
  return BUNDLE_NAME_PATTERN.test(value)
}

export function parseKmsObservedGeneration(value: string): { generation?: number; invalid?: boolean } {
  const trimmed = value.trim()
  if (!trimmed) return {}
  if (!/^\d+$/.test(trimmed) || trimmed.length > 20) return { invalid: true }
  const parsed = BigInt(trimmed)
  if (parsed > MAX_SAFE_GENERATION) return { invalid: true }
  return { generation: Number(parsed) }
}

export function buildKmsRestoreDryRunRequest(bundle: string, generation?: number): KmsRestoreDryRunRequest {
  return generation === undefined ? { bundle } : { bundle, observed_generation: generation }
}

export function kmsRestorePermitted(report: KmsRestoreDryRunReport): boolean {
  return report.blockers.length === 0 && report.conflicts.length === 0 && report.external_mismatches.length === 0
}
