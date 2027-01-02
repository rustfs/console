import type {
  Bucket,
  CreateBucketCommandInput,
  CreateBucketCommandOutput,
  CreateSessionCommandOutput,
  HeadBucketCommandOutput,
  ListDirectoryBucketsCommandOutput,
  PutObjectCommandOutput,
  RenameObjectCommandOutput,
  ServerSideEncryptionRule,
  SessionMode,
} from "@aws-sdk/client-s3"
import forge from "node-forge"
import type { ObjectQuery, ObjectReader } from "@/lib/admin-listings"
import { AwsClient } from "@/lib/aws4fetch"
import { getXmlErrorCode, getXmlErrorMessage } from "@/lib/error-handler"
import type { LifecycleRule } from "@/lib/lifecycle-display"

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
export const S3_XMLNS = "http://s3.amazonaws.com/doc/2006-03-01/"

export type ExpressChecksumAlgorithm = "CRC32C" | "CRC32" | "CRC64NVME" | "SHA256" | "SHA1"

export const EXPRESS_CHECKSUM_ALGORITHMS: ReadonlyArray<{
  label: ExpressChecksumAlgorithm
  value: ExpressChecksumAlgorithm
}> = [
  { label: "CRC32C", value: "CRC32C" },
  { label: "CRC32", value: "CRC32" },
  { label: "CRC64NVME", value: "CRC64NVME" },
  { label: "SHA256", value: "SHA256" },
  { label: "SHA1", value: "SHA1" },
] as const

export interface S3ExpressTransport {
  endpoint: string
  region: string
  awsClient: AwsClient
  /** Present ONLY on session-bound zonal clients -> attaches `x-amz-s3session-token`. */
  sessionTokenHeader?: string
  fetchImpl?: (input: Request | string, init?: RequestInit) => Promise<Response>
}

export interface S3ExpressCallerTransportConfig {
  endpoint: string
  region?: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
  fetchImpl?: (input: Request | string, init?: RequestInit) => Promise<Response>
}

export function createS3ExpressCallerTransport(config: S3ExpressCallerTransportConfig): S3ExpressTransport {
  const region = config.region || "us-east-1"
  return {
    endpoint: config.endpoint.replace(/\/+$/, ""),
    region,
    awsClient: new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
      region,
      service: "s3express",
      retries: 0,
    }),
    fetchImpl: config.fetchImpl,
  }
}

export function resolveS3ExpressAdminEndpoint(apiBase: string, path: string): string {
  const url = new URL(apiBase)
  const base = url.pathname.replace(/\/+$/, "")
  const match = /^(.*)\/rustfs\/admin\/v\d+$/.exec(base)
  if (
    !match ||
    !path.startsWith("/rustfs/admin/") ||
    /[\u0000-\u001f\u007f\\#]/.test(path) ||
    /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path.split("?")[0] ?? "") ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    /[?#]/.test(url.href)
  ) {
    throw new Error("Invalid management endpoint")
  }
  return `${url.origin}${match[1]}${path}`
}

export function escapeS3Xml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

export function unescapeS3Xml(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
}

function extractXmlSingleBlock(xml: string, tagName: string): string | undefined {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "i")
  const match = re.exec(xml)
  return match ? match[1] : undefined
}

function extractXmlLeaf(xml: string, tagName: string, options?: { trim?: boolean }): string | undefined {
  const raw = extractXmlSingleBlock(xml, tagName)
  if (raw === undefined) return undefined
  return unescapeS3Xml(options?.trim === false ? raw : raw.trim())
}

function extractXmlAllBlocks(xml: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "gi")
  const blocks: string[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(xml)) !== null) {
    blocks.push(match[1] ?? "")
  }
  return blocks
}

function encodeRfc3986Component(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function encodeS3ObjectKeyPath(key: string): string {
  return key.split("/").map(encodeRfc3986Component).join("/")
}

export function normalizeS3ExpressPath(path: string): string {
  return path.replace(/^(\/[^/]+--x(?:a)?-s3)\/\/(.*)$/, (_, b: string, rest: string) => (rest ? `${b}/${rest}` : b))
}

export class S3ExpressHttpError extends Error {
  Code: string
  code: string
  status: number
  $metadata: { httpStatusCode: number }

  constructor(message: string, status: number, code: string) {
    super(String(redactS3ExpressSecrets(message)))
    this.name = code
    this.Code = code
    this.code = code
    this.status = status
    this.$metadata = { httpStatusCode: status }
  }
}

function fallbackErrorCodeForStatus(status: number, isObjectTarget = false): string {
  if (status === 404) return isObjectTarget ? "NoSuchKey" : "NotFound"
  if (status === 403) return "AccessDenied"
  if (status === 412) return "PreconditionFailed"
  if (status === 409) return "Conflict"
  if (status === 400) return "BadRequest"
  if (status === 501) return "NotImplemented"
  return "S3Error"
}

export async function parseS3ExpressHttpError(
  response: Response,
  options?: { method?: string; isObjectTarget?: boolean },
): Promise<S3ExpressHttpError> {
  const isHead = options?.method?.toUpperCase() === "HEAD"
  const text = isHead ? "" : await response.text().catch(() => "")
  const xmlCode = text ? getXmlErrorCode(text) : null
  const xmlMessage = text ? getXmlErrorMessage(text) : null
  const headerCode = response.headers.get("x-amz-error-code")?.trim() || null
  const headerMessage = response.headers.get("x-amz-error-message")?.trim() || null
  const code = xmlCode || headerCode || fallbackErrorCodeForStatus(response.status, options?.isObjectTarget)
  const message = xmlMessage || headerMessage || response.statusText || code
  return new S3ExpressHttpError(message, response.status, code)
}

const EMPTY_SHA256_HEX = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

export async function computePayloadSha256Hex(body?: string | Uint8Array | ArrayBuffer | null): Promise<string> {
  if (body == null || body === "") return EMPTY_SHA256_HEX
  const bytes =
    typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : new Uint8Array(body)
  if (bytes.byteLength === 0) return EMPTY_SHA256_HEX
  if (globalThis.crypto?.subtle) {
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", buf))
    let hex = ""
    for (let i = 0; i < digest.length; i++) hex += digest[i]!.toString(16).padStart(2, "0")
    return hex
  }
  const md = forge.md.sha256.create()
  let bin = ""
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  md.update(bin, "raw")
  return md.digest().toHex()
}

export async function sendS3ExpressRequest(
  transport: S3ExpressTransport,
  options: {
    method: "GET" | "HEAD" | "PUT" | "POST" | "DELETE"
    path: string
    subresource?: string
    query?: Array<[string, string]>
    headers?: Record<string, string>
    body?: string | Uint8Array | ArrayBuffer | null
    signal?: AbortSignal
    isObjectTarget?: boolean
  },
): Promise<Response> {
  const baseEndpoint = transport.endpoint.replace(/\/+$/, "")
  const rawPath = options.path.startsWith("/") ? options.path : `/${options.path}`
  const normalizedPath = normalizeS3ExpressPath(rawPath)

  const queryParts: string[] = []
  if (options.subresource) {
    queryParts.push(encodeRfc3986Component(options.subresource))
  }
  if (options.query) {
    for (const [k, v] of options.query) {
      queryParts.push(`${encodeRfc3986Component(k)}=${encodeRfc3986Component(v)}`)
    }
  }
  const targetUrl =
    queryParts.length > 0
      ? `${baseEndpoint}${normalizedPath}?${queryParts.join("&")}`
      : `${baseEndpoint}${normalizedPath}`

  const headers: Record<string, string> = { ...(options.headers ?? {}) }
  const lowerHeaderNames = new Set(Object.keys(headers).map((k) => k.toLowerCase()))
  if (!lowerHeaderNames.has("x-amz-content-sha256")) {
    headers["x-amz-content-sha256"] = await computePayloadSha256Hex(options.body)
  }
  if (
    !options.isObjectTarget &&
    options.subresource &&
    options.body != null &&
    options.body !== "" &&
    !lowerHeaderNames.has("content-md5") &&
    !Array.from(lowerHeaderNames).some((k) => k.startsWith("x-amz-checksum-"))
  ) {
    const bodyBytes =
      typeof options.body === "string"
        ? new TextEncoder().encode(options.body)
        : options.body instanceof Uint8Array
          ? options.body
          : new Uint8Array(options.body)
    if (bodyBytes.byteLength > 0) {
      headers["x-amz-checksum-sha256"] = computeExpressChecksumHeader(bodyBytes, "SHA256").value
    }
  }
  if (transport.sessionTokenHeader) {
    headers["x-amz-s3session-token"] = transport.sessionTokenHeader
  }

  const signBody =
    options.body instanceof Uint8Array ? (options.body as unknown as BodyInit) : (options.body ?? undefined)

  const signedRequest = await transport.awsClient.sign(targetUrl, {
    method: options.method,
    headers,
    ...(signBody !== undefined ? { body: signBody } : {}),
    aws: { singleEncode: true },
  })

  const fetchFn = transport.fetchImpl ?? ((input, init) => fetch(input, init))
  const response = await fetchFn(signedRequest, options.signal ? { signal: options.signal } : undefined)
  if (!response.ok) {
    throw await parseS3ExpressHttpError(response, {
      method: options.method,
      isObjectTarget: options.isObjectTarget,
    })
  }
  return response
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

export const isDirectoryBucketName = isValidDirectoryBucketName

export function buildAccessPointAlias(baseName: string, zoneId: string): string {
  const cleanBase = baseName.trim()
  const cleanZone = zoneId.trim()
  if (!cleanBase || !cleanZone) return ""
  return `${cleanBase}--${cleanZone}${ACCESS_POINT_ALIAS_SUFFIX}`
}

export const buildDirectoryAccessPointAlias = buildAccessPointAlias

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
    resourceName: match[4] ?? "",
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

export function serializeCreateDirectoryBucketXml(zoneId: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><CreateBucketConfiguration xmlns="${S3_XMLNS}"><Location><Type>AvailabilityZone</Type><Name>${escapeS3Xml(
    zoneId.trim(),
  )}</Name></Location><Bucket><DataRedundancy>SingleAvailabilityZone</DataRedundancy><Type>Directory</Type></Bucket></CreateBucketConfiguration>`
}

export async function createDirectoryBucket(
  transport: S3ExpressTransport,
  params: { bucket: string; zoneId: string },
): Promise<CreateBucketCommandOutput> {
  const input = createDirectoryBucketCommandInput(params)
  const bucketName = input.Bucket!
  const body = serializeCreateDirectoryBucketXml(params.zoneId)
  const response = await sendS3ExpressRequest(transport, {
    method: "PUT",
    path: `/${encodeRfc3986Component(bucketName)}`,
    headers: { "Content-Type": "application/xml" },
    body,
  })
  return {
    $metadata: { httpStatusCode: response.status },
    Location: response.headers.get("location") ?? undefined,
    BucketArn: response.headers.get("x-amz-bucket-arn") ?? undefined,
  }
}

export async function deleteDirectoryBucket(transport: S3ExpressTransport, bucketName: string): Promise<void> {
  await sendS3ExpressRequest(transport, {
    method: "DELETE",
    path: `/${encodeRfc3986Component(bucketName.trim())}`,
  })
}

export async function headDirectoryBucket(
  transport: S3ExpressTransport,
  bucketOrAccessPoint: string,
): Promise<HeadBucketCommandOutput> {
  const response = await sendS3ExpressRequest(transport, {
    method: "HEAD",
    path: `/${encodeRfc3986Component(bucketOrAccessPoint.trim())}`,
  })
  const locationType = response.headers.get("x-amz-bucket-location-type")?.trim()
  return {
    $metadata: { httpStatusCode: response.status },
    BucketRegion: response.headers.get("x-amz-bucket-region")?.trim() || undefined,
    BucketLocationType: locationType ? (locationType as HeadBucketCommandOutput["BucketLocationType"]) : undefined,
    BucketLocationName: response.headers.get("x-amz-bucket-location-name")?.trim() || undefined,
    BucketArn: response.headers.get("x-amz-bucket-arn")?.trim() || undefined,
  }
}

export function isDirectoryBucketListUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const err = error as {
    status?: number
    $metadata?: { httpStatusCode?: number }
    Code?: string
    code?: string
    name?: string
    message?: string
  }
  const status = err.status ?? err.$metadata?.httpStatusCode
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

export function parseListDirectoryBucketsXml(xml: string): ListDirectoryBucketsCommandOutput {
  const bucketsBlock = extractXmlSingleBlock(xml, "Buckets") ?? xml
  const bucketBlocks = extractXmlAllBlocks(bucketsBlock, "Bucket")
  const buckets: Array<Bucket & { BucketArn?: string }> = []
  for (const block of bucketBlocks) {
    const name = extractXmlLeaf(block, "Name")
    if (!name) continue
    const creationRaw = extractXmlLeaf(block, "CreationDate")
    const creationDate = creationRaw ? new Date(creationRaw) : undefined
    const bucketRegion = extractXmlLeaf(block, "BucketRegion")
    const bucketArn = extractXmlLeaf(block, "BucketArn")
    buckets.push({
      Name: name,
      ...(creationDate && !Number.isNaN(creationDate.getTime()) ? { CreationDate: creationDate } : {}),
      ...(bucketRegion ? { BucketRegion: bucketRegion } : {}),
      ...(bucketArn ? { BucketArn: bucketArn } : {}),
    })
  }
  const continuationToken = extractXmlLeaf(xml, "ContinuationToken")
  return {
    $metadata: { httpStatusCode: 200 },
    Buckets: buckets,
    ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
  }
}

export async function listDirectoryBucketsPage(
  transport: S3ExpressTransport,
  params?: { continuationToken?: string; maxDirectoryBuckets?: number },
): Promise<ListDirectoryBucketsCommandOutput> {
  const query: Array<[string, string]> = [
    ["max-directory-buckets", String(params?.maxDirectoryBuckets ?? 1000)],
    ["x-id", "ListDirectoryBuckets"],
  ]
  if (params?.continuationToken) {
    query.push(["continuation-token", params.continuationToken])
  }
  const response = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: "/",
    query,
  })
  const xml = await response.text()
  return parseListDirectoryBucketsXml(xml)
}

export type DirectoryBucketsPageFetcher = (params: {
  continuationToken?: string
  maxDirectoryBuckets?: number
}) => Promise<ListDirectoryBucketsCommandOutput>

export async function listAllDirectoryBuckets(
  source: S3ExpressTransport | DirectoryBucketsPageFetcher,
): Promise<ListDirectoryBucketsCommandOutput> {
  const buckets = new Map<string, Bucket>()
  const tokens = new Set<string>()
  const fetchPage: DirectoryBucketsPageFetcher =
    typeof source === "function" ? source : (params) => listDirectoryBucketsPage(source, params)

  let page = await fetchPage({ maxDirectoryBuckets: 1000 })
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
    page = await fetchPage({ maxDirectoryBuckets: 1000, continuationToken: next })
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
  transport: S3ExpressTransport,
  bucket: string,
): Promise<{ bucketKind: BucketKind; zoneId?: string; bucketArn?: string; bucketRegion?: string }> {
  const head = await headDirectoryBucket(transport, bucket)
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

export interface ParsedExpressSessionCredentials {
  accessKeyId: string
  secretAccessKey: string
  sessionToken: string
  expiration?: Date
  serverSideEncryption?: string
}

export function parseCreateSessionXml(xml: string, serverSideEncryption?: string): ParsedExpressSessionCredentials {
  const credsBlock =
    extractXmlSingleBlock(xml, "Credentials") ?? extractXmlSingleBlock(xml, "SessionCredentials") ?? xml
  const accessKeyId = extractXmlLeaf(credsBlock, "AccessKeyId") ?? ""
  const secretAccessKey = extractXmlLeaf(credsBlock, "SecretAccessKey") ?? ""
  const sessionToken = extractXmlLeaf(credsBlock, "SessionToken") ?? ""
  const expirationRaw = extractXmlLeaf(credsBlock, "Expiration")
  if (!accessKeyId || !secretAccessKey || !sessionToken) {
    throw new Error("Invalid CreateSession response: missing temporary session credentials")
  }
  const expirationDate = expirationRaw ? new Date(expirationRaw) : undefined
  return {
    accessKeyId,
    secretAccessKey,
    sessionToken,
    ...(expirationDate && !Number.isNaN(expirationDate.getTime()) ? { expiration: expirationDate } : {}),
    ...(serverSideEncryption ? { serverSideEncryption } : {}),
  }
}

async function requestRawExpressSession(
  transport: S3ExpressTransport,
  bucket: string,
  sessionMode?: SessionMode,
): Promise<{
  credentials: ParsedExpressSessionCredentials
  inspection: S3ExpressSessionInspection
}> {
  const mode: "ReadWrite" | "ReadOnly" = sessionMode === "ReadOnly" ? "ReadOnly" : "ReadWrite"
  const response = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "session",
    headers: {
      "x-amz-create-session-mode": mode,
    },
  })
  const xml = await response.text()
  const sse = response.headers.get("x-amz-server-side-encryption")?.trim() || undefined
  const credentials = parseCreateSessionXml(xml, sse)
  const output: CreateSessionCommandOutput = {
    $metadata: { httpStatusCode: response.status },
    ...(sse ? { ServerSideEncryption: sse as CreateSessionCommandOutput["ServerSideEncryption"] } : {}),
    Credentials: {
      AccessKeyId: credentials.accessKeyId,
      SecretAccessKey: credentials.secretAccessKey,
      SessionToken: credentials.sessionToken,
      Expiration: credentials.expiration,
    },
  }
  return {
    credentials,
    inspection: summarizeExpressSession(bucket.trim(), output, mode),
  }
}

export async function createExpressSession(
  transport: S3ExpressTransport,
  bucket: string,
  sessionMode?: SessionMode,
): Promise<S3ExpressSessionInspection> {
  const { inspection } = await requestRawExpressSession(transport, bucket, sessionMode)
  return inspection
}

// ============================================================================
// Caller-IAM Directory Bucket Settings (Policy, Encryption, Lifecycle)
// ============================================================================

export async function getDirectoryBucketPolicy(
  transport: S3ExpressTransport,
  bucket: string,
): Promise<{ Policy?: string }> {
  const response = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "policy",
  })
  const policyText = await response.text()
  return { Policy: policyText || undefined }
}

export async function putDirectoryBucketPolicy(
  transport: S3ExpressTransport,
  bucket: string,
  policyJson: string,
): Promise<void> {
  await sendS3ExpressRequest(transport, {
    method: "PUT",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "policy",
    headers: { "Content-Type": "application/json" },
    body: policyJson,
  })
}

export async function deleteDirectoryBucketPolicy(transport: S3ExpressTransport, bucket: string): Promise<void> {
  await sendS3ExpressRequest(transport, {
    method: "DELETE",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "policy",
  })
}

export function parseBucketEncryptionXml(xml: string): {
  ServerSideEncryptionConfiguration: { Rules: ServerSideEncryptionRule[] }
} {
  const ruleBlocks = extractXmlAllBlocks(xml, "Rule")
  const rules: ServerSideEncryptionRule[] = ruleBlocks.map((block) => {
    const defaultBlock = extractXmlSingleBlock(block, "ApplyServerSideEncryptionByDefault") ?? block
    const sseAlgorithm = (extractXmlLeaf(defaultBlock, "SSEAlgorithm") ?? "AES256") as "AES256" | "aws:kms"
    const kmsMasterKeyId = extractXmlLeaf(defaultBlock, "KMSMasterKeyID")
    const bucketKeyRaw = extractXmlLeaf(block, "BucketKeyEnabled")?.toLowerCase()
    return {
      ApplyServerSideEncryptionByDefault: {
        SSEAlgorithm: sseAlgorithm,
        ...(kmsMasterKeyId ? { KMSMasterKeyID: kmsMasterKeyId } : {}),
      },
      ...(bucketKeyRaw !== undefined ? { BucketKeyEnabled: bucketKeyRaw === "true" } : {}),
    }
  })
  return { ServerSideEncryptionConfiguration: { Rules: rules } }
}

export function serializeBucketEncryptionXml(rules: ServerSideEncryptionRule[]): string {
  const rulesXml = rules
    .map((rule) => {
      const alg = rule.ApplyServerSideEncryptionByDefault?.SSEAlgorithm ?? "AES256"
      const kmsKey = rule.ApplyServerSideEncryptionByDefault?.KMSMasterKeyID
      const kmsXml = kmsKey ? `<KMSMasterKeyID>${escapeS3Xml(kmsKey)}</KMSMasterKeyID>` : ""
      const bucketKeyXml =
        rule.BucketKeyEnabled !== undefined
          ? `<BucketKeyEnabled>${rule.BucketKeyEnabled ? "true" : "false"}</BucketKeyEnabled>`
          : ""
      return `<Rule><ApplyServerSideEncryptionByDefault><SSEAlgorithm>${escapeS3Xml(
        alg,
      )}</SSEAlgorithm>${kmsXml}</ApplyServerSideEncryptionByDefault>${bucketKeyXml}</Rule>`
    })
    .join("")
  return `<?xml version="1.0" encoding="UTF-8"?><ServerSideEncryptionConfiguration xmlns="${S3_XMLNS}">${rulesXml}</ServerSideEncryptionConfiguration>`
}

export async function getDirectoryBucketEncryption(
  transport: S3ExpressTransport,
  bucket: string,
): Promise<{ ServerSideEncryptionConfiguration: { Rules: ServerSideEncryptionRule[] } }> {
  const response = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "encryption",
  })
  return parseBucketEncryptionXml(await response.text())
}

export async function putDirectoryBucketEncryption(
  transport: S3ExpressTransport,
  bucket: string,
  config: { Rules?: ServerSideEncryptionRule[] },
): Promise<void> {
  const body = serializeBucketEncryptionXml(config.Rules ?? [])
  await sendS3ExpressRequest(transport, {
    method: "PUT",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "encryption",
    headers: { "Content-Type": "application/xml" },
    body,
  })
}

export async function deleteDirectoryBucketEncryption(transport: S3ExpressTransport, bucket: string): Promise<void> {
  await sendS3ExpressRequest(transport, {
    method: "DELETE",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "encryption",
  })
}

export function parseBucketLifecycleXml(xml: string): { Rules: LifecycleRule[] } {
  const ruleBlocks = extractXmlAllBlocks(xml, "Rule")
  const rules: LifecycleRule[] = ruleBlocks.map((block) => {
    const id = extractXmlLeaf(block, "ID")
    const status = (extractXmlLeaf(block, "Status") ?? "Enabled") as "Enabled" | "Disabled"
    const filterBlock = extractXmlSingleBlock(block, "Filter")
    const andBlock = filterBlock ? extractXmlSingleBlock(filterBlock, "And") : undefined
    const prefix =
      (filterBlock ? extractXmlLeaf(filterBlock, "Prefix", { trim: false }) : undefined) ??
      extractXmlLeaf(block, "Prefix", { trim: false })
    const andPrefix = andBlock ? extractXmlLeaf(andBlock, "Prefix", { trim: false }) : undefined

    const expBlock = extractXmlSingleBlock(block, "Expiration")
    const expDaysRaw = expBlock ? extractXmlLeaf(expBlock, "Days") : undefined
    const expDays = expDaysRaw !== undefined ? Number.parseInt(expDaysRaw, 10) : undefined
    const expDeleteMarker = expBlock
      ? extractXmlLeaf(expBlock, "ExpiredObjectDeleteMarker")?.toLowerCase() === "true"
      : false

    const abortBlock = extractXmlSingleBlock(block, "AbortIncompleteMultipartUpload")
    const abortDaysRaw = abortBlock ? extractXmlLeaf(abortBlock, "DaysAfterInitiation") : undefined
    const abortDays = abortDaysRaw !== undefined ? Number.parseInt(abortDaysRaw, 10) : undefined

    return {
      ...(id ? { ID: id } : {}),
      Status: status,
      Filter: andBlock
        ? { And: { ...(andPrefix !== undefined ? { Prefix: andPrefix } : {}) } }
        : { ...(prefix !== undefined ? { Prefix: prefix } : {}) },
      ...(expBlock && (Number.isFinite(expDays) || expDeleteMarker)
        ? {
            Expiration: {
              ...(Number.isFinite(expDays) ? { Days: expDays } : {}),
              ...(expDeleteMarker ? { ExpiredObjectDeleteMarker: true } : {}),
            },
          }
        : {}),
      ...(abortBlock && Number.isFinite(abortDays)
        ? { AbortIncompleteMultipartUpload: { DaysAfterInitiation: abortDays! } }
        : {}),
    }
  })
  return { Rules: rules }
}

export function serializeBucketLifecycleXml(rules: LifecycleRule[]): string {
  const rulesXml = rules
    .map((rule) => {
      const idXml = rule.ID ? `<ID>${escapeS3Xml(rule.ID)}</ID>` : ""
      const statusXml = `<Status>${escapeS3Xml(rule.Status ?? "Enabled")}</Status>`
      const prefixVal = rule.Filter?.Prefix ?? rule.Filter?.And?.Prefix ?? ""
      const filterXml = `<Filter><Prefix>${escapeS3Xml(prefixVal)}</Prefix></Filter>`
      const expXml =
        rule.Expiration && (rule.Expiration.Days !== undefined || rule.Expiration.ExpiredObjectDeleteMarker)
          ? `<Expiration>${rule.Expiration.Days !== undefined ? `<Days>${rule.Expiration.Days}</Days>` : ""}${
              rule.Expiration.ExpiredObjectDeleteMarker
                ? "<ExpiredObjectDeleteMarker>true</ExpiredObjectDeleteMarker>"
                : ""
            }</Expiration>`
          : ""
      const abortXml =
        rule.AbortIncompleteMultipartUpload?.DaysAfterInitiation !== undefined
          ? `<AbortIncompleteMultipartUpload><DaysAfterInitiation>${rule.AbortIncompleteMultipartUpload.DaysAfterInitiation}</DaysAfterInitiation></AbortIncompleteMultipartUpload>`
          : ""
      return `<Rule>${idXml}${filterXml}${statusXml}${expXml}${abortXml}</Rule>`
    })
    .join("")
  return `<?xml version="1.0" encoding="UTF-8"?><LifecycleConfiguration xmlns="${S3_XMLNS}">${rulesXml}</LifecycleConfiguration>`
}

export async function getDirectoryBucketLifecycleConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
): Promise<{ Rules: LifecycleRule[] }> {
  const response = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "lifecycle",
  })
  return parseBucketLifecycleXml(await response.text())
}

export async function putDirectoryBucketLifecycleConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
  rules: LifecycleRule[],
): Promise<void> {
  if (rules.length === 0) {
    await deleteDirectoryBucketLifecycleConfiguration(transport, bucket)
    return
  }
  const body = serializeBucketLifecycleXml(rules)
  await sendS3ExpressRequest(transport, {
    method: "PUT",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "lifecycle",
    headers: { "Content-Type": "application/xml" },
    body,
  })
}

export async function deleteDirectoryBucketLifecycleConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
): Promise<void> {
  await sendS3ExpressRequest(transport, {
    method: "DELETE",
    path: `/${encodeRfc3986Component(bucket.trim())}`,
    subresource: "lifecycle",
  })
}

// ============================================================================
// Checksum Computation & Zonal Object Operations (`x-amz-s3session-token`)
// ============================================================================

function makeCrc32Table(poly: number): Uint32Array {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? poly ^ (c >>> 1) : c >>> 1
    }
    table[i] = c >>> 0
  }
  return table
}

const CRC32_IEEE_TABLE = makeCrc32Table(0xedb88320)
const CRC32C_CASTAGNOLI_TABLE = makeCrc32Table(0x82f63b78)

function makeCrc64NvmeTable(): BigUint64Array {
  const poly = 0x9a6c9329ac4bc9b5n
  const table = new BigUint64Array(256)
  for (let i = 0; i < 256; i++) {
    let c = BigInt(i)
    for (let k = 0; k < 8; k++) {
      c = c & 1n ? poly ^ (c >> 1n) : c >> 1n
    }
    table[i] = c
  }
  return table
}

let crc64NvmeTable: BigUint64Array | null = null

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] ?? 0)
  }
  return forge.util.encode64(binary)
}

function computeCrc32Base64(bytes: Uint8Array, table: Uint32Array): string {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = (table[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  const finalCrc = (crc ^ 0xffffffff) >>> 0
  const out = new Uint8Array([
    (finalCrc >>> 24) & 0xff,
    (finalCrc >>> 16) & 0xff,
    (finalCrc >>> 8) & 0xff,
    finalCrc & 0xff,
  ])
  return bytesToBase64(out)
}

function computeCrc64NvmeBase64(bytes: Uint8Array): string {
  if (!crc64NvmeTable) crc64NvmeTable = makeCrc64NvmeTable()
  let crc = 0xffffffffffffffffn
  for (let i = 0; i < bytes.length; i++) {
    const idx = Number((crc ^ BigInt(bytes[i] ?? 0)) & 0xffn)
    crc = (crc64NvmeTable[idx] ?? 0n) ^ (crc >> 8n)
  }
  const finalCrc = (crc ^ 0xffffffffffffffffn) & 0xffffffffffffffffn
  const out = new Uint8Array(8)
  for (let i = 0; i < 8; i++) {
    out[i] = Number((finalCrc >> BigInt((7 - i) * 8)) & 0xffn)
  }
  return bytesToBase64(out)
}

export function computeExpressChecksumHeader(
  bytes: Uint8Array,
  algorithm: ExpressChecksumAlgorithm,
): { headerName: string; value: string } {
  switch (algorithm) {
    case "CRC32C":
      return { headerName: "x-amz-checksum-crc32c", value: computeCrc32Base64(bytes, CRC32C_CASTAGNOLI_TABLE) }
    case "CRC32":
      return { headerName: "x-amz-checksum-crc32", value: computeCrc32Base64(bytes, CRC32_IEEE_TABLE) }
    case "CRC64NVME":
      return { headerName: "x-amz-checksum-crc64nvme", value: computeCrc64NvmeBase64(bytes) }
    case "SHA256": {
      const md = forge.md.sha256.create()
      let raw = ""
      for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i] ?? 0)
      md.update(raw)
      return { headerName: "x-amz-checksum-sha256", value: forge.util.encode64(md.digest().getBytes()) }
    }
    case "SHA1": {
      const md = forge.md.sha1.create()
      let raw = ""
      for (let i = 0; i < bytes.length; i++) raw += String.fromCharCode(bytes[i] ?? 0)
      md.update(raw)
      return { headerName: "x-amz-checksum-sha1", value: forge.util.encode64(md.digest().getBytes()) }
    }
  }
}

async function toPayloadUint8Array(body: Uint8Array | Blob | string): Promise<Uint8Array> {
  if (body instanceof Uint8Array) return body
  if (typeof body === "string") return new TextEncoder().encode(body)
  return new Uint8Array(await body.arrayBuffer())
}

export interface ZonalObjectEntry {
  Key: string
  Size: number
  LastModified: string
  ETag?: string
  StorageClass?: string
}

export interface ZonalListObjectsOutput {
  CommonPrefixes: Array<{ Prefix: string }>
  Contents: ZonalObjectEntry[]
  IsTruncated: boolean
  NextContinuationToken?: string
}

function maybeDecodeUrlEncodedS3Text(value: string, urlEncoded: boolean): string {
  if (!urlEncoded) return value
  try {
    return decodeURIComponent(value.replace(/\+/g, " "))
  } catch {
    return value
  }
}

export function parseListObjectsV2Xml(xml: string): ZonalListObjectsOutput {
  const urlEncoded = extractXmlLeaf(xml, "EncodingType")?.toLowerCase() === "url"
  const commonPrefixes = extractXmlAllBlocks(xml, "CommonPrefixes")
    .map((block) => {
      const raw = extractXmlLeaf(block, "Prefix", { trim: false })
      return raw ? { Prefix: maybeDecodeUrlEncodedS3Text(raw, urlEncoded) } : null
    })
    .filter((item): item is { Prefix: string } => item !== null)

  const contents = extractXmlAllBlocks(xml, "Contents")
    .map((block): ZonalObjectEntry | null => {
      const rawKey = extractXmlLeaf(block, "Key", { trim: false })
      if (!rawKey) return null
      const sizeNum = Number.parseInt(extractXmlLeaf(block, "Size") ?? "0", 10)
      const lastModified = extractXmlLeaf(block, "LastModified") ?? ""
      const etag = extractXmlLeaf(block, "ETag")
      const storageClass = extractXmlLeaf(block, "StorageClass")
      return {
        Key: maybeDecodeUrlEncodedS3Text(rawKey, urlEncoded),
        Size: Number.isFinite(sizeNum) && sizeNum >= 0 ? sizeNum : 0,
        LastModified: lastModified,
        ...(etag ? { ETag: etag } : {}),
        ...(storageClass ? { StorageClass: storageClass } : {}),
      }
    })
    .filter((item): item is ZonalObjectEntry => item !== null)

  const isTruncated = extractXmlLeaf(xml, "IsTruncated")?.toLowerCase() === "true"
  const nextToken = extractXmlLeaf(xml, "NextContinuationToken")
  return {
    CommonPrefixes: commonPrefixes,
    Contents: contents,
    IsTruncated: isTruncated,
    ...(isTruncated && nextToken ? { NextContinuationToken: nextToken } : {}),
  }
}

export async function listZonalObjectsV2(
  transport: S3ExpressTransport,
  bucketOrAlias: string,
  params?: {
    prefix?: string
    delimiter?: string
    continuationToken?: string
    maxKeys?: number
    signal?: AbortSignal
  },
): Promise<ZonalListObjectsOutput> {
  const query: Array<[string, string]> = [
    ["encoding-type", "url"],
    ["list-type", "2"],
    ["max-keys", String(params?.maxKeys ?? 500)],
  ]
  if (params?.delimiter !== undefined) query.push(["delimiter", params.delimiter])
  if (params?.prefix) query.push(["prefix", params.prefix])
  if (params?.continuationToken) query.push(["continuation-token", params.continuationToken])

  const response = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: `/${encodeRfc3986Component(bucketOrAlias.trim())}`,
    query,
    signal: params?.signal,
  })
  return parseListObjectsV2Xml(await response.text())
}

export interface ZonalHeadObjectOutput {
  Key: string
  ContentLength: number
  ContentType?: string
  ETag?: string
  LastModified?: string
  StorageClass?: string
  ServerSideEncryption?: string
  ChecksumCRC32?: string
  ChecksumCRC32C?: string
  ChecksumCRC64NVME?: string
  ChecksumSHA1?: string
  ChecksumSHA256?: string
  Metadata: Record<string, string>
}

export async function headZonalObject(
  transport: S3ExpressTransport,
  bucketOrAlias: string,
  key: string,
  signal?: AbortSignal,
): Promise<ZonalHeadObjectOutput> {
  const response = await sendS3ExpressRequest(transport, {
    method: "HEAD",
    path: `/${encodeRfc3986Component(bucketOrAlias.trim())}/${encodeS3ObjectKeyPath(key)}`,
    signal,
    isObjectTarget: true,
  })
  const rawLen = Number.parseInt(response.headers.get("content-length") ?? "0", 10)
  const metadata: Record<string, string> = {}
  response.headers.forEach((value, headerName) => {
    const lower = headerName.toLowerCase()
    if (lower.startsWith("x-amz-meta-")) {
      metadata[lower.slice("x-amz-meta-".length)] = value
    }
  })
  return {
    Key: key,
    ContentLength: Number.isFinite(rawLen) && rawLen >= 0 ? rawLen : 0,
    ContentType: response.headers.get("content-type") ?? undefined,
    ETag: response.headers.get("etag") ?? undefined,
    LastModified: response.headers.get("last-modified") ?? undefined,
    StorageClass: response.headers.get("x-amz-storage-class") ?? undefined,
    ServerSideEncryption: response.headers.get("x-amz-server-side-encryption") ?? undefined,
    ChecksumCRC32: response.headers.get("x-amz-checksum-crc32") ?? undefined,
    ChecksumCRC32C: response.headers.get("x-amz-checksum-crc32c") ?? undefined,
    ChecksumCRC64NVME: response.headers.get("x-amz-checksum-crc64nvme") ?? undefined,
    ChecksumSHA1: response.headers.get("x-amz-checksum-sha1") ?? undefined,
    ChecksumSHA256: response.headers.get("x-amz-checksum-sha256") ?? undefined,
    Metadata: metadata,
  }
}

export async function getZonalObjectBlob(
  transport: S3ExpressTransport,
  bucketOrAlias: string,
  key: string,
  signal?: AbortSignal,
): Promise<{
  blob: Blob
  contentType?: string
  contentLength?: number
  etag?: string
  lastModified?: string
}> {
  const response = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: `/${encodeRfc3986Component(bucketOrAlias.trim())}/${encodeS3ObjectKeyPath(key)}`,
    signal,
    isObjectTarget: true,
  })
  const blob = await response.blob()
  const rawLen = Number.parseInt(response.headers.get("content-length") ?? "", 10)
  return {
    blob,
    contentType: response.headers.get("content-type") ?? (blob.type || undefined),
    contentLength: Number.isFinite(rawLen) && rawLen >= 0 ? rawLen : blob.size,
    etag: response.headers.get("etag") ?? undefined,
    lastModified: response.headers.get("last-modified") ?? undefined,
  }
}

export interface PutZonalObjectParams {
  bucket: string
  key: string
  body: Uint8Array | Blob | string
  contentType?: string
  checksumAlgorithm?: ExpressChecksumAlgorithm
  ifNoneMatch?: string
  ifMatch?: string
  signal?: AbortSignal
}

export async function putZonalObject(
  transport: S3ExpressTransport,
  params: PutZonalObjectParams,
): Promise<PutObjectCommandOutput> {
  const bytes = await toPayloadUint8Array(params.body)
  const headers: Record<string, string> = {
    "Content-Type": params.contentType || "application/octet-stream",
  }
  if (params.checksumAlgorithm) {
    const { headerName, value } = computeExpressChecksumHeader(bytes, params.checksumAlgorithm)
    headers[headerName] = value
    headers["x-amz-sdk-checksum-algorithm"] = params.checksumAlgorithm
  }
  if (params.ifNoneMatch) headers["If-None-Match"] = params.ifNoneMatch
  if (params.ifMatch) headers["If-Match"] = params.ifMatch

  const response = await sendS3ExpressRequest(transport, {
    method: "PUT",
    path: `/${encodeRfc3986Component(params.bucket.trim())}/${encodeS3ObjectKeyPath(params.key)}`,
    headers,
    body: bytes,
    signal: params.signal,
    isObjectTarget: true,
  })
  return {
    $metadata: { httpStatusCode: response.status },
    ETag: response.headers.get("etag") ?? undefined,
  }
}

export async function deleteZonalObject(
  transport: S3ExpressTransport,
  bucketOrAlias: string,
  key: string,
  options?: { ifMatch?: string; signal?: AbortSignal },
): Promise<void> {
  const headers: Record<string, string> = {}
  if (options?.ifMatch) headers["If-Match"] = options.ifMatch
  await sendS3ExpressRequest(transport, {
    method: "DELETE",
    path: `/${encodeRfc3986Component(bucketOrAlias.trim())}/${encodeS3ObjectKeyPath(key)}`,
    headers,
    signal: options?.signal,
    isObjectTarget: true,
  })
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

export function resolveS3ExpressZonalObjectTarget(
  endpoint: string,
  region: string,
  bucketOrAlias: string,
  encodedKeyPath: string,
): { endpoint: string; path: string } {
  const cleanBucket = bucketOrAlias.trim()
  const fallback = {
    endpoint,
    path: `/${encodeRfc3986Component(cleanBucket)}/${encodedKeyPath}`,
  }
  const parsed = parseDirectoryBucketName(cleanBucket) ?? parseAccessPointAlias(cleanBucket)
  if (!parsed) return fallback

  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return fallback
  }

  const host = url.hostname
  const hostLower = host.toLowerCase()
  const cleanRegion = (region || "us-east-1").trim().toLowerCase() || "us-east-1"
  const expectedPrefix = `${cleanBucket.toLowerCase()}.s3express-${parsed.zoneId.toLowerCase()}.`
  const basePath = url.pathname.replace(/\/+$/, "")

  if (hostLower.startsWith(expectedPrefix)) {
    return {
      endpoint: `${url.protocol}//${url.host}${basePath}`,
      path: `/${encodedKeyPath}`,
    }
  }

  let baseDomain: string | null = null
  if (host === "127.0.0.1" || host === "[::1]" || host === "::1") {
    baseDomain = "localhost"
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith("[") || host.includes(":")) {
    return fallback
  } else {
    const ctrlPrefix = `s3express-control.${cleanRegion}.`
    const s3RegionalPrefix = `s3.${cleanRegion}.`
    if (hostLower.startsWith(ctrlPrefix) && host.length > ctrlPrefix.length) {
      baseDomain = host.slice(ctrlPrefix.length)
    } else if (
      hostLower.startsWith(s3RegionalPrefix) &&
      host.length > s3RegionalPrefix.length &&
      hostLower.includes("amazonaws.com")
    ) {
      baseDomain = host.slice(s3RegionalPrefix.length)
    } else {
      baseDomain = host
    }
  }

  if (!baseDomain) return fallback
  const portPart = url.port ? `:${url.port}` : ""
  return {
    endpoint: `${url.protocol}//${cleanBucket}.s3express-${parsed.zoneId}.${cleanRegion}.${baseDomain}${portPart}${basePath}`,
    path: `/${encodedKeyPath}`,
  }
}

export async function renameDirectoryObject(
  transport: S3ExpressTransport,
  params: RenameDirectoryObjectParams,
): Promise<RenameObjectCommandOutput> {
  const input = createRenameDirectoryObjectInput(params)
  const headers: Record<string, string> = {
    "x-amz-rename-source": input.RenameSource,
  }
  if (input.DestinationIfNoneMatch) headers["If-None-Match"] = input.DestinationIfNoneMatch
  if (input.DestinationIfMatch) headers["If-Match"] = input.DestinationIfMatch
  if (input.SourceIfMatch) headers["x-amz-rename-source-if-match"] = input.SourceIfMatch
  if (input.SourceIfNoneMatch) headers["x-amz-rename-source-if-none-match"] = input.SourceIfNoneMatch
  if (input.ClientToken) headers["x-amz-client-token"] = input.ClientToken

  const target = resolveS3ExpressZonalObjectTarget(
    transport.endpoint,
    transport.region,
    input.Bucket,
    encodeS3ObjectKeyPath(input.Key),
  )
  const targetTransport =
    target.endpoint === transport.endpoint ? transport : { ...transport, endpoint: target.endpoint }

  const response = await sendS3ExpressRequest(targetTransport, {
    method: "PUT",
    path: target.path,
    subresource: "renameObject",
    headers,
    isObjectTarget: true,
  })
  return {
    $metadata: { httpStatusCode: response.status },
  }
}

export interface AppendDirectoryObjectParams {
  bucket: string
  key: string
  body: Uint8Array | Blob | string
  writeOffsetBytes: number
  contentType?: string
  ifMatch?: string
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
  transport: S3ExpressTransport,
  params: AppendDirectoryObjectParams,
): Promise<PutObjectCommandOutput> {
  const validationError = validateAppendDirectoryObjectParams(params)
  if (validationError) {
    throw new Error(validationError)
  }
  const bytes = await toPayloadUint8Array(params.body)
  const headers: Record<string, string> = {
    "x-amz-write-offset-bytes": String(params.writeOffsetBytes),
    "Content-Type": params.contentType || "application/octet-stream",
  }
  if (params.ifMatch) headers["If-Match"] = params.ifMatch

  const response = await sendS3ExpressRequest(transport, {
    method: "PUT",
    path: `/${encodeRfc3986Component(params.bucket.trim())}/${encodeS3ObjectKeyPath(params.key)}`,
    headers,
    body: bytes,
    isObjectTarget: true,
  })
  const rawSize = Number.parseInt(response.headers.get("x-amz-object-size") ?? "", 10)
  return {
    $metadata: { httpStatusCode: response.status },
    ETag: response.headers.get("etag") ?? undefined,
    ...(Number.isFinite(rawSize) && rawSize >= 0 ? { Size: rawSize } : {}),
  }
}

// ============================================================================
// In-Memory Session-Bound Zonal Client Manager
// ============================================================================

export interface S3ExpressZonalClient {
  readonly bucket: string
  getMode(): "ReadWrite" | "ReadOnly"
  inspectSession(mode?: SessionMode): Promise<S3ExpressSessionSummary>
  getZonalTransport(): Promise<S3ExpressTransport>
  clearSession(): void
  objectReader: ObjectReader
  listObjects(params?: {
    prefix?: string
    delimiter?: string
    continuationToken?: string
    maxKeys?: number
    signal?: AbortSignal
  }): Promise<ZonalListObjectsOutput>
  headObject(key: string, signal?: AbortSignal): Promise<ZonalHeadObjectOutput>
  getObjectBlob(
    key: string,
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; contentType?: string; contentLength?: number; etag?: string; lastModified?: string }>
  downloadObject(key: string, filename?: string): Promise<void>
  putObject(params: Omit<PutZonalObjectParams, "bucket">): Promise<PutObjectCommandOutput>
  createFolder(folderKey: string): Promise<PutObjectCommandOutput>
  appendObject(params: Omit<AppendDirectoryObjectParams, "bucket">): Promise<PutObjectCommandOutput>
  renameObject(params: {
    sourceKey: string
    targetKey: string
    overwrite?: boolean
    clientToken?: string
    ifMatch?: string
    sourceIfMatch?: string
  }): Promise<RenameObjectCommandOutput>
  deleteObject(key: string, options?: { ifMatch?: string; signal?: AbortSignal }): Promise<void>
  deleteObjects(keys: string[]): Promise<void>
}

export function createS3ExpressZonalSessionManager(options: {
  bucket: string
  getRegionalTransport: () => Promise<S3ExpressTransport>
  initialMode?: "ReadWrite" | "ReadOnly"
  refreshSkewMs?: number
  now?: () => number
  onStateChange?: (state: { summary: S3ExpressSessionSummary | null; loading: boolean; error: string | null }) => void
}): S3ExpressZonalClient {
  const targetBucket = options.bucket.trim()
  const refreshSkewMs = options.refreshSkewMs ?? 15_000
  const nowFn = options.now ?? (() => Date.now())

  let currentMode: "ReadWrite" | "ReadOnly" = options.initialMode ?? "ReadWrite"
  let activeSession: {
    mode: "ReadWrite" | "ReadOnly"
    expiresAtMs: number
    transport: S3ExpressTransport
    summary: S3ExpressSessionSummary
  } | null = null
  let inflight: {
    mode: "ReadWrite" | "ReadOnly"
    generation: number
    promise: Promise<{ transport: S3ExpressTransport; summary: S3ExpressSessionSummary }>
  } | null = null
  let generation = 0

  const clearSession = () => {
    generation += 1
    activeSession = null
    inflight = null
  }

  const acquire = async (
    requestedMode?: SessionMode,
    forceRefresh = false,
  ): Promise<{ transport: S3ExpressTransport; summary: S3ExpressSessionSummary }> => {
    const desiredMode: "ReadWrite" | "ReadOnly" =
      requestedMode === "ReadOnly" ? "ReadOnly" : requestedMode === "ReadWrite" ? "ReadWrite" : currentMode

    // Switching mode (e.g. ReadWrite -> ReadOnly) MUST immediately drop the old mode client!
    if (desiredMode !== currentMode || forceRefresh) {
      currentMode = desiredMode
      activeSession = null
      if (inflight && (inflight.mode !== desiredMode || forceRefresh)) {
        generation += 1
        inflight = null
      }
    }

    if (activeSession && activeSession.mode === desiredMode) {
      const remainingMs = activeSession.expiresAtMs - nowFn()
      if (!Number.isFinite(activeSession.expiresAtMs) || remainingMs > refreshSkewMs) {
        return { transport: activeSession.transport, summary: activeSession.summary }
      }
      activeSession = null
    }

    if (inflight && inflight.mode === desiredMode) {
      return inflight.promise
    }

    const gen = ++generation
    options.onStateChange?.({ summary: null, loading: true, error: null })

    const promise = (async () => {
      try {
        const regional = await options.getRegionalTransport()
        const { credentials, inspection } = await requestRawExpressSession(regional, targetBucket, desiredMode)
        const zonalAwsClient = new AwsClient({
          accessKeyId: credentials.accessKeyId,
          secretAccessKey: credentials.secretAccessKey,
          sessionToken: undefined,
          region: regional.region || "us-east-1",
          service: "s3express",
          retries: 0,
        })
        const zonalTransport: S3ExpressTransport = {
          endpoint: regional.endpoint,
          region: regional.region || "us-east-1",
          awsClient: zonalAwsClient,
          sessionTokenHeader: credentials.sessionToken,
          fetchImpl: regional.fetchImpl,
        }
        const expiresAtMs = credentials.expiration ? credentials.expiration.getTime() : NaN
        if (gen === generation) {
          activeSession = {
            mode: desiredMode,
            expiresAtMs,
            transport: zonalTransport,
            summary: inspection.summary,
          }
          options.onStateChange?.({ summary: inspection.summary, loading: false, error: null })
        }
        return { transport: zonalTransport, summary: inspection.summary }
      } catch (err) {
        if (gen === generation) {
          const msg = err instanceof Error ? err.message : "Failed to create directory session"
          activeSession = null
          options.onStateChange?.({ summary: null, loading: false, error: msg })
        }
        throw err
      } finally {
        if (inflight?.generation === gen) {
          inflight = null
        }
      }
    })()

    inflight = { mode: desiredMode, generation: gen, promise }
    return promise
  }

  const getZonalTransport = async () => (await acquire()).transport

  const listObjects: S3ExpressZonalClient["listObjects"] = async (params) => {
    const transport = await getZonalTransport()
    return listZonalObjectsV2(transport, targetBucket, params)
  }

  const objectReader: ObjectReader = async (query: ObjectQuery, signal?: AbortSignal) => {
    const page = await listObjects({
      prefix: query.prefix || undefined,
      delimiter: "/",
      continuationToken: query.pageToken,
      maxKeys: query.pageSize,
      signal,
    })
    const needle = query.search?.trim().toLowerCase() ?? ""
    const filteredPrefixes = needle
      ? page.CommonPrefixes.filter((item) => item.Prefix.toLowerCase().includes(needle))
      : page.CommonPrefixes
    const filteredContents = needle
      ? page.Contents.filter((item) => item.Key.toLowerCase().includes(needle))
      : page.Contents
    return {
      CommonPrefixes: filteredPrefixes,
      Contents: filteredContents.map((item) => ({
        Key: item.Key,
        ...(item.ETag ? { ETag: item.ETag } : {}),
        Size: BigInt(item.Size),
        LastModified: item.LastModified,
        Deleted: false,
      })),
      NextContinuationToken: page.NextContinuationToken,
      versioning: "UNSUPPORTED",
      versioningEnabled: false,
    }
  }

  return {
    bucket: targetBucket,
    getMode: () => currentMode,
    inspectSession: async (mode?: SessionMode) => (await acquire(mode ?? currentMode, true)).summary,
    getZonalTransport,
    clearSession,
    objectReader,
    listObjects,
    headObject: async (key, signal) => headZonalObject(await getZonalTransport(), targetBucket, key, signal),
    getObjectBlob: async (key, signal) => getZonalObjectBlob(await getZonalTransport(), targetBucket, key, signal),
    downloadObject: async (key, filename) => {
      const { blob } = await getZonalObjectBlob(await getZonalTransport(), targetBucket, key)
      if (typeof window === "undefined" || typeof URL.createObjectURL !== "function") return
      const objectUrl = URL.createObjectURL(blob)
      try {
        const anchor = window.document.createElement("a")
        anchor.href = objectUrl
        anchor.download = filename || key.split("/").filter(Boolean).at(-1) || "download"
        anchor.rel = "noopener"
        window.document.body.appendChild(anchor)
        anchor.click()
        window.document.body.removeChild(anchor)
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      }
    },
    putObject: async (params) => putZonalObject(await getZonalTransport(), { bucket: targetBucket, ...params }),
    createFolder: async (folderKey) => {
      const normalized = folderKey.endsWith("/") ? folderKey : `${folderKey}/`
      return putZonalObject(await getZonalTransport(), {
        bucket: targetBucket,
        key: normalized,
        body: new Uint8Array(0),
        contentType: "application/x-directory",
      })
    },
    appendObject: async (params) =>
      appendDirectoryObject(await getZonalTransport(), { bucket: targetBucket, ...params }),
    renameObject: async (params) =>
      renameDirectoryObject(await getZonalTransport(), {
        bucket: targetBucket,
        sourceKey: params.sourceKey,
        targetKey: params.targetKey,
        ...(params.overwrite ? {} : { ifNoneMatch: "*" }),
        ...(params.ifMatch ? { ifMatch: params.ifMatch } : {}),
        ...(params.sourceIfMatch ? { sourceIfMatch: params.sourceIfMatch } : {}),
        ...(params.clientToken ? { clientToken: params.clientToken } : {}),
      }),
    deleteObject: async (key, opts) => deleteZonalObject(await getZonalTransport(), targetBucket, key, opts),
    deleteObjects: async (keys) => {
      const transport = await getZonalTransport()
      for (const key of keys) {
        await deleteZonalObject(transport, targetBucket, key)
      }
    },
  }
}

export function classifyExpressObjectError(error: unknown): ExpressObjectErrorKind {
  if (!error || typeof error !== "object") return "unknown"
  const err = error as {
    status?: number
    $metadata?: { httpStatusCode?: number }
    Code?: string
    code?: string
    name?: string
    message?: string
  }
  const status = err.status ?? err.$metadata?.httpStatusCode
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
