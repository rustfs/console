export function parseUint64(value: unknown, positive = false) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value)) throw new Error("Invalid uint64 value")
  const bytes = BigInt(value)
  if ((positive && bytes === 0n) || bytes > 0xffff_ffff_ffff_ffffn) throw new Error("Uint64 value out of range")
  return bytes
}

export function validEtag(value: unknown): value is string {
  return typeof value === "string" && /^"[^"]+"$/.test(value)
}
