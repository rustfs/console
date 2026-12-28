"use client"

import { createContext, useContext, useEffect, useRef, useState } from "react"
import { usePathname, useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import type { InvalidConsoleEndpointError } from "@/lib/console-endpoints"
import { ApiClient } from "@/lib/api-client"
import { resolveAwsEndpoint } from "@/lib/api-prefix"
import { createAdminClient, type AdminClient } from "@/lib/admin-client"
import { AwsClient } from "@/lib/aws4fetch"
import { createVectorClient, type VectorClient } from "@/lib/vectors/client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { useAuth } from "@/contexts/auth-context"
import { configManager } from "@/lib/config"
import { scheduleMicrotask } from "@/lib/schedule-microtask"
import { isSameSession, type SessionCredentials } from "@/lib/auth-session"

interface ApiContextValue {
  api: ApiClient | null
  dataEndpoint: string | null
  admin: AdminClient | null
  vectors: VectorClient | null
  isReady: boolean
}

const ApiContext = createContext<ApiContextValue>({
  api: null,
  dataEndpoint: null,
  admin: null,
  vectors: null,
  isReady: false,
})

export function ApiProvider({ children }: { children: React.ReactNode }) {
  const { credentials, isAuthenticated, expireSession, isCurrentSession, getIsLoggingOut } = useAuth()
  const [apiClient, setApiClient] = useState<{
    client: ApiClient
    dataEndpoint: string
    admin: AdminClient
    vectors: VectorClient
    credentials: SessionCredentials
  } | null>(null)
  const { t } = useTranslation()
  const [endpointError, setEndpointError] = useState<InvalidConsoleEndpointError>()
  const [isReady, setIsReady] = useState(false)
  const router = useRouter()
  const pathname = usePathname()
  const pathnameRef = useRef(pathname)

  useEffect(() => {
    pathnameRef.current = pathname
  }, [pathname])

  useEffect(() => {
    if (!isAuthenticated || !credentials?.AccessKeyId) {
      scheduleMicrotask(() => {
        setApiClient(null)
        setIsReady(true)
      })
      return
    }

    scheduleMicrotask(() => setIsReady(false))
    const session = new AbortController()

    const onError = (error: InvalidConsoleEndpointError) => {
      if (!session.signal.aborted) setEndpointError(error)
    }
    configManager.loadSessionConfig(onError).then((siteConfig) => {
      if (session.signal.aborted || !siteConfig || !isCurrentSession(credentials, siteConfig)) return

      const accessKeyId = credentials?.AccessKeyId || ""
      const secretAccessKey = credentials?.SecretAccessKey || ""
      const sessionToken = credentials?.SessionToken || ""
      const region = siteConfig.s3.region || "us-east-1"

      const adminApiClient = new AwsClient({
        accessKeyId,
        secretAccessKey,
        sessionToken,
        retries: 0,
        region,
        service: "s3",
      })

      const errorHandler = new ApiErrorHandler({
        onUnauthorized: async () => {
          expireSession(credentials)
        },
        onForbidden: async () => {
          if (getIsLoggingOut() || !isCurrentSession(credentials)) return

          if (pathnameRef.current === "/403/") return
          router.replace("/403/")
        },
      })

      // The table catalog and KV share the S3 client’s transport and signing rules.
      const dataRoute = resolveAwsEndpoint(siteConfig.serverHost, siteConfig.s3.endpoint, siteConfig.s3.runtimeEndpoint)
      const client = new ApiClient(adminApiClient, {
        baseUrl: siteConfig.api.baseURL,
        management: true,
        directDataEndpoint: !dataRoute.prefix,
        headers: { "Content-Type": "application/json" },
        errorHandler,
      })

      const admin = createAdminClient(client, adminApiClient, {
        mode: process.env.NEXT_PUBLIC_ADMIN_API_MODE === "auto" ? "auto" : "legacy",
        methods: process.env.NEXT_PUBLIC_ADMIN_API_METHODS,
        accessKeyId,
        signal: session.signal,
        errorHandler,
      })
      const vectors = createVectorClient(
        siteConfig.s3.endpoint,
        { accessKeyId, secretAccessKey, sessionToken, region },
        errorHandler,
        siteConfig.serverHost,
        siteConfig.s3.runtimeEndpoint,
      )
      setApiClient({ client, dataEndpoint: dataRoute.endpoint, admin, vectors, credentials })
      setIsReady(true)
    })

    return () => {
      session.abort()
    }
  }, [isAuthenticated, credentials, expireSession, isCurrentSession, getIsLoggingOut, router])

  if (isAuthenticated && endpointError) {
    return (
      <div role="alert" className="flex min-h-64 items-center justify-center p-4 text-sm text-muted-foreground">
        {endpointError.displayMessage(t)}
      </div>
    )
  }

  const currentClient =
    isAuthenticated && apiClient && isSameSession(credentials, apiClient.credentials) ? apiClient.client : null
  return (
    <ApiContext.Provider
      value={{
        api: currentClient,
        dataEndpoint: currentClient && apiClient ? apiClient.dataEndpoint : null,
        admin: currentClient && apiClient ? apiClient.admin : null,
        vectors: currentClient && apiClient ? apiClient.vectors : null,
        isReady: isReady && (!isAuthenticated || !!currentClient),
      }}
    >
      {children}
    </ApiContext.Provider>
  )
}

export function useApi() {
  const { api } = useContext(ApiContext)
  if (!api) {
    throw new Error("useApi must be used within ApiProvider")
  }
  return api
}

export function useApiOptional() {
  const { api } = useContext(ApiContext)
  return api
}

export function useAdminOptional() {
  return useContext(ApiContext).admin
}

export function useAdmin() {
  const admin = useAdminOptional()
  if (!admin) throw new Error("useAdmin must be used within ApiProvider")
  return admin
}

export function useVectorApi() {
  return useContext(ApiContext).vectors
}

export function useApiReady() {
  const { api, isReady, dataEndpoint } = useContext(ApiContext)
  return { api, isReady, dataEndpoint }
}
