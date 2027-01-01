"use client"

import { createContext, useContext, useEffect, useState } from "react"
import { useAuth } from "@/contexts/auth-context"
import { configManager } from "@/lib/config"
import { getStoredS3Endpoint } from "@/lib/config-helpers"
import { scheduleMicrotask } from "@/lib/schedule-microtask"
import { isSameSession, type SessionCredentials } from "@/lib/auth-session"

interface S3ContextValue {
  region: string | null
  serverHost: string | null
  endpoint: string | null
  runtimeEndpoint: boolean
  isReady: boolean
  usesDefaultEndpoint: boolean
}

const S3Context = createContext<S3ContextValue>({
  region: null,
  serverHost: null,
  endpoint: null,
  runtimeEndpoint: false,
  isReady: false,
  usesDefaultEndpoint: false,
})

export function S3Provider({ children }: { children: React.ReactNode }) {
  const { credentials, isAuthenticated, isCurrentSession } = useAuth()
  const [location, setLocation] = useState<{
    region: string
    credentials: SessionCredentials
    serverHost: string
    endpoint: string
    runtimeEndpoint: boolean
    usesDefaultEndpoint: boolean
  } | null>(null)
  const [isReady, setIsReady] = useState(false)

  useEffect(() => {
    if (!isAuthenticated || !credentials?.AccessKeyId) {
      scheduleMicrotask(() => {
        setLocation(null)
        setIsReady(true)
      })
      return
    }

    scheduleMicrotask(() => setIsReady(false))
    let cancelled = false

    configManager.loadSessionConfig().then((siteConfig) => {
      if (cancelled || !siteConfig || !isCurrentSession(credentials, siteConfig)) return

      const usesDefaultEndpoint =
        !siteConfig.s3.runtimeEndpoint &&
        siteConfig.s3.endpoint === siteConfig.serverHost &&
        !process.env.NEXT_PUBLIC_S3_ENDPOINT &&
        !getStoredS3Endpoint(siteConfig.serverHost)
      setLocation({
        region: siteConfig.s3.region || "us-east-1",
        credentials,
        serverHost: siteConfig.serverHost,
        endpoint: siteConfig.s3.endpoint,
        runtimeEndpoint: !!siteConfig.s3.runtimeEndpoint,
        usesDefaultEndpoint,
      })
      setIsReady(true)
    })

    return () => {
      cancelled = true
    }
  }, [isAuthenticated, credentials, isCurrentSession])

  const currentLocation =
    isAuthenticated && location && isSameSession(credentials, location.credentials) ? location : null
  return (
    <S3Context.Provider
      value={{
        region: currentLocation?.region ?? null,
        serverHost: currentLocation?.serverHost ?? null,
        endpoint: currentLocation?.endpoint ?? null,
        runtimeEndpoint: currentLocation?.runtimeEndpoint ?? false,
        isReady: isReady && (!isAuthenticated || !!currentLocation),
        usesDefaultEndpoint: currentLocation?.usesDefaultEndpoint ?? false,
      }}
    >
      {children}
    </S3Context.Provider>
  )
}

export function useS3Ready() {
  return useContext(S3Context)
}
