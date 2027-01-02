import type {
  InventoryConfiguration,
  InventoryFormat,
  InventoryFrequency,
  InventoryIncludedObjectVersions,
  InventoryOptionalField,
  MetricsConfiguration,
} from "@aws-sdk/client-s3"
import { AwsClient } from "@/lib/aws4fetch"
import { getXmlErrorCode, getXmlErrorMessage } from "@/lib/error-handler"
import {
  S3_XMLNS,
  computePayloadSha256Hex,
  redactS3ExpressSecrets,
  sendS3ExpressRequest,
  type S3ExpressTransport,
} from "@/lib/s3-express"

export const S3_CONTROL_XMLNS = "http://awss3control.amazonaws.com/doc/2018-08-20/"
export const DEFAULT_S3_CONTROL_ACCOUNT_ID = "123456789012"

export const ACCESS_POINT_SCOPE_PERMISSIONS = [
  "GetObject",
  "GetObjectAttributes",
  "PutObject",
  "DeleteObject",
  "ListBucket",
  "ListBucketMultipartUploads",
  "ListMultipartUploadParts",
  "AbortMultipartUpload",
] as const

export type AccessPointScopePermission = (typeof ACCESS_POINT_SCOPE_PERMISSIONS)[number]

export interface S3ControlAccessPointScope {
  prefixes: string[]
  permissions: AccessPointScopePermission[]
}

export interface S3ControlAccessPointSummary {
  name: string
  bucket: string
  alias?: string
  accessPointArn?: string
  networkOrigin?: string
  creationDate?: string
  dataSourceId?: string
  dataSourceType?: string
}

export interface S3ControlTag {
  key: string
  value: string
}

export interface S3ControlClientConfig {
  endpoint: string
  region: string
  accountId?: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
  fetchImpl?: (input: Request | string, init?: RequestInit) => Promise<Response>
}

function fallbackControlCode(status: number): string {
  if (status === 404) return "NotFound"
  if (status === 403) return "AccessDenied"
  if (status === 412) return "PreconditionFailed"
  if (status === 409) return "Conflict"
  if (status === 400) return "BadRequest"
  if (status === 501) return "NotImplemented"
  return "S3ControlError"
}

export class S3ControlError extends Error {
  status: number
  code?: string
  Code?: string
  $metadata: { httpStatusCode: number }

  constructor(message: string, status: number, code?: string) {
    const resolvedCode = code || fallbackControlCode(status)
    super(String(redactS3ExpressSecrets(message)))
    this.name = resolvedCode
    this.status = status
    this.code = resolvedCode
    this.Code = resolvedCode
    this.$metadata = { httpStatusCode: status }
  }
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

export function unescapeXml(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&")
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}

function extractRawSingleTag(xml: string, tagName: string): string | undefined {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "i")
  const match = re.exec(xml)
  return match ? match[1] : undefined
}

function extractLeafTag(xml: string, tagName: string, options?: { trim?: boolean }): string | undefined {
  const raw = extractRawSingleTag(xml, tagName)
  if (raw === undefined) return undefined
  return unescapeXml(options?.trim === false ? raw : raw.trim())
}

function extractAllTags(xml: string, tagName: string): string[] {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "gi")
  const results: string[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(xml)) !== null) {
    results.push(match[1] ?? "")
  }
  return results
}

function buildScopeXml(scope?: S3ControlAccessPointScope): string {
  if (!scope) return ""
  const prefixes = scope.prefixes.filter((p) => p.length > 0)
  const permissions = scope.permissions.filter(Boolean)
  if (prefixes.length === 0 && permissions.length === 0) return ""
  const prefixesXml =
    prefixes.length > 0
      ? `<Prefixes>${prefixes.map((prefix) => `<Prefix>${escapeXml(prefix)}</Prefix>`).join("")}</Prefixes>`
      : ""
  const permissionsXml =
    permissions.length > 0
      ? `<Permissions>${permissions.map((perm) => `<Permission>${escapeXml(perm)}</Permission>`).join("")}</Permissions>`
      : ""
  return `<Scope>${prefixesXml}${permissionsXml}</Scope>`
}

export function serializeCreateAccessPointXml(params: {
  bucket: string
  scope?: S3ControlAccessPointScope
  vpcId?: string
}): string {
  const vpcXml = params.vpcId ? `<VpcConfiguration><VpcId>${escapeXml(params.vpcId)}</VpcId></VpcConfiguration>` : ""
  const scopeXml = buildScopeXml(params.scope)
  return `<?xml version="1.0" encoding="UTF-8"?><CreateAccessPointRequest xmlns="${S3_CONTROL_XMLNS}"><Bucket>${escapeXml(
    params.bucket.trim(),
  )}</Bucket>${vpcXml}${scopeXml}</CreateAccessPointRequest>`
}

export function serializePutAccessPointPolicyXml(policyJson: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><PutAccessPointPolicyRequest xmlns="${S3_CONTROL_XMLNS}"><Policy>${escapeXml(
    policyJson,
  )}</Policy></PutAccessPointPolicyRequest>`
}

export function serializePutAccessPointScopeXml(scope: S3ControlAccessPointScope): string {
  const scopeXml = buildScopeXml(scope) || "<Scope/>"
  return `<?xml version="1.0" encoding="UTF-8"?><PutAccessPointScopeRequest xmlns="${S3_CONTROL_XMLNS}">${scopeXml}</PutAccessPointScopeRequest>`
}

export function serializeTagResourceXml(tags: S3ControlTag[]): string {
  const tagsXml = tags
    .filter((tag) => tag.key.trim().length > 0)
    .map((tag) => `<Tag><Key>${escapeXml(tag.key.trim())}</Key><Value>${escapeXml(tag.value)}</Value></Tag>`)
    .join("")
  return `<?xml version="1.0" encoding="UTF-8"?><TagResourceRequest xmlns="${S3_CONTROL_XMLNS}"><Tags>${tagsXml}</Tags></TagResourceRequest>`
}

export function parseAccessPointListXml(xml: string): {
  accessPoints: S3ControlAccessPointSummary[]
  nextToken?: string
} {
  const listBlock = extractRawSingleTag(xml, "AccessPointList") ?? xml
  const blocks = extractAllTags(listBlock, "AccessPoint")
  const accessPoints: S3ControlAccessPointSummary[] = blocks
    .map((block): S3ControlAccessPointSummary | null => {
      const name = extractLeafTag(block, "Name") ?? ""
      const bucket = extractLeafTag(block, "Bucket") ?? ""
      if (!name) return null
      return {
        name,
        bucket,
        alias: extractLeafTag(block, "Alias"),
        accessPointArn: extractLeafTag(block, "AccessPointArn"),
        networkOrigin: extractLeafTag(block, "NetworkOrigin"),
        creationDate: extractLeafTag(block, "CreationDate"),
        dataSourceId: extractLeafTag(block, "DataSourceId"),
        dataSourceType: extractLeafTag(block, "DataSourceType"),
      }
    })
    .filter((item): item is S3ControlAccessPointSummary => item !== null)
  const nextToken = extractLeafTag(xml, "NextToken")
  return { accessPoints, ...(nextToken ? { nextToken } : {}) }
}

export function parseGetAccessPointXml(xml: string): S3ControlAccessPointSummary {
  return {
    name: extractLeafTag(xml, "Name") ?? "",
    bucket: extractLeafTag(xml, "Bucket") ?? "",
    alias: extractLeafTag(xml, "Alias"),
    accessPointArn: extractLeafTag(xml, "AccessPointArn"),
    networkOrigin: extractLeafTag(xml, "NetworkOrigin"),
    creationDate: extractLeafTag(xml, "CreationDate"),
    dataSourceId: extractLeafTag(xml, "DataSourceId"),
    dataSourceType: extractLeafTag(xml, "DataSourceType"),
  }
}

export function parseCreateAccessPointXml(xml: string): { accessPointArn?: string; alias?: string } {
  return {
    accessPointArn: extractLeafTag(xml, "AccessPointArn"),
    alias: extractLeafTag(xml, "Alias"),
  }
}

export function parseAccessPointPolicyXml(xml: string): string | null {
  return extractLeafTag(xml, "Policy", { trim: false }) ?? null
}

export function parseAccessPointScopeXml(xml: string): S3ControlAccessPointScope {
  const scopeBlock = extractRawSingleTag(xml, "Scope") ?? xml
  const prefixesBlock = extractRawSingleTag(scopeBlock, "Prefixes") ?? scopeBlock
  const permissionsBlock = extractRawSingleTag(scopeBlock, "Permissions") ?? scopeBlock
  const rawPrefixes = extractAllTags(prefixesBlock, "Prefix")
    .map((v) => unescapeXml(v))
    .filter((p) => p.length > 0)
  const validPermissionSet = new Set<string>(ACCESS_POINT_SCOPE_PERMISSIONS)
  const rawPermissions = extractAllTags(permissionsBlock, "Permission")
    .map((v) => unescapeXml(v.trim()))
    .filter((p): p is AccessPointScopePermission => validPermissionSet.has(p))
  return {
    prefixes: rawPrefixes,
    permissions: rawPermissions,
  }
}

export function parseListTagsForResourceXml(xml: string): S3ControlTag[] {
  const tagsBlock = extractRawSingleTag(xml, "Tags") ?? xml
  const tagBlocks = extractAllTags(tagsBlock, "Tag")
  return tagBlocks
    .map((block) => {
      const key = extractLeafTag(block, "Key", { trim: false })
      if (!key) return null
      return {
        key,
        value: extractLeafTag(block, "Value", { trim: false }) ?? "",
      }
    })
    .filter((item): item is S3ControlTag => item !== null)
}

export class S3ControlClient {
  private readonly endpoint: string
  private readonly accountId: string
  private readonly awsClient: AwsClient
  private readonly fetchImpl: (input: Request | string, init?: RequestInit) => Promise<Response>

  constructor(config: S3ControlClientConfig) {
    this.endpoint = config.endpoint.replace(/\/+$/, "")
    this.accountId = (config.accountId || DEFAULT_S3_CONTROL_ACCOUNT_ID).trim() || DEFAULT_S3_CONTROL_ACCOUNT_ID
    this.awsClient = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      ...(config.sessionToken ? { sessionToken: config.sessionToken } : {}),
      region: config.region || "us-east-1",
      service: "s3control",
      retries: 0,
    })
    this.fetchImpl = config.fetchImpl ?? ((input, init) => fetch(input, init))
  }

  private async sendXml(
    method: "GET" | "PUT" | "POST" | "DELETE",
    path: string,
    options?: { body?: string; query?: Array<[string, string]> },
  ): Promise<string> {
    const baseUrl = `${this.endpoint}${path.startsWith("/") ? path : `/${path}`}`
    const queryString =
      options?.query && options.query.length > 0
        ? options.query.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join("&")
        : ""
    const targetUrl = queryString ? `${baseUrl}?${queryString}` : baseUrl

    const headers: Record<string, string> = {
      "x-amz-account-id": this.accountId,
      "x-amz-content-sha256": await computePayloadSha256Hex(options?.body),
    }
    if (options?.body !== undefined) {
      headers["Content-Type"] = "application/xml"
    }

    const signedRequest = await this.awsClient.sign(targetUrl, {
      method,
      headers,
      ...(options?.body !== undefined ? { body: options.body } : {}),
      aws: { singleEncode: true },
    })

    const response = await this.fetchImpl(signedRequest)
    const responseText = response.status === 204 ? "" : await response.text()

    if (!response.ok) {
      const xmlCode = responseText ? (getXmlErrorCode(responseText) ?? undefined) : undefined
      const xmlMessage = responseText ? getXmlErrorMessage(responseText) : null
      const headerCode = response.headers.get("x-amz-error-code")?.trim() || undefined
      throw new S3ControlError(
        xmlMessage || response.statusText || `S3 Control request failed (${response.status})`,
        response.status,
        xmlCode ?? headerCode,
      )
    }

    return responseText
  }

  async createAccessPoint(params: {
    name: string
    bucket: string
    scope?: S3ControlAccessPointScope
    vpcId?: string
  }): Promise<{ accessPointArn?: string; alias?: string }> {
    const body = serializeCreateAccessPointXml({
      bucket: params.bucket,
      scope: params.scope,
      vpcId: params.vpcId,
    })
    const xml = await this.sendXml("PUT", `/v20180820/accesspoint/${encodeRfc3986(params.name.trim())}`, {
      body,
    })
    return parseCreateAccessPointXml(xml)
  }

  async getAccessPoint(name: string): Promise<S3ControlAccessPointSummary> {
    const xml = await this.sendXml("GET", `/v20180820/accesspoint/${encodeRfc3986(name.trim())}`)
    return parseGetAccessPointXml(xml)
  }

  async deleteAccessPoint(name: string): Promise<void> {
    await this.sendXml("DELETE", `/v20180820/accesspoint/${encodeRfc3986(name.trim())}`)
  }

  async listAccessPointsForDirectoryBuckets(params?: {
    directoryBucket?: string
    maxResults?: number
    nextToken?: string
  }): Promise<{ accessPoints: S3ControlAccessPointSummary[]; nextToken?: string }> {
    const query: Array<[string, string]> = []
    if (params?.directoryBucket) query.push(["directoryBucket", params.directoryBucket.trim()])
    if (params?.maxResults) query.push(["maxResults", String(params.maxResults)])
    if (params?.nextToken) query.push(["nextToken", params.nextToken])
    const xml = await this.sendXml("GET", "/v20180820/accesspointfordirectory", { query })
    return parseAccessPointListXml(xml)
  }

  async putAccessPointPolicy(name: string, policyJson: string): Promise<void> {
    const body = serializePutAccessPointPolicyXml(policyJson)
    await this.sendXml("PUT", `/v20180820/accesspoint/${encodeRfc3986(name.trim())}/policy`, { body })
  }

  async getAccessPointPolicy(name: string): Promise<string | null> {
    const xml = await this.sendXml("GET", `/v20180820/accesspoint/${encodeRfc3986(name.trim())}/policy`)
    return parseAccessPointPolicyXml(xml)
  }

  async deleteAccessPointPolicy(name: string): Promise<void> {
    await this.sendXml("DELETE", `/v20180820/accesspoint/${encodeRfc3986(name.trim())}/policy`)
  }

  async putAccessPointScope(name: string, scope: S3ControlAccessPointScope): Promise<void> {
    const body = serializePutAccessPointScopeXml(scope)
    await this.sendXml("PUT", `/v20180820/accesspoint/${encodeRfc3986(name.trim())}/scope`, { body })
  }

  async getAccessPointScope(name: string): Promise<S3ControlAccessPointScope> {
    const xml = await this.sendXml("GET", `/v20180820/accesspoint/${encodeRfc3986(name.trim())}/scope`)
    return parseAccessPointScopeXml(xml)
  }

  async deleteAccessPointScope(name: string): Promise<void> {
    await this.sendXml("DELETE", `/v20180820/accesspoint/${encodeRfc3986(name.trim())}/scope`)
  }

  async tagResource(resourceArn: string, tags: S3ControlTag[]): Promise<void> {
    const body = serializeTagResourceXml(tags)
    await this.sendXml("POST", `/v20180820/tags/${encodeRfc3986(resourceArn.trim())}`, { body })
  }

  async untagResource(resourceArn: string, tagKeys: string[]): Promise<void> {
    const query: Array<[string, string]> = tagKeys.filter((k) => k.length > 0).map((k) => ["tagKeys", k])
    await this.sendXml("DELETE", `/v20180820/tags/${encodeRfc3986(resourceArn.trim())}`, { query })
  }

  async listTagsForResource(resourceArn: string): Promise<S3ControlTag[]> {
    const xml = await this.sendXml("GET", `/v20180820/tags/${encodeRfc3986(resourceArn.trim())}`)
    return parseListTagsForResourceXml(xml)
  }
}

// ============================================================================
// Pure XML Bucket Inventory & Metrics Configuration Operations (AwsClient S3)
// ============================================================================

export function serializeInventoryConfigurationXml(config: InventoryConfiguration): string {
  const id = escapeXml(config.Id ?? "")
  const isEnabled = config.IsEnabled ? "true" : "false"
  const includedVersions = escapeXml(config.IncludedObjectVersions ?? "Current")
  const frequency = escapeXml(config.Schedule?.Frequency ?? "Daily")
  const s3Dest = config.Destination?.S3BucketDestination
  const destBucket = escapeXml(s3Dest?.Bucket ?? "")
  const destFormat = escapeXml(s3Dest?.Format ?? "CSV")
  const destAccountXml = s3Dest?.AccountId ? `<AccountId>${escapeXml(s3Dest.AccountId)}</AccountId>` : ""
  const destPrefixXml = s3Dest?.Prefix ? `<Prefix>${escapeXml(s3Dest.Prefix)}</Prefix>` : ""
  const filterXml =
    config.Filter?.Prefix !== undefined ? `<Filter><Prefix>${escapeXml(config.Filter.Prefix)}</Prefix></Filter>` : ""
  const optionalFields = config.OptionalFields ?? []
  const optionalXml =
    optionalFields.length > 0
      ? `<OptionalFields>${optionalFields.map((f) => `<Field>${escapeXml(String(f))}</Field>`).join("")}</OptionalFields>`
      : ""

  return `<?xml version="1.0" encoding="UTF-8"?><InventoryConfiguration xmlns="${S3_XMLNS}"><Destination><S3BucketDestination>${destAccountXml}<Bucket>${destBucket}</Bucket><Format>${destFormat}</Format>${destPrefixXml}</S3BucketDestination></Destination><IsEnabled>${isEnabled}</IsEnabled>${filterXml}<Id>${id}</Id><IncludedObjectVersions>${includedVersions}</IncludedObjectVersions>${optionalXml}<Schedule><Frequency>${frequency}</Frequency></Schedule></InventoryConfiguration>`
}

export function parseInventoryConfigurationBlock(block: string): InventoryConfiguration | undefined {
  const id = extractLeafTag(block, "Id")
  if (!id) return undefined
  const isEnabled = extractLeafTag(block, "IsEnabled")?.toLowerCase() !== "false"
  const includedVersions = (extractLeafTag(block, "IncludedObjectVersions") ??
    "Current") as InventoryIncludedObjectVersions
  const scheduleBlock = extractRawSingleTag(block, "Schedule") ?? block
  const frequency = (extractLeafTag(scheduleBlock, "Frequency") ?? "Daily") as InventoryFrequency
  const destBlock = extractRawSingleTag(block, "S3BucketDestination")
  const destBucket = destBlock ? extractLeafTag(destBlock, "Bucket") : undefined
  const destFormat = (destBlock ? extractLeafTag(destBlock, "Format") : undefined) as InventoryFormat | undefined
  const destAccountId = destBlock ? extractLeafTag(destBlock, "AccountId") : undefined
  const destPrefix = destBlock ? extractLeafTag(destBlock, "Prefix", { trim: false }) : undefined
  const filterBlock = extractRawSingleTag(block, "Filter")
  const filterPrefix = filterBlock ? extractLeafTag(filterBlock, "Prefix", { trim: false }) : undefined
  const optionalBlock = extractRawSingleTag(block, "OptionalFields")
  const optionalFields = optionalBlock
    ? (extractAllTags(optionalBlock, "Field").map((f) => unescapeXml(f.trim())) as InventoryOptionalField[])
    : undefined

  return {
    Id: id,
    IsEnabled: isEnabled,
    IncludedObjectVersions: includedVersions,
    Schedule: { Frequency: frequency },
    Destination: {
      S3BucketDestination: {
        Bucket: destBucket,
        Format: destFormat,
        ...(destAccountId ? { AccountId: destAccountId } : {}),
        ...(destPrefix !== undefined ? { Prefix: destPrefix } : {}),
      },
    },
    ...(filterPrefix !== undefined ? { Filter: { Prefix: filterPrefix } } : {}),
    ...(optionalFields && optionalFields.length > 0 ? { OptionalFields: optionalFields } : {}),
  }
}

export function parseListInventoryConfigurationsXml(xml: string): {
  InventoryConfigurationList: InventoryConfiguration[]
  IsTruncated: boolean
  NextContinuationToken?: string
} {
  const blocks = extractAllTags(xml, "InventoryConfiguration")
  const list = blocks
    .map(parseInventoryConfigurationBlock)
    .filter((item): item is InventoryConfiguration => item !== undefined)
  const isTruncated = extractLeafTag(xml, "IsTruncated")?.toLowerCase() === "true"
  const nextToken = extractLeafTag(xml, "NextContinuationToken")
  return {
    InventoryConfigurationList: list,
    IsTruncated: isTruncated,
    ...(isTruncated && nextToken ? { NextContinuationToken: nextToken } : {}),
  }
}

export async function listBucketInventoryConfigurations(
  transport: S3ExpressTransport,
  bucket: string,
): Promise<InventoryConfiguration[]> {
  const configs: InventoryConfiguration[] = []
  let continuationToken: string | undefined
  const seen = new Set<string>()
  for (;;) {
    const query: Array<[string, string]> = []
    if (continuationToken) query.push(["continuation-token", continuationToken])
    const res = await sendS3ExpressRequest(transport, {
      method: "GET",
      path: `/${encodeRfc3986(bucket.trim())}`,
      subresource: "inventory",
      query,
    })
    const parsed = parseListInventoryConfigurationsXml(await res.text())
    configs.push(...parsed.InventoryConfigurationList)
    if (!parsed.IsTruncated || !parsed.NextContinuationToken) break
    if (seen.has(parsed.NextContinuationToken)) break
    seen.add(parsed.NextContinuationToken)
    continuationToken = parsed.NextContinuationToken
  }
  return configs
}

export async function getBucketInventoryConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
  id: string,
): Promise<InventoryConfiguration | undefined> {
  const res = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: `/${encodeRfc3986(bucket.trim())}`,
    subresource: "inventory",
    query: [["id", id.trim()]],
  })
  const xml = await res.text()
  const block = extractRawSingleTag(xml, "InventoryConfiguration") ?? xml
  return parseInventoryConfigurationBlock(block)
}

export async function putBucketInventoryConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
  config: InventoryConfiguration,
): Promise<void> {
  const id = (config.Id ?? "").trim()
  if (!id) throw new Error("Inventory configuration Id is required")
  const body = serializeInventoryConfigurationXml(config)
  await sendS3ExpressRequest(transport, {
    method: "PUT",
    path: `/${encodeRfc3986(bucket.trim())}`,
    subresource: "inventory",
    query: [["id", id]],
    headers: { "Content-Type": "application/xml" },
    body,
  })
}

export async function deleteBucketInventoryConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
  id: string,
): Promise<void> {
  await sendS3ExpressRequest(transport, {
    method: "DELETE",
    path: `/${encodeRfc3986(bucket.trim())}`,
    subresource: "inventory",
    query: [["id", id.trim()]],
  })
}

export function serializeMetricsConfigurationXml(config: MetricsConfiguration): string {
  const id = escapeXml(config.Id ?? "")
  const filter = config.Filter as
    | { Prefix?: string; AccessPointArn?: string; And?: { Prefix?: string; AccessPointArn?: string } }
    | undefined
  let filterXml = ""
  if (filter?.And) {
    const pXml = filter.And.Prefix !== undefined ? `<Prefix>${escapeXml(filter.And.Prefix)}</Prefix>` : ""
    const apXml = filter.And.AccessPointArn
      ? `<AccessPointArn>${escapeXml(filter.And.AccessPointArn)}</AccessPointArn>`
      : ""
    filterXml = `<Filter><And>${pXml}${apXml}</And></Filter>`
  } else if (filter?.Prefix !== undefined) {
    filterXml = `<Filter><Prefix>${escapeXml(filter.Prefix)}</Prefix></Filter>`
  } else if (filter?.AccessPointArn) {
    filterXml = `<Filter><AccessPointArn>${escapeXml(filter.AccessPointArn)}</AccessPointArn></Filter>`
  }
  return `<?xml version="1.0" encoding="UTF-8"?><MetricsConfiguration xmlns="${S3_XMLNS}"><Id>${id}</Id>${filterXml}</MetricsConfiguration>`
}

export function parseMetricsConfigurationBlock(block: string): MetricsConfiguration | undefined {
  const id = extractLeafTag(block, "Id")
  if (!id) return undefined
  const filterBlock = extractRawSingleTag(block, "Filter")
  if (!filterBlock) return { Id: id }
  const andBlock = extractRawSingleTag(filterBlock, "And")
  if (andBlock) {
    const prefix = extractLeafTag(andBlock, "Prefix", { trim: false })
    const accessPointArn = extractLeafTag(andBlock, "AccessPointArn")
    return {
      Id: id,
      Filter: {
        And: {
          ...(prefix !== undefined ? { Prefix: prefix } : {}),
          ...(accessPointArn ? { AccessPointArn: accessPointArn } : {}),
        },
      },
    }
  }
  const prefix = extractLeafTag(filterBlock, "Prefix", { trim: false })
  const accessPointArn = extractLeafTag(filterBlock, "AccessPointArn")
  if (prefix !== undefined) return { Id: id, Filter: { Prefix: prefix } }
  if (accessPointArn) return { Id: id, Filter: { AccessPointArn: accessPointArn } }
  return { Id: id }
}

export function parseListMetricsConfigurationsXml(xml: string): {
  MetricsConfigurationList: MetricsConfiguration[]
  IsTruncated: boolean
  NextContinuationToken?: string
} {
  const blocks = extractAllTags(xml, "MetricsConfiguration")
  const list = blocks
    .map(parseMetricsConfigurationBlock)
    .filter((item): item is MetricsConfiguration => item !== undefined)
  const isTruncated = extractLeafTag(xml, "IsTruncated")?.toLowerCase() === "true"
  const nextToken = extractLeafTag(xml, "NextContinuationToken")
  return {
    MetricsConfigurationList: list,
    IsTruncated: isTruncated,
    ...(isTruncated && nextToken ? { NextContinuationToken: nextToken } : {}),
  }
}

export async function listBucketMetricsConfigurations(
  transport: S3ExpressTransport,
  bucket: string,
): Promise<MetricsConfiguration[]> {
  const configs: MetricsConfiguration[] = []
  let continuationToken: string | undefined
  const seen = new Set<string>()
  for (;;) {
    const query: Array<[string, string]> = []
    if (continuationToken) query.push(["continuation-token", continuationToken])
    const res = await sendS3ExpressRequest(transport, {
      method: "GET",
      path: `/${encodeRfc3986(bucket.trim())}`,
      subresource: "metrics",
      query,
    })
    const parsed = parseListMetricsConfigurationsXml(await res.text())
    configs.push(...parsed.MetricsConfigurationList)
    if (!parsed.IsTruncated || !parsed.NextContinuationToken) break
    if (seen.has(parsed.NextContinuationToken)) break
    seen.add(parsed.NextContinuationToken)
    continuationToken = parsed.NextContinuationToken
  }
  return configs
}

export async function getBucketMetricsConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
  id: string,
): Promise<MetricsConfiguration | undefined> {
  const res = await sendS3ExpressRequest(transport, {
    method: "GET",
    path: `/${encodeRfc3986(bucket.trim())}`,
    subresource: "metrics",
    query: [["id", id.trim()]],
  })
  const xml = await res.text()
  const block = extractRawSingleTag(xml, "MetricsConfiguration") ?? xml
  return parseMetricsConfigurationBlock(block)
}

export async function putBucketMetricsConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
  config: MetricsConfiguration,
): Promise<void> {
  const id = (config.Id ?? "").trim()
  if (!id) throw new Error("Metrics configuration Id is required")
  const body = serializeMetricsConfigurationXml(config)
  await sendS3ExpressRequest(transport, {
    method: "PUT",
    path: `/${encodeRfc3986(bucket.trim())}`,
    subresource: "metrics",
    query: [["id", id]],
    headers: { "Content-Type": "application/xml" },
    body,
  })
}

export async function deleteBucketMetricsConfiguration(
  transport: S3ExpressTransport,
  bucket: string,
  id: string,
): Promise<void> {
  await sendS3ExpressRequest(transport, {
    method: "DELETE",
    path: `/${encodeRfc3986(bucket.trim())}`,
    subresource: "metrics",
    query: [["id", id.trim()]],
  })
}
