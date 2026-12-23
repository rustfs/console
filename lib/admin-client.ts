import type { ApiClient, ApiTransport } from "./api-client"
import type { IApiErrorHandler } from "@/types/api"
import { adminV5, type GetApiCapabilitiesResponse, type GetBucketQuotaResponse } from "./admin-v5-contract"
import { isMissingBucketConfiguration } from "./bucket-configuration"

export interface BucketQuota {
  quota: number | bigint | null
  size: number | bigint | null
  etag?: string
}

interface AdminOptions {
  mode: "legacy" | "auto"
  signal: AbortSignal
  errorHandler: IApiErrorHandler
}

function uniqueStrings(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.length > 0) &&
    new Set(value).size === value.length
  )
}

function supportsQuota(value: GetApiCapabilitiesResponse) {
  const views = value?.supportedViews === undefined ? [] : value.supportedViews
  if (
    value?.name !== "apiCapabilities" ||
    value.apiVersion !== "v5" ||
    !uniqueStrings(value.methods) ||
    (value.features !== undefined && !uniqueStrings(value.features)) ||
    !Array.isArray(views) ||
    !views.every((item) => typeof item?.method === "string" && uniqueStrings(item.views)) ||
    !uniqueStrings(views.map((item) => item.method))
  )
    throw new Error("Invalid Admin API capabilities")
  const quotaViews = views.find((item) => item.method === "GetBucketQuota")
  return value.methods.includes("GetBucketQuota") && (!quotaViews || quotaViews.views.includes("FULL"))
}

function parseBytes(value: unknown, positive: boolean) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value)) throw new Error("Invalid quota byte count")
  const bytes = BigInt(value)
  if ((positive && bytes === 0n) || bytes > 0xffff_ffff_ffff_ffffn) throw new Error("Quota byte count out of range")
  return bytes
}

function readQuota(bucket: string, value: GetBucketQuotaResponse): BucketQuota {
  if (
    value?.name !== `buckets/${bucket}/quota` ||
    typeof value.etag !== "string" ||
    !/^"[^"]+"$/.test(value.etag) ||
    (value.mode !== "HARD" && value.mode !== "UNLIMITED") ||
    (value.mode === "UNLIMITED" && value.limitBytes !== undefined) ||
    (value.usageState !== "MEASURED" && value.usageState !== "UNKNOWN") ||
    (value.usageState === "UNKNOWN" && value.usedBytes !== undefined) ||
    (value.reservationProtocol !== undefined && ![1, 2].includes(value.reservationProtocol))
  )
    throw new Error("Invalid bucket quota")
  return {
    quota: value.mode === "HARD" ? parseBytes(value.limitBytes, true) : null,
    size: value.usageState === "MEASURED" ? parseBytes(value.usedBytes, false) : null,
    etag: value.etag,
  }
}

async function adminError(response: Response) {
  const payload = await response.json().catch(() => null)
  const error = payload?.error
  const info =
    Array.isArray(error?.details) &&
    error.details.find(
      (detail: Record<string, unknown>) =>
        detail?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo" && detail.domain === "admin.rustfs.com",
    )
  return Object.assign(
    new Error(typeof error?.message === "string" ? error.message : `Admin API error ${response.status}`),
    {
      status: response.status,
      code: typeof error?.status === "string" ? error.status : undefined,
      reason: typeof info?.reason === "string" ? info.reason : undefined,
    },
  )
}

/** One instance per authenticated session and management endpoint. */
export function createAdminClient(
  legacy: ApiClient,
  transport: ApiTransport,
  { mode, signal, errorHandler }: AdminOptions,
) {
  const pending = new Map<string, Promise<BucketQuota | null>>()

  async function get(route: (typeof adminV5)["GetApiCapabilities" | "GetBucketQuota"], bucket?: string) {
    signal.throwIfAborted()
    const url = legacy.resolveUrl(route.path.replace("{bucket}", encodeURIComponent(bucket ?? "")))
    const response = await transport.fetch(url, {
      method: route.method,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      headers: { Accept: "application/json" },
    })
    signal.throwIfAborted()
    if (!response.ok) {
      if (response.status === 401) await errorHandler.handle401(url)
      throw await adminError(response)
    }
    if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
      throw new Error("Expected an Admin API JSON response")
    }
    const value = await response.json()
    signal.throwIfAborted()
    return value
  }

  function discover() {
    // Preserve a failed background probe for the first reader, then allow an explicit refresh.
    return {
      expires: Date.now() + 60_000,
      result: get(adminV5.GetApiCapabilities)
        .then(supportsQuota)
        .then(
          (supported) => ({ supported }),
          (error: unknown) => ({ error }),
        ),
    }
  }
  let discovery = mode === "auto" ? discover() : undefined

  async function load(bucket: string) {
    signal.throwIfAborted()
    if (!bucket || bucket === "." || bucket === ".." || /[\\/%]/.test(bucket)) throw new Error("Invalid quota bucket")
    if (mode === "auto") {
      if (!discovery || discovery.expires <= Date.now()) discovery = discover()
      const current = discovery
      const outcome = await current.result
      signal.throwIfAborted()
      if ("error" in outcome) {
        if (current === discovery) discovery = undefined
        throw outcome.error
      }
      if (outcome.supported) return readQuota(bucket, await get(adminV5.GetBucketQuota, bucket))
    }
    try {
      const value = await legacy.get(`/quota/${encodeURIComponent(bucket)}`, {
        suppress403Redirect: true,
        ...(mode === "auto" && { redirect: "error" }),
        signal,
      })
      signal.throwIfAborted()
      return value as BucketQuota | null
    } catch (error) {
      signal.throwIfAborted()
      if (isMissingBucketConfiguration(error, "quota")) return null
      throw error
    }
  }

  async function getBucketQuota(bucket: string) {
    const existing = pending.get(bucket)
    if (existing) return existing
    const request = load(bucket)
    pending.set(bucket, request)
    try {
      return await request
    } finally {
      pending.delete(bucket)
    }
  }

  return { getBucketQuota }
}
export type AdminClient = ReturnType<typeof createAdminClient>
