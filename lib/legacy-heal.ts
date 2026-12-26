import type { ApiClient } from "./api-client"
import { isBucketNameValid } from "./bucket-name"

export type LegacyHealTarget = {
  clientToken: string
  bucket: string
  prefix: string
}

export function canQueryLegacyHeal({ clientToken, bucket, prefix }: LegacyHealTarget) {
  // The same v3 POST creates a new task if the token is missing.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(clientToken)) return false
  if (!bucket) return !prefix
  if (
    !isBucketNameValid(bucket) ||
    bucket.trim() !== bucket ||
    bucket.includes("..") ||
    !/^[a-z0-9].*[a-z0-9]$/.test(bucket)
  )
    return false
  // An entire dot segment would be collapsed by the browser before signing.
  return prefix !== "." && prefix !== ".." && !prefix.includes("\0") && new TextEncoder().encode(prefix).length <= 1024
}

const states = ["running", "stopped", "finished", "notFound"] as const

export async function queryLegacyHeal(
  api: ApiClient,
  target: LegacyHealTarget,
  signal: AbortSignal,
  sinceSeq?: number,
) {
  if (!canQueryLegacyHeal(target) || (sinceSeq !== undefined && (!Number.isSafeInteger(sinceSeq) || sinceSeq < 0)))
    throw new Error("Invalid heal query")
  signal.throwIfAborted()
  const { bucket, prefix, clientToken } = target
  const path = "/heal/" + bucket + (prefix ? "/" + encodeURIComponent(prefix) : "")
  // Never send a start body, even for the root target. Keep the original scope and cursor.
  const result = await api.post(path, undefined, {
    params: { clientToken, ...(sinceSeq === undefined ? {} : { sinceSeq: String(sinceSeq) }) },
    redirect: "error",
    suppress403Redirect: true,
    signal,
  })
  const state = states.find((name) => name === result?.summary)
  const next = result?.nextSeq
  if (
    !state ||
    (result.items !== undefined && !Array.isArray(result.items)) ||
    (result.truncated !== undefined && typeof result.truncated !== "boolean") ||
    (next !== undefined && (!Number.isSafeInteger(next) || next <= (sinceSeq ?? 0)))
  )
    throw new Error("Invalid heal status")
  return {
    state,
    count: Number(result.items?.length ?? 0),
    truncated: result.truncated === true,
    sinceSeq: next === undefined ? undefined : next - 1,
  }
}

export type LegacyHealStatus = Awaited<ReturnType<typeof queryLegacyHeal>>
