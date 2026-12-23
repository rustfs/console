import type { ApiClient, ApiTransport } from "./api-client"
import type { IApiErrorHandler } from "@/types/api"
import {
  adminV5,
  type GetApiCapabilitiesResponse,
  type GetBucketQuotaResponse,
  type GetStorageUnitsResponse,
  type GetKvOverviewResponse,
} from "./admin-v5-contract"
import {
  normalizeRuntimeCapabilities,
  readRuntimeFeatures,
  type RuntimeCapabilitiesNormalization,
} from "./runtime-capabilities"
import { replicationDiscoveryDenied } from "./bucket-replication-rules"
import { normalizeVersionCheckSnapshot, readReleaseInfo } from "./version-check"
import { assertKvBinding, validatedPlacement, validCacheBucket, type KvOverview } from "./kv-cache/workspace"
import type { KvClient } from "./kv-cache/client"
import type { StorageUnitSystem } from "./storage-units"
import { isMissingBucketConfiguration } from "./bucket-configuration"

export interface BucketQuota {
  quota: number | bigint | null
  size: number | bigint | null
  etag?: string
}

// Generated routes alone do not opt new operations into the Console rollout.
const autoMethods = [
  "GetBucketQuota",
  "GetStorageUnits",
  "GetKvOverview",
  "GetRuntimeCapabilities",
  "GetReleaseInfo",
] as const satisfies readonly (keyof typeof adminV5)[]

interface AdminOptions {
  mode: "legacy" | "auto"
  methods?: string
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

function readCapabilities(value: GetApiCapabilitiesResponse) {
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
  return value
}

function parseBytes(value: unknown, positive = false) {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value)) throw new Error("Invalid byte count")
  const bytes = BigInt(value)
  if ((positive && bytes === 0n) || bytes > 0xffff_ffff_ffff_ffffn) throw new Error("Byte count out of range")
  return bytes
}

function validEtag(value: unknown): value is string {
  return typeof value === "string" && /^"[^"]+"$/.test(value)
}

function readKvOverview(bucket: string, includeSample: boolean, value: GetKvOverviewResponse): KvOverview {
  if (value?.name !== `buckets/${bucket}/kvOverview` || !validEtag(value.bindingEtag)) {
    throw new Error("Invalid KV overview")
  }
  const placement = validatedPlacement(value.placement)
  const overview: KvOverview = {
    bindingEtag: value.bindingEtag,
    placement: { ...placement, raw: JSON.stringify(placement) },
  }
  if (!includeSample) {
    if (value.sampleState !== undefined || value.sample !== undefined) throw new Error("Unexpected KV sample")
    return overview
  }
  if (value.sampleState === "PERMISSION_DENIED" || value.sampleState === "UNAVAILABLE") {
    if (value.sample !== undefined) throw new Error("Unexpected KV sample")
    return { ...overview, sample: { state: value.sampleState } }
  }
  if (value.sampleState !== "AVAILABLE" || !Array.isArray(value.sample) || value.sample.length > 4)
    throw new Error("Invalid KV sample")
  const keys = new Set<string>()
  const items = value.sample.map((item) => {
    if (
      typeof item?.key !== "string" ||
      !item.key ||
      keys.has(item.key) ||
      typeof item.etag !== "string" ||
      typeof item.lastModified !== "string" ||
      !Number.isFinite(Date.parse(item.lastModified))
    )
      throw new Error("Invalid KV sample entry")
    keys.add(item.key)
    return {
      key: item.key,
      size: parseBytes(item.sizeBytes),
      etag: item.etag,
      lastModified: new Date(item.lastModified),
    }
  })
  return { ...overview, sample: { state: "AVAILABLE", items } }
}

function readQuota(bucket: string, value: GetBucketQuotaResponse): BucketQuota {
  if (
    value?.name !== `buckets/${bucket}/quota` ||
    !validEtag(value.etag) ||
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

function shareRead<T>(load: () => Promise<T>) {
  let request: Promise<T> | undefined
  return () =>
    (request ??= load().finally(() => {
      request = undefined
    }))
}

/** One instance per authenticated session and management endpoint. */
export function createAdminClient(
  legacy: ApiClient,
  transport: ApiTransport,
  { mode, methods, signal, errorHandler }: AdminOptions,
) {
  const pending = new Map<string, Promise<BucketQuota | null>>()

  async function get(
    route: (typeof adminV5)[keyof typeof adminV5],
    bucket?: string,
    includeSample = false,
    scope = signal,
  ) {
    scope.throwIfAborted()
    const path = route.path.replace("{bucket}", encodeURIComponent(bucket ?? ""))
    const url = legacy.resolveUrl(path + (includeSample ? "?includeSample=true" : ""))
    const requestSignal = AbortSignal.any([scope, AbortSignal.timeout(10_000)])
    const response = await transport.fetch(url, {
      method: route.method,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: requestSignal,
      headers: { Accept: "application/json" },
    })
    requestSignal.throwIfAborted()
    if (!response.ok) {
      if (response.status === 401) await errorHandler.handle401(url)
      throw await adminError(response)
    }
    if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
      throw new Error("Expected an Admin API JSON response")
    }
    const value = await response.json()
    requestSignal.throwIfAborted()
    return value
  }

  function discover() {
    // Preserve a failed background probe for the first reader, then allow an explicit refresh.
    return {
      expires: Date.now() + 60_000,
      result: get(adminV5.GetApiCapabilities)
        .then(readCapabilities)
        .then(
          (capabilities) => ({ capabilities }),
          (error: unknown) => ({ error }),
        ),
    }
  }
  const configured = methods?.split(",").map((name) => name.trim())
  const enabled = mode === "auto" ? autoMethods.filter((method) => !configured || configured.includes(method)) : []
  let discovery = enabled.length ? discover() : undefined

  async function supports(method: (typeof autoMethods)[number], view?: string) {
    signal.throwIfAborted()
    if (!enabled.includes(method)) return false
    if (!discovery || discovery.expires <= Date.now()) discovery = discover()
    const current = discovery
    const outcome = await current.result
    signal.throwIfAborted()
    if ("error" in outcome) {
      if (current === discovery) discovery = undefined
      throw outcome.error
    }
    const { methods, supportedViews } = outcome.capabilities
    const views = supportedViews?.find((item) => item.method === method)
    return methods.includes(method) && (!view || !views || views.views.includes(view))
  }

  const legacyOptions = { suppress403Redirect: true, ...(mode === "auto" && { redirect: "error" as const }), signal }

  async function getKvOverview(
    engine: Pick<KvClient, "placement">,
    bucket: string,
    includeSample: boolean,
    request?: AbortSignal,
  ): Promise<KvOverview> {
    if (!validCacheBucket(bucket)) throw new Error("Invalid bucket name")
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const supported = await supports("GetKvOverview")
    scope.throwIfAborted()
    if (supported) {
      return readKvOverview(bucket, includeSample, await get(adminV5.GetKvOverview, bucket, includeSample, scope))
    }
    const placement = await assertKvBinding(engine, bucket, scope)
    scope.throwIfAborted()
    return { placement }
  }

  const getRuntimeCapabilities = shareRead(async (): Promise<RuntimeCapabilitiesNormalization> => {
    if (await supports("GetRuntimeCapabilities")) {
      return { capabilities: readRuntimeFeatures(await get(adminV5.GetRuntimeCapabilities)) }
    }
    try {
      const response = await legacy.get(legacy.resolveUrl("/rustfs/admin/v4/runtime/capabilities"), legacyOptions)
      signal.throwIfAborted()
      return normalizeRuntimeCapabilities(response)
    } catch (error) {
      signal.throwIfAborted()
      // Only the original v4 denial allows the legacy forms to rely on separate S3 rights.
      if (replicationDiscoveryDenied(error)) return { capabilities: null, discoveryDenied: true }
      throw error
    }
  })

  const getReleaseInfo = shareRead(async () => {
    if (await supports("GetReleaseInfo")) return readReleaseInfo(await get(adminV5.GetReleaseInfo))
    const response = await legacy.get("/version-check", legacyOptions)
    signal.throwIfAborted()
    return normalizeVersionCheckSnapshot(response)
  })

  async function getStorageUnits() {
    if (!(await supports("GetStorageUnits"))) {
      const value = await legacy.get("/storage-units", { ...legacyOptions, dedupe: false })
      signal.throwIfAborted()
      return value
    }
    const value: GetStorageUnitsResponse = await get(adminV5.GetStorageUnits)
    if (
      value?.name !== "storageUnits" ||
      (value.mode !== "BINARY" && value.mode !== "DECIMAL") ||
      typeof value.canUpdate !== "boolean" ||
      !validEtag(value.etag)
    ) {
      throw new Error("Invalid storage unit configuration response")
    }
    return { mode: value.mode === "BINARY" ? "binary" : "decimal", can_update: value.canUpdate }
  }

  // This pilot only migrates reads. Keep writes on the explicitly selected legacy method.
  async function updateStorageUnits(mode: StorageUnitSystem) {
    signal.throwIfAborted()
    const value = await legacy.put("/storage-units", { mode }, legacyOptions)
    signal.throwIfAborted()
    return value
  }

  async function load(bucket: string) {
    signal.throwIfAborted()
    if (!bucket || bucket === "." || bucket === ".." || /[\\/%]/.test(bucket)) throw new Error("Invalid quota bucket")
    if (await supports("GetBucketQuota", "FULL")) return readQuota(bucket, await get(adminV5.GetBucketQuota, bucket))
    try {
      const value = await legacy.get(`/quota/${encodeURIComponent(bucket)}`, legacyOptions)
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

  return { getBucketQuota, getKvOverview, getStorageUnits, updateStorageUnits, getRuntimeCapabilities, getReleaseInfo }
}
export type AdminClient = ReturnType<typeof createAdminClient>
