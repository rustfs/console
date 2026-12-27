import type {
  BatchDeleteServiceAccountsRequest,
  BatchDeleteUsersRequest,
  ListUsersResponse,
  ListServiceAccountsResponse,
  GetServiceAccountResponse,
  ListGroupsResponse,
  ListPoliciesResponse,
  GetGroupResponse,
  GetOperationResponse,
  GetUserResponse,
  GetPolicyResponse,
} from "./admin-v5-contract"
import { pageQuery, type PageRequest } from "./admin-listings"
import { listingTimestamp, sectionState, validEtag } from "./admin-values"
import { isBuiltInPolicy } from "./user-policy"

export interface DirectoryQuery extends PageRequest {
  orderBy?: "name" | "name desc"
}

export interface DirectoryPage<Row> {
  rows: Row[]
  server: boolean
  nextPageToken?: string
}

export type DirectoryReader<Row> = (query: DirectoryQuery, request?: AbortSignal) => Promise<DirectoryPage<Row>>

export interface DirectoryUser {
  accessKey: string
  status: string
  etag?: string
  remove?: () => Promise<void>
  policyName?: string
  memberOf?: string[]
  updatedAt?: string
  [key: string]: unknown
}

export interface DirectoryGroup {
  name: string
  status?: string
  bindingEtag?: string
  etag?: string
  memberCount?: string
}

export interface DirectoryPolicy {
  name: string
  builtIn: boolean
  etag?: string
  content?: string | object
}

export function directoryQuery(query: DirectoryQuery) {
  const params = pageQuery(query)
  if (query.search) params.set("filter", "name : " + JSON.stringify(query.search))
  if (query.orderBy) params.set("orderBy", query.orderBy)
  return params
}

// Names in resource bodies are literal. Encode only when inserting an ID into a path.
export function directoryId(id: string) {
  if (typeof id !== "string" || !id || id !== id.trim() || id === "." || id === ".." || /[\\/\p{Cc}]/u.test(id))
    throw new Error("Invalid directory ID")
  return id
}

function resourceId(name: string, prefix: string) {
  if (typeof name !== "string" || !name.startsWith(prefix)) throw new Error("Invalid directory resource")
  return directoryId(name.slice(prefix.length))
}

function ids(names: string[] | undefined, prefix: string) {
  if (!Array.isArray(names) || new Set(names).size !== names.length) throw new Error("Invalid directory entries")
  return names.map((name) => resourceId(name, prefix))
}

function status(value: string) {
  if (value !== "ENABLED" && value !== "DISABLED") throw new Error("Invalid directory status")
  return value === "ENABLED" ? "enabled" : "disabled"
}

function entries<T>(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid legacy directory")
  return Object.entries(value as Record<string, T>)
}

export function userRevision(value: unknown): value is string {
  return typeof value === "string" && /^"[0-9a-f]{64}"$/i.test(value)
}

export function remainingUsers(rows: DirectoryUser[], selected: DirectoryUser[], failedIndices: number[]) {
  const submitted = new Set(selected)
  const selection = Object.fromEntries(failedIndices.map((index) => [selected[index].accessKey, true]))
  return {
    rows: rows.filter((row) => !submitted.has(row) || Object.hasOwn(selection, row.accessKey)),
    selection,
  }
}

export function legacyUserDeletionFailures(results: PromiseSettledResult<unknown>[]) {
  return results.flatMap((result, index) => {
    if (result.status === "fulfilled") return []
    const status = result.reason?.status
    const confirmed = typeof status === "number" && status >= 400 && status < 500 && status !== 408
    return [{ index, confirmed, reason: result.reason }]
  })
}

// Keep the exact listing and submission order through polling. A replacement user
// with the same access key must never inherit the old selection or revision.
export function userDeletionBatch(
  rows: DirectoryUser[],
  selected: DirectoryUser[],
  currentUser: unknown,
  retryTargets?: ReadonlySet<DirectoryUser>,
) {
  if (!selected.length || selected.length > 100) return
  if (selected.length === 1 && !retryTargets?.has(selected[0])) return
  const listed = new Map(rows.map((row) => [row.accessKey, row]))
  const requests: BatchDeleteUsersRequest["requests"] = []
  for (const row of selected) {
    if (listed.get(row.accessKey) !== row || row.accessKey === currentUser || !userRevision(row.etag)) return
    listed.delete(row.accessKey)
    requests.push({ name: "users/" + row.accessKey, etag: row.etag })
  }
  return {
    requests,
    remaining: (failedIndices: number[]) => remainingUsers(rows, selected, failedIndices),
  }
}

export const userDirectory = {
  method: "ListUsers",
  path: "/list-users",
  page(value: ListUsersResponse): DirectoryPage<DirectoryUser> {
    if (!Array.isArray(value?.users)) throw new Error("Invalid user list")
    const keys = ids(
      value.users.map((row) => row?.name),
      "users/",
    )
    const rows = value.users.map(({ accessKey, status: state, etag }, index) => {
      if (accessKey !== keys[index]) throw new Error("Mismatched user identity")
      return { accessKey, status: status(state), ...(userRevision(etag) && { etag }) }
    })
    return { server: true, rows, nextPageToken: value.nextPageToken }
  },
  legacy(value: unknown): DirectoryUser[] {
    return entries<DirectoryUser>(value).map(([accessKey, info]) => ({ ...info, accessKey }))
  },
} as const

export const groupDirectory = {
  method: "ListGroups",
  path: "/groups",
  page(value: ListGroupsResponse): DirectoryPage<DirectoryGroup> {
    if (!Array.isArray(value?.groups)) throw new Error("Invalid group list")
    const names = ids(
      value.groups.map((row) => row?.name),
      "groups/",
    )
    const rows = value.groups.map((row, index) => ({
      name: names[index],
      status: status(row.status),
      ...(userRevision(row.bindingEtag) && { bindingEtag: row.bindingEtag }),
      ...(userRevision(row.etag) && { etag: row.etag }),
      ...(typeof row.memberCount === "string" &&
        /^(0|[1-9][0-9]{0,19})$/.test(row.memberCount) && { memberCount: row.memberCount }),
    }))
    return { server: true, rows, nextPageToken: value.nextPageToken }
  },
  legacy(value: unknown): DirectoryGroup[] {
    if (!Array.isArray(value) || value.some((name) => typeof name !== "string"))
      throw new Error("Invalid legacy group list")
    return value.map((name) => ({ name }))
  },
} as const

function policySummary(name: string, builtIn: boolean) {
  if (typeof builtIn !== "boolean") throw new Error("Invalid built-in policy marker")
  return { name, builtIn: builtIn || isBuiltInPolicy(name) }
}

export const policyDirectory = {
  method: "ListPolicies",
  path: "/list-canned-policies",
  page(value: ListPoliciesResponse): DirectoryPage<DirectoryPolicy> {
    if (!Array.isArray(value?.policies)) throw new Error("Invalid policy list")
    const names = ids(
      value.policies.map((row) => row?.name),
      "policies/",
    )
    const rows = value.policies.map((row, index) => {
      const policy = policySummary(names[index], row.builtIn)
      if (policy.builtIn || row.etag === undefined) return policy
      if (!userRevision(row.etag)) throw new Error("Invalid policy revision")
      return { ...policy, etag: row.etag }
    })
    return { server: true, rows, nextPageToken: value.nextPageToken }
  },
  legacy(value: unknown): DirectoryPolicy[] {
    return entries<string | object>(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, content]) => ({ name, builtIn: isBuiltInPolicy(name), content }))
  },
} as const

function userSection<T, Result>(
  section: GetUserResponse["mfaStatus"],
  value: T | undefined,
  project: (value: T) => Result,
) {
  if (section === undefined) throw new Error("Missing user section")
  const state = sectionState(section)
  if (state === "AVAILABLE") {
    if (value === undefined) throw new Error("Missing user section data")
    return { state, value: project(value) } as const
  }
  if (value !== undefined) throw new Error("Unexpected user section data")
  return { state } as const
}

function policyPreviewDocument(section: GetUserResponse["policyStatus"], preview: GetUserResponse["policyPreview"]) {
  const result = userSection(section, preview, (value) => {
    ids(value?.direct, "policies/")
    if (!Array.isArray(value.inherited)) throw new Error("Invalid inherited policies")
    ids(
      value.inherited.map((source) => source?.group),
      "groups/",
    )
    for (const source of value.inherited) {
      if (!ids(source?.policies, "policies/").length) throw new Error("Invalid inherited policies")
    }
    const document = value.document
    if (
      typeof value.revision !== "string" ||
      !/^[0-9a-f]{64}$/.test(value.revision) ||
      !document ||
      typeof document !== "object" ||
      Array.isArray(document) ||
      typeof document.Version !== "string" ||
      !Array.isArray(document.Statement) ||
      document.Statement.some((statement) => !statement || typeof statement !== "object" || Array.isArray(statement)) ||
      section?.stale
    )
      throw new Error("Invalid policy preview")
    return document
  })
  if (result.state !== "AVAILABLE") throw new Error("Parent policy preview unavailable")
  return result.value
}

export function userPolicyPreview(id: string, value: GetUserResponse) {
  if (resourceId(value?.name, "users/") !== id || value.accessKey !== id) throw new Error("Mismatched user identity")
  return policyPreviewDocument(value.policyStatus, value.policyPreview)
}

// A display-only projection. Keep unknown and denied sections separate from confirmed empty values.
export function userDetails(name: string, value: GetUserResponse) {
  if (resourceId(value?.name, "users/") !== name || value.accessKey !== name)
    throw new Error("Mismatched user identity")
  return {
    status: status(value.status),
    policies: userSection(value.policyStatus, value.policies, (names) => ids(names, "policies/")),
    groups: userSection(value.groupStatus, value.groupNames, (names) => ids(names, "groups/")),
    keyCount: userSection(value.keyStatus, value.serviceAccountCount, (count) => {
      if (typeof count !== "string" || !/^(0|[1-9][0-9]*)$/.test(count))
        throw new Error("Invalid service account count")
      return count
    }),
    mfa: userSection(value.mfaStatus, value.mfa, (mfa) => {
      if (
        mfa?.name !== value.name + "/mfa" ||
        typeof mfa.enabled !== "boolean" ||
        (!mfa.enabled && mfa.activatedAt !== undefined)
      )
        throw new Error("Invalid user MFA status")
      return { enabled: mfa.enabled, activatedAt: listingTimestamp(mfa.activatedAt) || undefined }
    }),
  }
}

export type UserDetailsSnapshot = ReturnType<typeof userDetails> & {
  resetMfa?: (reason: string) => Promise<void>
}

export function groupDetails(name: string, value: GetGroupResponse) {
  if (resourceId(value?.name, "groups/") !== name) throw new Error("Mismatched group identity")
  const members = ids(value.members, "users/")
  const policies = ids(value.policies, "policies/")
  if (value.memberCount !== String(members.length)) throw new Error("Incomplete group membership")
  return {
    name,
    status: status(value.status),
    members,
    policies,
    ...(userRevision(value.bindingEtag) && { bindingEtag: value.bindingEtag }),
  }
}

export function groupMemberOperation(name: string, value: GetOperationResponse) {
  const metadata = value?.metadata
  const failures = metadata?.failedRequests
  if (
    value?.name !== name ||
    typeof value.done !== "boolean" ||
    metadata?.target !== "groups" ||
    typeof metadata.resultsAvailable !== "boolean" ||
    typeof metadata.cancelable !== "boolean" ||
    metadata.totalCount !== 1 ||
    ![0, 1].includes(metadata.succeededCount ?? -1) ||
    (failures !== undefined &&
      (!failures ||
        typeof failures !== "object" ||
        Array.isArray(failures) ||
        Object.keys(failures).some((key) => key !== "0")))
  )
    throw new Error("Invalid group operation binding")
  if (!value.done) {
    if (!["PENDING", "RUNNING"].includes(metadata.state) || value.response !== undefined || value.error !== undefined)
      throw new Error("Invalid pending group operation")
    return { done: false as const }
  }
  const failure = failures?.["0"] ?? value.error
  if (failure && Number.isInteger(failure.code) && typeof failure.message === "string") {
    const error = new Error(failure.message)
    // Group deltas report revision conflicts and permission denials inside a successful HTTP response.
    if (failure.code === 10) Object.assign(error, { status: 409, reason: "ETAG_MISMATCH" })
    if (failure.code === 7) Object.assign(error, { status: 403 })
    return { done: true as const, error }
  }
  if (
    metadata.state !== "SUCCEEDED" ||
    metadata.succeededCount !== 1 ||
    value.error !== undefined ||
    (failures && Object.keys(failures).length) ||
    !value.response ||
    typeof value.response !== "object" ||
    Array.isArray(value.response) ||
    Object.keys(value.response).length
  )
    throw new Error("Invalid group operation result")
  return { done: true as const }
}

export function policyDetails(name: string, value: GetPolicyResponse) {
  if (resourceId(value?.name, "policies/") !== name) throw new Error("Mismatched policy identity")
  const document = value.document
  if (
    !document ||
    typeof document !== "object" ||
    Array.isArray(document) ||
    !Array.isArray(document.Statement) ||
    document.Statement.some((item) => !item || typeof item !== "object" || Array.isArray(item))
  )
    throw new Error("Invalid policy document")
  return { ...policySummary(name, value.builtIn), policy: document }
}

export interface DirectoryServiceAccount {
  accessKey: string
  parent?: string
  etag?: string
  expiration: string | null
  name: string
  description: string
  accountStatus: string
}

export function serviceAccountDeletionBatch(
  rows: DirectoryServiceAccount[],
  selected: DirectoryServiceAccount[],
  owner?: string,
): BatchDeleteServiceAccountsRequest["requests"] {
  const parent = "users/" + directoryId(owner ?? "")
  if (!selected.length || selected.length > 100) throw new Error("Invalid service account selection")
  const listed = new Map(rows.map((row) => [row.accessKey, row]))
  return selected.map((row) => {
    if (listed.get(row.accessKey) !== row || row.parent !== parent || !userRevision(row.etag))
      throw new Error("Invalid service account selection")
    listed.delete(row.accessKey)
    return { name: "serviceAccounts/" + directoryId(row.accessKey), etag: row.etag }
  })
}

function serviceAccountSummary(row: ListServiceAccountsResponse["serviceAccounts"][number]): DirectoryServiceAccount {
  const key = resourceId(row?.name, "serviceAccounts/")
  resourceId(row.parent, "users/")
  if (
    row.accessKey !== key ||
    typeof row.enabled !== "boolean" ||
    typeof row.impliedPolicy !== "boolean" ||
    (row.displayName !== undefined && typeof row.displayName !== "string") ||
    (row.description !== undefined && typeof row.description !== "string")
  )
    throw new Error("Invalid service account")
  return {
    accessKey: key,
    accountStatus: row.enabled ? "on" : "off",
    expiration: row.expireTime === undefined ? null : listingTimestamp(row.expireTime),
    name: row.displayName ?? "",
    description: row.description ?? "",
  }
}

export const serviceAccountDirectory = {
  method: "ListServiceAccounts",
  path: "/list-service-accounts",
  page(value: ListServiceAccountsResponse, parent?: string): DirectoryPage<DirectoryServiceAccount> {
    if (!Array.isArray(value?.serviceAccounts)) throw new Error("Invalid service account list")
    const rows = value.serviceAccounts.map((row) => {
      const summary = serviceAccountSummary(row)
      if (parent !== undefined && row.parent !== `users/${parent}`) throw new Error("Mismatched service account parent")
      return userRevision(row.etag) ? { ...summary, parent: row.parent, etag: row.etag } : summary
    })
    if (new Set(rows.map((row) => row.accessKey)).size !== rows.length) throw new Error("Repeated service account")
    return { server: true, rows, nextPageToken: value.nextPageToken }
  },
  legacy(value: unknown): DirectoryServiceAccount[] {
    const accounts = (value as { accounts?: DirectoryServiceAccount[] } | null)?.accounts
    return Array.isArray(accounts) ? accounts : []
  },
} as const

export function serviceAccountDetails(id: string, value: GetServiceAccountResponse) {
  const row = serviceAccountSummary(value)
  if (
    row.accessKey !== id ||
    !validEtag(value.etag) ||
    (value.impliedPolicy
      ? value.policy !== undefined
      : !value.policy || typeof value.policy !== "object" || Array.isArray(value.policy))
  )
    throw new Error("Invalid service account detail")
  return { ...row, impliedPolicy: value.impliedPolicy, policy: value.policy }
}

export function managedServiceAccount(id: string, user: string, value: GetServiceAccountResponse) {
  const account = serviceAccountDetails(id, value)
  if (value.parent !== `users/${user}`) throw new Error("Mismatched service account parent")
  return { account, parentPolicy: policyPreviewDocument(value.parentPolicyStatus, value.parentPolicy) }
}
