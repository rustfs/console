import type { DirectoryGroup } from "./admin-directory"
import type { iamBatchClient } from "./admin-iam-batches"

type Client = Pick<ReturnType<typeof iamBatchClient>, "prepareIamBatch" | "preparePolicyReplacement">
export type GroupPolicyMode = "single" | "batch"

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
    if (mode === "batch") throw new Error("Group policy capability changed")
  }
  const writes = await Promise.all(requests.map((request) => admin.preparePolicyReplacement(request, signal)))
  signal.throwIfAborted()
  const prepared = writes.filter((write) => write !== undefined)
  if (prepared.length !== requests.length) {
    if (!mode && groups.length === 1) {
      const submit = await admin.prepareIamBatch("BatchReplacePolicyBindings", requests, signal)
      if (submit) return { mode: "batch" as const, submit }
    }
    throw new Error("Group policy capability changed")
  }
  return { mode: "single" as const, submit: () => settle(prepared, signal) }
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
