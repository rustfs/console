import type { GetIdentityProviderResponse, ListIdentityProvidersResponse } from "./admin-v5-contract"
import { directoryId } from "./admin-directory"
import { pageQuery, checkPage, type PageRequest } from "./admin-listings"

type ProviderType = GetIdentityProviderResponse["providerType"]

export interface ProviderQuery extends Pick<PageRequest, "pageSize" | "pageToken"> {
  providerType?: ProviderType
}

export function providerQuery(query: ProviderQuery) {
  const params = pageQuery(query)
  if (query.providerType !== undefined) {
    if (query.providerType !== "OIDC" && query.providerType !== "LDAP") throw new Error("Invalid provider type")
    params.set("providerType", query.providerType)
  }
  return params
}

export function providerId(id: string) {
  if (typeof id !== "string" || !/^(?:oidc|ldap):/.test(id)) throw new Error("Invalid provider ID")
  directoryId(id.slice(5))
  return id
}

// A credential flag indicates a configured secret, never a successful sign-in or a writable form.
export function identityProvider(value: GetIdentityProviderResponse, expectedId?: string) {
  const { name, providerType, enabled, credentialsConfigured, settings, etag } = value
  if (
    (etag !== undefined && (typeof etag !== "string" || !/^"[a-f0-9]{64}"$/.test(etag))) ||
    typeof name !== "string" ||
    !name.startsWith("identityProviders/") ||
    (providerType !== "OIDC" && providerType !== "LDAP") ||
    typeof enabled !== "boolean" ||
    typeof credentialsConfigured !== "boolean" ||
    !settings ||
    typeof settings !== "object" ||
    Array.isArray(settings)
  )
    throw new Error("Invalid identity provider")
  const id = providerId(name.slice("identityProviders/".length))
  if (!id.startsWith(providerType.toLowerCase() + ":") || (expectedId !== undefined && id !== expectedId))
    throw new Error("Mismatched provider identity")
  if (providerType === "LDAP") {
    if (Object.keys(settings).length) throw new Error("Unexpected LDAP settings")
    return { name, providerType, enabled, credentialsConfigured, settings: {}, ...(etag && { etag }) } as const
  }
  const { source, displayName, hideFromUi, redirectUriDynamic } = settings
  if (
    Object.keys(settings).length !== 4 ||
    (source !== "ENV" && source !== "PERSISTED") ||
    typeof displayName !== "string" ||
    typeof hideFromUi !== "boolean" ||
    typeof redirectUriDynamic !== "boolean"
  )
    throw new Error("Invalid OIDC settings")
  return {
    name,
    providerType,
    enabled,
    credentialsConfigured,
    ...(etag && { etag }),
    settings: { source, displayName, hideFromUi, redirectUriDynamic },
  } as const
}

export function providerPage(query: ProviderQuery, value: ListIdentityProvidersResponse) {
  if (!Array.isArray(value?.identityProviders)) throw new Error("Invalid provider page")
  checkPage(query, value.identityProviders.length, value.nextPageToken)
  const seen = new Set<string>()
  const identityProviders = value.identityProviders.map((item) => {
    const row = identityProvider(item)
    if (seen.has(row.name) || (query.providerType && row.providerType !== query.providerType))
      throw new Error("Unexpected provider entry")
    seen.add(row.name)
    return row
  })
  return { identityProviders, nextPageToken: value.nextPageToken }
}
