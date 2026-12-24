import forge from "node-forge"
import type { ApiClient } from "./api-client"
import type { LifecycleFilterTag } from "./bucket-lifecycle"
import type { LifecycleRule } from "./lifecycle-display"

export interface HourlyLifecycleRule {
  id: string
  status: "Enabled" | "Disabled"
  hours: number
  filter: {
    prefix?: string
    tags?: LifecycleFilterTag[]
    objectSizeGreaterThan?: number
    objectSizeLessThan?: number
  }
}

export interface HourlyLifecycleConfiguration {
  version: 1
  revision: string
  rules: HourlyLifecycleRule[]
}

const REVISION_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
export const MAX_LIFECYCLE_HOURS = 2_147_483_647
type LifecycleAdminClient = Pick<ApiClient, "resolveUrl" | "get" | "put">

function hourlyLifecycleEndpoint(api: LifecycleAdminClient, bucket: string): string {
  // Keep the configured admin origin and any reverse-proxy path before the API prefix.
  const url = new URL(api.resolveUrl(""))
  const base = url.pathname.replace(/\/$/, "")
  const admin = /^(.*\/rustfs\/admin)\/v[34]$/.exec(base)?.[1] ?? "/rustfs/admin"
  url.pathname = `${admin}/v4/buckets/${encodeURIComponent(bucket)}/lifecycle/hourly`
  url.search = ""
  url.hash = ""
  return url.toString()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
}

export function isPositiveLifecycleHours(value: unknown): value is number {
  return isNonnegativeInteger(value) && value > 0 && value <= MAX_LIFECYCLE_HOURS
}

function isHourlyRule(value: unknown): value is HourlyLifecycleRule {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    !value.id ||
    (value.status !== "Enabled" && value.status !== "Disabled") ||
    !isPositiveLifecycleHours(value.hours) ||
    !isRecord(value.filter)
  ) {
    return false
  }
  const { prefix, tags, objectSizeGreaterThan, objectSizeLessThan } = value.filter
  return (
    (prefix == null || typeof prefix === "string") &&
    (tags == null ||
      (Array.isArray(tags) &&
        tags.every((tag) => isRecord(tag) && typeof tag.key === "string" && typeof tag.value === "string"))) &&
    (objectSizeGreaterThan == null || isNonnegativeInteger(objectSizeGreaterThan)) &&
    (objectSizeLessThan == null || isNonnegativeInteger(objectSizeLessThan))
  )
}

export function parseHourlyLifecycle(value: unknown): HourlyLifecycleConfiguration {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    typeof value.revision !== "string" ||
    !REVISION_PATTERN.test(value.revision) ||
    !Array.isArray(value.rules) ||
    !value.rules.every(isHourlyRule) ||
    new Set(value.rules.map(({ id }) => id)).size !== value.rules.length
  ) {
    throw new Error("Invalid hourly lifecycle configuration")
  }
  return { version: 1, revision: value.revision, rules: value.rules }
}

export function getHourlyLifecycleError(error: unknown) {
  if (!isRecord(error)) return "failed"
  if (error.status === 426 || (error.status === 501 && error.code === "NotImplemented")) return "unsupported"
  if (error.status === 403) return "forbidden"
  if (error.status === 409 && error.code === "HourlyLifecycleUnavailable") return "unavailable"
  if (error.status === 412) return "conflict"
  return "failed"
}

export async function getHourlyLifecycle(api: LifecycleAdminClient, bucket: string) {
  try {
    const value: unknown = await api.get(hourlyLifecycleEndpoint(api, bucket), { suppress403Redirect: true })
    return parseHourlyLifecycle(value)
  } catch (error) {
    if (getHourlyLifecycleError(error) === "unsupported") return null
    throw error
  }
}

export async function putHourlyLifecycle(
  api: LifecycleAdminClient,
  bucket: string,
  revision: string,
  rules: HourlyLifecycleRule[],
) {
  const json = JSON.stringify({ version: 1, rules })
  const digest = forge.md.sha256.create().update(json, "utf8").digest().toHex()
  const value: unknown = await api.put(hourlyLifecycleEndpoint(api, bucket), new TextEncoder().encode(json), {
    headers: { "Content-Type": "application/json", "If-Match": `"${revision}"`, "X-Amz-Content-Sha256": digest },
    suppress403Redirect: true,
    suppressBodyLogging: true,
  })
  return parseHourlyLifecycle(value)
}

export function toHourlyLifecycleRow(rule: HourlyLifecycleRule): LifecycleRule {
  return {
    ID: rule.id,
    Status: rule.status,
    Filter: { Prefix: rule.filter.prefix },
    hourlyHours: rule.hours,
  }
}
