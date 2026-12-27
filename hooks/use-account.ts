"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { usePermissions } from "@/hooks/use-permissions"
import { useAdminOptional, useApiOptional } from "@/contexts/api-context"
import type { MfaChallenge, MfaEnrollment, MfaStatus } from "@/lib/mfa"

/** Where the calling identity's long-term secret lives. */
export type CredentialsSource = "env" | "iam"

/** Which kind of credential is making the request. */
export type IdentityType = "root" | "iam" | "sts" | "service-account"

export interface AccountMutability {
  password: boolean
  username: boolean
}

export interface AccountMfaSummary {
  enabled: boolean
  pending?: boolean
  activated_at?: string
  recovery_codes_remaining?: number
  last_verified_at?: string
  enrollment_available?: boolean
  enrollment_blocked_reason?: string
}

/**
 * The caller, as described to itself by `GET /account/info`.
 *
 * `mutable` is the server's answer to "may this credential change its own
 * password", so the UI disables a control rather than offering a request that is
 * guaranteed to fail. A root identity reports `false`: its secret comes from the
 * server environment and also derives the internode RPC secret, so it cannot be
 * rotated at runtime.
 */
export interface AccountInfo {
  access_key: string
  username?: string
  email?: string
  /** Full name from the OIDC identity provider; display only. */
  display_name?: string
  /** Avatar URL from the OIDC identity provider; display only. */
  picture?: string
  identity_type: IdentityType
  session_access_key?: string
  is_admin: boolean
  status: string
  member_of: string[]
  policies?: string[]
  credentials_source: CredentialsSource
  mutable: AccountMutability
  mfa: AccountMfaSummary
}

export interface RecoveryCodes {
  recovery_codes: string[]
  generated_at: string
}

export type ChangePasswordResult = { sessions_revoked: number } | { sessionsRevoked: boolean }

/**
 * Access to the self-service account and MFA endpoints.
 *
 * Every call targets the caller's own identity; none of them take a target, so
 * this hook cannot be used to act on another account. Administrative resets live
 * in the user-management surface instead.
 */
export function useAccount() {
  const api = useApiOptional()
  const admin = useAdminOptional()

  const getAccountInfo = useCallback(
    async (refresh = false): Promise<AccountInfo | null> => {
      if (!api) return null
      const profile = await admin?.getAccountInfo?.(refresh)
      if (profile) return profile
      // Suppressed so a server without these endpoints surfaces as a caught error
      // the caller can degrade on, instead of bouncing the user to /403.
      return (await api.get("/account/info", { suppress403Redirect: true })) as AccountInfo
    },
    [api, admin],
  )

  const changePassword = useCallback(
    async (currentSecretKey: string, newSecretKey: string): Promise<ChangePasswordResult | null> => {
      if (!api) return null
      const result = await admin?.accountChanges.changePassword(currentSecretKey, newSecretKey)
      if (result !== undefined) return result
      return (await api.post(
        "/account/password",
        { current_secret_key: currentSecretKey, new_secret_key: newSecretKey },
        { suppress403Redirect: true, suppressBodyLogging: true },
      )) as ChangePasswordResult
    },
    [api, admin],
  )

  const getMfaStatus = useCallback(async (): Promise<MfaStatus | null> => {
    if (!api) return null
    return (await api.get("/account/mfa", { suppress403Redirect: true, suppressBodyLogging: true })) as MfaStatus
  }, [api])

  const enrollMfa = useCallback(
    async (proof?: { code: string; current_secret_key: string }): Promise<MfaEnrollment | null> => {
      if (!api) return null
      const result = await admin?.accountChanges.enrollMfa(proof)
      if (result !== undefined) return result
      return (await api.post("/account/mfa/enroll", proof ?? {}, {
        suppress403Redirect: true,
        suppressBodyLogging: true,
      })) as MfaEnrollment
    },
    [api, admin],
  )

  const activateMfa = useCallback(
    async (code: string): Promise<RecoveryCodes | null> => {
      if (!api) return null
      const result = await admin?.accountChanges.activateMfa(code)
      if (result !== undefined) return result
      return (await api.post(
        "/account/mfa/activate",
        { code },
        { suppress403Redirect: true, suppressBodyLogging: true },
      )) as RecoveryCodes
    },
    [api, admin],
  )

  const disableMfa = useCallback(
    async (code: string, currentSecretKey: string): Promise<void> => {
      if (!api) return
      if ((await admin?.accountChanges.disableMfa(code, currentSecretKey)) !== undefined) return
      // Both factors: the code proves possession of the authenticator, the
      // secret key proves the person removing the protection is the account
      // owner and not a hijacked session.
      await api.post(
        "/account/mfa/disable",
        { code, current_secret_key: currentSecretKey },
        { suppress403Redirect: true, suppressBodyLogging: true },
      )
    },
    [api, admin],
  )

  const regenerateRecoveryCodes = useCallback(
    async (code: string): Promise<RecoveryCodes | null> => {
      if (!api) return null
      const result = await admin?.accountChanges.regenerateRecoveryCodes(code)
      if (result !== undefined) return result
      return (await api.post(
        "/account/mfa/recovery-codes",
        { code },
        { suppress403Redirect: true, suppressBodyLogging: true },
      )) as RecoveryCodes
    },
    [api, admin],
  )

  const getMfaChallenge = useCallback(async (): Promise<MfaChallenge | null> => {
    if (!api) return null
    return (await api.get("/mfa/challenge", { suppress403Redirect: true, suppressBodyLogging: true })) as MfaChallenge
  }, [api])

  return {
    getAccountInfo,
    changePassword,
    getMfaStatus,
    enrollMfa,
    activateMfa,
    disableMfa,
    regenerateRecoveryCodes,
    getMfaChallenge,
  }
}

/** Profile and security share one session. An explicit refresh also replaces cached decisions. */
export function useAccountProfile() {
  const { t } = useTranslation()
  const { getAccountInfo } = useAccount()
  const { fetchUserPolicy, sessionIdentity } = usePermissions()
  const current = useRef<symbol | null>(null)
  const [profile, setProfile] = useState<{ read: typeof getAccountInfo; info: AccountInfo }>()
  const info = profile?.read === getAccountInfo ? profile.info : null
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const load = useCallback(
    async (refresh = true) => {
      const request = Symbol()
      current.current = request
      setLoading(true)
      setLoadError(null)
      try {
        if (refresh && sessionIdentity) await fetchUserPolicy()
        if (request !== current.current) return
        const result = await getAccountInfo(refresh && !sessionIdentity)
        if (request !== current.current) return
        if (!result) {
          setLoadError(t("API not ready"))
          return
        }
        setProfile({ read: getAccountInfo, info: result })
      } catch (error) {
        if (request !== current.current) return
        // A failed read must never render as an empty profile: the previous value
        // stays on screen (if any) and the failure is stated explicitly.
        setLoadError((error as Error)?.message || t("Failed to get data"))
      } finally {
        if (request === current.current) setLoading(false)
      }
    },
    [getAccountInfo, t, fetchUserPolicy, sessionIdentity],
  )

  useEffect(() => {
    void load(false)
    return () => {
      current.current = null
    }
  }, [load])

  return { info, loading, loadError, load }
}
