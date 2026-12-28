// Normalize optional unreadable_key_ids from older or newer Admin API responses.
// Trims surrounding whitespace (so copied IDs match server logs), skips non-strings/blank entries, deduplicates in order.
export function normalizeUnreadableKeyIds(value?: readonly unknown[] | null): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== "string") continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return result
}
