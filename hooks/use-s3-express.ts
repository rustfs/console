"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { InventoryConfiguration, MetricsConfiguration, SessionMode } from "@aws-sdk/client-s3"
import { useApiOptional } from "@/contexts/api-context"
import { useAuth } from "@/contexts/auth-context"
import { useS3Optional } from "@/contexts/s3-context"
import { configManager } from "@/lib/config"
import {
  buildDirectoryBucketArn,
  createDirectoryBucket,
  createExpressSession,
  inspectBucketKind,
  normalizeS3ExpressCapabilities,
  type BucketKind,
  type S3ExpressCapabilities,
  type S3ExpressSessionSummary,
} from "@/lib/s3-express"
import {
  S3ControlClient,
  deleteBucketInventoryConfiguration,
  deleteBucketMetricsConfiguration,
  getBucketInventoryConfiguration,
  getBucketMetricsConfiguration,
  listBucketInventoryConfigurations,
  listBucketMetricsConfigurations,
  putBucketInventoryConfiguration,
  putBucketMetricsConfiguration,
  type S3ControlAccessPointScope,
  type S3ControlTag,
} from "@/lib/s3-control"
import type { ApiClient } from "@/lib/api-client"

const CAPABILITIES_CACHE_MS = 30_000
const BUCKET_KIND_CACHE_MS = 30_000

const FALLBACK_CAPABILITIES: S3ExpressCapabilities = {
  readEnabled: false,
  writeEnabled: false,
  readState: "unsupported",
  writeState: "unsupported",
  supported: false,
  canCreateDirectoryBuckets: false,
  reason: "S3 Express One Zone capabilities are unavailable on this server.",
  zones: [],
  source: "fallback",
}

let capCacheApi: ApiClient | null = null
let capCacheData: S3ExpressCapabilities | null = null
let capCacheTime = 0
let capInflight: Promise<S3ExpressCapabilities> | null = null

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

export function useS3ExpressCapabilities() {
  const api = useApiOptional()
  const [capabilities, setCapabilities] = useState<S3ExpressCapabilities>(() =>
    api && capCacheApi === api && capCacheData && Date.now() - capCacheTime < CAPABILITIES_CACHE_MS
      ? capCacheData
      : FALLBACK_CAPABILITIES,
  )
  const [isLoading, setIsLoading] = useState<boolean>(
    () => !(api && capCacheApi === api && capCacheData && Date.now() - capCacheTime < CAPABILITIES_CACHE_MS),
  )
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)

  const load = useCallback(
    async (force = false) => {
      if (!api) {
        if (mountedRef.current) {
          setCapabilities(FALLBACK_CAPABILITIES)
          setIsLoading(false)
        }
        return FALLBACK_CAPABILITIES
      }

      if (capCacheApi !== api) {
        capCacheApi = api
        capCacheData = null
        capCacheTime = 0
        capInflight = null
      }

      if (!force && capCacheData && Date.now() - capCacheTime < CAPABILITIES_CACHE_MS) {
        if (mountedRef.current) {
          setCapabilities(capCacheData)
          setIsLoading(false)
          setError(null)
        }
        return capCacheData
      }

      if (mountedRef.current) {
        setIsLoading(true)
        setError(null)
      }

      const fetchTask =
        !force && capInflight
          ? capInflight
          : (async () => {
              const [capResult, infoResult] = await Promise.allSettled([
                api.get(api.resolveUrl("/rustfs/admin/v4/runtime/capabilities"), {
                  suppress403Redirect: true,
                }),
                api.get("/info", {
                  suppress403Redirect: true,
                }),
              ])

              const capPayload = capResult.status === "fulfilled" ? capResult.value : null
              const infoPayload = infoResult.status === "fulfilled" ? infoResult.value : null
              const normalized = normalizeS3ExpressCapabilities(capPayload, infoPayload)
              if (capCacheApi === api) {
                capCacheData = normalized
                capCacheTime = Date.now()
              }
              return normalized
            })()

      capInflight = fetchTask
      try {
        const result = await fetchTask
        if (mountedRef.current) {
          setCapabilities(result)
          setError(null)
        }
        return result
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to load S3 Express capabilities"
        if (mountedRef.current) {
          setCapabilities(FALLBACK_CAPABILITIES)
          setError(msg)
        }
        return FALLBACK_CAPABILITIES
      } finally {
        if (capInflight === fetchTask) capInflight = null
        if (mountedRef.current) setIsLoading(false)
      }
    },
    [api],
  )

  useEffect(() => {
    mountedRef.current = true
    void load(false)
    return () => {
      mountedRef.current = false
    }
  }, [load])

  return {
    capabilities,
    isLoading,
    error,
    reload: () => load(true),
  }
}

export function useBucketKind(bucketName: string) {
  const client = useS3Optional()
  const cached = bucketName ? getCachedBucketKind(bucketName) : undefined
  const [info, setInfo] = useState<{
    bucketKind: BucketKind
    zoneId?: string
    bucketArn?: string
    bucketRegion?: string
  }>(() =>
    cached
      ? {
          bucketKind: cached.bucketKind,
          zoneId: cached.zoneId,
          bucketArn: cached.bucketArn,
          bucketRegion: cached.bucketRegion,
        }
      : { bucketKind: "general" },
  )
  const [loading, setLoading] = useState<boolean>(Boolean(bucketName && !cached))
  const requestIdRef = useRef(0)

  const reload = useCallback(async () => {
    if (!bucketName || !client) {
      setInfo({ bucketKind: "general" })
      setLoading(false)
      return
    }
    const requestId = ++requestIdRef.current
    setLoading(true)
    try {
      const detected = await inspectBucketKind(client, bucketName)
      if (requestId !== requestIdRef.current) return
      const resolvedArn =
        detected.bucketKind === "directory"
          ? detected.bucketArn || buildDirectoryBucketArn(bucketName, detected.bucketRegion || "us-east-1")
          : undefined
      const resolved = { ...detected, bucketArn: resolvedArn }
      setInfo(resolved)
      primeBucketKindCache([
        {
          Name: bucketName,
          bucketKind: resolved.bucketKind,
          zoneId: resolved.zoneId,
          bucketArn: resolved.bucketArn,
          BucketRegion: resolved.bucketRegion,
        },
      ])
    } catch {
      if (requestId !== requestIdRef.current) return
      // Fail safe: preserve cached classification if available; never guess directory from name alone.
      const fallback = getCachedBucketKind(bucketName)
      if (fallback) {
        setInfo({
          bucketKind: fallback.bucketKind,
          zoneId: fallback.zoneId,
          bucketArn: fallback.bucketArn,
          bucketRegion: fallback.bucketRegion,
        })
      } else {
        setInfo({ bucketKind: "general" })
      }
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [bucketName, client])

  useEffect(() => {
    const existing = bucketName ? getCachedBucketKind(bucketName) : undefined
    if (existing) {
      setInfo({
        bucketKind: existing.bucketKind,
        zoneId: existing.zoneId,
        bucketArn: existing.bucketArn,
        bucketRegion: existing.bucketRegion,
      })
      setLoading(false)
      // Still verify via HeadBucket in background when ARN or zoneId is missing for directory buckets
      if (existing.bucketKind === "directory" && (!existing.bucketArn || !existing.zoneId)) {
        void reload()
      }
      return
    }
    void reload()
  }, [bucketName, reload])

  return {
    ...info,
    isDirectoryBucket: info.bucketKind === "directory",
    loading,
    reload,
  }
}

export function useS3ExpressSession(bucketName: string) {
  const client = useS3Optional()
  const [session, setSession] = useState<S3ExpressSessionSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const inspectSession = useCallback(
    async (mode?: SessionMode) => {
      if (!client || !bucketName) return null
      setLoading(true)
      setError(null)
      try {
        const result = await createExpressSession(client, bucketName, mode)
        setSession(result.summary)
        return result.summary
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to create directory session"
        setError(msg)
        setSession(null)
        return null
      } finally {
        setLoading(false)
      }
    },
    [client, bucketName],
  )

  return {
    session,
    loading,
    error,
    inspectSession,
  }
}

export function useS3ExpressActions() {
  const client = useS3Optional()
  const { credentials } = useAuth()

  const getControlClient = useCallback(async (): Promise<S3ControlClient> => {
    if (!credentials?.AccessKeyId || !credentials?.SecretAccessKey) {
      throw new Error("Authentication required for S3 Control operations")
    }
    const siteConfig = await configManager.loadConfig()
    return new S3ControlClient({
      endpoint: siteConfig.s3.endpoint,
      region: siteConfig.s3.region || "us-east-1",
      accessKeyId: credentials.AccessKeyId,
      secretAccessKey: credentials.SecretAccessKey,
      sessionToken: credentials.SessionToken,
    })
  }, [credentials])

  return useMemo(
    () => ({
      createDirectoryBucket: async (params: { bucket: string; zoneId: string }) => {
        if (!client) throw new Error("S3 client is not ready")
        const result = await createDirectoryBucket(client, params)
        primeBucketKindCache([
          {
            Name: params.bucket.trim(),
            bucketKind: "directory",
            zoneId: params.zoneId.trim(),
            bucketArn: result.BucketArn,
          },
        ])
        return result
      },
      listAccessPoints: async (directoryBucket: string, nextToken?: string) => {
        const control = await getControlClient()
        return control.listAccessPointsForDirectoryBuckets({ directoryBucket, nextToken })
      },
      createAccessPoint: async (params: {
        name: string
        bucket: string
        scope?: S3ControlAccessPointScope
        vpcId?: string
      }) => {
        const control = await getControlClient()
        return control.createAccessPoint(params)
      },
      getAccessPoint: async (name: string) => {
        const control = await getControlClient()
        return control.getAccessPoint(name)
      },
      deleteAccessPoint: async (name: string) => {
        const control = await getControlClient()
        return control.deleteAccessPoint(name)
      },
      getAccessPointPolicy: async (name: string) => {
        const control = await getControlClient()
        return control.getAccessPointPolicy(name)
      },
      putAccessPointPolicy: async (name: string, policyJson: string) => {
        const control = await getControlClient()
        return control.putAccessPointPolicy(name, policyJson)
      },
      deleteAccessPointPolicy: async (name: string) => {
        const control = await getControlClient()
        return control.deleteAccessPointPolicy(name)
      },
      getAccessPointScope: async (name: string) => {
        const control = await getControlClient()
        return control.getAccessPointScope(name)
      },
      putAccessPointScope: async (name: string, scope: S3ControlAccessPointScope) => {
        const control = await getControlClient()
        return control.putAccessPointScope(name, scope)
      },
      deleteAccessPointScope: async (name: string) => {
        const control = await getControlClient()
        return control.deleteAccessPointScope(name)
      },
      listResourceTags: async (resourceArn: string) => {
        const control = await getControlClient()
        return control.listTagsForResource(resourceArn)
      },
      tagResource: async (resourceArn: string, tags: S3ControlTag[]) => {
        const control = await getControlClient()
        return control.tagResource(resourceArn, tags)
      },
      untagResource: async (resourceArn: string, tagKeys: string[]) => {
        const control = await getControlClient()
        return control.untagResource(resourceArn, tagKeys)
      },
      listInventoryConfigurations: async (bucket: string) => {
        if (!client) throw new Error("S3 client is not ready")
        return listBucketInventoryConfigurations(client, bucket)
      },
      getInventoryConfiguration: async (bucket: string, id: string) => {
        if (!client) throw new Error("S3 client is not ready")
        return getBucketInventoryConfiguration(client, bucket, id)
      },
      putInventoryConfiguration: async (bucket: string, config: InventoryConfiguration) => {
        if (!client) throw new Error("S3 client is not ready")
        return putBucketInventoryConfiguration(client, bucket, config)
      },
      deleteInventoryConfiguration: async (bucket: string, id: string) => {
        if (!client) throw new Error("S3 client is not ready")
        return deleteBucketInventoryConfiguration(client, bucket, id)
      },
      listMetricsConfigurations: async (bucket: string) => {
        if (!client) throw new Error("S3 client is not ready")
        return listBucketMetricsConfigurations(client, bucket)
      },
      getMetricsConfiguration: async (bucket: string, id: string) => {
        if (!client) throw new Error("S3 client is not ready")
        return getBucketMetricsConfiguration(client, bucket, id)
      },
      putMetricsConfiguration: async (bucket: string, config: MetricsConfiguration) => {
        if (!client) throw new Error("S3 client is not ready")
        return putBucketMetricsConfiguration(client, bucket, config)
      },
      deleteMetricsConfiguration: async (bucket: string, id: string) => {
        if (!client) throw new Error("S3 client is not ready")
        return deleteBucketMetricsConfiguration(client, bucket, id)
      },
    }),
    [client, getControlClient],
  )
}
