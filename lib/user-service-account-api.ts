export function buildListUserServiceAccountsRequest(userName: string) {
  return {
    url: "/list-service-accounts",
    params: { user: userName },
  }
}

export function buildCreateUserServiceAccountRequest(userName: string, data: Record<string, unknown>) {
  return {
    url: "/add-service-account",
    body: {
      ...data,
      targetUser: userName,
    },
  }
}

export function userKeyCreationCapability(owner: string, self: unknown) {
  return owner && owner === self ? "accessKeys.create" : "accessKeys.delegate"
}

// A confirmed selection may contain stale entries. Finish the other entries, then report the first failure.
export async function removeServiceAccounts<T>(items: T[], remove: (item: T) => Promise<unknown>, scope: AbortSignal) {
  const failures: PromiseRejectedResult[] = []
  for (let i = 0; i < items.length; i += 4) {
    scope.throwIfAborted()
    const results = await Promise.allSettled(items.slice(i, i + 4).map((item) => remove(item)))
    failures.push(...results.filter((result) => result.status === "rejected"))
  }
  if (failures.length === 0) return
  throw failures[0].reason
}
