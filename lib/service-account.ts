import dayjs from "dayjs"
import { formatDateTime } from "@/lib/functions"
import type { AccountPatch } from "./admin-service-accounts"

export interface KeyMetadata {
  name: string
  description: string
  expiry: string | null
  status: string
}

// Only an explicit switch back to inheritance may remove a policy restriction.
export function serviceAccountPatch(initial: KeyMetadata, next: KeyMetadata, policy?: string | null) {
  const patch: AccountPatch = {}
  if (initial.name !== next.name) patch.displayName = next.name
  if (initial.description !== next.description) patch.description = next.description
  if (initial.status !== next.status) patch.enabled = next.status === "on"
  if (initial.expiry !== next.expiry) patch.expireTime = serializeServiceAccountExpiration(next.expiry)
  if (policy === null) patch.policy = {}
  else if (policy !== undefined) {
    const parsed = JSON.parse(policy) as Record<string, unknown>
    if (!parsed || Array.isArray(parsed) || !Array.isArray(parsed.Statement) || !parsed.Statement.length)
      throw new Error("Policy format invalid")
    patch.policy = parsed
  }
  return patch
}

/** Backend-normalized sentinel that clears an existing service account expiration. */
export const SERVICE_ACCOUNT_NO_EXPIRATION_SENTINEL = "1970-01-01T00:00:00Z"

/** Returns true when an expiration string represents permanent validity (unset, epoch-0, year 9999, or Go zero time). */
export function isNoServiceAccountExpiration(value?: string | null): boolean {
  if (!value) return true
  const trimmed = value.trim()
  if (!trimmed) return true
  const timestamp = Date.parse(trimmed)
  if (Number.isNaN(timestamp)) return true
  if (timestamp === 0) return true
  const year = new Date(timestamp).getUTCFullYear()
  return year >= 9999 || year <= 1
}

/** Converts a backend service-account expiration to an ISO picker value or null when permanent. */
export function parseServiceAccountExpiration(value?: string | null): string | null {
  if (isNoServiceAccountExpiration(value)) return null
  const parsed = dayjs(value)
  return parsed.isValid() ? parsed.toISOString() : null
}

/** Serializes a picker expiration value for update-service-account, using epoch-0 to clear expiration. */
export function serializeServiceAccountExpiration(value?: string | null): string {
  if (isNoServiceAccountExpiration(value)) return SERVICE_ACCOUNT_NO_EXPIRATION_SENTINEL
  const parsed = dayjs(value)
  return parsed.isValid() ? parsed.toISOString() : SERVICE_ACCOUNT_NO_EXPIRATION_SENTINEL
}

/** Formats a service account expiration for table display, rendering permanent sentinels as "-". */
export function formatServiceAccountExpiration(value?: string | null): string {
  if (isNoServiceAccountExpiration(value)) return "-"
  const parsed = dayjs(value)
  if (!parsed.isValid()) return "-"
  return formatDateTime(value!)
}

/** True when the authenticated caller is a regular IAM/root user (not a service account) able to manage own keys. */
export function isRegularIamSelfAccount(userInfo: Record<string, unknown> | null | undefined): boolean {
  if (!userInfo || typeof userInfo !== "object") return false
  const accountName = userInfo.account_name
  if (typeof accountName !== "string" || accountName.trim().length === 0) return false
  if (userInfo.is_service_account === true || userInfo.identity_type === "service-account") return false
  return true
}
