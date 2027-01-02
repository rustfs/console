import type { OidcProvider } from "@/types/config"
import { consoleApiBase } from "./api-prefix"
import { isSafeRedirectPath } from "@/lib/routes"
import { captureOidcFragment } from "./oidc-callback.js"
import { configManager } from "./config"
import { isValidCredentials, type StoredSession } from "./auth-session"
import { sessionStorageFor } from "./browser-session"

const pendingLogin = "auth.oidcDeployment"

export function consumeOidcFragment() {
  const page = window as Window & { takeRustfsOidcFragment?: () => string }
  // Navigation during development has no exported HTML bootstrap.
  if (!page.takeRustfsOidcFragment) captureOidcFragment()
  const fragment = page.takeRustfsOidcFragment?.() ?? ""
  try {
    const expected = window.sessionStorage.getItem(pendingLogin)
    window.sessionStorage.removeItem(pendingLogin)
    const scope = configManager.getSessionScope()
    if (!scope.targets || (expected !== null && expected !== JSON.stringify(scope))) return ""
    const active: StoredSession | null = JSON.parse(sessionStorageFor(scope).getItem(scope.key) ?? "null")
    // Older login pages did not mark the deployment. Never let a late return replace a live session.
    if (isValidCredentials(active?.credentials) && (expected === null || active?.targets === scope.targets)) return ""
    return fragment
  } catch {
    return ""
  }
}

export interface OidcLogoutSession {
  logoutToken: string
}

function oidcAdminBase(serverHost: string): string {
  return consoleApiBase(serverHost) + "/rustfs/admin/auth/v5/oidc"
}

export async function fetchOidcProviders(serverHost: string): Promise<OidcProvider[]> {
  try {
    const response = await fetch(oidcAdminBase(serverHost) + "/providers", {
      redirect: "error",
      cache: "no-store",
      credentials: "omit",
    })
    if (!response.ok) return []
    const providers = await response.json()
    return Array.isArray(providers) ? providers : []
  } catch {
    return []
  }
}

/**
 * Build the backend OIDC authorization endpoint URL.
 */
export function buildOidcLoginUrl(serverHost: string, providerId: string, redirectAfter?: string): string {
  let url = `${oidcAdminBase(serverHost)}/authorize/${encodeURIComponent(providerId)}`
  if (redirectAfter) {
    url += `?redirect_after=${encodeURIComponent(redirectAfter)}`
  }
  return url
}

/**
 * Redirect the browser to the OIDC authorization endpoint.
 */
export function initiateOidcLogin(serverHost: string, providerId: string, redirectAfter?: string): void {
  const url = buildOidcLoginUrl(serverHost, providerId, redirectAfter)
  const scope = configManager.getSessionScope()
  if (!scope.targets) throw new Error("Invalid login deployment")
  window.sessionStorage.setItem(pendingLogin, JSON.stringify(scope))
  window.location.href = new URL(url, window.location.origin).href
}

/**
 * Build the backend logout endpoint URL. The backend decides whether to perform
 * RP-initiated logout with the IdP or fall back to the console login page.
 */
export function buildOidcLogoutUrl(serverHost: string, logoutToken: string): string {
  return `${oidcAdminBase(serverHost)}/logout?logout_token=${encodeURIComponent(logoutToken)}`
}

/**
 * Parse STS credentials from the URL hash fragment (set by OIDC callback).
 * Expected format:
 * #accessKey=...&secretKey=...&sessionToken=...&expiration=...&redirect=/path&logoutToken=...
 */
export function parseOidcCallback(hash: string): {
  accessKey: string
  secretKey: string
  sessionToken: string
  expiration: string
  redirect: string
  logoutToken?: string
} | null {
  // Strip leading # from hash
  const cleaned = hash.replace(/^#\/?/, "")
  if (!cleaned) return null

  const params = new URLSearchParams(cleaned)
  const accessKey = params.get("accessKey")
  const secretKey = params.get("secretKey")
  const sessionToken = params.get("sessionToken")
  const logoutToken = params.get("logoutToken") ?? undefined

  if (!accessKey || !secretKey || !sessionToken) return null

  return {
    accessKey,
    secretKey,
    sessionToken,
    expiration: params.get("expiration") ?? "",
    redirect: isSafeRedirectPath(params.get("redirect") ?? "", "/"),
    logoutToken: logoutToken || undefined,
  }
}
