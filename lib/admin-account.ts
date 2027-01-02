import type { AccountInfo } from "@/hooks/use-account"
import type { CheckAccountPermissionsRequest, GetAccountResponse } from "./admin-v5-contract"
import { listingTimestamp, sectionState } from "./admin-values"

const identities = { ROOT: "root", IAM: "iam", STS: "sts", SERVICE_ACCOUNT: "service-account" } as const

function names(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((name) => typeof name === "string" && name.length > 0)
}

export function accountSnapshot(value: GetAccountResponse, view: "BASIC" | "SESSION", signer?: string) {
  if (
    value?.name !== "account" ||
    !signer ||
    (value.sessionAccessKey ?? value.accessKey) !== signer ||
    typeof value.accessKey !== "string" ||
    !value.accessKey ||
    typeof value.identityType !== "string" ||
    !Object.hasOwn(identities, value.identityType) ||
    !["ENV", "IAM"].includes(value.credentialsSource) ||
    !["ENABLED", "DISABLED"].includes(value.status) ||
    typeof value.isAdmin !== "boolean" ||
    typeof value.isOwner !== "boolean" ||
    !names(value.memberOf) ||
    [value.sessionAccessKey, value.displayName, value.email, value.picture].some(
      (field) => field !== undefined && typeof field !== "string",
    ) ||
    typeof value.mutable?.password !== "boolean" ||
    typeof value.mutable.username !== "boolean" ||
    typeof value.mfa?.enabled !== "boolean" ||
    (value.mfa.enrollmentAvailable !== undefined && typeof value.mfa.enrollmentAvailable !== "boolean") ||
    (value.mfa.remainingCodes !== undefined &&
      (!Number.isSafeInteger(value.mfa.remainingCodes) || value.mfa.remainingCodes < 0))
  )
    throw new Error("Invalid account identity")

  const { policy, policies, policyStatus } = value
  const state = policyStatus === undefined ? undefined : sectionState(policyStatus)
  if (
    (view === "SESSION") !== (state !== undefined) ||
    (state === "AVAILABLE" ? !policy || typeof policy !== "object" || Array.isArray(policy) : policy !== undefined) ||
    (state === "AVAILABLE" || state === "NOT_CONFIGURED" ? !names(policies) : policies !== undefined) ||
    (state === "NOT_CONFIGURED" && policies?.length)
  )
    throw new Error("Invalid account policy snapshot")

  const profile: AccountInfo = {
    access_key: value.accessKey,
    session_access_key: value.sessionAccessKey,
    identity_type: identities[value.identityType],
    credentials_source: value.credentialsSource === "ENV" ? "env" : "iam",
    display_name: value.displayName,
    email: value.email,
    picture: value.picture,
    status: value.status.toLowerCase(),
    is_admin: value.isAdmin,
    member_of: value.memberOf,
    policies,
    mutable: { password: value.mutable.password, username: value.mutable.username },
    mfa: {
      enabled: value.mfa.enabled,
      activated_at: listingTimestamp(value.mfa.activatedAt) || undefined,
      last_verified_at: listingTimestamp(value.mfa.lastVerifiedAt) || undefined,
      recovery_codes_remaining: value.mfa.remainingCodes,
      enrollment_available: value.mfa.enrollmentAvailable,
    },
  }
  return {
    profile,
    isOwner: value.isOwner,
    // This snapshot is for identity display only. Permission checks use the signed preflight.
    info: {
      account_name: profile.access_key,
      identity_type: profile.identity_type,
      is_service_account: profile.identity_type === "service-account",
      display_name: profile.display_name,
      email: profile.email,
      picture: profile.picture,
      policyStatus: state,
      policy,
    },
  }
}

export const permissionLimits = { count: 128, bytes: 64 * 1024 }

export function permissionBody(checks: CheckAccountPermissionsRequest["checks"]) {
  const ids = new Set<string>()
  if (!checks.length || checks.length > permissionLimits.count) throw new Error("Invalid permission batch size")
  for (const { id, action } of checks) {
    if (!id || ids.has(id) || !/^(s3|admin|kms):[^*?]+$/.test(action)) throw new Error("Invalid permission check")
    ids.add(id)
  }
  const body = JSON.stringify({ checks })
  if (new TextEncoder().encode(body).length > permissionLimits.bytes) throw new Error("Permission batch too large")
  return body
}
