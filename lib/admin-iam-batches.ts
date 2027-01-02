import { directoryId, userRevision, type DirectoryGroup } from "./admin-directory"
import {
  adminV5,
  type AddGroupMembersRequest,
  type AddGroupMembersResponse,
  type BatchDeleteServiceAccountsRequest,
  type BatchDeleteUsersRequest,
  type BatchModifyGroupMembersRequest,
  type BatchReplacePolicyBindingsRequest,
  type GetOperationResponse,
  type ReplacePolicyBindingsRequest,
  type ReplacePolicyBindingsResponse,
} from "./admin-v5-contract"
import { randomUUID } from "./functions"

const batches = {
  BatchDeleteUsers: { target: "users", prefix: "batch-delete-users-" },
  BatchDeleteServiceAccounts: { target: "serviceAccounts", prefix: "batch-delete-service-accounts-" },
  BatchModifyGroupMembers: { target: "groups", prefix: "batch-modify-group-members-" },
  BatchReplacePolicyBindings: { target: "policyBindings", prefix: "batch-replace-policy-bindings-" },
} as const
export const iamBatchMethods = [
  "BatchDeleteUsers",
  "BatchDeleteServiceAccounts",
  "BatchReplacePolicyBindings",
  "ReplacePolicyBindings",
] as const satisfies readonly (keyof typeof adminV5)[]

type Batch = keyof typeof batches
type Method = (typeof iamBatchMethods)[number] | Batch | "GetOperation" | "ListGroups" | "AddGroupMembers"
type Requests = {
  BatchDeleteUsers: BatchDeleteUsersRequest["requests"]
  BatchDeleteServiceAccounts: BatchDeleteServiceAccountsRequest["requests"]
  BatchModifyGroupMembers: BatchModifyGroupMembersRequest["requests"]
  BatchReplacePolicyBindings: BatchReplacePolicyBindingsRequest["requests"]
}
type Binding = Omit<ReplacePolicyBindingsRequest, "requestId">
type Status =
  | { done: false }
  | { done: true; failedIndices: number[]; conflictIndices?: number[]; unconfirmed: boolean }
export type IamBatchReceipt = { name: string; check: (scope?: AbortSignal) => Promise<Status> }

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid IAM change or operation receipt")
}

function resource(name: string, collection: string) {
  check(typeof name === "string" && name.startsWith(collection + "/"))
  return directoryId(name.slice(collection.length + 1))
}

function membership({ name, etag, add = [], remove = [] }: Requests["BatchModifyGroupMembers"][number]) {
  function validate(path: string, collection: string) {
    const id = resource(path, collection)
    check(!/\p{Cs}/u.test(id) && new TextEncoder().encode(id).length <= 255)
  }
  validate(name, "groups")
  check(Array.isArray(add) && Array.isArray(remove))
  const members = [...add, ...remove]
  check(members.length > 0 && members.length <= 100 && new Set(members).size === members.length)
  for (const user of members) validate(user, "users")
  return { name, etag, ...(add.length && { add }), ...(remove.length && { remove }) }
}

function binding(input: Binding) {
  resource(input.principal, "groups")
  check(userRevision(input.etag) && Array.isArray(input.policies) && input.policies.length <= 100)
  check(new Set(input.policies).size === input.policies.length)
  for (const name of input.policies) check(!resource(name, "policies").includes(","))
  return { principal: input.principal, policies: [...input.policies], etag: input.etag }
}

function status(value: GetOperationResponse, name: string, target: string, count: number): Status {
  const metadata = value?.metadata
  check(value?.name === name && typeof value.done === "boolean" && metadata?.target === target)
  const { totalCount, succeededCount: succeeded, failedRequests: failed = {}, state } = metadata
  check(typeof metadata.cancelable === "boolean" && typeof metadata.resultsAvailable === "boolean")
  check(totalCount === count && succeeded !== undefined && Number.isInteger(succeeded) && succeeded >= 0)
  check(failed && typeof failed === "object" && !Array.isArray(failed))
  const failedIndices = Object.entries(failed).map(([key, error]) => {
    const index = Number(key)
    check(Number.isInteger(index) && index >= 0 && index < count && String(index) === key)
    check(Number.isInteger(error?.code) && error.code > 0 && error.code <= 16 && typeof error.message === "string")
    return index
  })
  const processed = succeeded + failedIndices.length
  if (!value.done) {
    check(processed < count && (state === "PENDING" || state === "RUNNING"))
    check(value.response === undefined && value.error === undefined)
    return { done: false }
  }
  check(processed === count && metadata.resultsAvailable && !metadata.cancelable)
  if (succeeded > 0) {
    check(state === (succeeded === count ? "SUCCEEDED" : "PARTIAL"))
    const result = value.response
    check(
      value.error === undefined &&
        result &&
        typeof result === "object" &&
        !Array.isArray(result) &&
        !Object.keys(result).length,
    )
  } else {
    check(
      (state === "FAILED" || state === "CANCELLED") &&
        value.response === undefined &&
        value.error &&
        Number.isInteger(value.error.code),
    )
  }
  const conflicts = failedIndices.filter((index) => failed[index].code === 10)
  return {
    done: true,
    failedIndices,
    ...(conflicts.length && { conflictIndices: conflicts }),
    unconfirmed: failedIndices.some((index) => failed[index].code === 2),
  }
}

export function iamBatchClient(
  supports: (method: Method) => Promise<boolean>,
  send: (
    route: (typeof adminV5)[Method],
    options: { id?: string; body?: string; scope?: AbortSignal },
  ) => Promise<unknown>,
  signal: AbortSignal,
) {
  async function hasIamBatch(method: Batch) {
    return (
      (await supports(method)) &&
      (await supports("GetOperation")) &&
      (method !== "BatchModifyGroupMembers" || (await supports("ListGroups")))
    )
  }

  async function groupMembershipMode() {
    if (await hasIamBatch("BatchModifyGroupMembers")) return "batch" as const
    if ((await supports("ListGroups")) && (await supports("AddGroupMembers"))) return "single" as const
  }

  function prepareGroupAddition(group: DirectoryGroup, users: string[], request: AbortSignal) {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    const { name, etag, status } = group
    check(userRevision(etag) && (status === "enabled" || status === "disabled"))
    const members = users.map((user) => "users/" + user)
    membership({ name: "groups/" + name, etag, add: members })
    const body = JSON.stringify({ etag, members } satisfies AddGroupMembersRequest)
    let used = false
    return async () => {
      check((await supports("ListGroups")) && (await supports("AddGroupMembers")) && !used)
      scope.throwIfAborted()
      used = true
      const result = (await send(adminV5.AddGroupMembers, { id: name, body, scope })) as AddGroupMembersResponse
      check(result?.name === "groups/" + name && result.status === status.toUpperCase())
    }
  }

  async function prepareIamBatch<M extends Batch>(method: M, requests: Requests[M], request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const available = await hasIamBatch(method)
    scope.throwIfAborted()
    if (!available) return undefined
    const { target, prefix } = batches[method]
    const count = requests.length
    check(count > 0 && count <= 100)
    const items = requests.map((item) => {
      if ("principal" in item) {
        check(method === "BatchReplacePolicyBindings")
        return binding(item)
      }
      check(method !== "BatchReplacePolicyBindings" && userRevision(item.etag))
      if (method === "BatchModifyGroupMembers") return membership(item)
      check(!("add" in item) && !("remove" in item))
      resource(item.name, target)
      return { name: item.name, etag: item.etag }
    })
    check(new Set(items.map((item) => ("principal" in item ? item.principal : item.name))).size === count)
    const requestId = randomUUID()
    const body = JSON.stringify({ requestId, requests: items })
    check(new TextEncoder().encode(body).length <= 1024 * 1024)
    const id = prefix + requestId
    const name = "operations/" + id
    let used = false
    return async (): Promise<IamBatchReceipt> => {
      check((await hasIamBatch(method)) && !used)
      scope.throwIfAborted()
      used = true
      let initial: Status | undefined
      try {
        const value = await send(adminV5[method], { body, scope })
        initial = status(value as GetOperationResponse, name, target, count)
      } catch (error) {
        const http = (error as { status?: number })?.status
        if (http && http >= 400 && http < 500 && http !== 408) throw error
        // The service keys these operations by the caller, method and request ID.
        // An ambiguous POST can be resolved by GET without replaying the write.
        signal.throwIfAborted()
      }
      return {
        name,
        async check(request?: AbortSignal) {
          signal.throwIfAborted()
          if (initial?.done) return initial
          if (!(await supports("GetOperation"))) throw new Error("IAM operation lookup unavailable")
          const scope = request ? AbortSignal.any([signal, request]) : signal
          return status((await send(adminV5.GetOperation, { id, scope })) as GetOperationResponse, name, target, count)
        },
      }
    }
  }

  async function preparePolicyReplacement(input: Binding, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supports("ReplacePolicyBindings"))) return undefined
    const expected = binding(input)
    const body = JSON.stringify({ ...expected, requestId: randomUUID() })
    let used = false
    return async () => {
      check((await supports("ReplacePolicyBindings")) && !used)
      scope.throwIfAborted()
      used = true
      const value = (await send(adminV5.ReplacePolicyBindings, { body, scope })) as ReplacePolicyBindingsResponse
      check(value?.principal === expected.principal && userRevision(value.etag))
      check(Array.isArray(value.policies) && value.policies.length === expected.policies.length)
      const actual = new Set(value.policies)
      check(expected.policies.every((p) => actual.has(p)))
    }
  }

  return { hasIamBatch, groupMembershipMode, prepareGroupAddition, prepareIamBatch, preparePolicyReplacement }
}
