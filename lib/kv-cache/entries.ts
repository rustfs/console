// One invalid object or prefix rejects the entire permissions batch. Engine
// prefix-query accepts a JSON key list and does not use these S3 path rules.
const encoder = new TextEncoder()

export function validEntryPrefix(value: string) {
  return (
    value.length <= 1024 &&
    !value.includes("\0") &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    encoder.encode(value).byteLength <= 1024 &&
    !value.split("/").some((segment) => segment === "." || segment === "..")
  )
}

export function validEntryKey(key: string) {
  return key.length > 0 && validEntryPrefix(key)
}

export function entryActionChecks(bucket: string, keys: string[]) {
  return keys.filter(validEntryKey).flatMap((objectKey) => [
    { action: "s3:GetObject", context: { bucket, objectKey } },
    { action: "s3:DeleteObject", context: { bucket, objectKey } },
  ])
}

export function selectEntryKeys(previous: string[], keys: string[], checked: boolean) {
  const next = new Set(previous)
  for (const key of keys) {
    if (checked) next.add(key)
    else next.delete(key)
  }
  return [...next]
}

type DeleteActions = {
  confirmBinding: () => Promise<unknown>
  canDelete: (key: string) => Promise<boolean>
  remove: (key: string) => Promise<unknown>
}

export type DeleteFailure = "permission" | "request"

export async function removeEntries(keys: string[], actions: DeleteActions, signal: AbortSignal) {
  const targets = [...new Set(keys)]
  const failures = new Map<string, DeleteFailure>()
  signal.throwIfAborted()
  if (!targets.every(validEntryKey)) throw new Error("Invalid cache key path")
  await actions.confirmBinding()

  // Use individual DeleteObject requests. The KV engine does not support DeleteObjects.
  const pending = targets.values()
  async function worker() {
    for (const key of pending) {
      signal.throwIfAborted()
      try {
        if (!(await actions.canDelete(key))) {
          failures.set(key, "permission")
          continue
        }
        signal.throwIfAborted()
        await actions.remove(key)
      } catch {
        signal.throwIfAborted()
        failures.set(key, "request")
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(targets.length, 4) }, worker))
  signal.throwIfAborted()
  return {
    deleted: targets.filter((key) => !failures.has(key)),
    retry: targets.filter((key) => failures.has(key)),
    failures,
  }
}
