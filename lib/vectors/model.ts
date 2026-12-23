import type { KeyQuery, PrepareKeyQuery } from "../admin-vector-query"
import type { IndexInfo, InputVector, Metadata, Query, Scope, Vector, VectorClient } from "./client"

export type Mode = "vector" | "text" | "hybrid"

export function vectorHref(bucket?: string, index?: string, tab?: string) {
  const params = new URLSearchParams()
  if (bucket) params.set("bucket", bucket)
  if (index) params.set("index", index)
  if (tab) params.set("tab", tab)
  return "/vectors" + (params.size ? "?" + params : "")
}

export function bucketArn(region: string, bucket: string) {
  return `arn:aws:s3vectors:${region}::bucket/${bucket}`
}
export function indexArn(bucket: string, name: string) {
  return bucket + "/index/" + name
}

export function indexScope(index: Scope): Scope {
  return { vectorBucketName: index.vectorBucketName, indexName: index.indexName }
}

export class VectorInputError extends Error {}
export function checkName(name: string, kind: "bucket" | "index") {
  if (
    typeof name !== "string" ||
    !(kind === "index" ? /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/ : /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/).test(name)
  )
    throw new VectorInputError("Start and end the name with a letter or number. Check length and punctuation.")
  return name
}

export function vectorCreationTags(key: string, value: string) {
  if (!key && !value) return undefined
  if (
    !key.trim() ||
    [...key].length > 128 ||
    [...value].length > 256 ||
    ![key, value].every((text) => /^[\p{L}\p{Z}\p{N}_.:/=+@-]*$/u.test(text))
  )
    throw new VectorInputError("Check the tag key and value.")
  return { [key.trim()]: value }
}

export async function deleteVectorBucket(client: VectorClient, vectorBucketName: string) {
  try {
    await client.call("DeleteVectorBucket", { vectorBucketName })
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 409)
      throw new VectorInputError(
        "Delete all indexes, then wait for RustFS to finish cleaning up the bucket before retrying.",
      )
    throw error
  }
}

export function parseJson(value: string): unknown {
  try {
    return JSON.parse(value, (_, item: unknown) => {
      if (typeof item === "number" && !Number.isFinite(item)) throw new RangeError()
      return item
    })
  } catch {
    throw new VectorInputError("Invalid JSON. Check the array or object syntax.")
  }
}
export function object(value: unknown): value is Metadata {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

export function parseObject(value: string): Metadata {
  const result = parseJson(value)
  if (!object(result)) throw new VectorInputError("Enter a JSON object.")
  return result
}
const byteLength = (s: string) => new TextEncoder().encode(s).length

export function checkedVector(
  input: unknown,
  index: Partial<Pick<IndexInfo, "dimension" | "distanceMetric">>,
): number[] {
  if (
    !Array.isArray(input) ||
    !input.length ||
    input.length > 4096 ||
    (index.dimension !== undefined && input.length !== index.dimension) ||
    !input.every((n) => typeof n === "number" && Number.isFinite(Math.fround(n)))
  )
    throw new VectorInputError("Enter one finite float32 value per dimension.")
  if (index.distanceMetric === "cosine" && !input.some((n) => Math.fround(n) !== 0))
    throw new VectorInputError("Cosine distance requires a nonzero vector.")
  return input
}

export function validVectorKey(key: unknown): key is string {
  return (
    typeof key === "string" && key.length > 0 && key.length <= 2048 && !/\p{Cs}/u.test(key) && [...key].length <= 1024
  )
}

export function checkedRecords(input: unknown, index: QueryTarget): InputVector[] {
  if (!Array.isArray(input) || !input.length || input.length > 500)
    throw new VectorInputError("Provide between 1 and 500 vectors.")
  const keys = new Set<string>()
  const vectors = input.map((row) => {
    if (!object(row) || !validVectorKey(row.key) || keys.has(row.key))
      throw new VectorInputError("Each vector needs a unique key of 1–1024 characters.")
    keys.add(row.key)
    const data = { float32: checkedVector(object(row.data) ? row.data.float32 : null, index) }
    const metadata = row.metadata
    if (
      metadata !== undefined &&
      (!object(metadata) || Object.keys(metadata).length > 50 || byteLength(JSON.stringify(metadata)) > 102400)
    )
      throw new VectorInputError("Metadata must be a JSON object with up to 50 fields and 100 KiB.")
    if (metadata && index.dimension !== undefined) {
      const filterable = Object.entries(metadata).filter(
        ([k]) => !index.metadataConfiguration?.nonFilterableMetadataKeys?.includes(k),
      )
      if (Object.keys(metadata).some((k) => !k.length || [...k].length > 63))
        throw new VectorInputError("Metadata keys must contain 1–63 characters.")
      if (byteLength(JSON.stringify(Object.fromEntries(filterable))) > 40960)
        throw new VectorInputError("Filterable metadata exceeds 40 KiB.")
      for (const [, v] of filterable) {
        for (const item of Array.isArray(v) ? v : [v]) {
          if (
            typeof item === "boolean" ||
            (typeof item === "number" && Number.isFinite(item)) ||
            (typeof item === "string" && byteLength(item) <= 2048)
          )
            continue
          throw new VectorInputError(
            "Filterable fields accept numbers, booleans, strings up to 2048 bytes, or arrays of these values.",
          )
        }
      }
    }
    return { key: row.key, data, metadata }
  })
  if (byteLength(JSON.stringify({ ...indexScope(index), vectors })) > 20 * 1024 * 1024)
    throw new VectorInputError("Reduce the request size to 20 MiB or less.")
  return vectors
}

export async function existingKeys(client: VectorClient, scope: Scope, keys: string[]) {
  const found: string[] = []
  for (let start = 0; start < keys.length; start += 100) {
    const result = await client.call("GetVectors", { ...indexScope(scope), keys: keys.slice(start, start + 100) })
    found.push(...result.vectors.map((r) => r.key))
  }
  return found
}

export async function previewKeys(
  client: VectorClient,
  check: (scope: Scope, keys: string[]) => Promise<boolean[] | undefined>,
  index: Scope,
  vectors: InputVector[],
  canRead: boolean,
) {
  if (!canRead) return null
  const keys = vectors.map(({ key }) => key)
  try {
    const present = await check(indexScope(index), keys)
    // Undefined is a pre-dispatch choice. A failed v5 check never replays a native read.
    return present === undefined ? await existingKeys(client, index, keys) : keys.filter((_, i) => present[i])
  } catch (error) {
    if (accessDenied(error)) return null
    throw error
  }
}

export type QueryTarget = Scope & Pick<IndexInfo, "indexArn"> & Partial<IndexInfo>
export function accessDenied(error: unknown) {
  return object(error) && error.status === 403
}

export async function listVectorPage(
  client: VectorClient,
  index: Scope,
  nextToken: string | undefined,
  read: boolean,
  signal: AbortSignal,
) {
  const list = (returnMetadata: boolean) =>
    client.call("ListVectors", { ...indexScope(index), returnMetadata, maxResults: 100, nextToken }, signal)
  try {
    const { vectors, nextToken } = await list(read)
    return { items: vectors, nextToken, keysOnly: false }
  } catch (error) {
    // RustFS also requires GetVectors when returning metadata.
    if (!read || signal.aborted || !accessDenied(error)) throw error
    const page = await list(false)
    return { items: page.vectors, nextToken: page.nextToken, keysOnly: true }
  }
}

export function enabledFields(index: QueryTarget) {
  return index.metadataConfiguration?.textSearchConfigurations?.filter((f) => f.status === "ACTIVE") ?? []
}
export type QueryForm = {
  mode: Mode
  topK: number
  key?: string
  values?: string
  field: string
  text: string
  filter: string
  returnMetadata: boolean
}
export function makeQuery(
  client: VectorClient,
  index: QueryTarget,
  form: QueryForm,
  signal?: AbortSignal,
): Promise<Query>
export function makeQuery(
  client: VectorClient,
  index: QueryTarget,
  form: QueryForm,
  signal: AbortSignal | undefined,
  byKey: PrepareKeyQuery,
): Promise<Query | KeyQuery>
export async function makeQuery(
  client: VectorClient,
  index: QueryTarget,
  form: QueryForm,
  signal?: AbortSignal,
  byKey?: PrepareKeyQuery,
): Promise<Query | KeyQuery> {
  const payload: Query = { ...indexScope(index), topK: form.topK, returnMetadata: form.returnMetadata }
  if (!Number.isInteger(form.topK) || form.topK < 1 || form.topK > 10000)
    throw new VectorInputError("Top K must be between 1 and 10000.")
  if (form.filter.trim()) payload.filter = parseObject(form.filter)
  if (form.mode !== "vector") {
    if (!enabledFields(index).some((f) => f.metadataKey === form.field) || !form.text.trim())
      throw new VectorInputError("Choose an active text field and enter keywords.")
    if ([...form.text].length > 1024) throw new VectorInputError("Keywords must contain 1–1024 characters.")
    payload.queryTexts = [{ metadataKey: form.field, text: form.text }]
    payload.returnScores = true
  }
  if (form.mode !== "text") {
    let values: unknown
    if (form.key !== undefined) {
      if (!form.key) throw new VectorInputError("Enter a vector key.")
      if (byKey) {
        const query = await byKey(
          indexScope(index),
          {
            key: form.key,
            topK: payload.topK,
            returnMetadata: payload.returnMetadata,
            ...(payload.filter && { filter: payload.filter }),
            ...(payload.queryTexts && { text: payload.queryTexts[0] }),
          },
          signal,
        )
        signal?.throwIfAborted()
        if (query) return query
      }
      const result = await client.call(
        "GetVectors",
        { ...indexScope(index), keys: [form.key], returnData: true },
        signal,
      )
      const row = result.vectors.find((r) => r.key === form.key)
      if (!row?.data) throw new VectorInputError("Vector key not found.")
      values = row.data.float32
    } else values = parseJson(form.values ?? "")
    payload.queryVector = { float32: checkedVector(values, index) }
    payload.returnDistance = true
  }
  return payload
}

export function score(row: Vector, mode: Mode) {
  if (mode === "vector") return row.distance ?? row.scores?.vectorDistance
  if (mode === "text") return row.scores?.bm25Scores?.[0]?.score
  return row.scores?.fused
}
