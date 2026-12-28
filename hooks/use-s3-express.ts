"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  DeleteBucketCommand,
  HeadBucketCommand,
  type InventoryConfiguration,
  type MetricsConfiguration,
  type SessionMode,
} from "@aws-sdk/client-s3"
import { useApiOptional } from "@/contexts/api-context"
import { useAuth } from "@/contexts/auth-context"
import { useS3Optional } from "@/contexts/s3-context"
import { configManager } from "@/lib/config"
import {
  buildDirectoryBucketArn,
  clearBucketKindCache,
  createDirectoryBucket,
  createExpressSession,
  getCachedBucketKind,
  inspectBucketKind,
  listAllDirectoryBuckets,
  normalizeS3ExpressCapabilities,
  parseDirectoryBucketName,
  parseS3ExpressArn,
  primeBucketKindCache,
  type BucketKind,
  type CachedBucketKindInfo,
  type MergedBucketRecord,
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

export { primeBucketKindCache, clearBucketKindCache, getCachedBucketKind, type CachedBucketKindInfo }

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

export type BucketKindState = BucketKind | "unknown"

interface BucketKindInfo {
  bucketName: string
  bucketKind: BucketKindState
  zoneId?: string
  bucketArn?: string
  bucketRegion?: string
}

function resolveBucketKindInfo(bucketName: string, cached: CachedBucketKindInfo | undefined): BucketKindInfo {
  if (cached) {
    return {
      bucketName,
      bucketKind: cached.bucketKind,
      zoneId: cached.zoneId,
      bucketArn: cached.bucketArn,
      bucketRegion: cached.bucketRegion,
    }
  }
  return { bucketName, bucketKind: bucketName ? "unknown" : "general" }
}

export function useBucketKind(bucketName: string) {
  const client = useS3Optional()
  const cached = bucketName ? getCachedBucketKind(bucketName) : undefined
  const [info, setInfo] = useState<BucketKindInfo>(() => resolveBucketKindInfo(bucketName, cached))
  const [loading, setLoading] = useState<boolean>(Boolean(bucketName && !cached))
  const requestIdRef = useRef(0)

  const reload = useCallback(async () => {
    if (!bucketName) {
      setInfo(resolveBucketKindInfo("", undefined))
      setLoading(false)
      return
    }
    if (!client) {
      const cached = getCachedBucketKind(bucketName)
      setInfo(resolveBucketKindInfo(bucketName, cached))
      setLoading(!cached)
      return
    }
    const requestId = ++requestIdRef.current
    setLoading(true)
    try {
      const detected = await inspectBucketKind(client, bucketName)
      if (requestId !== requestIdRef.current) return
      const resolvedArn =
        detected.bucketKind === "directory"
          ? detected.bucketArn ||
            buildDirectoryBucketArn(bucketName, detected.bucketRegion || "us-east-1", capCacheData?.accountId)
          : undefined
      const resolved = { bucketName, ...detected, bucketArn: resolvedArn }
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
      // Fail safe: preserve cached classification if available; never guess general or directory from failure.
      setInfo(resolveBucketKindInfo(bucketName, getCachedBucketKind(bucketName)))
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [bucketName, client])

  useEffect(() => {
    requestIdRef.current += 1
    const existing = bucketName ? getCachedBucketKind(bucketName) : undefined
    if (existing) {
      setInfo(resolveBucketKindInfo(bucketName, existing))
      setLoading(false)
      // Still verify via HeadBucket in background when ARN or zoneId is missing for directory buckets
      if (existing.bucketKind === "directory" && (!existing.bucketArn || !existing.zoneId)) {
        void reload()
      }
      return () => {
        requestIdRef.current += 1
      }
    }
    setInfo(resolveBucketKindInfo(bucketName, undefined))
    setLoading(Boolean(bucketName))
    void reload()
    return () => {
      requestIdRef.current += 1
    }
  }, [bucketName, reload])

  const currentInfo =
    info.bucketName === bucketName
      ? info
      : resolveBucketKindInfo(bucketName, bucketName ? getCachedBucketKind(bucketName) : undefined)
  const currentLoading =
    info.bucketName === bucketName ? loading : Boolean(bucketName && !getCachedBucketKind(bucketName))

  return {
    ...currentInfo,
    bucketKindKnown: currentInfo.bucketKind !== "unknown",
    isDirectoryBucket: currentInfo.bucketKind === "directory",
    loading: currentLoading,
    reload,
  }
}

export function useS3ExpressSession(bucketName: string) {
  const client = useS3Optional()
  const [session, setSession] = useState<S3ExpressSessionSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestIdRef = useRef(0)

  useEffect(() => {
    requestIdRef.current += 1
    setSession(null)
    setError(null)
    setLoading(false)
  }, [bucketName])

  const inspectSession = useCallback(
    async (mode?: SessionMode) => {
      if (!client || !bucketName) return null
      const requestId = ++requestIdRef.current
      setLoading(true)
      setError(null)
      try {
        const result = await createExpressSession(client, bucketName, mode)
        if (requestId !== requestIdRef.current) return null
        setSession(result.summary)
        return result.summary
      } catch (err) {
        if (requestId !== requestIdRef.current) return null
        const msg = err instanceof Error ? err.message : "Failed to create directory session"
        setError(msg)
        setSession(null)
        return null
      } finally {
        if (requestId === requestIdRef.current) {
          setLoading(false)
        }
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

  const getControlClient = useCallback(
    async (hint?: { bucketName?: string; arn?: string }): Promise<S3ControlClient> => {
      if (!credentials?.AccessKeyId || !credentials?.SecretAccessKey) {
        throw new Error("Authentication required for S3 Control operations")
      }
      const siteConfig = await configManager.loadConfig()
      const cached = hint?.bucketName ? getCachedBucketKind(hint.bucketName) : undefined
      const resolvedArn = hint?.arn || cached?.bucketArn
      const parsedArn = parseS3ExpressArn(resolvedArn)
      return new S3ControlClient({
        endpoint: siteConfig.s3.endpoint,
        region: parsedArn?.region || cached?.bucketRegion || siteConfig.s3.region || "us-east-1",
        accountId: parsedArn?.accountId || capCacheData?.accountId,
        accessKeyId: credentials.AccessKeyId,
        secretAccessKey: credentials.SecretAccessKey,
        sessionToken: credentials.SessionToken,
      })
    },
    [credentials],
  )

  return useMemo(
    () => ({
      listDirectoryBuckets: async (options?: { accountId?: string }): Promise<MergedBucketRecord[]> => {
        if (!client) throw new Error("S3 client is not ready")
        const siteConfig = await configManager.loadConfig()
        const region = siteConfig.s3.region || "us-east-1"
        const effectiveAccountId = options?.accountId || capCacheData?.accountId
        const page = await listAllDirectoryBuckets((command) => client.send(command))
        const records: MergedBucketRecord[] = (page.Buckets ?? [])
          .map((b): MergedBucketRecord | null => {
            const name = b.Name?.trim()
            if (!name) return null
            const parsed = parseDirectoryBucketName(name)
            const withArn = b as typeof b & { BucketArn?: string }
            const bucketRegion = b.BucketRegion || region
            return {
              Name: name,
              CreationDate: b.CreationDate,
              BucketRegion: bucketRegion,
              bucketKind: "directory",
              zoneId: parsed?.zoneId,
              bucketArn: withArn.BucketArn || buildDirectoryBucketArn(name, bucketRegion, effectiveAccountId),
              dataRedundancy: "SingleAvailabilityZone",
            }
          })
          .filter((item): item is MergedBucketRecord => item !== null)
          .sort((a, b) => a.Name.localeCompare(b.Name))
        primeBucketKindCache(records)
        return records
      },
      deleteDirectoryBucket: async (bucketName: string) => {
        if (!client) throw new Error("S3 client is not ready")
        await client.send(new DeleteBucketCommand({ Bucket: bucketName.trim() }))
        clearBucketKindCache(bucketName.trim())
      },
      headDirectoryBucket: async (bucketOrAccessPoint: string) => {
        if (!client) throw new Error("S3 client is not ready")
        return client.send(new HeadBucketCommand({ Bucket: bucketOrAccessPoint.trim() }))
      },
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
      listAccessPoints: async (directoryBucket?: string, nextToken?: string, bucketArn?: string) => {
        const control = await getControlClient({ bucketName: directoryBucket, arn: bucketArn })
        return control.listAccessPointsForDirectoryBuckets({
          ...(directoryBucket ? { directoryBucket } : {}),
          ...(nextToken ? { nextToken } : {}),
        })
      },
      createAccessPoint: async (params: {
        name: string
        bucket: string
        bucketArn?: string
        scope?: S3ControlAccessPointScope
        vpcId?: string
      }) => {
        const control = await getControlClient({ bucketName: params.bucket, arn: params.bucketArn })
        return control.createAccessPoint({
          name: params.name,
          bucket: params.bucket,
          scope: params.scope,
          vpcId: params.vpcId,
        })
      },
      getAccessPoint: async (name: string, hint?: { bucketName?: string; arn?: string }) => {
        const control = await getControlClient(hint)
        return control.getAccessPoint(name)
      },
      deleteAccessPoint: async (name: string, hint?: { bucketName?: string; arn?: string }) => {
        const control = await getControlClient(hint)
        return control.deleteAccessPoint(name)
      },
      getAccessPointPolicy: async (name: string, hint?: { bucketName?: string; arn?: string }) => {
        const control = await getControlClient(hint)
        return control.getAccessPointPolicy(name)
      },
      putAccessPointPolicy: async (name: string, policyJson: string, hint?: { bucketName?: string; arn?: string }) => {
        const control = await getControlClient(hint)
        return control.putAccessPointPolicy(name, policyJson)
      },
      deleteAccessPointPolicy: async (name: string, hint?: { bucketName?: string; arn?: string }) => {
        const control = await getControlClient(hint)
        return control.deleteAccessPointPolicy(name)
      },
      getAccessPointScope: async (name: string, hint?: { bucketName?: string; arn?: string }) => {
        const control = await getControlClient(hint)
        return control.getAccessPointScope(name)
      },
      putAccessPointScope: async (
        name: string,
        scope: S3ControlAccessPointScope,
        hint?: { bucketName?: string; arn?: string },
      ) => {
        const control = await getControlClient(hint)
        return control.putAccessPointScope(name, scope)
      },
      deleteAccessPointScope: async (name: string, hint?: { bucketName?: string; arn?: string }) => {
        const control = await getControlClient(hint)
        return control.deleteAccessPointScope(name)
      },
      listResourceTags: async (resourceArn: string) => {
        const control = await getControlClient({ arn: resourceArn })
        return control.listTagsForResource(resourceArn)
      },
      tagResource: async (resourceArn: string, tags: S3ControlTag[]) => {
        const control = await getControlClient({ arn: resourceArn })
        return control.tagResource(resourceArn, tags)
      },
      untagResource: async (resourceArn: string, tagKeys: string[]) => {
        const control = await getControlClient({ arn: resourceArn })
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
