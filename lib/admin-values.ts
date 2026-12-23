import type { ListObjectEntriesResponse } from "./admin-v5-contract"
import { normalizeDateToIso } from "./safe-date"

type Section = ListObjectEntriesResponse["versioning"]

export function parseUint64(value: unknown, positive = false) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value)) throw new Error("Invalid uint64 value")
  const bytes = BigInt(value)
  if ((positive && bytes === 0n) || bytes > 0xffff_ffff_ffff_ffffn) throw new Error("Uint64 value out of range")
  return bytes
}

export function validEtag(value: unknown): value is string {
  return typeof value === "string" && /^"[^"]+"$/.test(value)
}

export function listingTimestamp(value?: string) {
  if (value === undefined) return ""
  const date = typeof value === "string" && normalizeDateToIso(value)
  if (!date) throw new Error("Invalid listing timestamp")
  return date
}

export function sectionState(section: Section) {
  if (
    !["AVAILABLE", "NOT_CONFIGURED", "PERMISSION_DENIED", "UNAVAILABLE", "UNSUPPORTED", "UNKNOWN"].includes(
      section?.state,
    ) ||
    (section.stale !== undefined && typeof section.stale !== "boolean")
  )
    throw new Error("Invalid listing section")
  listingTimestamp(section.sampleTime)
  return section.state
}

export function readTags(values?: Array<{ key: string; value: string }>) {
  const seen = new Set<string>()
  if (!Array.isArray(values)) throw new Error("Invalid tag set")
  return values.map((tag) => {
    if (typeof tag?.key !== "string" || !tag.key || typeof tag.value !== "string" || seen.has(tag.key))
      throw new Error("Invalid tag")
    seen.add(tag.key)
    return { Key: tag.key, Value: tag.value }
  })
}
