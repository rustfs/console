import type { AdminClient } from "./admin-client"
import type { UserDetailsSnapshot } from "./admin-directory"

export function validMfaResetReason(reason: string) {
  return (
    typeof reason === "string" &&
    reason.trim().length > 0 &&
    !/[\p{Cc}\p{Cs}]/u.test(reason) &&
    new TextEncoder().encode(reason).length <= 512
  )
}

export type UserDetailView = { kind: "detail"; user: UserDetailsSnapshot } | { kind: "failed"; denied: boolean }

export async function readUserDetailView(
  name: string,
  readers: Pick<AdminClient, "getUserForView">,
  access: { canReset: boolean },
  signal: AbortSignal,
): Promise<UserDetailView> {
  signal.throwIfAborted()
  const user = await readers.getUserForView(name, signal, access.canReset)
  signal.throwIfAborted()
  if (!user) throw new Error("User details are unavailable")
  return { kind: "detail", user }
}
