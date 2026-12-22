export function formatQuotaUsageDisplay(
  size: number | null | undefined,
  quota: number | null | undefined,
  formatBytes: (bytes?: number | null) => string,
): string {
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
    return formatBytes(null)
  }
  if (typeof quota !== "number" || !Number.isFinite(quota) || quota <= 0) {
    return formatBytes(size)
  }
  return `${formatBytes(size)} (${((size / quota) * 100).toFixed(1)}%)`
}
