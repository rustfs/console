import type { ObjectMedia } from "./admin-object-client"
import type { CreateObjectZipDownloadRequest, CreateObjectZipDownloadResponse as ZipTicket } from "./admin-v5-contract"
import { validBucket } from "./admin-listings"

export interface ObjectZipDownloadRow {
  Key: string
  type: "prefix" | "object"
  VersionId?: string
}

export interface BuildObjectZipDownloadPayloadInput {
  bucket: string
  basePrefix: string
  rows: ObjectZipDownloadRow[]
}

export type ObjectZipCreator = (selection: BuildObjectZipDownloadPayloadInput) => Promise<ObjectMedia>

function sanitizeZipFilename(value: string) {
  const cleaned = value
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/^\.+$/, "")
    .replace(/^-+|-+$/g, "")

  return cleaned || "download"
}

export function getObjectZipDownloadFilename(bucket: string, basePrefix: string) {
  const normalizedPrefix = basePrefix.replace(/\/+$/g, "")
  const name = normalizedPrefix ? normalizedPrefix.split("/").pop() : bucket

  return `${sanitizeZipFilename(name || bucket || "download")}.zip`
}

const utf8 = new TextEncoder()

function safeName(value: string) {
  return (
    !/[\\\p{Cc}]/u.test(value) &&
    !/^[a-z]:/i.test(value) &&
    value.split("/").every((part) => part && part !== "." && part !== "..")
  )
}

export function objectZipSelection({
  bucket,
  basePrefix,
  rows,
}: BuildObjectZipDownloadPayloadInput): CreateObjectZipDownloadRequest {
  if (
    !validBucket(bucket) ||
    !rows.length ||
    rows.length > 1000 ||
    (basePrefix && (!basePrefix.endsWith("/") || !safeName(basePrefix.slice(0, -1))))
  )
    throw new Error("Invalid ZIP selection")
  const objects: NonNullable<CreateObjectZipDownloadRequest["objects"]> = []
  const prefixes: string[] = []
  const selected = new Set<string>()
  for (const { Key, type, VersionId } of rows) {
    if (!Key.startsWith(basePrefix) || utf8.encode(Key).length > 1024 || selected.has(Key))
      throw new Error("Invalid ZIP entry")
    selected.add(Key)
    if (type === "prefix" && Key.endsWith("/") && safeName(Key.slice(0, -1)) && VersionId === undefined) {
      prefixes.push(Key)
    } else if (type === "object" && safeName(Key.slice(basePrefix.length))) {
      if (
        VersionId !== undefined &&
        VersionId !== "null" &&
        (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(VersionId) ||
          VersionId === "00000000-0000-0000-0000-000000000000")
      )
        throw new Error("Invalid ZIP version")
      objects.push({ object: Key, ...(VersionId !== undefined && { versionId: VersionId }) })
    } else throw new Error("Invalid ZIP entry")
  }
  const fileName = getObjectZipDownloadFilename(bucket, basePrefix)
  return {
    bucket,
    basePrefix,
    ...(objects.length && { objects }),
    ...(prefixes.length && { prefixes }),
    ...(utf8.encode(fileName).length <= 255 && { fileName }),
  }
}

export function objectZipArtifact(requestId: string, value: ZipTicket) {
  const prefix = "/rustfs/admin/media/objectDownloads/zip-"
  if (
    value?.name !== "objectZipDownloads/" + requestId ||
    typeof value.expireTime !== "string" ||
    !(Date.parse(value.expireTime) > Date.now()) ||
    typeof value.artifact !== "string" ||
    !value.artifact.startsWith(prefix) ||
    !/^[A-Za-z0-9._-]+$/.test(value.artifact.slice(prefix.length))
  )
    throw new Error("Invalid or expired ZIP download")
  return { uri: value.artifact, expireTime: value.expireTime, contentType: "application/zip" }
}
