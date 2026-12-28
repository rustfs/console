import type { useUsers, UserMfaStatus } from "@/hooks/use-users"
import type { AdminClient } from "./admin-client"
import type { UserDetailsSnapshot } from "./admin-directory"

interface LegacyUser {
  status?: string
  policyName?: string
  memberOf?: string[]
}

type Readers = Pick<AdminClient, "getUserForView"> &
  Pick<ReturnType<typeof useUsers>, "getUser" | "getUserMfa" | "listAllUserServiceAccounts">

export function validMfaResetReason(reason: string) {
  return (
    typeof reason === "string" &&
    reason.trim().length > 0 &&
    !/[\p{Cc}\p{Cs}]/u.test(reason) &&
    new TextEncoder().encode(reason).length <= 512
  )
}

export type UserDetailView =
  | { kind: "detail"; user: UserDetailsSnapshot }
  | { kind: "legacy"; user: LegacyUser | null; mfa: UserMfaStatus | null; keyCount: number | null }
  | { kind: "failed"; denied: boolean }

export async function readUserDetailView(
  name: string,
  readers: Readers,
  access: { canReset: boolean; canListKeys: boolean },
  signal: AbortSignal,
): Promise<UserDetailView> {
  signal.throwIfAborted()
  const user = await readers.getUserForView(name, signal, access.canReset)
  signal.throwIfAborted()
  if (user !== undefined) return { kind: "detail", user }
  const [profile, status, keys] = await Promise.allSettled([
    readers.getUser(name),
    readers.getUserMfa(name),
    access.canListKeys ? readers.listAllUserServiceAccounts(name) : Promise.resolve(null),
  ])
  signal.throwIfAborted()
  const accounts = keys.status === "fulfilled" ? (keys.value as { accounts?: unknown[] } | null)?.accounts : null
  return {
    kind: "legacy",
    user: profile.status === "fulfilled" ? (profile.value as LegacyUser | null) : null,
    mfa: status.status === "fulfilled" ? status.value : null,
    keyCount: Array.isArray(accounts) ? accounts.length : null,
  }
}
