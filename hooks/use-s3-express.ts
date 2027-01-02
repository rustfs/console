"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type {
  InventoryConfiguration,
  MetricsConfiguration,
  ServerSideEncryptionRule,
  SessionMode,
} from "@aws-sdk/client-s3"
import { useAuth } from "@/contexts/auth-context"
import { useS3Ready } from "@/contexts/s3-context"
import { AwsClient } from "@/lib/aws4fetch"
import { configManager } from "@/lib/config"
import type { LifecycleRule } from "@/lib/lifecycle-display"
import { resolveS3UrlBase } from "@/lib/s3-location"
import {
  buildDirectoryBucketArn,
  clearBucketKindCache,
  createDirectoryBucket,
  createS3ExpressCallerTransport,
  createS3ExpressZonalSessionManager,
  deleteDirectoryBucket,
  deleteDirectoryBucketEncryption,
  deleteDirectoryBucketLifecycleConfiguration,
  deleteDirectoryBucketPolicy,
  getCachedBucketKind,
  getDirectoryBucketEncryption,
  getDirectoryBucketLifecycleConfiguration,
  getDirectoryBucketPolicy,
  headDirectoryBucket,
  inspectBucketKind,
  listAllDirectoryBuckets,
  normalizeS3ExpressCapabilities,
  parseDirectoryBucketName,
  parseS3ExpressArn,
  primeBucketKindCache,
  putDirectoryBucketEncryption,
  putDirectoryBucketLifecycleConfiguration,
  putDirectoryBucketPolicy,
  resolveS3ExpressAdminEndpoint,
  type BucketKind,
  type CachedBucketKindInfo,
  type MergedBucketRecord,
  type S3ExpressCapabilities,
  type S3ExpressSessionSummary,
  type S3ExpressTransport,
  type S3ExpressZonalClient,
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

let capCacheKey: string | null = null
let capCacheData: S3ExpressCapabilities | null = null
let capCacheTime = 0
let capInflight: Promise<S3ExpressCapabilities> | null = null

export { primeBucketKindCache, clearBucketKindCache, getCachedBucketKind, type CachedBucketKindInfo }

export function clearS3ExpressCapabilitiesCache() {
  capCacheKey = null
  capCacheData = null
  capCacheTime = 0
  capInflight = null
}

async function fetchAdminJsonWithAwsClient(awsClient: AwsClient, url: string): Promise<unknown> {
  const response = await awsClient.fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
  })
  if (!response.ok) return null
  return response.json()
}

export function useS3ExpressCapabilities() {
  const { credentials } = useAuth()
  const accessKeyId = credentials?.AccessKeyId ?? ""
  const secretAccessKey = credentials?.SecretAccessKey ?? ""
  const sessionToken = credentials?.SessionToken ?? ""
  const sessionKey = accessKeyId && secretAccessKey ? `${accessKeyId}:${sessionToken.slice(0, 16)}` : ""

  const [capabilities, setCapabilities] = useState<S3ExpressCapabilities>(() =>
    sessionKey && capCacheKey === sessionKey && capCacheData && Date.now() - capCacheTime < CAPABILITIES_CACHE_MS
      ? capCacheData
      : FALLBACK_CAPABILITIES,
  )
  const [isLoading, setIsLoading] = useState<boolean>(
    () =>
      !(sessionKey && capCacheKey === sessionKey && capCacheData && Date.now() - capCacheTime < CAPABILITIES_CACHE_MS),
  )
  const [error, setError] = useState<string | null>(null)
  const mountedRef = useRef(true)

  const load = useCallback(
    async (force = false) => {
      if (!accessKeyId || !secretAccessKey) {
        if (mountedRef.current) {
          setCapabilities(FALLBACK_CAPABILITIES)
          setIsLoading(false)
        }
        return FALLBACK_CAPABILITIES
      }

      if (capCacheKey !== sessionKey) {
        capCacheKey = sessionKey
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
              const siteConfig = await configManager.loadSessionConfig()
              if (!siteConfig?.api?.baseURL) {
                return FALLBACK_CAPABILITIES
              }
              const awsClient = new AwsClient({
                accessKeyId,
                secretAccessKey,
                ...(sessionToken ? { sessionToken } : {}),
                region: siteConfig.s3?.region || "us-east-1",
                service: "s3",
                retries: 0,
              })
              const capUrl = resolveS3ExpressAdminEndpoint(
                siteConfig.api.baseURL,
                "/rustfs/admin/v4/runtime/capabilities",
              )
              const infoUrl = resolveS3ExpressAdminEndpoint(siteConfig.api.baseURL, "/rustfs/admin/v3/info")

              const [capResult, infoResult] = await Promise.allSettled([
                fetchAdminJsonWithAwsClient(awsClient, capUrl),
                fetchAdminJsonWithAwsClient(awsClient, infoUrl),
              ])

              const capPayload = capResult.status === "fulfilled" ? capResult.value : null
              const infoPayload = infoResult.status === "fulfilled" ? infoResult.value : null
              const normalized = normalizeS3ExpressCapabilities(capPayload, infoPayload)
              if (capCacheKey === sessionKey) {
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
    [accessKeyId, secretAccessKey, sessionKey, sessionToken],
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

function useCallerExpressTransport(): {
  transport: S3ExpressTransport | null
  isReady: boolean
  resolveTransport: () => Promise<S3ExpressTransport>
} {
  const { credentials } = useAuth()
  const { endpoint, serverHost, region, runtimeEndpoint, isReady } = useS3Ready()
  const accessKeyId = credentials?.AccessKeyId ?? ""
  const secretAccessKey = credentials?.SecretAccessKey ?? ""
  const sessionToken = credentials?.SessionToken

  const resolvedEndpoint = useMemo(
    () => (isReady && endpoint ? resolveS3UrlBase(serverHost, endpoint, runtimeEndpoint) : ""),
    [endpoint, isReady, runtimeEndpoint, serverHost],
  )

  const transport = useMemo<S3ExpressTransport | null>(() => {
    if (!isReady || !resolvedEndpoint || !accessKeyId || !secretAccessKey) return null
    return createS3ExpressCallerTransport({
      endpoint: resolvedEndpoint,
      region: region || "us-east-1",
      accessKeyId,
      secretAccessKey,
      sessionToken,
    })
  }, [accessKeyId, isReady, region, resolvedEndpoint, secretAccessKey, sessionToken])

  const resolveTransport = useCallback(async (): Promise<S3ExpressTransport> => {
    if (transport) return transport
    if (!accessKeyId || !secretAccessKey) {
      throw new Error("S3 client is not ready")
    }
    const siteConfig = await configManager.loadSessionConfig()
    if (!siteConfig?.s3?.endpoint) {
      throw new Error("S3 client is not ready")
    }
    const base =
      resolveS3UrlBase(siteConfig.serverHost, siteConfig.s3.endpoint, Boolean(siteConfig.s3.runtimeEndpoint)) ||
      siteConfig.s3.endpoint
    return createS3ExpressCallerTransport({
      endpoint: base,
      region: siteConfig.s3.region || "us-east-1",
      accessKeyId,
      secretAccessKey,
      sessionToken,
    })
  }, [accessKeyId, secretAccessKey, sessionToken, transport])

  return {
    transport,
    isReady: Boolean(transport),
    resolveTransport,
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
  const { transport } = useCallerExpressTransport()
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
    if (!transport) {
      const existing = getCachedBucketKind(bucketName)
      setInfo(resolveBucketKindInfo(bucketName, existing))
      setLoading(!existing)
      return
    }
    const requestId = ++requestIdRef.current
    setLoading(true)
    try {
      const detected = await inspectBucketKind(transport, bucketName)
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
  }, [bucketName, transport])

  useEffect(() => {
    requestIdRef.current += 1
    const existing = bucketName ? getCachedBucketKind(bucketName) : undefined
    if (existing) {
      setInfo(resolveBucketKindInfo(bucketName, existing))
      setLoading(false)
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
  const { resolveTransport } = useCallerExpressTransport()
  const { credentials } = useAuth()
  const [session, setSession] = useState<S3ExpressSessionSummary | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const credKey = `${credentials?.AccessKeyId ?? ""}:${credentials?.SessionToken ?? ""}`

  const zonalClient = useMemo<S3ExpressZonalClient | null>(() => {
    const cleanBucket = bucketName.trim()
    if (!cleanBucket || !credKey || credKey === ":") return null
    return createS3ExpressZonalSessionManager({
      bucket: cleanBucket,
      getRegionalTransport: resolveTransport,
      onStateChange: (next) => {
        setLoading(next.loading)
        if (!next.loading) {
          setSession(next.summary)
          setError(next.error)
        } else {
          setError(null)
        }
      },
    })
  }, [bucketName, credKey, resolveTransport])

  useEffect(() => {
    setSession(null)
    setError(null)
    setLoading(false)
    return () => {
      zonalClient?.clearSession()
    }
  }, [zonalClient])

  const inspectSession = useCallback(
    async (mode?: SessionMode) => {
      if (!zonalClient) return null
      try {
        return await zonalClient.inspectSession(mode)
      } catch {
        return null
      }
    },
    [zonalClient],
  )

  return {
    session,
    loading,
    error,
    inspectSession,
    zonalClient,
  }
}

export function useS3ExpressActions() {
  const { resolveTransport } = useCallerExpressTransport()
  const { credentials } = useAuth()

  const getControlClient = useCallback(
    async (hint?: { bucketName?: string; arn?: string }): Promise<S3ControlClient> => {
      if (!credentials?.AccessKeyId || !credentials?.SecretAccessKey) {
        throw new Error("Authentication required for S3 Control operations")
      }
      const siteConfig = await configManager.loadSessionConfig()
      if (!siteConfig?.s3?.endpoint) {
        throw new Error("S3 Control endpoint is unavailable")
      }
      const resolvedEndpoint =
        resolveS3UrlBase(siteConfig.serverHost, siteConfig.s3.endpoint, Boolean(siteConfig.s3.runtimeEndpoint)) ||
        siteConfig.s3.endpoint
      const cached = hint?.bucketName ? getCachedBucketKind(hint.bucketName) : undefined
      const resolvedArn = hint?.arn || cached?.bucketArn
      const parsedArn = parseS3ExpressArn(resolvedArn)
      return new S3ControlClient({
        endpoint: resolvedEndpoint,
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
        const transport = await resolveTransport()
        const region = transport.region || "us-east-1"
        const effectiveAccountId = options?.accountId || capCacheData?.accountId
        const page = await listAllDirectoryBuckets(transport)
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
        const transport = await resolveTransport()
        await deleteDirectoryBucket(transport, bucketName.trim())
        clearBucketKindCache(bucketName.trim())
      },
      headDirectoryBucket: async (bucketOrAccessPoint: string) => {
        const transport = await resolveTransport()
        return headDirectoryBucket(transport, bucketOrAccessPoint.trim())
      },
      createDirectoryBucket: async (params: { bucket: string; zoneId: string }) => {
        const transport = await resolveTransport()
        const result = await createDirectoryBucket(transport, params)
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
      getBucketPolicy: async (bucket: string) => getDirectoryBucketPolicy(await resolveTransport(), bucket),
      putBucketPolicy: async (bucket: string, policyJson: string) =>
        putDirectoryBucketPolicy(await resolveTransport(), bucket, policyJson),
      deleteBucketPolicy: async (bucket: string) => deleteDirectoryBucketPolicy(await resolveTransport(), bucket),
      getBucketEncryption: async (bucket: string) => getDirectoryBucketEncryption(await resolveTransport(), bucket),
      putBucketEncryption: async (bucket: string, config: { Rules?: ServerSideEncryptionRule[] }) =>
        putDirectoryBucketEncryption(await resolveTransport(), bucket, config),
      deleteBucketEncryption: async (bucket: string) =>
        deleteDirectoryBucketEncryption(await resolveTransport(), bucket),
      getBucketLifecycleConfiguration: async (bucket: string) =>
        getDirectoryBucketLifecycleConfiguration(await resolveTransport(), bucket),
      putBucketLifecycleConfiguration: async (bucket: string, rules: LifecycleRule[]) =>
        putDirectoryBucketLifecycleConfiguration(await resolveTransport(), bucket, rules),
      deleteBucketLifecycleConfiguration: async (bucket: string) =>
        deleteDirectoryBucketLifecycleConfiguration(await resolveTransport(), bucket),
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
      listInventoryConfigurations: async (bucket: string) =>
        listBucketInventoryConfigurations(await resolveTransport(), bucket),
      getInventoryConfiguration: async (bucket: string, id: string) =>
        getBucketInventoryConfiguration(await resolveTransport(), bucket, id),
      putInventoryConfiguration: async (bucket: string, config: InventoryConfiguration) =>
        putBucketInventoryConfiguration(await resolveTransport(), bucket, config),
      deleteInventoryConfiguration: async (bucket: string, id: string) =>
        deleteBucketInventoryConfiguration(await resolveTransport(), bucket, id),
      listMetricsConfigurations: async (bucket: string) =>
        listBucketMetricsConfigurations(await resolveTransport(), bucket),
      getMetricsConfiguration: async (bucket: string, id: string) =>
        getBucketMetricsConfiguration(await resolveTransport(), bucket, id),
      putMetricsConfiguration: async (bucket: string, config: MetricsConfiguration) =>
        putBucketMetricsConfiguration(await resolveTransport(), bucket, config),
      deleteMetricsConfiguration: async (bucket: string, id: string) =>
        deleteBucketMetricsConfiguration(await resolveTransport(), bucket, id),
    }),
    [getControlClient, resolveTransport],
  )
}
