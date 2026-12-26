import forge from "node-forge"
import { ApiClient } from "../api-client"
import { AwsClient } from "../aws4fetch"
import type { IApiErrorHandler } from "@/types/api"

export type Encryption = { sseType: "AES256" | "aws:kms"; kmsKeyArn?: string }
export type Bucket = { vectorBucketName: string; vectorBucketArn: string; creationTime: number }
export type BucketInfo = Bucket & { encryptionConfiguration?: Encryption; defaultIndexMode?: string }
export type Scope = { vectorBucketName: string; indexName: string }
export type IndexSummary = Scope & { indexArn: string; creationTime: number }
export type TextField = { metadataKey: string; language?: string; status?: string }
export type IndexOptions = {
  dataType: "float32"
  dimension: number
  distanceMetric: "cosine" | "euclidean"
  encryptionConfiguration?: Encryption
  metadataConfiguration?: { nonFilterableMetadataKeys?: string[]; textSearchConfigurations?: TextField[] }
}
export type IndexInfo = IndexSummary & IndexOptions & { indexMode?: string }
export type Metadata = Record<string, unknown>
export type VectorData = { float32: number[] }
export type Vector = {
  key: string
  data?: VectorData
  metadata?: Metadata
  distance?: number | "Infinity"
  scores?: {
    fused?: number
    vectorDistance?: number | "Infinity"
    bm25Scores?: { metadataKey: string; score: number }[]
  }
}
export type InputVector = Vector & { data: VectorData }
export type Query = Scope & {
  topK: number
  queryVector?: VectorData
  queryTexts?: { metadataKey: string; text: string }[]
  returnMetadata: boolean
  returnDistance?: boolean
  returnScores?: boolean
  filter?: Metadata
}
export interface PageResult<T> {
  items: T[]
  nextToken?: string
}
export type Tags = Record<string, string>
export type BucketName = Pick<Scope, "vectorBucketName">
type ListOptions = { nextToken?: string; maxResults?: number }
type Fields<T> = { textSearchConfigurations: T[] }
type Actions = {
  ListVectorBuckets: [ListOptions & { prefix?: string }, { vectorBuckets: Bucket[]; nextToken?: string }]
  CreateVectorBucket: [BucketName & { encryptionConfiguration?: Encryption; tags?: Tags }, { vectorBucketArn: string }]
  GetVectorBucket: [BucketName, { vectorBucket: BucketInfo }]
  DeleteVectorBucket: [BucketName, void]
  GetVectorBucketPolicy: [BucketName, { policy?: string }]
  PutVectorBucketPolicy: [BucketName & { policy: string }, void]
  DeleteVectorBucketPolicy: [BucketName, void]
  ListIndexes: [BucketName & ListOptions & { prefix?: string }, { indexes: IndexSummary[]; nextToken?: string }]
  CreateIndex: [Scope & IndexOptions & { tags?: Tags }, { indexArn: string }]
  GetIndex: [Scope, { index: IndexInfo }]
  DeleteIndex: [Scope, void]
  UpdateMetadataConfiguration: [
    Scope & ({ add: Fields<TextField> } | { delete: Fields<{ metadataKey: string }> }),
    { indexArn: string },
  ]
  ListVectors: [Scope & ListOptions & { returnMetadata: boolean }, { vectors: Vector[]; nextToken?: string }]
  GetVectors: [Scope & { keys: string[]; returnData?: boolean; returnMetadata?: boolean }, { vectors: Vector[] }]
  PutVectors: [Scope & { vectors: InputVector[] }, void]
  DeleteVectors: [Scope & { keys: string[] }, void]
  QueryVectors: [Query & { nextToken?: string }, { vectors: Vector[]; nextToken?: string; distanceMetric: string }]
}
export type VectorAction = keyof Actions | "ListTagsForResource" | "TagResource" | "UntagResource"

export function createVectorClient(
  endpoint: string,
  credentials: ConstructorParameters<typeof AwsClient>[0],
  errorHandler?: IApiErrorHandler,
  runtimeDataEndpoint = false,
) {
  const configured = (process.env.NEXT_PUBLIC_API_PREFIX || "").replace(/\/$/, "")
  const prefix = !runtimeDataEndpoint && configured.startsWith("/") ? configured : ""
  const baseUrl = endpoint.replace(/\/$/, "")
  const signer = new AwsClient({ ...credentials, service: "s3vectors" })
  const api = new ApiClient(signer, {
    runtimeDataEndpoint,
    baseUrl: prefix && !baseUrl.endsWith(prefix) ? baseUrl + prefix : baseUrl,
    errorHandler,
  })
  async function request<T>(method: string, path: string, body?: object, signal?: AbortSignal): Promise<T> {
    const json = body ? JSON.stringify(body) : ""
    const digest = forge.md.sha256.create().update(json, "utf8").digest().toHex()
    return api.request(path, {
      dataRequest: true,
      method,
      body: body ? new TextEncoder().encode(json) : undefined,
      signal,
      suppress403Redirect: true,
      suppressBodyLogging: true,
      headers: { "Content-Type": "application/json", "X-Amz-Content-Sha256": digest },
    })
  }
  const tagPath = (arn: string) => "tags/" + encodeURIComponent(arn)
  return {
    region: credentials.region || "us-east-1",
    call<K extends keyof Actions>(action: K, input: Actions[K][0], signal?: AbortSignal) {
      return request<Actions[K][1]>("POST", action, input, signal)
    },
    getTags: (arn: string, signal?: AbortSignal) => request<{ tags: Tags }>("GET", tagPath(arn), undefined, signal),
    tag: (arn: string, tags: Tags) => request<void>("POST", tagPath(arn), { tags }),
    untag: (arn: string, keys: string[]) =>
      request<void>("DELETE", tagPath(arn) + "?" + keys.map((key) => "tagKeys=" + encodeURIComponent(key)).join("&")),
  }
}
export type VectorClient = ReturnType<typeof createVectorClient>
