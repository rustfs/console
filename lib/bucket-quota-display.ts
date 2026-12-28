import { parseUint64 } from "./admin-values"

const quotaUnitBytes = {
  B: 1n,
  MiB: 1024n ** 2n,
  GiB: 1024n ** 3n,
  TiB: 1024n ** 4n,
  PiB: 1024n ** 5n,
}
export type QuotaUnit = keyof typeof quotaUnitBytes
export const quotaUnits = Object.keys(quotaUnitBytes) as QuotaUnit[]

export function quotaFormValue(value: number | bigint | null | undefined): { size: string; unit: QuotaUnit } {
  if (value == null || value <= 0 || (typeof value === "number" && !Number.isSafeInteger(value)))
    return { size: "1", unit: "GiB" }
  const bytes = BigInt(value)
  const unit = quotaUnits.findLast((candidate) => bytes % quotaUnitBytes[candidate] === 0n) ?? "B"
  return { size: String(bytes / quotaUnitBytes[unit]), unit }
}

export function parseQuotaForm(size: string, unit: QuotaUnit): bigint {
  return parseUint64(String(parseUint64(size, true) * quotaUnitBytes[unit]), true)
}

export function formatQuotaUsageDisplay<T extends number | bigint>(
  size: T | null | undefined,
  quota: T | null | undefined,
  formatBytes: (bytes?: T | null) => string,
): string {
  if (typeof size === "bigint" && size >= 0n) {
    if (typeof quota !== "bigint" || quota <= 0n) return formatBytes(size)
    const tenths = (size * 1000n + quota / 2n) / quota
    return `${formatBytes(size)} (${tenths / 10n}.${tenths % 10n}%)`
  }
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
    return formatBytes(null)
  }
  if (typeof quota !== "number" || !Number.isFinite(quota) || quota <= 0) {
    return formatBytes(size)
  }
  return `${formatBytes(size)} (${((size / quota) * 100).toFixed(1)}%)`
}
