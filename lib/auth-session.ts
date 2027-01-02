import type { SiteConfig } from "@/types/config"
import { getLoginRoute } from "./routes"

export interface SessionCredentials {
  AccessKeyId?: string
  SecretAccessKey?: string
  SessionToken?: string
  Expiration?: string
}

export interface StoredSession {
  targets: string
  credentials: SessionCredentials
  oidc?: true
  logoutToken?: string
}

// The UI origin already partitions localStorage. Separate installations and API
// mounts on that origin must not share a session, even with the same key ID.
export function sessionScope(config: SiteConfig) {
  const endpoint = (value: string) => {
    const url = new URL(value, config.serverHost)
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error("Invalid session endpoint")
    }
    return url.href
  }
  return {
    key: "auth.session:" + JSON.stringify([getLoginRoute(), endpoint(config.serverHost), endpoint(config.api.baseURL)]),
    targets: JSON.stringify([endpoint(config.s3.endpoint), endpoint(config.stsEndpoint || config.serverHost)]),
  }
}

export function clearUnscopedSession() {
  for (const key of ["auth.permanent", "auth.credentials", "auth.oidcSession", "auth.isAdmin"]) {
    try {
      localStorage.removeItem(key)
    } catch {
      // Storage can be disabled. Unscoped credentials are never read.
    }
  }
}

export function getSessionExpiration(credentials: SessionCredentials | undefined): number | undefined {
  if (
    typeof credentials?.AccessKeyId !== "string" ||
    !credentials.AccessKeyId ||
    typeof credentials.SecretAccessKey !== "string" ||
    !credentials.SecretAccessKey ||
    typeof credentials.SessionToken !== "string" ||
    !credentials.SessionToken ||
    typeof credentials.Expiration !== "string" ||
    !credentials.Expiration
  ) {
    return undefined
  }
  const expiration = Date.parse(credentials.Expiration)
  return Number.isFinite(expiration) ? expiration : undefined
}

export function isValidCredentials(
  credentials: SessionCredentials | undefined,
  now = Date.now(),
): credentials is Required<SessionCredentials> {
  const expiration = getSessionExpiration(credentials)
  return expiration !== undefined && expiration > now
}

export function isSameSession(current: SessionCredentials | undefined, expected: SessionCredentials): boolean {
  return (
    !!current?.AccessKeyId &&
    current.AccessKeyId === expected.AccessKeyId &&
    current.SecretAccessKey === expected.SecretAccessKey &&
    current.SessionToken === expected.SessionToken &&
    current.Expiration === expected.Expiration
  )
}

export function isSessionError(code: string | undefined): boolean {
  return ["invalidaccesskeyid", "expiredtoken", "unauthorizedaccess"].includes(code?.toLowerCase() ?? "")
}
