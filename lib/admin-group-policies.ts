import type { DirectoryGroup } from "./admin-directory"
import type { iamBatchClient } from "./admin-iam-batches"

type Client = Pick<ReturnType<typeof iamBatchClient>, "prepareIamBatch" | "preparePolicyReplacement">
type LegacyAssignment = (input: { policyName: string[]; userOrGroup: string; isGroup: true }) => Promise<unknown>
export type GroupPolicyMode = "single" | "batch" | "legacy"

export function groupPolicyBinding(group: DirectoryGroup, policies: string[]) {
  return {
    principal: "groups/" + group.name,
    policies: policies.map((name) => "policies/" + name),
    etag: group.bindingEtag ?? "",
  }
}

// A retry of one failed batch item still belongs to the batch protocol.
// A capability change after dispatch must never move the retry to v3.
export async function prepareGroupPolicies(
  admin: Client,
  groups: DirectoryGroup[],
  policies: string[],
  legacy: LegacyAssignment,
  signal: AbortSignal,
  mode?: GroupPolicyMode,
) {
  if (!groups.length || groups.length > 100 || !policies.length || policies.length > 100)
    throw new Error("Invalid group policy selection")
  signal.throwIfAborted()
  const requests = groups.map((group) => groupPolicyBinding(group, policies))
  if (mode === "batch" || (!mode && groups.length > 1)) {
    const submit = await admin.prepareIamBatch("BatchReplacePolicyBindings", requests, signal)
    if (submit) return { mode: "batch" as const, submit }
  } else if (mode !== "legacy") {
    const replace = await admin.preparePolicyReplacement(requests[0])
    if (replace) return { mode: "single" as const, submit: () => settle([replace], signal) }
  }
  if (mode && mode !== "legacy") throw new Error("Group policy capability changed")
  return {
    mode: "legacy" as const,
    submit: () =>
      settle(
        groups.map(
          ({ name }) =>
            () =>
              legacy({ policyName: policies, userOrGroup: name, isGroup: true }),
        ),
        signal,
      ),
  }
}

async function settle(writes: (() => Promise<unknown>)[], signal: AbortSignal) {
  signal.throwIfAborted()
  const results = await Promise.allSettled(writes.map(async (write) => write()))
  const failed: number[] = []
  let unconfirmed = false
  let conflict = false
  results.forEach((result, index) => {
    if (result.status === "fulfilled") return
    const status = result.reason?.status
    if (status === 409 || status === 412) conflict = true
    if (!(typeof status === "number" && status >= 400 && status < 500 && status !== 408)) unconfirmed = true
    failed.push(index)
  })
  return { failed, unconfirmed, conflict }
}
