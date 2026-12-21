export interface UserAssignments {
  groups: string[]
  policies: string[]
}

// The server replaces the user's direct policy mapping as a single operation,
// but each group membership has its own result. Never repeat user creation.
export async function assignUserAccess(
  pending: UserAssignments,
  assignPolicies: (policies: string[]) => Promise<unknown>,
  joinGroup: (group: string) => Promise<unknown>,
): Promise<UserAssignments> {
  const [policyResult, ...groups] = await Promise.allSettled([
    pending.policies.length ? assignPolicies(pending.policies) : Promise.resolve(),
    ...pending.groups.map(joinGroup),
  ])
  return {
    policies: policyResult.status === "rejected" ? pending.policies : [],
    groups: pending.groups.filter((_, index) => groups[index].status === "rejected"),
  }
}
