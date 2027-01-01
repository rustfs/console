import type { ApiClient } from "../api-client"
import type { AdminClient } from "../admin-client"
import { parseUint64, validEtag } from "../admin-values"
import { encodeQuery, MAX_QUERY_BYTES, MAX_QUERY_KEYS } from "./diagnosis"
import { validEntryKey, validEntryPrefix } from "./entries"
import { validCacheBucket } from "./workspace"

export type KvPlacement = {
  version: string
  hash: string
  replicas: number
  nodes: { node: string; drives: number }[]
  raw: string
}
export type KvQuery = { hits: number; present: boolean[] }
export type KvEntry = { key: string; size?: number | bigint; lastModified?: Date; etag?: string }
type ListOptions = { prefix?: string; token?: string; limit?: number }

function bucketName(bucket: string) {
  if (!validCacheBucket(bucket)) throw new Error("Invalid bucket name")
  return bucket
}

function parseQuery(data: KvQuery, count: number): KvQuery {
  const present: unknown = data?.present
  if (!Array.isArray(present) || present.length !== count || !present.every((item) => typeof item === "boolean"))
    throw new Error("Invalid KV query result")
  const firstMiss = present.indexOf(false)
  if (data.hits !== (firstMiss < 0 ? count : firstMiss)) throw new Error("Inconsistent KV prefix length")
  return { hits: data.hits, present }
}

export function isKvMissing(error: unknown) {
  const failure = error as { status?: number; reason?: string } | undefined
  return failure?.status === 404 && failure.reason === "KV_ENTRY_NOT_FOUND"
}

type EntryResponse = { key: string; etag: string; sizeBytes: string; lastModified: string }

function entry(value: EntryResponse): KvEntry {
  if (
    typeof value?.key !== "string" ||
    !value.key ||
    typeof value.etag !== "string" ||
    typeof value.lastModified !== "string" ||
    !Number.isFinite(Date.parse(value.lastModified))
  )
    throw new Error("Invalid KV entry")
  return {
    key: value.key,
    size: parseUint64(value.sizeBytes),
    etag: value.etag,
    lastModified: new Date(value.lastModified),
  }
}

export function createKvClient(api: ApiClient, admin: Pick<AdminClient, "getKvOverview">, bindingEtag?: string) {
  function operation(
    bucket: string,
    action: "create" | "remove" | "deleteEntry" | "head" | "list" | "query",
    fields: object,
    signal?: AbortSignal,
  ) {
    if (action !== "create" && !validEtag(bindingEtag)) throw new Error("Missing KV binding")
    return api.post(
      `/rustfs/admin/consoleKv/${bucketName(bucket)}`,
      {
        action,
        ...(action !== "create" && { bindingEtag }),
        ...fields,
      },
      { signal, suppress403Redirect: true, suppressBodyLogging: true },
    )
  }
  return {
    async placement(bucket: string, signal?: AbortSignal) {
      return (await admin.getKvOverview(bucketName(bucket), false, signal)).placement
    },
    async create(bucket: string, signal?: AbortSignal) {
      await operation(bucket, "create", {}, signal)
    },
    async remove(bucket: string, force = false, signal?: AbortSignal) {
      await operation(bucket, "remove", { force }, signal)
    },
    async query(bucket: string, keys: string[], signal?: AbortSignal) {
      if (keys.length < 1 || keys.length > MAX_QUERY_KEYS) throw new Error("Invalid KV query size")
      if (new TextEncoder().encode(encodeQuery(keys)).byteLength > MAX_QUERY_BYTES)
        throw new Error("KV query exceeds request limit")
      return parseQuery(await operation(bucket, "query", { keys }, signal), keys.length)
    },
    async deleteEntry(bucket: string, key: string, signal?: AbortSignal) {
      if (!validEntryKey(key)) throw new Error("Invalid cache key path")
      await operation(bucket, "deleteEntry", { key }, signal)
    },
    async head(bucket: string, key: string, signal?: AbortSignal) {
      if (!validEntryKey(key)) throw new Error("Invalid cache key path")
      const item = entry(await operation(bucket, "head", { key }, signal))
      if (item.key !== key) throw new Error("Invalid KV entry")
      return item
    },
    async list(bucket: string, { prefix = "", token, limit = 1000 }: ListOptions = {}, signal?: AbortSignal) {
      if (!validEntryPrefix(prefix)) throw new Error("Invalid cache key prefix")
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("Invalid KV page size")
      const output = await operation(bucket, "list", { prefix, token, limit }, signal)
      if (!Array.isArray(output?.items) || output.items.length > limit || !("nextToken" in output))
        throw new Error("Invalid KV listing")
      const items: KvEntry[] = output.items.map(entry)
      if (
        items.some(({ key }) => !key.startsWith(prefix)) ||
        new Set(items.map(({ key }) => key)).size !== items.length
      )
        throw new Error("Invalid KV listing")
      const next: unknown = output.nextToken
      if (next !== null && (typeof next !== "string" || !next || next === token || !next.startsWith(prefix)))
        throw new Error("Invalid KV continuation token")
      return { items, nextToken: next ?? undefined }
    },
  }
}
export type KvClient = ReturnType<typeof createKvClient>
