// Normalize optional unreadable_key_ids from older or newer Admin API responses.
// Preserves exact key IDs (only skips non-strings and blank entries) and deduplicates in order.
export function normalizeUnreadableKeyIds(value?: readonly unknown[] | null): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== "string" || !item.trim() || seen.has(item)) continue
    seen.add(item)
    result.push(item)
  }
  return result
}
