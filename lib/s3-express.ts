import {
  CreateBucketCommand,
  CreateSessionCommand,
  HeadBucketCommand,
  ListDirectoryBucketsCommand,
  PutObjectCommand,
  RenameObjectCommand,
  type Bucket,
  type CreateBucketCommandInput,
  type CreateBucketCommandOutput,
  type CreateSessionCommandOutput,
  type HeadBucketCommandOutput,
  type ListDirectoryBucketsCommandOutput,
  type PutObjectCommandOutput,
  type RenameObjectCommandOutput,
  type S3Client,
  type SessionMode,
} from "@aws-sdk/client-s3"

export type BucketKind = "general" | "directory"
export type S3ExpressCapabilityState = "supported" | "unsupported" | "unknown"

export const DIRECTORY_BUCKET_MIN_LENGTH = 3
export const DIRECTORY_BUCKET_MAX_LENGTH = 63
export const DIRECTORY_BUCKET_SUFFIX = "--x-s3"
export const ACCESS_POINT_ALIAS_SUFFIX = "--xa-s3"
export const MAX_APPEND_CHUNK_BYTES = 5 * 1024 * 1024 * 1024 // 5 GiB single append limit
export const MAX_APPEND_PARTS = 10_000
export const DIRECTORY_SESSION_TTL_SECONDS = 300 // 5 minutes per S3 Express specification
export const CLIENT_TOKEN_MIN_LENGTH = 1
export const CLIENT_TOKEN_MAX_LENGTH = 64

export const CAP_S3_EXPRESS_DIRECTORY_READ_V1 = "CAP_S3_EXPRESS_DIRECTORY_READ_V1"
export const CAP_S3_EXPRESS_DIRECTORY_WRITE_V1 = "CAP_S3_EXPRESS_DIRECTORY_WRITE_V1"
export const DEFAULT_RUSTFS_ACCOUNT_ID = "123456789012"

interface S3ExpressMiddlewareClient {
  middlewareStack: {
    addRelativeTo: (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      mw: any,
      opts: { name: string; relation: "before" | "after"; toMiddleware: string; override?: boolean },
    ) => void
  }
}

export function normalizeS3ExpressPath(path: string): string {
  return path.replace(/^(\/[^/]+--x(?:a)?-s3)\/\/(.*)$/, (_, b: string, rest: string) => (rest ? `${b}/${rest}` : b))
}

export function addS3ExpressPathMiddleware(client: S3ExpressMiddlewareClient): void {
  client.middlewareStack.addRelativeTo(
    (next: (args: { request?: { path?: string } & Record<string, unknown> }) => Promise<unknown>) =>
      async (args: { request?: { path?: string } & Record<string, unknown> }) => {
        const request = args?.request
        if (request && typeof request.path === "string") {
          request.path = normalizeS3ExpressPath(request.path)
        }
        return next(args)
      },
    {
      name: "normalizeS3ExpressPath",
      relation: "before",
      toMiddleware: "awsAuthMiddleware",
      override: true,
    },
  )
}

const BUCKET_KIND_CACHE_MS = 30_000

export interface CachedBucketKindInfo {
  bucketKind: BucketKind
  zoneId?: string
  bucketArn?: string
  bucketRegion?: string
  updatedAt: number
}

const bucketKindCache = new Map<string, CachedBucketKindInfo>()

export function primeBucketKindCache(
  entries: Array<{ Name: string; bucketKind: BucketKind; zoneId?: string; bucketArn?: string; BucketRegion?: string }>,
) {
  const now = Date.now()
  for (const entry of entries) {
    if (!entry.Name) continue
    bucketKindCache.set(entry.Name, {
      bucketKind: entry.bucketKind,
      zoneId: entry.zoneId,
      bucketArn: entry.bucketArn,
      bucketRegion: entry.BucketRegion,
      updatedAt: now,
    })
  }
}

export function clearBucketKindCache(bucketName?: string) {
  if (bucketName) {
    bucketKindCache.delete(bucketName)
  } else {
    bucketKindCache.clear()
  }
}

export function getCachedBucketKind(bucketName: string): CachedBucketKindInfo | undefined {
  const cached = bucketKindCache.get(bucketName)
  if (!cached) return undefined
  if (Date.now() - cached.updatedAt > BUCKET_KIND_CACHE_MS) {
    bucketKindCache.delete(bucketName)
    return undefined
  }
  return cached
}

const DIRECTORY_BUCKET_NAME_REGEX = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)--([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)--x-s3$/
const ACCESS_POINT_ALIAS_REGEX = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)--([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)--xa-s3$/
const ZONE_ID_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])$/
const RESERVED_BUCKET_PREFIXES = ["xn--", "sthree-", "amzn-s3-demo-"] as const
const UPPERCASE_REGEX = /[A-Z]/
const INVALID_DIRECTORY_CHAR_REGEX = /[^a-z0-9-]/
const VISIBLE_ASCII_REGEX = /^[\x21-\x7e]{1,64}$/

export interface ParsedDirectoryBucketName {
  baseName: string
  zoneId: string
  fullName: string
}

export interface ParsedAccessPointAlias {
  baseName: string
  zoneId: string
  alias: string
}

export interface S3ExpressZonePool {
  zoneId: string
  poolIds: string[]
  available: boolean
  region?: string
  drivesCount?: number
  status?: string
}

export interface S3ExpressCapabilities {
  accountId?: string
  readEnabled: boolean
  writeEnabled: boolean
  readState: S3ExpressCapabilityState
  writeState: S3ExpressCapabilityState
  supported: boolean
  canCreateDirectoryBuckets: boolean
  reason?: string
  zones: S3ExpressZonePool[]
  source: "runtime-capabilities" | "system-info" | "fallback"
}

export interface MergedBucketRecord {
  Name: string
  CreationDate?: Date | string
  BucketRegion?: string
  bucketKind: BucketKind
  zoneId?: string
  bucketArn?: string
  dataRedundancy?: string
  legacyExpressSuffix?: boolean
}

export interface S3ExpressSessionSummary {
  bucket: string
  mode: "ReadWrite" | "ReadOnly"
  accessKeyIdPrefix: string
  expiration?: string
  isExpired: boolean
  remainingSeconds: number
  serverSideEncryption?: string
}

export interface RedactedSessionCredentials {
  readonly accessKeyIdPrefix: string
  readonly expiration?: Date
  readonly hasSessionToken: boolean
  toJSON(): string
  toString(): string
}

export interface S3ExpressSessionInspection {
  summary: S3ExpressSessionSummary
  credentialsMeta: RedactedSessionCredentials
}

export type ExpressObjectErrorKind =
  | "invalidWriteOffset"
  | "tooManyParts"
  | "preconditionFailed"
  | "idempotentMismatch"
  | "accessDenied"
  | "encryptionMismatch"
  | "unsupported"
  | "unknown"

export interface S3ExpressPolicyTemplate {
  id: "directory-readonly" | "directory-readwrite" | "directory-control-admin"
  labelKey: string
  descriptionKey: string
  policy: {
    Version: "2012-10-17"
    Statement: Array<{
      Sid: string
      Effect: "Allow"
      Action: string[]
      Resource: string[]
      Condition?: Record<string, Record<string, string>>
    }>
  }
}

export const S3_EXPRESS_POLICY_TEMPLATES: readonly S3ExpressPolicyTemplate[] = [
  {
    id: "directory-readonly",
    labelKey: "S3 Express Directory ReadOnly",
    descriptionKey: "Grants read-only session access and directory bucket listing.",
    policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "S3ExpressDirectoryList",
          Effect: "Allow",
          Action: [
            "s3express:ListAllMyDirectoryBuckets",
            "s3express:GetBucketPolicy",
            "s3express:GetEncryptionConfiguration",
            "s3express:GetLifecycleConfiguration",
          ],
          Resource: ["arn:aws:s3express:*:*:bucket/*"],
        },
        {
          Sid: "S3ExpressReadOnlySession",
          Effect: "Allow",
          Action: ["s3express:CreateSession"],
          Resource: ["arn:aws:s3express:*:*:bucket/*--x-s3"],
          Condition: {
            StringEquals: {
              "s3express:SessionMode": "ReadOnly",
            },
          },
        },
      ],
    },
  },
  {
    id: "directory-readwrite",
    labelKey: "S3 Express Directory ReadWrite",
    descriptionKey: "Grants read-write session access, object append/rename, and directory bucket management.",
    policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "S3ExpressBucketLifecycle",
          Effect: "Allow",
          Action: [
            "s3express:ListAllMyDirectoryBuckets",
            "s3express:CreateBucket",
            "s3express:DeleteBucket",
            "s3express:GetBucketPolicy",
            "s3express:PutBucketPolicy",
            "s3express:DeleteBucketPolicy",
            "s3express:GetEncryptionConfiguration",
            "s3express:PutEncryptionConfiguration",
            "s3express:GetLifecycleConfiguration",
            "s3express:PutLifecycleConfiguration",
          ],
          Resource: ["arn:aws:s3express:*:*:bucket/*--x-s3"],
        },
        {
          Sid: "S3ExpressReadWriteSession",
          Effect: "Allow",
          Action: ["s3express:CreateSession"],
          Resource: ["arn:aws:s3express:*:*:bucket/*--x-s3"],
          Condition: {
            StringEquals: {
              "s3express:SessionMode": "ReadWrite",
            },
          },
        },
      ],
    },
  },
  {
    id: "directory-control-admin",
    labelKey: "S3 Express Control Admin",
    descriptionKey: "Grants full S3 Express directory bucket, access point, scope, and resource tag administration.",
    policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "S3ExpressFullAdmin",
          Effect: "Allow",
          Action: ["s3express:*"],
          Resource: ["arn:aws:s3express:*:*:bucket/*", "arn:aws:s3express:*:*:accesspoint/*"],
        },
      ],
    },
  },
] as const

export function isValidZoneId(zoneId: string): boolean {
  const trimmed = zoneId.trim()
  if (!trimmed || trimmed.includes("--")) return false
  return ZONE_ID_REGEX.test(trimmed)
}

export function buildDirectoryBucketName(baseName: string, zoneId: string): string {
  const cleanBase = baseName.trim()
  const cleanZone = zoneId.trim()
  if (!cleanBase || !cleanZone) return ""
  return `${cleanBase}--${cleanZone}${DIRECTORY_BUCKET_SUFFIX}`
}

export function parseDirectoryBucketName(name: string): ParsedDirectoryBucketName | null {
  const trimmed = name.trim()
  if (trimmed.length < DIRECTORY_BUCKET_MIN_LENGTH || trimmed.length > DIRECTORY_BUCKET_MAX_LENGTH) {
    return null
  }
  const match = DIRECTORY_BUCKET_NAME_REGEX.exec(trimmed)
  if (!match) return null
  const [, baseName, zoneId] = match
  if (!baseName || !zoneId || !isValidZoneId(zoneId)) return null
  if (baseName.includes("--")) return null
  return { baseName, zoneId, fullName: trimmed }
}

export function getDirectoryBucketNameError(fullName: string): string | null {
  const trimmed = fullName.trim()
  if (trimmed.length < DIRECTORY_BUCKET_MIN_LENGTH || trimmed.length > DIRECTORY_BUCKET_MAX_LENGTH) {
    return "Directory bucket names must be 3-63 characters long"
  }
  if (UPPERCASE_REGEX.test(trimmed)) {
    return "Directory bucket names must not contain uppercase letters"
  }
  if (INVALID_DIRECTORY_CHAR_REGEX.test(trimmed)) {
    return "Directory bucket names can only contain lowercase letters (a-z), digits, and hyphens"
  }
  if (!/^[a-z0-9]/.test(trimmed) || !/[a-z0-9]$/.test(trimmed)) {
    return "Directory bucket names must start and end with a lowercase letter or digit"
  }
  if (RESERVED_BUCKET_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
    return "Directory bucket names cannot start with reserved prefixes"
  }
  if (!trimmed.endsWith(DIRECTORY_BUCKET_SUFFIX)) {
    return "Directory bucket names must follow the <base>--<az-id>--x-s3 format"
  }
  const parsed = parseDirectoryBucketName(trimmed)
  if (!parsed) {
    return "Directory bucket names must follow the <base>--<az-id>--x-s3 format"
  }
  return null
}

export function getDirectoryBucketBaseNameError(baseName: string, zoneId: string): string | null {
  const cleanBase = baseName.trim()
  const cleanZone = zoneId.trim()
  if (!cleanZone) {
    return "Please select an Availability Zone"
  }
  if (!isValidZoneId(cleanZone)) {
    return "Invalid Availability Zone ID"
  }
  if (!cleanBase) {
    return "Please enter a bucket base name"
  }
  if (UPPERCASE_REGEX.test(cleanBase)) {
    return "Directory bucket names must not contain uppercase letters"
  }
  if (INVALID_DIRECTORY_CHAR_REGEX.test(cleanBase)) {
    return "Directory bucket names can only contain lowercase letters (a-z), digits, and hyphens"
  }
  if (cleanBase.includes("--")) {
    return "Bucket base name cannot contain consecutive double hyphens"
  }
  if (!/^[a-z0-9]/.test(cleanBase) || !/[a-z0-9]$/.test(cleanBase)) {
    return "Directory bucket names must start and end with a lowercase letter or digit"
  }
  if (RESERVED_BUCKET_PREFIXES.some((prefix) => cleanBase.startsWith(prefix))) {
    return "Directory bucket names cannot start with reserved prefixes"
  }
  const fullName = buildDirectoryBucketName(cleanBase, cleanZone)
  return getDirectoryBucketNameError(fullName)
}

export function isValidDirectoryBucketName(fullName: string): boolean {
  return getDirectoryBucketNameError(fullName) === null
}

export function buildAccessPointAlias(baseName: string, zoneId: string): string {
  const cleanBase = baseName.trim()
  const cleanZone = zoneId.trim()
  if (!cleanBase || !cleanZone) return ""
  return `${cleanBase}--${cleanZone}${ACCESS_POINT_ALIAS_SUFFIX}`
}

export function parseAccessPointAlias(alias: string): ParsedAccessPointAlias | null {
  const trimmed = alias.trim()
  if (trimmed.length < 3 || trimmed.length > 63) return null
  const match = ACCESS_POINT_ALIAS_REGEX.exec(trimmed)
  if (!match) return null
  const [, baseName, zoneId] = match
  if (!baseName || !zoneId || !isValidZoneId(zoneId) || baseName.includes("--")) return null
  return { baseName, zoneId, alias: trimmed }
}

export function isValidAccessPointAlias(alias: string, expectedZoneId?: string): boolean {
  const parsed = parseAccessPointAlias(alias)
  if (!parsed) return false
  if (expectedZoneId && parsed.zoneId !== expectedZoneId.trim()) return false
  return true
}

export function buildDirectoryBucketArn(
  bucketName: string,
  region = "us-east-1",
  accountId = DEFAULT_RUSTFS_ACCOUNT_ID,
): string {
  return `arn:aws:s3express:${region}:${accountId}:bucket/${bucketName.trim()}`
}

export function parseS3ExpressArn(arn?: string): {
  region?: string
  accountId?: string
  resourceType: "bucket" | "accesspoint"
  resourceName: string
} | null {
  if (!arn) return null
  const match = /^arn:[^:]+:s3express:([^:]*):([^:]*):(bucket|accesspoint)\/(.+)$/.exec(arn.trim())
  if (!match) return null
  const region = match[1]?.trim()
  const accountId = match[2]?.trim()
  return {
    ...(region && region !== "*" ? { region } : {}),
    ...(accountId && accountId !== "*" ? { accountId } : {}),
    resourceType: match[3] as "bucket" | "accesspoint",
    resourceName: match[4],
  }
}

export function isValidClientToken(token: string): boolean {
  return (
    token.length >= CLIENT_TOKEN_MIN_LENGTH &&
    token.length <= CLIENT_TOKEN_MAX_LENGTH &&
    VISIBLE_ASCII_REGEX.test(token)
  )
}

export function encodeDirectoryRenameSource(sourceKey: string): string {
  return "/" + sourceKey.split("/").map(encodeURIComponent).join("/")
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {}
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : ""
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function parseCapabilityFlag(value: unknown): S3ExpressCapabilityState {
  if (typeof value === "boolean") {
    return value ? "supported" : "unsupported"
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase()
    if (["supported", "enabled", "active", "true", "ready", "available"].includes(normalized)) {
      return "supported"
    }
    if (["unsupported", "disabled", "false", "unavailable", "denied", "off"].includes(normalized)) {
      return "unsupported"
    }
    return "unknown"
  }
  if (value && typeof value === "object") {
    const record = asRecord(value)
    if (record.state !== undefined) return parseCapabilityFlag(record.state)
    if (record.status !== undefined) return parseCapabilityFlag(record.status)
    if (record.enabled !== undefined) return parseCapabilityFlag(record.enabled)
    if (record.supported !== undefined) return parseCapabilityFlag(record.supported)
  }
  return "unknown"
}

function extractZonesFromList(raw: unknown): S3ExpressZonePool[] {
  const zones = new Map<string, S3ExpressZonePool>()

  const upsert = (
    zoneId: string,
    poolIds: string[],
    available: boolean,
    region?: string,
    drivesCount?: number,
    status?: string,
  ) => {
    const id = zoneId.trim()
    if (!id) return
    const existing = zones.get(id)
    if (!existing) {
      zones.set(id, {
        zoneId: id,
        poolIds: Array.from(new Set(poolIds.filter(Boolean))),
        available,
        ...(region ? { region } : {}),
        ...(typeof drivesCount === "number" ? { drivesCount } : {}),
        ...(status ? { status } : {}),
      })
      return
    }
    existing.poolIds = Array.from(new Set([...existing.poolIds, ...poolIds.filter(Boolean)]))
    existing.available = existing.available || available
    if (!existing.region && region) existing.region = region
    if (typeof drivesCount === "number") {
      existing.drivesCount = (existing.drivesCount ?? 0) + drivesCount
    }
    if (!existing.status && status) existing.status = status
  }

  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === "string") {
        upsert(entry, [], true)
        continue
      }
      const record = asRecord(entry)
      const zoneId = asString(
        record.zone_id ??
          record.zoneId ??
          record.availability_zone ??
          record.availabilityZone ??
          record.location_name ??
          record.locationName ??
          record.zone ??
          record.name ??
          record.id,
      )
      if (!zoneId) continue
      const poolIds = [
        ...asArray(record.pool_ids ?? record.poolIds ?? record.pools).map((item) => {
          if (typeof item === "string" || typeof item === "number") return String(item)
          const poolRec = asRecord(item)
          return (
            asString(poolRec.id ?? poolRec.pool_id ?? poolRec.poolId ?? poolRec.uuid ?? poolRec.name) ||
            (typeof poolRec.pool_index === "number" ? String(poolRec.pool_index) : "")
          )
        }),
        ...asArray(record.pool_indices ?? record.poolIndices).map((item) =>
          typeof item === "string" || typeof item === "number" ? String(item) : "",
        ),
        ...asArray(record.pool_uuids ?? record.poolUuids).map((item) =>
          typeof item === "string" || typeof item === "number" ? String(item) : "",
        ),
        ...(record.pool_id !== undefined ? [String(record.pool_id)] : []),
        ...(record.poolId !== undefined ? [String(record.poolId)] : []),
        ...(record.pool_index !== undefined ? [String(record.pool_index)] : []),
      ].filter(Boolean)
      const status = asString(record.status ?? record.state)
      const available =
        typeof record.available === "boolean"
          ? record.available
          : typeof record.enabled === "boolean"
            ? record.enabled
            : status
              ? !["offline", "unavailable", "decommissioned", "disabled", "draining"].includes(status.toLowerCase())
              : true
      const region = asString(record.region ?? record.Region)
      const drivesCount =
        typeof record.drives_count === "number"
          ? record.drives_count
          : typeof record.drivesCount === "number"
            ? record.drivesCount
            : Array.isArray(record.drives)
              ? record.drives.length
              : undefined
      upsert(zoneId, poolIds, available, region || undefined, drivesCount, status || undefined)
    }
  } else if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(asRecord(raw))) {
      if (!key) continue
      if (Array.isArray(value)) {
        const poolIds = value.map((item) => String(item)).filter(Boolean)
        upsert(key, poolIds, poolIds.length > 0)
      } else if (value && typeof value === "object") {
        const rec = asRecord(value)
        const poolIds = [
          ...asArray(rec.pool_ids ?? rec.poolIds ?? rec.pools),
          ...asArray(rec.pool_indices ?? rec.poolIndices),
          ...asArray(rec.pool_uuids ?? rec.poolUuids),
        ]
          .map((item) => (typeof item === "string" || typeof item === "number" ? String(item) : ""))
          .filter(Boolean)
        const status = asString(rec.status ?? rec.state)
        const available =
          typeof rec.available === "boolean"
            ? rec.available
            : status
              ? !["offline", "unavailable", "decommissioned", "disabled"].includes(status.toLowerCase())
              : true
        upsert(key, poolIds, available, asString(rec.region) || undefined, undefined, status || undefined)
      } else if (typeof value === "string") {
        upsert(key, [value], true)
      }
    }
  }

  return Array.from(zones.values()).sort((a, b) => a.zoneId.localeCompare(b.zoneId))
}

function mergeZonePools(...lists: S3ExpressZonePool[][]): S3ExpressZonePool[] {
  const merged = new Map<string, S3ExpressZonePool>()
  for (const list of lists) {
    for (const item of list) {
      const existing = merged.get(item.zoneId)
      if (!existing) {
        merged.set(item.zoneId, { ...item, poolIds: [...item.poolIds] })
      } else {
        existing.poolIds = Array.from(new Set([...existing.poolIds, ...item.poolIds]))
        existing.available = existing.available || item.available
        if (!existing.region && item.region) existing.region = item.region
        if (!existing.status && item.status) existing.status = item.status
        if (existing.drivesCount === undefined && item.drivesCount !== undefined) {
          existing.drivesCount = item.drivesCount
        }
      }
    }
  }
  return Array.from(merged.values()).sort((a, b) => a.zoneId.localeCompare(b.zoneId))
}

export function extractZonesFromSystemInfo(systemInfo: unknown): S3ExpressZonePool[] {
  const root = asRecord(systemInfo)
  const info = asRecord(root.info ?? root.Info ?? root)
  const backend = asRecord(info.backend ?? info.Backend)
  const express = asRecord(info.s3_express ?? info.s3Express ?? root.s3_express ?? root.s3Express)

  const fromExplicitZones = extractZonesFromList(
    express.zones ??
      express.zone_pools ??
      express.zonePools ??
      info.zones ??
      info.zone_pools ??
      info.zonePools ??
      info.availability_zones ??
      info.availabilityZones ??
      backend.zones ??
      backend.zone_pools ??
      backend.zonePools ??
      root.zones ??
      root.zone_pools,
  )

  const pools = asArray(info.pools ?? info.Pools ?? backend.pools ?? backend.Pools ?? root.pools)
  const fromPools: S3ExpressZonePool[] = []
  for (let i = 0; i < pools.length; i += 1) {
    const pool = asRecord(pools[i])
    const zoneId = asString(
      pool.zone_id ?? pool.zoneId ?? pool.availability_zone ?? pool.availabilityZone ?? pool.zone ?? pool.location_name,
    )
    if (!zoneId) continue
    const poolId = String(pool.id ?? pool.pool_id ?? pool.poolId ?? pool.pool_index ?? pool.index ?? i)
    const status = asString(pool.status ?? pool.state)
    const available = status ? !["offline", "decommissioned", "disabled"].includes(status.toLowerCase()) : true
    const poolRegion = asString(pool.region ?? info.region)
    fromPools.push({
      zoneId,
      poolIds: [poolId],
      available,
      ...(poolRegion ? { region: poolRegion } : {}),
      ...(status ? { status } : {}),
    })
  }

  const servers = asArray(info.servers ?? info.Servers)
  const fromServers: S3ExpressZonePool[] = []
  for (const server of servers) {
    const srv = asRecord(server)
    const zoneId = asString(srv.zone_id ?? srv.zoneId ?? srv.availability_zone ?? srv.availabilityZone ?? srv.zone)
    if (!zoneId) continue
    const poolId = String(srv.pool_index ?? srv.poolIndex ?? srv.pool_id ?? srv.poolId ?? "0")
    const srvState = asString(srv.state ?? srv.State).toLowerCase()
    const drivesCount = Array.isArray(srv.drives ?? srv.Drives) ? asArray(srv.drives ?? srv.Drives).length : undefined
    fromServers.push({
      zoneId,
      poolIds: [poolId],
      available: srvState !== "offline",
      ...(drivesCount !== undefined ? { drivesCount } : {}),
      ...(srvState ? { status: srvState } : {}),
    })
  }

  return mergeZonePools(fromExplicitZones, fromPools, fromServers)
}

export function normalizeS3ExpressCapabilities(
  capabilitiesPayload: unknown,
  systemInfoPayload?: unknown,
): S3ExpressCapabilities {
  const root = asRecord(capabilitiesPayload)
  const expressBlock = asRecord(
    root.s3_express ?? root.s3Express ?? root.express ?? root.directory_buckets ?? root.directoryBuckets,
  )
  const capList = asArray(root.capabilities ?? root.Capabilities ?? expressBlock.capabilities).map((v) => String(v))
  const capMap = asRecord(root.capability_states ?? root.capabilityStates ?? expressBlock.capability_states)

  const readCandidates = [
    expressBlock[CAP_S3_EXPRESS_DIRECTORY_READ_V1],
    capMap[CAP_S3_EXPRESS_DIRECTORY_READ_V1],
    expressBlock.directory_read_v1,
    expressBlock.directoryReadV1,
    expressBlock.directory_read,
    expressBlock.directoryRead,
    expressBlock.read,
    capList.includes(CAP_S3_EXPRESS_DIRECTORY_READ_V1) ? true : undefined,
    expressBlock.status,
  ]
  const writeCandidates = [
    expressBlock[CAP_S3_EXPRESS_DIRECTORY_WRITE_V1],
    capMap[CAP_S3_EXPRESS_DIRECTORY_WRITE_V1],
    expressBlock.directory_write_v1,
    expressBlock.directoryWriteV1,
    expressBlock.directory_write,
    expressBlock.directoryWrite,
    expressBlock.write,
    capList.includes(CAP_S3_EXPRESS_DIRECTORY_WRITE_V1) ? true : undefined,
    expressBlock.status,
  ]

  let readState: S3ExpressCapabilityState = "unsupported"
  for (const candidate of readCandidates) {
    if (candidate === undefined) continue
    const parsed = parseCapabilityFlag(candidate)
    if (parsed !== "unknown") {
      readState = parsed
      break
    }
  }

  let writeState: S3ExpressCapabilityState = "unsupported"
  for (const candidate of writeCandidates) {
    if (candidate === undefined) continue
    const parsed = parseCapabilityFlag(candidate)
    if (parsed !== "unknown") {
      writeState = parsed
      break
    }
  }

  // Check feature fields list format consistent with runtime-capabilities.ts
  const fields = asArray(expressBlock.fields)
  for (const rawField of fields) {
    const field = asRecord(rawField)
    const name = asString(field.name)
    if (name === CAP_S3_EXPRESS_DIRECTORY_READ_V1) {
      readState = parseCapabilityFlag(field.state)
    } else if (name === CAP_S3_EXPRESS_DIRECTORY_WRITE_V1) {
      writeState = parseCapabilityFlag(field.state)
    }
  }

  const capZones = extractZonesFromList(
    expressBlock.zones ??
      expressBlock.zone_pools ??
      expressBlock.zonePools ??
      expressBlock.availability_zones ??
      root.availability_zones ??
      root.zone_pools,
  )
  const fallbackAvailableZones = extractZonesFromList(
    expressBlock.available_zones ?? expressBlock.availableZones ?? root.available_zones,
  )
  const infoZones = systemInfoPayload ? extractZonesFromSystemInfo(systemInfoPayload) : []
  const zones = mergeZonePools(capZones, fallbackAvailableZones, infoZones)

  const readEnabled = readState === "supported"
  const writeEnabled = writeState === "supported"
  const hasExpressBlock = Object.keys(expressBlock).length > 0 || capList.length > 0 || Object.keys(capMap).length > 0

  const rawAccountId = asString(expressBlock.account_id ?? expressBlock.accountId ?? root.account_id ?? root.accountId)
  const statusRecord = asRecord(expressBlock.status)
  const explicitReason = asString(expressBlock.reason ?? statusRecord.reason)
  const reason =
    explicitReason ||
    (!hasExpressBlock
      ? "S3 Express One Zone capabilities are not reported by this server."
      : !writeEnabled
        ? "S3 Express One Zone write capability is disabled or cluster is in a mixed-version state."
        : undefined)

  return {
    ...(rawAccountId ? { accountId: rawAccountId } : {}),
    readEnabled,
    writeEnabled,
    readState,
    writeState,
    supported: readEnabled || writeEnabled,
    canCreateDirectoryBuckets: writeEnabled,
    ...(reason ? { reason } : {}),
    zones,
    source: hasExpressBlock ? "runtime-capabilities" : infoZones.length > 0 ? "system-info" : "fallback",
  }
}

export function createDirectoryBucketCommandInput(params: {
  bucket: string
  zoneId: string
}): CreateBucketCommandInput {
  const bucket = params.bucket.trim()
  const zoneId = params.zoneId.trim()
  const nameError = getDirectoryBucketNameError(bucket)
  if (nameError) {
    throw new Error(nameError)
  }
  const parsed = parseDirectoryBucketName(bucket)
  if (!parsed || parsed.zoneId !== zoneId) {
    throw new Error("Directory bucket name suffix must match the selected Availability Zone")
  }
  return {
    Bucket: bucket,
    CreateBucketConfiguration: {
      Location: {
        Type: "AvailabilityZone",
        Name: zoneId,
      },
      Bucket: {
        DataRedundancy: "SingleAvailabilityZone",
        Type: "Directory",
      },
    },
  }
}

export async function createDirectoryBucket(
  client: S3Client,
  params: { bucket: string; zoneId: string },
): Promise<CreateBucketCommandOutput> {
  const input = createDirectoryBucketCommandInput(params)
  return client.send(new CreateBucketCommand(input))
}

export function isDirectoryBucketListUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const err = error as {
    $metadata?: { httpStatusCode?: number }
    Code?: string
    code?: string
    name?: string
    message?: string
  }
  const status = err.$metadata?.httpStatusCode
  if (status === 404 || status === 405 || status === 501) return true
  const code = `${err.Code ?? err.code ?? err.name ?? ""}`.toLowerCase()
  return (
    code === "notimplemented" ||
    code === "methodnotallowed" ||
    code === "invalidrequest" ||
    code === "nosuchbucket" ||
    code === "xnotimplemented"
  )
}

export async function listAllDirectoryBuckets(
  send: (command: ListDirectoryBucketsCommand) => Promise<ListDirectoryBucketsCommandOutput>,
): Promise<ListDirectoryBucketsCommandOutput> {
  const buckets = new Map<string, Bucket>()
  const tokens = new Set<string>()
  const fetchPage = (token?: string) =>
    send(new ListDirectoryBucketsCommand({ MaxDirectoryBuckets: 1000, ContinuationToken: token }))
  let page = await fetchPage()
  const firstPage = page

  for (;;) {
    for (const bucket of page.Buckets ?? []) {
      if (bucket.Name) buckets.set(bucket.Name, bucket)
    }
    const next = page.ContinuationToken
    if (!next) {
      return { ...firstPage, Buckets: [...buckets.values()], ContinuationToken: undefined }
    }
    if (tokens.has(next)) {
      throw new Error("ListDirectoryBuckets returned a repeated continuation token")
    }
    tokens.add(next)
    page = await fetchPage(next)
  }
}

export function mergeGeneralAndDirectoryBuckets(
  generalBuckets: Bucket[],
  directoryBuckets: Bucket[],
  options?: { region?: string; accountId?: string },
): MergedBucketRecord[] {
  const merged = new Map<string, MergedBucketRecord>()

  // Legacy general-purpose buckets (even if named with --<az>--x-s3) ALWAYS stay General Purpose!
  for (const bucket of generalBuckets) {
    const name = bucket.Name?.trim()
    if (!name) continue
    const parsedLegacy = parseDirectoryBucketName(name)
    merged.set(name, {
      Name: name,
      CreationDate: bucket.CreationDate,
      BucketRegion: bucket.BucketRegion,
      bucketKind: "general",
      ...(parsedLegacy ? { legacyExpressSuffix: true } : {}),
    })
  }

  for (const bucket of directoryBuckets) {
    const name = bucket.Name?.trim()
    if (!name) continue
    // Do not overwrite a legacy general-purpose bucket if it already exists in ListBuckets.
    if (merged.has(name)) continue
    const parsed = parseDirectoryBucketName(name)
    const bucketWithArn = bucket as Bucket & { BucketArn?: string }
    const region = bucket.BucketRegion || options?.region || "us-east-1"
    merged.set(name, {
      Name: name,
      CreationDate: bucket.CreationDate,
      BucketRegion: bucket.BucketRegion,
      bucketKind: "directory",
      zoneId: parsed?.zoneId,
      bucketArn: bucketWithArn.BucketArn || buildDirectoryBucketArn(name, region, options?.accountId),
      dataRedundancy: "SingleAvailabilityZone",
    })
  }

  return Array.from(merged.values()).sort((a, b) => a.Name.localeCompare(b.Name))
}

export function detectBucketKindFromHead(headResult: HeadBucketCommandOutput | null | undefined): {
  bucketKind: BucketKind
  zoneId?: string
  bucketArn?: string
  bucketRegion?: string
} {
  if (!headResult) {
    return { bucketKind: "general" }
  }
  const isDirectory =
    headResult.BucketLocationType === "AvailabilityZone" ||
    Boolean(headResult.BucketLocationName) ||
    Boolean(headResult.BucketArn?.includes(":s3express:"))

  if (!isDirectory) {
    return {
      bucketKind: "general",
      bucketRegion: headResult.BucketRegion,
    }
  }

  return {
    bucketKind: "directory",
    zoneId: headResult.BucketLocationName,
    bucketArn: headResult.BucketArn,
    bucketRegion: headResult.BucketRegion,
  }
}

export async function inspectBucketKind(
  client: S3Client,
  bucket: string,
): Promise<{ bucketKind: BucketKind; zoneId?: string; bucketArn?: string; bucketRegion?: string }> {
  const head = await client.send(new HeadBucketCommand({ Bucket: bucket }))
  return detectBucketKindFromHead(head)
}

export function summarizeExpressSession(
  bucket: string,
  output: CreateSessionCommandOutput,
  requestedMode?: SessionMode,
  nowMs = Date.now(),
): S3ExpressSessionInspection {
  const creds = output.Credentials
  const rawAccessKey = creds?.AccessKeyId ?? ""
  const accessKeyIdPrefix = rawAccessKey ? `${rawAccessKey.slice(0, 6)}...` : "unknown"
  const expirationDate =
    creds?.Expiration instanceof Date ? creds.Expiration : creds?.Expiration ? new Date(creds.Expiration) : undefined
  const expirationMs = expirationDate ? expirationDate.getTime() : NaN
  const remainingSeconds = Number.isFinite(expirationMs) ? Math.max(0, Math.floor((expirationMs - nowMs) / 1000)) : 0
  const isExpired = Number.isFinite(expirationMs) ? remainingSeconds <= 0 : false
  const mode: "ReadWrite" | "ReadOnly" = requestedMode === "ReadOnly" ? "ReadOnly" : "ReadWrite"

  const summary: S3ExpressSessionSummary = {
    bucket,
    mode,
    accessKeyIdPrefix,
    expiration: expirationDate && Number.isFinite(expirationMs) ? expirationDate.toISOString() : undefined,
    isExpired,
    remainingSeconds,
    serverSideEncryption: output.ServerSideEncryption,
  }

  const credentialsMeta: RedactedSessionCredentials = {
    accessKeyIdPrefix,
    expiration: expirationDate,
    hasSessionToken: Boolean(creds?.SessionToken),
    toJSON() {
      return "[REDACTED_S3_EXPRESS_SESSION]"
    },
    toString() {
      return "[REDACTED_S3_EXPRESS_SESSION]"
    },
  }

  return { summary, credentialsMeta }
}

export async function createExpressSession(
  client: S3Client,
  bucket: string,
  sessionMode?: SessionMode,
): Promise<S3ExpressSessionInspection> {
  const response = await client.send(
    new CreateSessionCommand({
      Bucket: bucket,
      ...(sessionMode ? { SessionMode: sessionMode } : {}),
    }),
  )
  return summarizeExpressSession(bucket, response, sessionMode)
}

export interface RenameDirectoryObjectParams {
  bucket: string
  sourceKey: string
  targetKey: string
  ifNoneMatch?: string
  ifMatch?: string
  sourceIfMatch?: string
  sourceIfNoneMatch?: string
  clientToken?: string
}

export function createRenameDirectoryObjectInput(params: RenameDirectoryObjectParams) {
  const bucket = params.bucket.trim()
  const sourceKey = params.sourceKey
  const targetKey = params.targetKey

  if (!sourceKey || sourceKey.endsWith("/")) {
    throw new Error("Directory bucket RenameObject does not support folder keys ending with '/'")
  }
  if (!targetKey || targetKey.endsWith("/")) {
    throw new Error("Target object key cannot be empty or end with '/'")
  }
  if (params.clientToken !== undefined && params.clientToken !== "" && !isValidClientToken(params.clientToken)) {
    throw new Error("Client token must be 1-64 visible ASCII characters")
  }

  return {
    Bucket: bucket,
    Key: targetKey,
    RenameSource: encodeDirectoryRenameSource(sourceKey),
    ...(params.ifNoneMatch ? { DestinationIfNoneMatch: params.ifNoneMatch } : {}),
    ...(params.ifMatch ? { DestinationIfMatch: params.ifMatch } : {}),
    ...(params.sourceIfMatch ? { SourceIfMatch: params.sourceIfMatch } : {}),
    ...(params.sourceIfNoneMatch ? { SourceIfNoneMatch: params.sourceIfNoneMatch } : {}),
    ...(params.clientToken ? { ClientToken: params.clientToken } : {}),
  }
}

export async function renameDirectoryObject(
  client: S3Client,
  params: RenameDirectoryObjectParams,
): Promise<RenameObjectCommandOutput> {
  const input = createRenameDirectoryObjectInput(params)
  return client.send(new RenameObjectCommand(input))
}

export interface AppendDirectoryObjectParams {
  bucket: string
  key: string
  body: Uint8Array | Blob | string
  writeOffsetBytes: number
  contentType?: string
}

export function getAppendPayloadByteLength(body: Uint8Array | Blob | string): number {
  if (typeof body === "string") {
    return new TextEncoder().encode(body).byteLength
  }
  if (body instanceof Uint8Array) {
    return body.byteLength
  }
  return body.size
}

export function validateAppendDirectoryObjectParams(params: AppendDirectoryObjectParams): string | null {
  if (!params.key || params.key.endsWith("/")) {
    return "Target object key cannot be empty or end with '/'"
  }
  if (!Number.isSafeInteger(params.writeOffsetBytes) || params.writeOffsetBytes < 0) {
    return "Write offset must be a non-negative integer"
  }
  const byteLength = getAppendPayloadByteLength(params.body)
  if (byteLength > MAX_APPEND_CHUNK_BYTES) {
    return "Append payload exceeds the 5 GiB single-request limit"
  }
  return null
}

export async function appendDirectoryObject(
  client: S3Client,
  params: AppendDirectoryObjectParams,
): Promise<PutObjectCommandOutput> {
  const validationError = validateAppendDirectoryObjectParams(params)
  if (validationError) {
    throw new Error(validationError)
  }
  const command = new PutObjectCommand({
    Bucket: params.bucket.trim(),
    Key: params.key,
    Body: params.body,
    WriteOffsetBytes: params.writeOffsetBytes,
    ...(params.contentType ? { ContentType: params.contentType } : {}),
  })
  return client.send(command)
}

export function classifyExpressObjectError(error: unknown): ExpressObjectErrorKind {
  if (!error || typeof error !== "object") return "unknown"
  const err = error as {
    $metadata?: { httpStatusCode?: number }
    Code?: string
    code?: string
    name?: string
    message?: string
  }
  const status = err.$metadata?.httpStatusCode
  const combined = `${err.Code ?? ""} ${err.code ?? ""} ${err.name ?? ""} ${err.message ?? ""}`.toLowerCase()

  if (combined.includes("invalidwriteoffset") || combined.includes("write offset")) {
    return "invalidWriteOffset"
  }
  if (combined.includes("toomanyparts") || combined.includes("10000") || combined.includes("10,000")) {
    return "tooManyParts"
  }
  if (status === 412 || combined.includes("preconditionfailed")) {
    return "preconditionFailed"
  }
  if (combined.includes("idempotentparametermismatch")) {
    return "idempotentMismatch"
  }
  if (combined.includes("encryptiontypemismatch")) {
    return "encryptionMismatch"
  }
  if (status === 403 || combined.includes("accessdenied") || combined.includes("forbidden")) {
    return "accessDenied"
  }
  if (status === 501 || combined.includes("notimplemented")) {
    return "unsupported"
  }
  return "unknown"
}

export function computeEffectivePresignMaxSeconds(options: {
  isDirectoryBucket: boolean
  sessionExpirationIso?: string
  nowMs?: number
}): { maxSeconds: number; cappedBySession: boolean } {
  const now = options.nowMs ?? Date.now()
  const baseMax = options.isDirectoryBucket ? DIRECTORY_SESSION_TTL_SECONDS : 7 * 24 * 60 * 60
  if (!options.sessionExpirationIso) {
    return { maxSeconds: baseMax, cappedBySession: options.isDirectoryBucket }
  }
  const expMs = Date.parse(options.sessionExpirationIso)
  if (!Number.isFinite(expMs)) {
    return { maxSeconds: baseMax, cappedBySession: options.isDirectoryBucket }
  }
  const remaining = Math.max(0, Math.floor((expMs - now) / 1000))
  const effective = Math.min(baseMax, remaining)
  return {
    maxSeconds: effective,
    cappedBySession: options.isDirectoryBucket || remaining < baseMax,
  }
}

const SENSITIVE_KEY_PATTERN =
  /(?:sessiontoken|secretaccesskey|x-amz-s3session-token|x-amz-security-token|x-amz-signature|x-amz-credential|authorization|password|secret|token)/i

const SENSITIVE_QUERY_PARAMS = new Set([
  "x-amz-signature",
  "x-amz-security-token",
  "x-amz-s3session-token",
  "x-amz-credential",
  "x-amz-date",
  "x-amz-algorithm",
  "x-amz-signedheaders",
  "x-amz-expires",
])

export function redactSensitiveUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl)
    let modified = false
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAMS.has(key.toLowerCase())) {
        parsed.searchParams.set(key, "REDACTED")
        modified = true
      }
    }
    return modified ? parsed.toString() : rawUrl
  } catch {
    return rawUrl.replace(
      /([?&](?:X-Amz-(?:Signature|Security-Token|S3session-Token|Credential))=)[^&#\s]+/gi,
      "$1REDACTED",
    )
  }
}

export function redactS3ExpressSecrets(input: unknown, keyName?: string): unknown {
  if (keyName && SENSITIVE_KEY_PATTERN.test(keyName)) {
    return "[REDACTED]"
  }
  if (typeof input === "string") {
    let redacted = input
    if (/https?:\/\/[^\s]*X-Amz-(?:Signature|Security-Token|S3session-Token|Credential)=/i.test(redacted)) {
      redacted = redacted.replace(/https?:\/\/[^\s"'<>]+/g, (url) => redactSensitiveUrl(url))
    }
    return redacted
      .replace(/(<SessionToken(?:\s[^>]*)?>)[\s\S]*?(<\/SessionToken>)/gi, "$1[REDACTED]$2")
      .replace(/(<SecretAccessKey(?:\s[^>]*)?>)[\s\S]*?(<\/SecretAccessKey>)/gi, "$1[REDACTED]$2")
      .replace(/(X-Amz-S3session-Token\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]")
      .replace(/(X-Amz-Security-Token\s*[:=]\s*)[^\s,;]+/gi, "$1[REDACTED]")
      .replace(/(SecretAccessKey\s*[:=]\s*["']?)[^"'\s,}<]+/gi, "$1[REDACTED]")
      .replace(/(SessionToken\s*[:=]\s*["']?)[^"'\s,}<]+/gi, "$1[REDACTED]")
  }
  if (Array.isArray(input)) {
    return input.map((item) => redactS3ExpressSecrets(item))
  }
  if (!input || typeof input !== "object") {
    return input
  }
  const result: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    result[k] = redactS3ExpressSecrets(v, k)
  }
  return result
}
