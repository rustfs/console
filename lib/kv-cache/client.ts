import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  type S3Client,
} from "@aws-sdk/client-s3"
import forge from "node-forge"
import { addApiPrefixToPath, clientApiPrefix } from "../api-prefix-middleware"
import type { ApiClient } from "../api-client"
import { decodeS3UrlEncodedObjectList } from "../s3-object-encoding"
import { encodeQuery, MAX_QUERY_BYTES, MAX_QUERY_KEYS } from "./diagnosis"
import { validEntryKey, validEntryPrefix } from "./entries"
import { kvErrorCode, validCacheBucket } from "./workspace"

export type KvPlacement = {
  version: string
  hash: string
  replicas: number
  nodes: { node: string; drives: number }[]
  raw: string
}
export type KvQuery = { hits: number; present: boolean[] }
export type KvEntry = { key: string; size?: number; lastModified?: Date; etag?: string }
type ListOptions = { prefix?: string; token?: string; limit?: number }

function bucketName(bucket: string) {
  if (!validCacheBucket(bucket)) throw new Error("Invalid bucket name")
  return bucket
}

function objectTarget(bucket: string, key: string) {
  if (!validEntryKey(key)) throw new Error("Invalid cache key path")
  return { Bucket: bucketName(bucket), Key: key }
}

function header(name: string, value: string) {
  return <T extends { request: unknown }, R>(next: (args: T) => Promise<R>) =>
    async (args: T) => {
      const { headers } = args.request as { headers: Record<string, string> }
      headers[name] = value
      return next(args)
    }
}

export async function kvEndpoint(client: S3Client) {
  const endpoint = await client.config.endpoint?.()
  if (!endpoint || !["http:", "https:"].includes(endpoint.protocol)) throw new Error("Missing S3 endpoint")
  const { protocol, hostname, port, path } = endpoint
  const host = hostname.includes(":") && !hostname.startsWith("[") ? `[${hostname}]` : hostname
  const origin = `${protocol}//${host}${port ? `:${port}` : ""}`
  return origin + addApiPrefixToPath(path.replace(/\/$/, ""), clientApiPrefix(client))
}

function parsePlacement(raw: string): KvPlacement {
  // Rust serializes version as a u64. Capture the token before Number can round it.
  const data = JSON.parse(raw, (key, value: unknown, context?: { source?: string }) => {
    if (key === "version" && typeof value === "number") {
      // Older browsers lack reviver context. RustFS serializes the version first.
      return (
        context?.source ??
        (Number.isSafeInteger(value) ? String(value) : raw.match(/^\s*\{\s*"version"\s*:\s*(\d+)\s*,/)?.[1])
      )
    }
    return value
  })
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
  return { version: data.version, hash: data.hash, replicas: data.replicas, nodes, raw }
}

function parseQuery(raw: string, count: number): KvQuery {
  const data = JSON.parse(raw)
  const present: unknown = data?.present
  if (!Array.isArray(present) || present.length !== count || !present.every((item) => typeof item === "boolean"))
    throw new Error("Invalid KV query result")
  const firstMiss = present.indexOf(false)
  if (data.hits !== (firstMiss < 0 ? count : firstMiss)) throw new Error("Inconsistent KV prefix length")
  return { hits: data.hits, present }
}

export function isKvMissing(error: unknown) {
  const code = kvErrorCode(error)
  const metadata = (error as { $metadata?: { httpStatusCode?: number } } | undefined)?.$metadata
  return code === "NoSuchKey" || (code === "NotFound" && metadata?.httpStatusCode === 404)
}

export function createKvClient(client: S3Client, api: ApiClient) {
  async function operation(bucket: string, op: "prefix-query" | "placement-view", json: string, signal?: AbortSignal) {
    const url = `${await kvEndpoint(client)}/${bucketName(bucket)}?x-rustfs-engine-op=${op}`
    const body = new TextEncoder().encode(json)
    if (body.byteLength > MAX_QUERY_BYTES) throw new Error("KV query exceeds request limit")
    // Use the active session's S3 SigV4 signer, but address S3 directly rather than the Admin API.
    const response: Response | null = await api.request(
      url,
      {
        method: "POST",
        aws: { apiPrefix: clientApiPrefix(client) },
        signal,
        body,
        suppress403Redirect: true,
        suppressBodyLogging: true,
        headers: {
          "Content-Type": "application/json",
          "X-Amz-Content-Sha256": forge.md.sha256.create().update(json, "utf8").digest().toHex(),
        },
      },
      false,
    )
    if (!response || response.status !== 200) throw new Error("Invalid KV response")
    return response.text()
  }
  return {
    async placement(bucket: string, signal?: AbortSignal) {
      return parsePlacement(await operation(bucket, "placement-view", "", signal))
    },

    async query(bucket: string, keys: string[], signal?: AbortSignal) {
      const count = keys.length
      if (count < 1 || count > MAX_QUERY_KEYS) throw new Error("Invalid KV query size")
      return parseQuery(await operation(bucket, "prefix-query", encodeQuery(keys), signal), count)
    },

    // A successful CreateBucket can also mean the name already existed. The caller must check placement.
    async create(bucket: string, signal?: AbortSignal) {
      const command = new CreateBucketCommand({ Bucket: bucketName(bucket) })
      command.middlewareStack.add(header("x-rustfs-bucket-engine", "kv-cache"), { step: "build", name: "kvEngine" })
      await client.send(command, { abortSignal: signal })
    },

    async remove(bucket: string, force = false, signal?: AbortSignal) {
      const command = new DeleteBucketCommand({ Bucket: bucketName(bucket) })
      if (force)
        command.middlewareStack.add(header("x-rustfs-force-delete", "true"), {
          step: "build",
          name: "forceDeleteKvBucket",
        })
      await client.send(command, { abortSignal: signal })
    },

    async list(bucket: string, { prefix, token, limit }: ListOptions = {}, signal?: AbortSignal) {
      if (prefix !== undefined && !validEntryPrefix(prefix)) throw new Error("Invalid cache key prefix")
      const output = decodeS3UrlEncodedObjectList(
        await client.send(
          new ListObjectsV2Command({
            Bucket: bucketName(bucket),
            Prefix: prefix,
            ContinuationToken: token,
            MaxKeys: limit,
            EncodingType: "url",
          }),
          { abortSignal: signal },
        ),
      )
      const items: KvEntry[] = (output.Contents ?? []).map(({ Key, Size, LastModified, ETag }) => {
        if (!Key) throw new Error("Missing cache key")
        return { key: Key, size: Size, lastModified: LastModified, etag: ETag }
      })
      const nextToken = output.IsTruncated ? output.NextContinuationToken : undefined
      if (
        typeof output.IsTruncated !== "boolean" ||
        (output.Name !== undefined && output.Name !== bucket) ||
        (output.KeyCount !== undefined && output.KeyCount !== items.length) ||
        (limit !== undefined && items.length > limit) ||
        (prefix && items.some(({ key }) => !key.startsWith(prefix))) ||
        new Set(items.map(({ key }) => key)).size !== items.length
      )
        throw new Error("Invalid KV listing")
      if (output.IsTruncated && (!nextToken || nextToken === token)) throw new Error("Invalid KV continuation token")
      return { items, nextToken }
    },

    async head(bucket: string, key: string, signal?: AbortSignal): Promise<KvEntry> {
      const command = new HeadObjectCommand(objectTarget(bucket, key))
      command.middlewareStack.add(header("cache-control", "no-cache, no-store"), {
        step: "build",
        name: "verifyKvMetadata",
      })
      const result = await client.send(command, { abortSignal: signal })
      return { key, size: result.ContentLength, etag: result.ETag, lastModified: result.LastModified }
    },

    async verify(bucket: string, key: string, signal?: AbortSignal): Promise<"readable" | "missing"> {
      const command = new GetObjectCommand(objectTarget(bucket, key))
      command.middlewareStack.add(header("cache-control", "no-cache, no-store"), {
        step: "build",
        name: "verifyKvRead",
      })
      try {
        const { Body, ContentLength, $metadata } = await client.send(command, { abortSignal: signal })
        if ($metadata.httpStatusCode !== 200 || (!Body && ContentLength !== 0)) {
          await Body?.transformToWebStream().cancel()
          throw new Error("Incomplete KV read")
        }
        if (Body) {
          const reader = Body.transformToWebStream().getReader()
          let bytes = 0
          try {
            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              bytes += value.byteLength
            }
          } finally {
            reader.releaseLock()
          }
          if (ContentLength !== undefined && bytes !== ContentLength) throw new Error("Incomplete KV read")
        }
        return "readable"
      } catch (error) {
        // GET has an error body. An unclassified HTTP 404 is not evidence of a cache miss.
        if (kvErrorCode(error) === "NoSuchKey") return "missing"
        throw error
      }
    },

    async deleteEntry(bucket: string, key: string, signal?: AbortSignal) {
      await client.send(new DeleteObjectCommand(objectTarget(bucket, key)), { abortSignal: signal })
    },
  }
}
export type KvClient = ReturnType<typeof createKvClient>
