"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import type { AwsCredentialIdentity, AwsCredentialIdentityProvider } from "@aws-sdk/types"
import type { SiteConfig } from "@/types/config"
import { getLoginRoute } from "@/lib/routes"
import { configManager } from "@/lib/config"
import { useLocalStorage } from "@/hooks/use-local-storage"
import {
  getSessionExpiration,
  isSameSession,
  isValidCredentials,
  type SessionCredentials as Credentials,
} from "@/lib/auth-session"
import { buildOidcLogoutUrl, type OidcLogoutSession } from "@/lib/oidc"
import { isMfaRequiredError } from "@/lib/mfa"
import { fetchMfaChallenge } from "@/lib/mfa-challenge"

/**
 * Result of a first login attempt.
 *
 * A demand for a second factor is an expected branch of a successful password
 * check, not an error, so it is modelled as an outcome rather than thrown. The
 * long-term credentials stay in the caller's state for the second call and are
 * never persisted.
 */
export type LoginOutcome = { status: "authenticated" } | { status: "mfa-required"; challenge?: string }

interface AuthContextValue {
  login: (
    credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider,
    customConfig?: SiteConfig,
  ) => Promise<LoginOutcome>
  completeLoginWithSecondFactor: (
    credentials: AwsCredentialIdentity,
    secondFactor: { code: string; challenge?: string },
    customConfig?: SiteConfig,
  ) => Promise<void>
  loginWithStsCredentials: (credentials: Credentials, oidcSession?: OidcLogoutSession) => Promise<void>
  logout: () => void
  logoutAndRedirect: () => void
  logoutWithOidcRedirect: () => Promise<boolean>
  getIsLoggingOut: () => boolean
  isCurrentSession: (credentials: Credentials) => boolean
  expireSession: (credentials: Credentials) => void
  consumeSessionExpirationNotice: () => boolean
  setIsAdmin: (value: boolean) => void
  getIsAdmin: () => boolean
  credentials: Credentials | undefined
  isAuthenticated: boolean
  isAdmin: boolean
}

const AuthContext = createContext<AuthContextValue | null>(null)

/**
 * Whether these credentials are a static key pair we can sign a probe with.
 *
 * A `AwsCredentialIdentityProvider` is a function; resolving it here to read the
 * secret would duplicate what the SDK does during signing, so those callers skip
 * the probe and rely on AssumeRole's error instead.
 */
function isStaticCredentials(
  credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider,
): credentials is AwsCredentialIdentity {
  return typeof credentials !== "function" && typeof credentials?.accessKeyId === "string"
}

function isValidOidcLogoutSession(session: OidcLogoutSession | undefined): session is OidcLogoutSession {
  return typeof session?.logoutToken === "string" && session.logoutToken.trim().length > 0
}

export function AuthProvider({ children }: { children: ReactNode }) {
  // Old API/S3 callbacks must see this flag before React commits the cleared credentials.
  const loggingOutRef = useRef(false)
  const getIsLoggingOut = useCallback(() => loggingOutRef.current, [])
  const pendingSessionExpiration = useRef<symbol | undefined>(undefined)
  const [sessionExpiration, setSessionExpiration] = useState<symbol>()
  const [store, setStore, getStoredCredentials] = useLocalStorage<Credentials | undefined>(
    "auth.credentials",
    undefined,
    true,
  )
  const [isAdminStore, setIsAdminStore] = useLocalStorage<boolean | undefined>("auth.isAdmin", undefined)
  const [oidcSessionStore, setOidcSessionStore] = useLocalStorage<OidcLogoutSession | undefined>(
    "auth.oidcSession",
    undefined,
  )

  const setCredentials = useCallback(
    (credentials: Credentials) => {
      setStore(credentials)
      loggingOutRef.current = false
      pendingSessionExpiration.current = undefined
    },
    [setStore],
  )

  const getCredentials = useCallback(() => {
    if (!isValidCredentials(store)) return undefined
    return store
  }, [store])

  const setIsAdmin = useCallback(
    (value: boolean) => {
      setIsAdminStore(value)
    },
    [setIsAdminStore],
  )

  const setOidcSession = useCallback(
    (session: OidcLogoutSession | undefined) => {
      setOidcSessionStore(isValidOidcLogoutSession(session) ? session : undefined)
    },
    [setOidcSessionStore],
  )

  const getIsAdmin = useCallback(() => {
    return !!isAdminStore
  }, [isAdminStore])

  const resolveConfig = useCallback(async (customConfig?: SiteConfig) => {
    if (customConfig) return customConfig
    const { configManager } = await import("@/lib/config")
    return configManager.loadConfig()
  }, [])

  const storeStsCredentials = useCallback(
    (credentialsResponse: {
      AccessKeyId?: string
      SecretAccessKey?: string
      SessionToken?: string
      Expiration?: Date
    }) => {
      setCredentials({
        AccessKeyId: credentialsResponse.AccessKeyId,
        SecretAccessKey: credentialsResponse.SecretAccessKey,
        SessionToken: credentialsResponse.SessionToken,
        Expiration: credentialsResponse.Expiration?.toISOString(),
      })
      // The login page may have cached a config before credentials existed.
      // Clear that unauthenticated snapshot so the next console load fetches
      // the server release information with the new session credentials.
      configManager.clearCache()
      setOidcSession(undefined)
    },
    [setCredentials, setOidcSession],
  )

  const login = useCallback(
    async (
      credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider,
      customConfig?: SiteConfig,
    ): Promise<LoginOutcome> => {
      const config = await resolveConfig(customConfig)
      const { getStsToken } = await import("@/lib/sts")

      // Ask before attempting, when the credentials are a static pair we can
      // sign with. A credential *provider* cannot be probed this way, so those
      // fall through to the AssumeRole error below.
      const staticCredentials = isStaticCredentials(credentials) ? credentials : undefined
      if (staticCredentials) {
        const challenge = await fetchMfaChallenge(
          {
            accessKeyId: staticCredentials.accessKeyId,
            secretAccessKey: staticCredentials.secretAccessKey,
          },
          config,
        )
        if (challenge?.required) {
          return { status: "mfa-required", challenge: challenge.challenge }
        }
      }

      try {
        storeStsCredentials(await getStsToken(credentials, "arn:aws:iam::*:role/Admin", config))
        return { status: "authenticated" }
      } catch (error) {
        // Backstop for the cases the probe could not cover: a credential
        // provider, or a server that has no challenge endpoint but does enforce
        // the factor. AssumeRole fails closed and says so.
        if (isMfaRequiredError(error)) {
          return { status: "mfa-required" }
        }
        throw error
      }
    },
    [resolveConfig, storeStsCredentials],
  )

  const completeLoginWithSecondFactor = useCallback(
    async (
      credentials: AwsCredentialIdentity,
      secondFactor: { code: string; challenge?: string },
      customConfig?: SiteConfig,
    ) => {
      const config = await resolveConfig(customConfig)
      const { getStsToken } = await import("@/lib/sts")

      storeStsCredentials(await getStsToken(credentials, "arn:aws:iam::*:role/Admin", config, secondFactor))
    },
    [resolveConfig, storeStsCredentials],
  )

  const loginWithStsCredentials = useCallback(
    async (creds: Credentials, oidcSession?: OidcLogoutSession) => {
      setCredentials({
        AccessKeyId: creds.AccessKeyId,
        SecretAccessKey: creds.SecretAccessKey,
        SessionToken: creds.SessionToken,
        Expiration: creds.Expiration,
      })
      configManager.clearCache()
      setOidcSession(oidcSession)
    },
    [setCredentials, setOidcSession],
  )

  const logout = useCallback(() => {
    pendingSessionExpiration.current = undefined
    setStore(undefined)
    setIsAdminStore(undefined)
    setOidcSessionStore(undefined)
  }, [setStore, setIsAdminStore, setOidcSessionStore])

  const isCurrentSession = useCallback(
    (expected: Credentials) => {
      return isSameSession(getStoredCredentials(), expected)
    },
    [getStoredCredentials],
  )

  const expireSession = useCallback(
    (expected: Credentials) => {
      if (loggingOutRef.current || !isCurrentSession(expected)) return
      logout()
      if (getSessionExpiration(expected) === undefined) return
      const notice = Symbol()
      pendingSessionExpiration.current = notice
      setSessionExpiration(notice)
    },
    [isCurrentSession, logout],
  )

  const consumeSessionExpirationNotice = useCallback(() => {
    if (sessionExpiration === undefined || pendingSessionExpiration.current !== sessionExpiration) return false
    // Consume synchronously so a replayed login effect cannot show the same notice twice.
    pendingSessionExpiration.current = undefined
    return !isValidCredentials(getStoredCredentials())
  }, [getStoredCredentials, sessionExpiration])

  useEffect(() => {
    if (!store?.Expiration) return
    const expiration = Date.parse(store.Expiration)
    let timer: number | undefined
    const checkExpiration = () => {
      window.clearTimeout(timer)
      if (!isCurrentSession(store) || loggingOutRef.current) return
      const remaining = expiration - Date.now()
      if (!Number.isFinite(remaining) || remaining <= 0) {
        expireSession(store)
        return
      }
      // Browsers clamp larger delays to 1 ms; recheck long-lived sessions in bounded steps.
      timer = window.setTimeout(checkExpiration, Math.min(remaining, 2 ** 31 - 1))
    }
    const handleVisibility = () => {
      if (document.visibilityState === "visible") checkExpiration()
    }
    checkExpiration()
    document.addEventListener("visibilitychange", handleVisibility)
    window.addEventListener("pageshow", checkExpiration)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", handleVisibility)
      window.removeEventListener("pageshow", checkExpiration)
    }
  }, [store, isCurrentSession, expireSession])

  useEffect(() => {
    const handlePageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || !loggingOutRef.current) return
      // Reload current storage; another document may already have established a new session.
      window.location.replace(getLoginRoute())
    }
    window.addEventListener("pageshow", handlePageShow)
    return () => window.removeEventListener("pageshow", handlePageShow)
  }, [])

  const logoutAndRedirect = useCallback(() => {
    if (loggingOutRef.current) return
    logout()
    window.location.href = getLoginRoute()
  }, [logout])

  const logoutWithOidcRedirect = useCallback(async () => {
    if (loggingOutRef.current) return true
    const oidcSession = isValidOidcLogoutSession(oidcSessionStore) ? oidcSessionStore : undefined

    if (!oidcSession) {
      logout()
      return false
    }

    loggingOutRef.current = true
    try {
      const config = await configManager.loadConfig()
      const logoutUrl = buildOidcLogoutUrl(config.serverHost, oidcSession.logoutToken)

      logout()
      window.location.href = logoutUrl
      return true
    } catch (error) {
      loggingOutRef.current = false
      console.error("Failed to start OIDC logout", error)
      logout()
      return false
    }
  }, [oidcSessionStore, logout])

  const credentials = getCredentials()
  const isAuthenticated = isValidCredentials(store)

  useLayoutEffect(() => {
    // Cross-tab login bypasses setCredentials; reset before consumer effects run.
    if (isAuthenticated) loggingOutRef.current = false
  }, [isAuthenticated])

  useLayoutEffect(() => {
    // A cross-tab replacement can be committed in the same batch as expiration.
    if (isAuthenticated && pendingSessionExpiration.current === sessionExpiration) {
      pendingSessionExpiration.current = undefined
    }
  }, [isAuthenticated, sessionExpiration])

  const value = useMemo<AuthContextValue>(
    () => ({
      login,
      completeLoginWithSecondFactor,
      loginWithStsCredentials,
      logout,
      logoutAndRedirect,
      logoutWithOidcRedirect,
      getIsLoggingOut,
      isCurrentSession,
      expireSession,
      consumeSessionExpirationNotice,
      setIsAdmin,
      getIsAdmin,
      credentials,
      isAuthenticated,
      isAdmin: !!isAdminStore,
    }),
    [
      login,
      completeLoginWithSecondFactor,
      loginWithStsCredentials,
      logout,
      logoutAndRedirect,
      logoutWithOidcRedirect,
      getIsLoggingOut,
      isCurrentSession,
      expireSession,
      consumeSessionExpirationNotice,
      setIsAdmin,
      getIsAdmin,
      credentials,
      isAuthenticated,
      isAdminStore,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) {
    throw new Error("useAuth must be used within AuthProvider")
  }
  return context
}
