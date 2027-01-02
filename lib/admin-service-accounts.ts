import {
  adminV5,
  type CreateServiceAccountRequest,
  type GetServiceAccountResponse,
  type IssueServiceAccountRequest,
  type IssueServiceAccountResponse,
  type RotateServiceAccountSecretRequest,
  type UpdateServiceAccountRequest,
} from "./admin-v5-contract"
import { directoryId, managedServiceAccount, serviceAccountDetails } from "./admin-directory"
import { randomUUID } from "./functions"
import { isSecretKeyValid } from "./secret-key"
import { removeServiceAccounts } from "./user-service-account-api"

export const serviceAccountWrites = [
  "CreateServiceAccount",
  "IssueServiceAccount",
  "UpdateServiceAccount",
  "RotateServiceAccountSecret",
  "DeleteServiceAccount",
] as const satisfies readonly (keyof typeof adminV5)[]

type Method = (typeof serviceAccountWrites)[number] | "GetServiceAccount"
type Send = (
  route: (typeof adminV5)[Method],
  options: { id?: string; body?: string; query?: URLSearchParams; scope?: AbortSignal },
) => Promise<unknown>
export type AccountFields = Omit<IssueServiceAccountRequest, "parent">
export type AccountPatch = Omit<UpdateServiceAccountRequest, "name" | "etag">
export type AccountChanges = {
  update?: (patch: AccountPatch) => Promise<void>
  rotate?: (newSecretKey: string) => Promise<void>
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid service account change")
}

function revision(value: unknown) {
  return typeof value === "string" && /^"[a-f0-9]{64}"$/.test(value)
}

function receipt(value: GetServiceAccountResponse, parent: string, id?: string) {
  check(
    value?.parent === parent &&
      value.name === "serviceAccounts/" + directoryId(value.accessKey) &&
      (!id || value.accessKey === id) &&
      typeof value.enabled === "boolean" &&
      typeof value.impliedPolicy === "boolean" &&
      revision(value.etag),
  )
  return value.accessKey
}

function secret(value: string) {
  check(typeof value === "string" && !/\p{Cs}/u.test(value) && isSecretKeyValid(value))
  return value
}

function encode(value: object, limit = 64 * 1024) {
  const json = JSON.stringify(value)
  check(new TextEncoder().encode(json).length <= limit)
  return json
}

function fields({ policy, expireTime, displayName, description }: AccountFields): AccountFields {
  return {
    ...(policy !== undefined && { policy }),
    ...(expireTime !== undefined && { expireTime }),
    ...(displayName !== undefined && { displayName }),
    ...(description !== undefined && { description }),
  }
}

// A dialog owns exactly one submission. No shared promises, cached credentials or retries after an ambiguous response.
function submission(supports: (method: Method) => Promise<boolean>) {
  let used = false
  return async <T>(method: Method, submit: () => Promise<T>): Promise<T> => {
    if (!(await supports(method)) || used) throw new Error("Service account action is unavailable")
    used = true
    try {
      return await submit()
    } catch (error) {
      const status = (error as { status?: unknown })?.status
      // A transport or JSON parse error can contain credential material.
      throw Object.assign(new Error(status === 403 ? "Access Denied" : "Service account change failed"), {
        status: typeof status === "number" ? status : undefined,
      })
    }
  }
}

export function serviceAccountClient(
  supports: (method: Method, view?: string) => Promise<boolean>,
  send: Send,
  signal: AbortSignal,
  accessKeyId?: string,
) {
  async function getServiceAccountCreator(user = accessKeyId) {
    const [canCreate, canIssue] = await Promise.all([supports("CreateServiceAccount"), supports("IssueServiceAccount")])
    if (!canCreate && !canIssue) return undefined
    const parent = "users/" + directoryId(user ?? "")
    const submit = submission(supports)
    return {
      create: canCreate
        ? async (input: Omit<CreateServiceAccountRequest, "parent">) => {
            const { accessKey, secretKey } = input
            if (accessKey !== undefined) directoryId(accessKey)
            const body = encode({
              parent,
              ...fields(input),
              accessKey,
              secretKey: secret(secretKey),
            } satisfies CreateServiceAccountRequest)
            const query = new URLSearchParams({ requestId: randomUUID() })
            return submit("CreateServiceAccount", async () => {
              const result = (await send(adminV5.CreateServiceAccount, { query, body })) as GetServiceAccountResponse
              return { credentials: { accessKey: receipt(result, parent, accessKey), secretKey } }
            })
          }
        : undefined,
      issue: canIssue
        ? async (input: AccountFields) => {
            const body = encode({ parent, ...fields(input) } satisfies IssueServiceAccountRequest)
            return submit("IssueServiceAccount", async () => {
              const result = (await send(adminV5.IssueServiceAccount, { body })) as IssueServiceAccountResponse
              return {
                credentials: { accessKey: receipt(result.serviceAccount, parent), secretKey: secret(result.secretKey) },
              }
            })
          }
        : undefined,
    }
  }

  async function load(id: string, view: string, scope: AbortSignal) {
    const query = new URLSearchParams({ view })
    return (await send(adminV5.GetServiceAccount, { id, query, scope })) as GetServiceAccountResponse
  }

  async function editor(id: string, view: string, scope: AbortSignal) {
    scope.throwIfAborted()
    const [canRead, canUpdate, canRotate] = await Promise.all([
      supports("GetServiceAccount", view),
      supports("UpdateServiceAccount"),
      supports("RotateServiceAccountSecret"),
    ])
    scope.throwIfAborted()
    if (!canRead) {
      if (canUpdate || canRotate) throw new Error("Service account revision is unavailable")
      return undefined
    }
    const value = await load(id, view, scope)
    if (!canUpdate && !canRotate) return { value }
    const { name, parent, etag } = value
    check(revision(etag))
    const submit = submission(supports)
    const changes: AccountChanges = {}
    if (canUpdate)
      changes.update = async (patch) => {
        const changes = { ...fields(patch), ...(patch.enabled !== undefined && { enabled: patch.enabled }) }
        const updateMask = Object.keys(changes).join(",")
        check(updateMask)
        const body = encode({ name, etag, ...changes } satisfies UpdateServiceAccountRequest)
        const query = new URLSearchParams({ updateMask, requestId: randomUUID() })
        await submit("UpdateServiceAccount", async () => {
          receipt(
            (await send(adminV5.UpdateServiceAccount, { id, query, body, scope })) as GetServiceAccountResponse,
            parent,
            id,
          )
        })
      }
    if (canRotate)
      changes.rotate = async (newSecretKey) => {
        const body = encode(
          { etag, newSecretKey: secret(newSecretKey) } satisfies RotateServiceAccountSecretRequest,
          16 * 1024,
        )
        await submit("RotateServiceAccountSecret", async () => {
          receipt(
            (await send(adminV5.RotateServiceAccountSecret, { id, body, scope })) as GetServiceAccountResponse,
            parent,
            id,
          )
        })
      }
    return { value, changes }
  }

  async function getServiceAccountForEdit(id: string, user?: string) {
    const row = await editor(id, "BASIC", signal)
    if (!row) return undefined
    if (user !== undefined) check(row.value.parent === "users/" + user)
    return { ...serviceAccountDetails(id, row.value), ...(row.changes && { changes: row.changes }) }
  }

  async function getManagedServiceAccount(id: string, user: string, request: AbortSignal) {
    const row = await editor(id, "WITH_PARENT_POLICY", AbortSignal.any([signal, request]))
    if (!row) return undefined
    const { account, parentPolicy } = managedServiceAccount(id, user, row.value)
    return { account: { ...account, ...(row.changes && { changes: row.changes }) }, parentPolicy }
  }

  // ListServiceAccounts has no revision. Resolve the entire selection before opening confirmation.
  async function prepareServiceAccountDeletion(keys: string[], user?: string, request?: AbortSignal) {
    if (!(await supports("DeleteServiceAccount"))) return undefined
    check(keys.length && new Set(keys).size === keys.length && (await supports("GetServiceAccount", "BASIC")))
    const scope = request ? AbortSignal.any([signal, request]) : signal
    const targets: Array<{ id: string; etag: string }> = []
    for (let i = 0; i < keys.length; i += 4) {
      targets.push(
        ...(await Promise.all(
          keys.slice(i, i + 4).map(async (id) => {
            const value = await load(id, "BASIC", scope)
            serviceAccountDetails(id, value)
            check(revision(value.etag) && (user === undefined || value.parent === "users/" + user))
            return { id, etag: value.etag }
          }),
        )),
      )
    }
    const submit = submission(supports)
    return () =>
      submit("DeleteServiceAccount", async () => {
        await removeServiceAccounts(
          targets,
          async ({ id, etag }) => {
            const query = new URLSearchParams({ etag, requestId: randomUUID() })
            const result = await send(adminV5.DeleteServiceAccount, { id, query, scope })
            check(result && typeof result === "object" && !Array.isArray(result) && !Object.keys(result).length)
          },
          scope,
        )
      })
  }

  return { getServiceAccountCreator, getServiceAccountForEdit, getManagedServiceAccount, prepareServiceAccountDeletion }
}

export type ServiceAccountCreator = NonNullable<
  Awaited<ReturnType<ReturnType<typeof serviceAccountClient>["getServiceAccountCreator"]>>
>
