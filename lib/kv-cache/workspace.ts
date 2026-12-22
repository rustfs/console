import type { KvClient } from "./client"
import { getBucketNameError } from "../bucket-name"
import { BUCKET_WORKSPACE_ROUTES } from "../bucket-navigation"

export const kvTabs = ["overview", "diagnosis", "entries", "nodes", "connect", "settings"] as const
export type KvTab = (typeof kvTabs)[number]

export function kvHref(bucket: string, tab: KvTab = "overview") {
  const params = new URLSearchParams()
  if (bucket) params.set("bucket", bucket)
  if (tab !== "overview") params.set("tab", tab)
  return "/kv-cache" + (params.size ? "?" + params : "")
}

export function kvRouteForKnownBucket(pathname: string, bucket: string, known: ReadonlySet<string>) {
  const route = pathname.replace(/\/$/, "")
  if (!BUCKET_WORKSPACE_ROUTES.includes(route) || !known.has(bucket)) return null
  return kvHref(bucket, route === "/buckets" ? "settings" : "overview")
}

export function validCacheBucket(name: string) {
  return (
    !getBucketNameError(name) &&
    /^[a-z0-9][a-z0-9.-]*[a-z0-9]$/.test(name) &&
    !name.includes("..") &&
    !/^\d+\.\d+\.\d+\.\d+$/.test(name)
  )
}

// A successful CreateBucket may refer to an existing bucket using another engine.
// Never infer a binding from its name or from a previous console visit.
export async function assertKvBinding(client: Pick<KvClient, "placement">, bucket: string, signal?: AbortSignal) {
  if (!validCacheBucket(bucket)) throw new Error("Invalid bucket name")
  return client.placement(bucket, signal)
}

export async function removeCacheBucket(
  client: Pick<KvClient, "placement" | "remove">,
  bucket: string,
  force: boolean,
  confirmation: string,
  allowed: (action: string) => Promise<boolean>,
  signal?: AbortSignal,
) {
  if (
    confirmation !== bucket ||
    !(await allowed("s3:DeleteBucket")) ||
    (force && !(await allowed("s3:ForceDeleteBucket")))
  )
    return false
  signal?.throwIfAborted()
  await assertKvBinding(client, bucket, signal)
  signal?.throwIfAborted()
  await client.remove(bucket, force)
  return true
}

export function kvErrorCode(error: unknown) {
  if (!error || typeof error !== "object") return ""
  const { name, code, Code, status, $metadata } = error as {
    name?: string
    code?: string
    Code?: string
    status?: number
    $metadata?: { httpStatusCode?: number }
  }
  return code || Code || (name && name !== "Error" ? name : String(status ?? $metadata?.httpStatusCode ?? ""))
}
