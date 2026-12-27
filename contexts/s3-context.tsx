"use client"

import { createContext, useContext, useEffect, useState } from "react"
import { S3Client } from "@aws-sdk/client-s3"
import { useAuth } from "@/contexts/auth-context"
import { resolveAwsEndpoint } from "@/lib/api-prefix"
import { addApiPrefixMiddleware } from "@/lib/api-prefix-middleware"
import { addDeleteReplicationMiddleware } from "@/lib/bucket-replication-delete"
import { configManager } from "@/lib/config"
import { getStoredS3Endpoint } from "@/lib/config-helpers"
import { addS3ErrorMiddleware } from "@/lib/s3-error-middleware"
import { addS3ExpressPathMiddleware } from "@/lib/s3-express"
import { scheduleMicrotask } from "@/lib/schedule-microtask"
import type { SiteConfig } from "@/types/config"
import { isSameSession, type SessionCredentials } from "@/lib/auth-session"

interface S3ContextValue {
  client: S3Client | null
  serverHost: string | null
  endpoint: string | null
  isReady: boolean
  usesDefaultEndpoint: boolean
}

const S3Context = createContext<S3ContextValue>({
  client: null,
  serverHost: null,
  endpoint: null,
  isReady: false,
  usesDefaultEndpoint: false,
})

export function S3Provider({ children }: { children: React.ReactNode }) {
  const { credentials, isAuthenticated, expireSession } = useAuth()
  const [s3Client, setS3Client] = useState<{
    client: S3Client
    credentials: SessionCredentials
    serverHost: string
    endpoint: string
    usesDefaultEndpoint: boolean
  } | null>(null)
  const [isReady, setIsReady] = useState(false)

  useEffect(() => {
    if (!isAuthenticated || !credentials?.AccessKeyId) {
      scheduleMicrotask(() => {
        setS3Client(null)
        setIsReady(true)
      })
      return
    }

    scheduleMicrotask(() => setIsReady(false))
    let cancelled = false

    configManager.loadConfig().then((siteConfig: SiteConfig) => {
      if (cancelled) return

      const route = resolveAwsEndpoint(siteConfig.serverHost, siteConfig.s3.endpoint)
      const client = new S3Client({
        endpoint: route.endpoint,
        region: siteConfig.s3.region || "us-east-1",
        forcePathStyle: true,
        // https://github.com/aws/aws-sdk-js-v3/issues/6834#issuecomment-2611346849
        requestChecksumCalculation: "WHEN_REQUIRED",
        // Prevent @aws-sdk/client-s3 from issuing premature CreateSession calls before
        // CreateBucket, legacy --x-s3 general buckets, or regional control-plane operations.
        disableS3ExpressSessionAuth: true,
        credentials: {
          accessKeyId: credentials?.AccessKeyId || "",
          secretAccessKey: credentials?.SecretAccessKey || "",
          sessionToken: credentials?.SessionToken || "",
        },
      })

      addS3ExpressPathMiddleware(client)

      addApiPrefixMiddleware(client, route)

      addDeleteReplicationMiddleware(client)

      addS3ErrorMiddleware(client, () => expireSession(credentials))

      const usesDefaultEndpoint =
        siteConfig.s3.endpoint === siteConfig.serverHost &&
        !process.env.NEXT_PUBLIC_S3_ENDPOINT &&
        !getStoredS3Endpoint(siteConfig.serverHost)
      setS3Client({
        client,
        credentials,
        serverHost: siteConfig.serverHost,
        endpoint: siteConfig.s3.endpoint,
        usesDefaultEndpoint,
      })
      setIsReady(true)
    })

    return () => {
      cancelled = true
    }
  }, [isAuthenticated, credentials, expireSession])

  const currentClient =
    isAuthenticated && s3Client && isSameSession(credentials, s3Client.credentials) ? s3Client : null
  return (
    <S3Context.Provider
      value={{
        client: currentClient?.client ?? null,
        serverHost: currentClient?.serverHost ?? null,
        endpoint: currentClient?.endpoint ?? null,
        isReady: isReady && (!isAuthenticated || !!currentClient),
        usesDefaultEndpoint: currentClient?.usesDefaultEndpoint ?? false,
      }}
    >
      {children}
    </S3Context.Provider>
  )
}

export function useS3() {
  const { client } = useContext(S3Context)
  if (!client) {
    throw new Error("useS3 must be used within S3Provider")
  }
  return client
}

export function useS3Optional() {
  const { client } = useContext(S3Context)
  return client
}

export function useS3Ready() {
  return useContext(S3Context)
}
