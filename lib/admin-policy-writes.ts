import { directoryId, policyDetails, userRevision } from "./admin-directory"
import { adminV5, type GetPolicyResponse, type UpdatePolicyResponse } from "./admin-v5-contract"
import { randomUUID } from "./functions"
import { isBuiltInPolicy } from "./user-policy"

export const policyWriteMethods = [
  "CreatePolicy",
  "UpdatePolicy",
  "DeletePolicy",
] as const satisfies readonly (keyof typeof adminV5)[]
type PolicyBinding = { id: string; etag: string }
type Write = (typeof policyWriteMethods)[number]
type Method = Write | "GetPolicy"
type Options = { id?: string; body?: string; query?: URLSearchParams; scope: AbortSignal }
export type PolicyWriter = (name: string, text: string) => Promise<void>

function writable(name: string) {
  if (
    isBuiltInPolicy(directoryId(name)) ||
    name.includes(",") ||
    name.endsWith("__XLDIR__") ||
    /\p{Cs}/u.test(name) ||
    new TextEncoder().encode(name).length > 255
  )
    throw new Error("Invalid policy name")
}

function documentBody(text: string, binding?: PolicyBinding) {
  // Send the original JSON so the server can reject repeated members, even inside Condition.
  if (typeof text !== "string") throw new Error("Invalid policy document")
  const value: unknown = JSON.parse(text)
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid policy document")
  const prefix = binding
    ? `"name":${JSON.stringify("policies/" + binding.id)},"etag":${JSON.stringify(binding.etag)},`
    : ""
  const body = `{${prefix}"document":${text}}`
  if (new TextEncoder().encode(body).length > 1024 * 1024) throw new Error("Policy request is too large")
  return body
}

export function policyRevisionChanged(error: unknown) {
  const { status, reason } = (error ?? {}) as { status?: number; reason?: string }
  return status === 409 && reason === "ETAG_MISMATCH"
}

export function policyWriteError(error: unknown, fallback: "Save Failed" | "Delete Failed" | "Failed to get data") {
  const { status, reason } = (error ?? {}) as { status?: number; reason?: string }
  if (status === 403) return "Access Denied"
  if (policyRevisionChanged(error)) return "Configuration changed. Refresh and try again."
  if (fallback === "Delete Failed" && status === 412 && reason === "POLICY_IN_USE")
    return "Remove the policy assignments first."
  return fallback
}

export function policyWrites(
  supports: (method: Method) => Promise<boolean>,
  send: (route: (typeof adminV5)[Method], options: Options) => Promise<unknown>,
  signal: AbortSignal,
) {
  function submission(method: Write) {
    let sent = false
    let invalid: { id: string; body: string } | undefined
    return async (options: Omit<Options, "scope">) => {
      signal.throwIfAborted()
      const id = options.id ?? options.query?.get("policyId")
      if (!(await supports(method)) || sent || (invalid && invalid.id === id && invalid.body === options.body))
        throw new Error("Policy change is unavailable")
      signal.throwIfAborted()
      sent = true
      try {
        return await send(adminV5[method], { ...options, scope: signal })
      } catch (error) {
        // Only a definite validation error can be corrected in the same editor.
        if ((error as { status?: number })?.status === 400 && id && options.body !== undefined) {
          invalid = { id, body: options.body }
          sent = false
        }
        throw error
      }
    }
  }

  function writer(binding?: PolicyBinding): PolicyWriter {
    const submit = submission(binding ? "UpdatePolicy" : "CreatePolicy")
    return async (name, text) => {
      writable(name)
      if (binding && binding.id !== name) throw new Error("Mismatched policy identity")
      const query = new URLSearchParams(binding ? { updateMask: "document" } : { policyId: name })
      query.set("requestId", randomUUID())
      const body = documentBody(text, binding)
      const result = (await submit({ id: binding?.id, query, body })) as UpdatePolicyResponse
      if (result?.name !== "policies/" + name || result.builtIn !== false || !userRevision(result.etag))
        throw new Error("Invalid policy receipt")
    }
  }

  async function read(id: string, canRead: boolean) {
    if (!canRead) throw Object.assign(new Error("Policy revision is unavailable"), { status: 403 })
    writable(id)
    if (!(await supports("GetPolicy"))) throw new Error("Policy revision is unavailable")
    signal.throwIfAborted()
    const value = (await send(adminV5.GetPolicy, { id, scope: signal })) as GetPolicyResponse
    const { builtIn, policy } = policyDetails(id, value)
    if (builtIn || !userRevision(value.etag)) throw new Error("Policy revision is unavailable")
    return { policy, etag: value.etag }
  }

  async function getPolicyCreator() {
    if (await supports("CreatePolicy")) return writer()
  }

  async function getPolicyForEdit(id: string, canRead: boolean) {
    if (!(await supports("UpdatePolicy"))) return undefined
    const { policy, etag } = await read(id, canRead)
    return { policy, save: writer({ id, etag }) }
  }

  async function preparePolicyDeletion(id: string, canRead: boolean, listedEtag?: string) {
    if (!(await supports("DeletePolicy"))) return undefined
    writable(id)
    // Older listings omit revisions. Never substitute a newer generation for a listed one.
    const etag = listedEtag === undefined ? (await read(id, canRead)).etag : listedEtag
    if (!userRevision(etag)) throw new Error("Policy revision is unavailable")
    const remove = submission("DeletePolicy")
    return async () => {
      const result = await remove({ id, query: new URLSearchParams({ etag, requestId: randomUUID() }) })
      if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length)
        throw new Error("Invalid policy deletion receipt")
    }
  }

  return { getPolicyCreator, getPolicyForEdit, preparePolicyDeletion }
}
