import type {
  InspectObjectRequest,
  InspectObjectResponse,
  SearchObjectVersionsRequest,
  SearchObjectVersionsResponse,
} from "./admin-v5-contract"
import { checkPage, validBucket } from "./admin-listings"
import { listingTimestamp, parseUint64, readTags, sectionState, validEtag } from "./admin-values"

const utf8 = new TextEncoder()

export function objectRequestBody(bucket: string, input: InspectObjectRequest | SearchObjectVersionsRequest) {
  if (
    !validBucket(bucket) ||
    typeof input.object !== "string" ||
    !input.object ||
    utf8.encode(input.object).length > 1024 ||
    ("versionId" in input && input.versionId !== undefined && !input.versionId) ||
    ("pageToken" in input && input.pageToken !== undefined && !input.pageToken) ||
    ("pageSize" in input &&
      input.pageSize !== undefined &&
      (!Number.isSafeInteger(input.pageSize) || input.pageSize < 0 || input.pageSize > 0xffff_ffff))
  )
    throw new Error("Invalid object request")
  const body = JSON.stringify(input)
  if (utf8.encode(body).length > 16384) throw new Error("Object request too large")
  return body
}

export function inspection(input: InspectObjectRequest, value: InspectObjectResponse) {
  if (
    value?.object !== input.object ||
    typeof value.revision !== "string" ||
    !value.revision ||
    (input.versionId !== undefined && value.versionId !== input.versionId) ||
    (value.versionId !== undefined && (typeof value.versionId !== "string" || !value.versionId))
  )
    throw new Error("Invalid object generation")
  const info = value.info
  if (sectionState(value.metadata) !== "AVAILABLE" || !info || value.metadata.stale)
    throw new Error("Unavailable object metadata")
  if (
    info.userMetadata !== undefined &&
    (!info.userMetadata ||
      typeof info.userMetadata !== "object" ||
      Array.isArray(info.userMetadata) ||
      Object.values(info.userMetadata).some((field) => typeof field !== "string"))
  )
    throw new Error("Invalid user metadata")
  const metadata = {
    Key: value.object,
    VersionId: value.versionId,
    ContentLength: parseUint64(info.sizeBytes),
    ContentType: info.contentType,
    ETag: info.contentEtag,
    LastModified: listingTimestamp(info.lastModified),
    Metadata: info.userMetadata,
    StorageClass: info.storageClass,
    CacheControl: info.cacheControl,
    ContentDisposition: info.contentDisposition,
    ContentEncoding: info.contentEncoding,
    ContentLanguage: info.contentLanguage,
    Expires: listingTimestamp(info.expiresAt),
  }

  // Failure to decode an optional section must not turn an unavailable value into an editable default.
  function section<T>(status: InspectObjectResponse["tags"], decode: () => T) {
    try {
      const state = sectionState(status)
      if (status.stale) throw new Error("Stale object section")
      return { state, data: state === "AVAILABLE" ? decode() : undefined }
    } catch {
      return { state: "UNAVAILABLE" as const, data: undefined }
    }
  }
  const tags = section(value.tags, () => {
    if (value.tags.etag === undefined ? value.tags.canEdit !== false : !validEtag(value.tags.etag))
      throw new Error("Invalid tag revision")
    return { values: readTags(value.tagSet), etag: value.tags.etag }
  })
  const legalHold = section(value.legalHold, () => {
    if (typeof value.legalHoldEnabled !== "boolean") throw new Error("Invalid legal hold")
    return value.legalHoldEnabled
  })
  const retention = section(value.retention, () => {
    const rule = value.retentionValue
    if (!rule || !["GOVERNANCE", "COMPLIANCE"].includes(rule.mode) || !listingTimestamp(rule.retainUntilTime))
      throw new Error("Invalid object retention")
    return rule
  })
  return { metadata, revision: value.revision, tags, legalHold, retention }
}

export type Inspection = ReturnType<typeof inspection>

export function versionPage(input: SearchObjectVersionsRequest, value: SearchObjectVersionsResponse) {
  if (!Array.isArray(value?.objectVersions)) throw new Error("Missing object versions")
  checkPage(
    { pageSize: input.pageSize || 50, pageToken: input.pageToken },
    value.objectVersions.length,
    value.nextPageToken,
  )
  const ids = new Set<string>()
  const rows = value.objectVersions.map((row, index) => {
    if (
      row?.object !== input.object ||
      typeof row.versionId !== "string" ||
      !row.versionId ||
      ids.has(row.versionId) ||
      typeof row.deleteMarker !== "boolean" ||
      typeof row.latest !== "boolean" ||
      (row.latest && (index !== 0 || input.pageToken !== undefined)) ||
      !listingTimestamp(row.lastModified) ||
      (row.deleteMarker && (row.sizeBytes !== undefined || row.contentEtag !== undefined))
    )
      throw new Error("Invalid object version")
    ids.add(row.versionId)
    return {
      Key: row.object,
      VersionId: row.versionId,
      IsLatest: row.latest,
      DeleteMarker: row.deleteMarker,
      LastModified: new Date(row.lastModified),
      Size: row.sizeBytes === undefined ? undefined : parseUint64(row.sizeBytes),
    }
  })
  return { rows, nextPageToken: value.nextPageToken }
}
