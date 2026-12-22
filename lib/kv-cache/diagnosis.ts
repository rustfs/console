export const MAX_QUERY_KEYS = 4096
export const MAX_QUERY_BYTES = 1 << 20

export type DiagnosisResult = {
  keys: string[]
  hits: number
  present: boolean[]
  time: number
}

type ParsedKeys =
  | { keys: string[]; bytes: number }
  | { error: "invalidJson" | "empty" | "tooMany" | "tooLarge" | "invalidKey"; position?: number }

export function encodeQuery(keys: string[]) {
  return JSON.stringify({ keys })
}

const jsonStart = /^\s*[\[{]/

export function diagnosisText(keys: string[]) {
  const lines = keys.join("\n")
  // A line-based editor would change keys containing separators or interpret the first key as JSON.
  return jsonStart.test(lines) || keys.some((key) => /[\r\n]/.test(key) || key.includes("\0"))
    ? JSON.stringify(keys, null, 2)
    : lines
}

export function parseDiagnosis(text: string, requireJson = false): ParsedKeys {
  let keys: unknown[]
  if (requireJson || jsonStart.test(text)) {
    try {
      const input = JSON.parse(text)
      const list = Array.isArray(input) ? input : input?.keys
      if (!Array.isArray(list)) return { error: "invalidJson" }
      keys = list
    } catch {
      return { error: "invalidJson" }
    }
  } else {
    keys = text.split(/\r\n?|\n/, MAX_QUERY_KEYS + 2)
    if (keys.at(-1) === "") keys.pop()
  }

  if (!keys.length) return { error: "empty" }
  if (keys.length > MAX_QUERY_KEYS) return { error: "tooMany" }
  const valid: string[] = []
  for (const key of keys) {
    if (typeof key !== "string" || !key || /[\uD800-\uDFFF]/u.test(key))
      return { error: "invalidKey", position: valid.length + 1 }
    valid.push(key)
  }

  const bytes = new TextEncoder().encode(encodeQuery(valid)).byteLength
  if (bytes > MAX_QUERY_BYTES) return { error: "tooLarge" }
  return { keys: valid, bytes }
}

export function hitState(result: Pick<DiagnosisResult, "hits" | "present">, index: number) {
  if (index < result.hits) return "prefixHit"
  if (index === result.hits) return "firstMiss"
  return result.present[index] ? "laterHit" : "miss"
}

export function diagnosisReport(
  bucket: string,
  result: DiagnosisResult,
  readings: ReadonlyMap<string, { state: string; time: number }>,
) {
  const { keys, hits, present, time } = result
  return {
    bucket,
    queriedAt: new Date(time).toISOString(),
    keys,
    hits,
    present,
    totalPresent: present.filter(Boolean).length,
    firstMissPosition: hits < keys.length ? hits + 1 : null,
    checks: keys.flatMap((key, index) => {
      const reading = readings.get(key)
      if (!reading || reading.state === "reading" || reading.time < time) return []
      return [{ position: index + 1, status: reading.state, verifiedAt: new Date(reading.time).toISOString() }]
    }),
  }
}
