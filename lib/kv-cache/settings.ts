import { isMissingBucketConfiguration } from "../bucket-configuration"
import { assertKvBinding } from "./workspace"
import type { KvClient } from "./client"

export type CacheTag = { Key: string; Value: string }

export function validTags(tags: CacheTag[]) {
  return (
    tags.length <= 50 &&
    new Set(tags.map((tag) => tag.Key)).size === tags.length &&
    tags.every((tag) => !!tag.Key.trim() && tag.Key.length <= 128 && tag.Value.length <= 256)
  )
}

export function validPolicy(text: string) {
  try {
    const value = JSON.parse(text)
    const statements = Array.isArray(value?.Statement) ? value.Statement : [value?.Statement]
    return (
      statements.length > 0 &&
      statements.every((s: unknown) => s !== null && typeof s === "object" && !Array.isArray(s))
    )
  } catch {
    return false
  }
}

export async function readSetting<T>(kind: "tagging" | "policy", load: () => Promise<T>, empty: T): Promise<T> {
  try {
    return await load()
  } catch (error) {
    if (isMissingBucketConfiguration(error, kind)) return empty
    throw error
  }
}

// The settings APIs replace the entire document. Recheck it before applying a draft.
export async function updateSetting<T>(
  client: Pick<KvClient, "placement">,
  bucket: string,
  allowed: () => Promise<boolean>,
  original: T,
  load: () => Promise<T>,
  save: () => Promise<unknown>,
  signal?: AbortSignal,
) {
  if (!(await allowed())) return "forbidden"
  signal?.throwIfAborted()
  await assertKvBinding(client, bucket, signal)
  signal?.throwIfAborted()
  const current = await load()
  signal?.throwIfAborted()
  if (JSON.stringify(current) !== JSON.stringify(original)) return "changed"
  await save()
  return "saved"
}
