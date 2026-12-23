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
