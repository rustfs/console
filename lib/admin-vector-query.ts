import type { QueryVectorsByKeyRequest, QueryVectorsByKeyResponse } from "./admin-v5-contract"
import type { PageResult, Scope, Vector } from "./vectors/client"
import { object, validVectorKey } from "./vectors/model"

export type KeyQueryInput = Omit<QueryVectorsByKeyRequest, "pageSize" | "pageToken">
export type KeyQuery = {
  body: KeyQueryInput
  load: (pageToken?: string, signal?: AbortSignal, pageSize?: number) => Promise<PageResult<Vector>>
}
export type PrepareKeyQuery = (
  index: Scope,
  input: KeyQueryInput,
  signal?: AbortSignal,
) => Promise<KeyQuery | undefined>

function only(value: unknown, keys: string[]) {
  return object(value) && Object.keys(value).every((key) => keys.includes(key))
}

function validToken(token: unknown) {
  return (
    typeof token === "string" &&
    token.length > 0 &&
    token.length <= 32768 &&
    !/\p{Cs}/u.test(token) &&
    [...token].length <= 16384
  )
}

function matches(value: QueryVectorsByKeyResponse, query: QueryVectorsByKeyRequest): PageResult<Vector> {
  if (
    !only(value, ["matches", "distanceMetric", "nextPageToken"]) ||
    !["cosine", "euclidean"].includes(value.distanceMetric) ||
    !Array.isArray(value.matches) ||
    value.matches.length > Math.min(query.topK, query.pageSize || 50, 500) ||
    (value.nextPageToken !== undefined && (!validToken(value.nextPageToken) || value.nextPageToken === query.pageToken))
  )
    throw new Error("Invalid vector query page")
  const seen = new Set<string>()
  const items = value.matches.map((row): Vector => {
    if (
      !only(row, ["key", "distance", "metadata", "bm25", "fused"]) ||
      !validVectorKey(row.key) ||
      seen.has(row.key) ||
      (row.distance !== undefined && row.distance !== "Infinity" && !Number.isFinite(row.distance)) ||
      (row.metadata !== undefined && (!query.returnMetadata || !object(row.metadata))) ||
      (row.bm25 !== undefined && (!query.text || !Number.isFinite(row.bm25))) ||
      (row.fused !== undefined && !Number.isFinite(row.fused))
    )
      throw new Error("Invalid vector match")
    seen.add(row.key)
    const scores: Vector["scores"] = {}
    if (row.fused !== undefined) scores.fused = row.fused
    if (row.bm25 !== undefined && query.text)
      scores.bm25Scores = [{ metadataKey: query.text.metadataKey, score: row.bm25 }]
    return {
      key: row.key,
      ...(row.distance !== undefined && { distance: row.distance }),
      ...(row.metadata && { metadata: row.metadata }),
      ...(Object.keys(scores).length && { scores }),
    }
  })
  return { items, nextToken: value.nextPageToken }
}

export function prepareKeyQuery(
  input: KeyQueryInput,
  post: (body: string, signal?: AbortSignal) => Promise<QueryVectorsByKeyResponse>,
): KeyQuery {
  const { key, topK, text, filter, returnMetadata } = input
  if (
    !only(input, ["key", "topK", "filter", "text", "returnMetadata"]) ||
    !validVectorKey(key) ||
    !Number.isInteger(topK) ||
    topK < 1 ||
    topK > 10000 ||
    (returnMetadata !== undefined && typeof returnMetadata !== "boolean") ||
    (filter !== undefined && (!object(filter) || !Object.keys(filter).length)) ||
    (text !== undefined &&
      (!only(text, ["metadataKey", "text"]) ||
        !validVectorKey(text.metadataKey) ||
        [...text.metadataKey].length > 63 ||
        !validVectorKey(text.text) ||
        !text.text.trim()))
  )
    throw new Error("Invalid vector query")
  // Subsequent pages use the submitted filter and text even if the form or request preview changes.
  const submitted = structuredClone(input)
  return {
    body: input,
    async load(pageToken, signal, pageSize) {
      signal?.throwIfAborted()
      if (
        (pageToken !== undefined && !validToken(pageToken)) ||
        (pageSize !== undefined && (!Number.isInteger(pageSize) || pageSize < 0 || pageSize > 0xffffffff))
      )
        throw new Error("Invalid vector pagination")
      const query: QueryVectorsByKeyRequest = { ...submitted, pageSize, pageToken }
      const body = JSON.stringify(query)
      if (new TextEncoder().encode(body).length > 1024 * 1024) throw new Error("Vector query exceeds 1 MiB")
      return matches(await post(body, signal), query)
    },
  }
}
