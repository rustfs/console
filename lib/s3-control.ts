import {
  DeleteBucketInventoryConfigurationCommand,
  DeleteBucketMetricsConfigurationCommand,
  GetBucketInventoryConfigurationCommand,
  GetBucketMetricsConfigurationCommand,
  ListBucketInventoryConfigurationsCommand,
  ListBucketMetricsConfigurationsCommand,
  PutBucketInventoryConfigurationCommand,
  PutBucketMetricsConfigurationCommand,
  type InventoryConfiguration,
  type MetricsConfiguration,
  type S3Client,
} from "@aws-sdk/client-s3"
import { AwsClient } from "@/lib/aws4fetch"
import { getXmlErrorCode, getXmlErrorMessage } from "@/lib/error-handler"
import { redactS3ExpressSecrets } from "@/lib/s3-express"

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

export class S3ControlError extends Error {
  status: number
  code?: string

  constructor(message: string, status: number, code?: string) {
    super(String(redactS3ExpressSecrets(message)))
    this.name = code ?? "S3ControlError"
    this.status = status
    this.code = code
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
    results.push(match[1])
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
      sessionToken: config.sessionToken,
      region: config.region || "us-east-1",
      service: "s3control",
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
      throw new S3ControlError(
        xmlMessage || response.statusText || `S3 Control request failed (${response.status})`,
        response.status,
        xmlCode,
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

export async function listBucketInventoryConfigurations(
  client: S3Client,
  bucket: string,
): Promise<InventoryConfiguration[]> {
  const configs: InventoryConfiguration[] = []
  let continuationToken: string | undefined
  const seen = new Set<string>()
  for (;;) {
    const res = await client.send(
      new ListBucketInventoryConfigurationsCommand({
        Bucket: bucket,
        ContinuationToken: continuationToken,
      }),
    )
    configs.push(...(res.InventoryConfigurationList ?? []))
    if (!res.IsTruncated || !res.NextContinuationToken) break
    if (seen.has(res.NextContinuationToken)) break
    seen.add(res.NextContinuationToken)
    continuationToken = res.NextContinuationToken
  }
  return configs
}

export async function getBucketInventoryConfiguration(
  client: S3Client,
  bucket: string,
  id: string,
): Promise<InventoryConfiguration | undefined> {
  const res = await client.send(new GetBucketInventoryConfigurationCommand({ Bucket: bucket, Id: id }))
  return res.InventoryConfiguration
}

export async function putBucketInventoryConfiguration(
  client: S3Client,
  bucket: string,
  config: InventoryConfiguration,
): Promise<void> {
  await client.send(
    new PutBucketInventoryConfigurationCommand({
      Bucket: bucket,
      Id: config.Id,
      InventoryConfiguration: config,
    }),
  )
}

export async function deleteBucketInventoryConfiguration(client: S3Client, bucket: string, id: string): Promise<void> {
  await client.send(new DeleteBucketInventoryConfigurationCommand({ Bucket: bucket, Id: id }))
}

export async function listBucketMetricsConfigurations(
  client: S3Client,
  bucket: string,
): Promise<MetricsConfiguration[]> {
  const configs: MetricsConfiguration[] = []
  let continuationToken: string | undefined
  const seen = new Set<string>()
  for (;;) {
    const res = await client.send(
      new ListBucketMetricsConfigurationsCommand({
        Bucket: bucket,
        ContinuationToken: continuationToken,
      }),
    )
    configs.push(...(res.MetricsConfigurationList ?? []))
    if (!res.IsTruncated || !res.NextContinuationToken) break
    if (seen.has(res.NextContinuationToken)) break
    seen.add(res.NextContinuationToken)
    continuationToken = res.NextContinuationToken
  }
  return configs
}

export async function getBucketMetricsConfiguration(
  client: S3Client,
  bucket: string,
  id: string,
): Promise<MetricsConfiguration | undefined> {
  const res = await client.send(new GetBucketMetricsConfigurationCommand({ Bucket: bucket, Id: id }))
  return res.MetricsConfiguration
}

export async function putBucketMetricsConfiguration(
  client: S3Client,
  bucket: string,
  config: MetricsConfiguration,
): Promise<void> {
  await client.send(
    new PutBucketMetricsConfigurationCommand({
      Bucket: bucket,
      Id: config.Id,
      MetricsConfiguration: config,
    }),
  )
}

export async function deleteBucketMetricsConfiguration(client: S3Client, bucket: string, id: string): Promise<void> {
  await client.send(new DeleteBucketMetricsConfigurationCommand({ Bucket: bucket, Id: id }))
}
