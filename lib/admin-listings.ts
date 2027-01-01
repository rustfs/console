import type { ListBucketSummariesResponse, ListObjectEntriesResponse } from "./admin-v5-contract"
import { listingTimestamp, parseUint64, sectionState, validEtag } from "./admin-values"

export type BucketKind = NonNullable<Summary["kind"]>
export type BucketView = "BASIC" | "FULL" | "CATALOG"
export type BucketOrder = "name" | "name desc" | "createTime" | "createTime desc"

export interface PageRequest {
  pageSize: number
  pageToken?: string
  search?: string
}

export interface BucketQuery extends PageRequest {
  view: BucketView
  kind?: BucketKind
  allowS3?: boolean
  orderBy?: BucketOrder
}

export interface ObjectQuery extends PageRequest {
  bucket: string
  prefix: string
  deletedView: "HIDE" | "SHOW" | "ONLY"
}

type Section = ListObjectEntriesResponse["versioning"]
type Summary = ListBucketSummariesResponse["bucketSummaries"][number]

export interface BucketRow {
  Name: string
  VectorBucketArn?: string
  CreationDate: string
  Count?: number | bigint
  SizeBytes?: number | bigint
  IsPublic?: boolean
  UsageState?: Section["state"]
  PolicyState?: Section["state"]
  Stale?: boolean
  ObservedAt?: number
  Catalog?: Summary["catalog"]
  CatalogState?: Section["state"]
  // Undefined selects native deletion. A missing generation on a conditional row forbids deletion.
  deleteBucket?: (() => Promise<void>) | null
}

export function validBucket(bucket: string) {
  return typeof bucket === "string" && !!bucket && bucket !== "." && bucket !== ".." && !/[\\/%]/.test(bucket)
}

export function checkPage(query: PageRequest, size: number, next?: string) {
  if (
    size > Math.min(query.pageSize, 500) ||
    (next !== undefined && (typeof next !== "string" || !next || next === query.pageToken))
  )
    throw new Error("Invalid listing page")
}

export function pageQuery({ pageSize, pageToken }: PageRequest) {
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0 || (pageToken !== undefined && !pageToken))
    throw new Error("Invalid listing parameters")
  const params = new URLSearchParams({ pageSize: String(Math.min(pageSize, 500)) })
  if (pageToken) params.set("pageToken", pageToken)
  return params
}

export function bucketQuery(query: BucketQuery) {
  const params = pageQuery(query)
  if (query.view !== "FULL") params.set("view", query.view)
  if (query.kind) params.set("kind", query.kind)
  if (query.kind === "VECTOR") {
    if (query.search) params.set("prefix", query.search)
  } else if (query.search) params.set("filter", "bucket : " + JSON.stringify(query.search))
  if (query.orderBy) params.set("orderBy", query.orderBy)
  return params
}

export function objectQuery(query: ObjectQuery) {
  if (!validBucket(query.bucket)) throw new Error("Invalid listing bucket")
  const params = pageQuery(query)
  if (query.prefix) params.set("prefix", query.prefix)
  params.set("delimiter", "/")
  params.set("includeActions", "true")
  params.set("deletedView", query.deletedView)
  if (query.search?.trim()) params.set("search", query.search.trim())
  return params
}

export function bucketPage(
  query: BucketQuery,
  value: ListBucketSummariesResponse,
  remove?: (bucket: string, etag: string) => Promise<void>,
) {
  if (!Array.isArray(value?.bucketSummaries)) throw new Error("Invalid bucket list")
  checkPage(query, value.bucketSummaries.length, value.nextPageToken)
  const names = new Set<string>()
  const rows = value.bucketSummaries.map((item): BucketRow => {
    if (
      !validBucket(item?.bucket) ||
      item.kind !== query.kind ||
      item.name !== (query.kind === "VECTOR" ? "vectorBuckets/" : "buckets/") + item.bucket ||
      names.has(item.bucket) ||
      (item.etag !== undefined && !validEtag(item.etag))
    )
      throw new Error("Invalid bucket identity")
    names.add(item.bucket)
    const row: BucketRow = { Name: item.bucket, CreationDate: listingTimestamp(item.createTime) }
    if (query.kind === "VECTOR") {
      if (!row.CreationDate || typeof item.arn !== "string" || !item.arn.endsWith("::bucket/" + item.bucket))
        throw new Error("Invalid vector bucket summary")
      row.VectorBucketArn = item.arn
      return row
    }
    if (query.view === "FULL") {
      if (remove) {
        const { bucket, etag } = item
        row.deleteBucket = etag ? () => remove(bucket, etag) : null
      }
      if (item.policyStatus !== undefined) row.PolicyState = sectionState(item.policyStatus)
      if (row.PolicyState === "AVAILABLE") {
        if (typeof item.isPublic !== "boolean") throw new Error("Missing bucket policy status")
        row.IsPublic = item.isPublic
      }
      if (item.usage !== undefined) row.UsageState = sectionState(item.usage)
      if (row.UsageState === "AVAILABLE") {
        row.Count = parseUint64(item.objectCount)
        row.SizeBytes = parseUint64(item.usedBytes)
        row.Stale = item.usage?.stale
        if (item.usage?.sampleTime) row.ObservedAt = Date.parse(item.usage.sampleTime)
      }
    }
    if (query.view === "CATALOG" && item.catalogStatus !== undefined) {
      row.CatalogState = sectionState(item.catalogStatus)
      if (row.CatalogState === "AVAILABLE") {
        if (typeof item.catalog?.enabled !== "boolean" || typeof item.catalog.disableSupported !== "boolean")
          throw new Error("Invalid catalog binding")
        if (query.kind && item.catalog.enabled !== (query.kind === "TABLE")) throw new Error("Conflicting bucket kind")
        row.Catalog = { enabled: item.catalog.enabled, disableSupported: item.catalog.disableSupported }
      }
    }
    return row
  })
  return { rows, ...(query.kind && { kind: query.kind }), nextPageToken: value.nextPageToken }
}

export function objectPage(
  query: ObjectQuery,
  value: ListObjectEntriesResponse & {
    bucketEtag?: string
    prefixActions?: { prefix: string; allowedActions: string[] }[]
  },
) {
  if (!Array.isArray(value?.objectEntries) || !Array.isArray(value.commonPrefixes))
    throw new Error("Invalid object list")
  checkPage(query, value.objectEntries.length + value.commonPrefixes.length, value.nextPageToken)
  const versioning = sectionState(value.versioning)
  if (versioning === "AVAILABLE" && value.versioningMode !== "ENABLED" && value.versioningMode !== "SUSPENDED")
    throw new Error("Invalid bucket versioning")
  const prefixes = value.commonPrefixes.map((prefix) => {
    if (
      typeof prefix !== "string" ||
      !prefix.startsWith(query.prefix) ||
      prefix === query.prefix ||
      !prefix.endsWith("/") ||
      prefix.slice(query.prefix.length, -1).includes("/")
    )
      throw new Error("Invalid directory prefix")
    const actions = value.prefixActions?.find((item) => item.prefix === prefix)?.allowedActions
    return { Prefix: prefix, ...(actions && { Actions: actions }) }
  })
  const contents = value.objectEntries.map((item) => {
    if (
      typeof item?.object !== "string" ||
      !item.object ||
      !item.object.startsWith(query.prefix) ||
      (item.deleteMarker !== undefined && typeof item.deleteMarker !== "boolean") ||
      (item.versionId !== undefined && (typeof item.versionId !== "string" || !item.versionId)) ||
      (query.deletedView === "HIDE" && (item.deleteMarker || item.versionId !== undefined)) ||
      (query.deletedView === "ONLY" && !item.deleteMarker)
    )
      throw new Error("Invalid directory entry")
    const projection = item as { revision?: string; allowedActions?: string[] }
    return {
      Key: item.object,
      ...(projection.revision && { Revision: projection.revision }),
      ...(item.contentEtag && { ETag: item.contentEtag }),
      ...(projection.allowedActions && { Actions: projection.allowedActions }),
      // SHOW may project the current version ID. Only a marker is an explicit
      // version selection here. Selecting the live version would permanently delete it.
      ...(item.deleteMarker && item.versionId !== undefined && { VersionId: item.versionId }),
      Size: item.sizeBytes === undefined ? undefined : parseUint64(item.sizeBytes),
      LastModified: listingTimestamp(item.lastModified),
      Deleted: item.deleteMarker === true,
    }
  })
  return {
    ...(value.bucketEtag && { BucketEtag: value.bucketEtag }),
    CommonPrefixes: prefixes,
    Contents: contents,
    NextContinuationToken: value.nextPageToken,
    versioning,
    versioningEnabled: versioning === "AVAILABLE" && value.versioningMode === "ENABLED",
  }
}

export type ObjectReader = (query: ObjectQuery, request?: AbortSignal) => Promise<ReturnType<typeof objectPage>>
