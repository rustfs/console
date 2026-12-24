import type { GetAccessKeyResponse, GetTemporaryAccountResponse, ListAccessKeysResponse } from "./admin-v5-contract"
import { checkPage } from "./admin-listings"
import { listingTimestamp } from "./admin-values"

type Provider = GetAccessKeyResponse["provider"]
type DerivedKind = Exclude<GetAccessKeyResponse["kind"], "USER">

export interface AccessKeyListQuery {
  provider?: Provider
  parent?: string
  pageSize?: number
  pageToken?: string
}

export function accessKeyProvider(provider: Provider) {
  if (provider !== "builtin" && provider !== "ldap" && provider !== "openid")
    throw new Error("Invalid access key provider")
  return provider
}

export function accessKeyPrincipal(parent: string) {
  if (typeof parent !== "string" || !parent || /\p{Cc}/u.test(parent)) throw new Error("Invalid access key principal")
  return parent
}

export function accessKeyPageRequest({ pageSize = 50, pageToken }: AccessKeyListQuery) {
  if (!Number.isInteger(pageSize) || pageSize < 0 || pageSize > 0xffff_ffff)
    throw new Error("Invalid access key page size")
  if (pageToken !== undefined && (typeof pageToken !== "string" || !pageToken))
    throw new Error("Invalid access key page token")
  return { pageSize: Math.min(pageSize || 50, 500), pageToken }
}

export function accessKey(row: GetAccessKeyResponse, id?: string): GetAccessKeyResponse {
  if (
    typeof row?.name !== "string" ||
    !row.name.startsWith("accessKeys/") ||
    row.name.length <= "accessKeys/".length ||
    (id !== undefined && row.name !== `accessKeys/${id}`)
  )
    throw new Error("Unexpected access key name")
  const { name, parent, provider, kind, expireTime } = row
  accessKeyPrincipal(parent)
  accessKeyProvider(provider)
  if (kind !== "USER" && kind !== "SERVICE_ACCOUNT" && kind !== "STS") throw new Error("Unexpected access key kind")
  listingTimestamp(expireTime)
  return { name, parent, provider, kind, ...(expireTime === undefined ? {} : { expireTime }) }
}

export function accessKeyPage(
  value: ListAccessKeysResponse,
  page: ReturnType<typeof accessKeyPageRequest>,
  { provider, principals, kind }: { provider?: Provider; principals: string[]; kind?: DerivedKind },
): ListAccessKeysResponse {
  if (!Array.isArray(value?.accessKeys)) throw new Error("Invalid access key page")
  const { nextPageToken } = value
  checkPage(page, value.accessKeys.length, nextPageToken)
  const parents = new Set(principals)
  const names = new Set<string>()
  const accessKeys = value.accessKeys.map((row) => {
    const key = accessKey(row)
    if (
      names.has(key.name) ||
      key.kind === "USER" ||
      (kind !== undefined && key.kind !== kind) ||
      (provider !== undefined && key.provider !== provider) ||
      (parents.size > 0 && !parents.has(key.parent))
    )
      throw new Error("Unexpected access key page entry")
    names.add(key.name)
    return key
  })
  return { accessKeys, ...(nextPageToken === undefined ? {} : { nextPageToken }) }
}

export function temporaryAccount(row: GetTemporaryAccountResponse, id: string): GetTemporaryAccountResponse {
  if (row?.name !== `temporaryAccounts/${id}`) throw new Error("Unexpected temporary account name")
  const { name, parent, expireTime } = row
  accessKeyPrincipal(parent)
  if (!listingTimestamp(expireTime)) throw new Error("Missing temporary account expiry")
  return { name, parent, expireTime }
}
