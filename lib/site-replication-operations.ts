import type {
  SiteReplicationRemoveResponse,
  SiteReplicationResyncBucketStatus,
  SiteReplicationResyncResponse,
} from "../types/site-replication"

export const RESYNC_FAILURE_PAGE_SIZE = 10

export class SiteResyncReadError extends Error {}

export const siteActions = {
  read: "admin:SiteReplicationInfo",
  configure: "admin:SiteReplicationAdd",
  remove: "admin:SiteReplicationRemove",
  resync: "admin:SiteReplicationResync",
  repair: "admin:SiteReplicationOperation",
} as const

export function sitePermissions(allows: (action: string) => boolean) {
  const canReadSites = allows(siteActions.read)
  return {
    canReadSites,
    canReadRepairs: allows(siteActions.repair),
    canManageSites: allows(siteActions.configure),
    canRemoveSites: canReadSites && allows(siteActions.remove),
    canResyncSites: canReadSites && allows(siteActions.resync),
  }
}

export function siteRepairId(value: string) {
  const id = value
    .trim()
    .toLowerCase()
    .replace(/^(?:operations\/)?repair-site-replication-/, "")
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id) ? id : ""
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" ? (value as JsonRecord) : {}
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function normalizeResyncBucketStatus(bucket: unknown): SiteReplicationResyncBucketStatus {
  const item = asRecord(bucket)
  const replicatedObjects = asOptionalNumber(item.replicatedObjects)
  const failedObjects = asOptionalNumber(item.failedObjects)
  const replicatedBytes = asOptionalNumber(item.replicatedBytes)
  const failedBytes = asOptionalNumber(item.failedBytes)
  const updatedAt = asString(item.updatedAt) || undefined

  return {
    bucket: asString(item.bucket),
    status: asString(item.status),
    errorDetail: asString(item.errorDetail),
    ...(replicatedObjects !== undefined ? { replicatedObjects } : {}),
    ...(failedObjects !== undefined ? { failedObjects } : {}),
    ...(replicatedBytes !== undefined ? { replicatedBytes } : {}),
    ...(failedBytes !== undefined ? { failedBytes } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  }
}

export function normalizeResyncResponse(value: unknown): SiteReplicationResyncResponse {
  const record = asRecord(value)
  const rawBuckets = Array.isArray(record.buckets)
    ? record.buckets
    : Array.isArray(record.failedBucketDetails)
      ? record.failedBucketDetails
      : []
  const buckets = rawBuckets.map(normalizeResyncBucketStatus)

  const bucketOffset = asOptionalNumber(record.bucketOffset ?? record.bucketsOffset ?? record.offset)
  const bucketLimit = asOptionalNumber(record.bucketLimit ?? record.bucketsLimit ?? record.limit)
  const totalBucketDetails = asOptionalNumber(
    record.totalBucketDetails ?? record.failedBucketsTotal ?? record.totalFailedBuckets,
  )
  const nextBucketOffset = asOptionalNumber(record.nextBucketOffset ?? record.nextOffset)
  const nextCursor = asString(record.nextCursor ?? record.nextMarker ?? record.cursor) || undefined
  const nextContinuationToken = asString(record.nextContinuationToken) || undefined
  const hasMoreBuckets = asOptionalBoolean(
    record.truncated ?? record.hasMoreBuckets ?? record.hasMore ?? record.isTruncated,
  )

  return {
    opType: asString(record.op),
    resyncId: asString(record.id),
    status: asString(record.status),
    state: asString(record.state),
    buckets,
    totalBuckets: asNumber(record.totalBuckets),
    pendingBuckets: asNumber(record.pendingBuckets),
    runningBuckets: asNumber(record.runningBuckets),
    completedBuckets: asNumber(record.completedBuckets),
    canceledBuckets: asNumber(record.canceledBuckets),
    replicatedBytes: asNumber(record.replicatedBytes),
    failedBytes: asNumber(record.failedBytes),
    failedBuckets: asNumber(record.failedBuckets),
    replicatedObjects: asNumber(record.replicatedObjects),
    failedObjects: asNumber(record.failedObjects),
    updatedAt: asString(record.updatedAt) || undefined,
    errorDetail: asString(record.errorDetail),
    ...(bucketOffset !== undefined ? { bucketOffset } : {}),
    ...(bucketLimit !== undefined ? { bucketLimit } : {}),
    ...(totalBucketDetails !== undefined ? { totalBucketDetails } : {}),
    ...(hasMoreBuckets !== undefined ? { hasMoreBuckets } : {}),
    ...(nextBucketOffset !== undefined ? { nextBucketOffset } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
    ...(nextContinuationToken !== undefined ? { nextContinuationToken } : {}),
  }
}

export function paginateResyncFailures<T>(
  items: readonly T[],
  page: number,
  pageSize: number = RESYNC_FAILURE_PAGE_SIZE,
): {
  items: T[]
  page: number
  totalPages: number
  totalItems: number
} {
  const safeSize = Math.max(1, Math.floor(pageSize))
  const totalItems = items.length
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize))
  const safePage = Math.min(Math.max(1, Math.floor(page || 1)), totalPages)
  const start = (safePage - 1) * safeSize
  return {
    items: items.slice(start, start + safeSize),
    page: safePage,
    totalPages,
    totalItems,
  }
}

// The response status reports bucket failures independently of the state.
// Failed buckets do not imply that the remaining work has stopped.
export function resyncActivity(result: SiteReplicationResyncResponse) {
  const running = ["pending", "running", "canceling"].includes(result.state)
  const failures = result.buckets.filter((bucket) => ["failed", "conflict"].includes(bucket.status))
  const hasFailures = Boolean(
    result.errorDetail ||
    result.status === "failed" ||
    result.state === "failed" ||
    result.failedBuckets > 0 ||
    result.failedObjects > 0 ||
    result.failedBytes > 0 ||
    failures.length,
  )
  const percent =
    (typeof result.totalBuckets === "bigint" || Number.isSafeInteger(result.totalBuckets)) &&
    (typeof result.completedBuckets === "bigint" || Number.isSafeInteger(result.completedBuckets)) &&
    result.totalBuckets > 0 &&
    result.completedBuckets >= 0 &&
    result.completedBuckets <= result.totalBuckets
      ? Number((100n * BigInt(result.completedBuckets)) / BigInt(result.totalBuckets))
      : null
  return { running, hasFailures, failures, percent }
}

export function removalProblem(result: SiteReplicationRemoveResponse): string | null {
  if (result.errorDetail) return result.errorDetail
  const status = result.status.trim()
  if (
    status === "Requested site(s) were removed from cluster replication successfully." ||
    status.toLowerCase() === "success"
  )
    return null
  return status
}
