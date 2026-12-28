import type { KvClient, KvEntry, KvPlacement } from "./client"
import type { AdminClient } from "../admin-client"
import { getBucketNameError } from "../bucket-name"
import { BUCKET_WORKSPACE_ROUTES } from "../bucket-navigation"

export type KvSample = { state: "AVAILABLE"; items: KvEntry[] } | { state: "PERMISSION_DENIED" | "UNAVAILABLE" }
export type KvOverview = { placement: KvPlacement; bindingEtag?: string; sample?: KvSample }

export function validatedPlacement(data: Omit<KvPlacement, "raw">) {
  if (
    typeof data?.version !== "string" ||
    !/^(0|[1-9]\d{0,19})$/.test(data.version) ||
    BigInt(data.version) > 18446744073709551615n ||
    typeof data.hash !== "string" ||
    !data.hash ||
    !Number.isInteger(data.replicas) ||
    data.replicas < 1 ||
    data.replicas > 255 ||
    !Array.isArray(data.nodes) ||
    !data.nodes.length
  )
    throw new Error("Invalid KV placement")
  const nodes = data.nodes.map((item: KvPlacement["nodes"][number]) => {
    if (typeof item?.node !== "string" || !Number.isInteger(item.drives) || item.drives < 1 || item.drives > 65535)
      throw new Error("Invalid KV placement node")
    return { node: item.node, drives: item.drives }
  })
  return { version: data.version, hash: data.hash, replicas: data.replicas, nodes }
}

// Mutations still use the engine. Their existing binding preflight must reject a recreated bucket.
export function bindKvClient<T extends Pick<KvClient, "placement">>(
  client: T,
  bucket: string,
  bindingEtag: string | undefined,
  admin: Pick<AdminClient, "getKvOverview">,
) {
  if (!bindingEtag) return client
  return {
    ...client,
    async placement(name: string, signal?: AbortSignal) {
      if (name !== bucket) throw new Error("KV binding changed")
      const current = await admin.getKvOverview(client, bucket, false, signal)
      if (current.bindingEtag !== bindingEtag) throw new Error("KV binding changed")
      return current.placement
    },
  }
}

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
