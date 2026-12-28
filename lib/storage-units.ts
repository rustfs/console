export type StorageUnitSystem = "decimal" | "binary"

export const DEFAULT_STORAGE_UNIT_SYSTEM: StorageUnitSystem = "binary"

const units = {
  decimal: { base: 1000, labels: ["B", "KB", "MB", "GB", "TB", "PB", "EB"] },
  binary: { base: 1024, labels: ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"] },
} as const

export function createByteFormatter(system: StorageUnitSystem = DEFAULT_STORAGE_UNIT_SYSTEM, locale?: string) {
  const { base, labels } = units[system]
  const bytesFormat = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const scaledFormat = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })

  return (bytes?: number | bigint | null, fallback = "--", suffix = ""): string => {
    if ((typeof bytes !== "bigint" && (typeof bytes !== "number" || !Number.isFinite(bytes))) || bytes < 0)
      return fallback
    // Pick the unit from the raw value, not its rounded display value.
    let index = 0
    while (index < labels.length - 1 && bytes >= base ** (index + 1)) index++
    if (index === 0) return `${bytesFormat.format(bytes || 0)} ${labels[index]}${suffix}`
    const scale = base ** index
    // Round uint64 byte counts before converting the displayed tenths to a Number.
    const value = scaledFormat.format(
      typeof bytes === "bigint" ? Number((bytes * 10n + BigInt(scale / 2)) / BigInt(scale)) / 10 : bytes / scale,
    )
    return `${value} ${labels[index]}${suffix}`
  }
}
