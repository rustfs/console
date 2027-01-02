import type {
  InspectObjectRequest,
  InspectObjectResponse,
  ModifyObjectTagsRequest,
  ModifyObjectTagsResponse,
  SearchObjectVersionsRequest,
  SearchObjectVersionsResponse,
} from "./admin-v5-contract"
import { checkPage, validBucket } from "./admin-listings"
import { listingTimestamp, parseUint64, readTags, sectionState, validEtag } from "./admin-values"

const utf8 = new TextEncoder()

export function objectRequestBody(
  bucket: string,
  input: (InspectObjectRequest | SearchObjectVersionsRequest) & { includeActions?: boolean; requestId?: string },
) {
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

type TagWriter = (
  request: ModifyObjectTagsRequest & { revision: string },
) => Promise<ModifyObjectTagsResponse & { revision?: string }>
type TagChange = Pick<ModifyObjectTagsRequest, "upsert" | "remove">
interface ObjectTags {
  values: ReturnType<typeof readTags>
  etag?: string
  modify?: (change: TagChange) => Promise<ObjectTags>
}

function mergedTags(values: ObjectTags["values"], { upsert = [], remove = [] }: TagChange) {
  if (
    !Array.isArray(upsert) ||
    !Array.isArray(remove) ||
    upsert.length > 10 ||
    remove.length > 10 ||
    !(upsert.length + remove.length)
  )
    throw new RangeError("Invalid object tag change")
  const allowed = (text: string, max: number) =>
    typeof text === "string" && text.length <= max && !/[^\p{L}\p{N}\p{Z}+=._:/@-]/u.test(text)
  const seen = new Set<string>()
  const merged = new Map(values.map(({ Key, Value }) => [Key, Value]))
  for (const key of remove) {
    if (!key || !allowed(key, 128) || seen.has(key)) throw new RangeError("Invalid removed tag")
    seen.add(key)
    merged.delete(key)
  }
  for (const tag of upsert) {
    if (!tag?.key || !allowed(tag.key, 128) || !allowed(tag.value, 256) || seen.has(tag.key))
      throw new RangeError("Invalid updated tag")
    seen.add(tag.key)
    merged.set(tag.key, tag.value)
  }
  if (merged.size > 10) throw new RangeError("Too many object tags")
  return merged
}

function objectTags(
  input: InspectObjectRequest,
  version: string | undefined,
  values: ObjectTags["values"],
  revision: string,
  etag?: string,
  write?: TagWriter,
): ObjectTags {
  if (!write || !etag) return { values, etag }
  return {
    values,
    etag,
    async modify({ upsert, remove }) {
      const expected = mergedTags(values, { upsert, remove })
      // Preserve a current-version selector. The inspected revision also pins the resolved version.
      const result = await write({
        object: input.object,
        ...(input.versionId !== undefined && { versionId: input.versionId }),
        revision,
        etag,
        ...(upsert?.length && { upsert }),
        ...(remove?.length && { remove }),
      })
      if (
        result?.object !== input.object ||
        result.versionId !== version ||
        !validEtag(result.etag) ||
        result.etag === etag
      )
        throw new Error("Invalid object tag receipt")
      const next = readTags(result.tags)
      if (next.length !== expected.size || next.some(({ Key, Value }) => expected.get(Key) !== Value))
        throw new Error("Unexpected object tag set")
      return objectTags(input, version, next, result.revision ?? revision, result.etag, write)
    },
  }
}

export function inspection(
  input: InspectObjectRequest,
  value: InspectObjectResponse & { objectLockEnabled?: boolean },
  writeTags?: TagWriter,
  partial = false,
) {
  if (
    value?.object !== input.object ||
    typeof value.revision !== "string" ||
    !value.revision ||
    (input.versionId !== undefined && value.versionId !== input.versionId) ||
    (value.versionId !== undefined && (typeof value.versionId !== "string" || !value.versionId))
  )
    throw new Error("Invalid object generation")
  const metadataState = value.metadata ? sectionState(value.metadata) : "UNAVAILABLE"
  const info = metadataState === "AVAILABLE" ? value.info : undefined
  if ((!info && (!partial || metadataState === "AVAILABLE")) || value.metadata?.stale)
    throw new Error("Unavailable object metadata")
  if (
    info?.userMetadata !== undefined &&
    (!info.userMetadata ||
      typeof info.userMetadata !== "object" ||
      Array.isArray(info.userMetadata) ||
      Object.values(info.userMetadata).some((field) => typeof field !== "string"))
  )
    throw new Error("Invalid user metadata")
  const metadata = {
    Key: value.object,
    VersionId: value.versionId,
    ...(info && {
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
    }),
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
    return objectTags(
      input,
      value.versionId,
      readTags(value.tagSet),
      value.revision,
      value.tags.etag,
      value.tags.canEdit === true ? writeTags : undefined,
    )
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
  return {
    metadata,
    metadataState,
    revision: value.revision,
    tags,
    legalHold,
    retention,
    canEditHold: value.legalHold?.canEdit,
    canEditRetention: value.retention?.canEdit,
    objectLockEnabled: value.objectLockEnabled,
  }
}

export type Inspection = ReturnType<typeof inspection>

export function versionPage(
  input: SearchObjectVersionsRequest,
  value: SearchObjectVersionsResponse & { headRevision?: string },
) {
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
      HeadRevision: value.headRevision,
      Revision: (row as { revision?: string }).revision,
      Actions: (row as { allowedActions?: string[] }).allowedActions,
      VersionId: row.versionId,
      IsLatest: row.latest,
      DeleteMarker: row.deleteMarker,
      LastModified: new Date(row.lastModified),
      Size: row.sizeBytes === undefined ? undefined : parseUint64(row.sizeBytes),
    }
  })
  return { rows, nextPageToken: value.nextPageToken }
}
