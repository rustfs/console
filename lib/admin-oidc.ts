import type { OidcConfigProvider, SaveOidcConfigPayload, ValidateOidcConfigPayload } from "@/types/oidc"
import {
  adminV5,
  type CreateIdentityProviderRequest,
  type GetConfigSectionResponse,
  type GetIdentityProviderResponse,
  type RevokeIdentityProviderTokensRequest,
  type UpdateIdentityProviderRequest,
  type ValidateIdentityProviderResponse,
} from "./admin-v5-contract"
import { directoryId } from "./admin-directory"
import { identityProvider } from "./admin-identity-providers"
import { randomUUID } from "./functions"
import { buildOidcSavePayload, parseOidcList, providerToOidcFormValues } from "./oidc-wire"

export const oidcMethods = [
  "GetConfigSection",
  "CreateIdentityProvider",
  "UpdateIdentityProvider",
  "DeleteIdentityProvider",
  "ValidateIdentityProvider",
  "RevokeIdentityProviderTokens",
] as const satisfies readonly (keyof typeof adminV5)[]

type Method = (typeof oidcMethods)[number]
type Send = (
  route: (typeof adminV5)[Method],
  options: { id?: string; body?: string; query?: URLSearchParams },
) => Promise<unknown>

function check(value: unknown): asserts value {
  if (!value) throw new Error("Invalid OIDC provider configuration")
}

function revision(etag?: string) {
  check(typeof etag === "string" && /^"[a-f0-9]{64}"$/.test(etag))
  return etag
}

function oidcId(id: string) {
  check(typeof id === "string" && /^[a-zA-Z0-9_-]+$/.test(id))
  return "oidc:" + id
}

function settings(input: SaveOidcConfigPayload | ValidateOidcConfigPayload): CreateIdentityProviderRequest["settings"] {
  return {
    configUrl: input.config_url,
    clientId: input.client_id,
    issuer: input.issuer ?? "",
    scopes: input.scopes,
    otherAudiences: input.other_audiences,
    redirectUri: input.redirect_uri,
    redirectUriDynamic: input.redirect_uri_dynamic,
    allowedGroups: input.allowed_groups,
    allowedGroupsClaim: input.allowed_groups_claim ?? "",
    hideFromUi: input.hide_from_ui,
    ...("display_name" in input && {
      displayName: input.display_name,
      claimName: input.claim_name,
      claimPrefix: input.claim_prefix,
      rolePolicy: input.role_policy,
      groupsClaim: input.groups_claim,
      rolesClaim: input.roles_claim,
      emailClaim: input.email_claim,
      usernameClaim: input.username_claim,
    }),
  }
}

function patch(current: OidcConfigProvider, input: SaveOidcConfigPayload): UpdateIdentityProviderRequest {
  const before = settings(buildOidcSavePayload(providerToOidcFormValues(current)))
  const changed = Object.entries(settings(input)).filter(
    ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key as keyof typeof before]),
  )
  const update = Object.fromEntries(changed)
  if (current.client_secret_configured && ("configUrl" in update || "clientId" in update || "issuer" in update)) {
    check(input.client_secret?.trim())
  }
  return {
    name: "identityProviders/" + oidcId(current.provider_id),
    etag: revision(current.etag),
    ...(changed.length && { settings: update }),
    ...(current.enabled !== input.enabled && { enabled: input.enabled }),
    ...(input.client_secret && { credentials: input.client_secret }),
  }
}

// Only the selected persisted provider needs its full configuration. Never fill a
// redacted field with a stale value from the runtime summary.
function editor(
  provider: ReturnType<typeof identityProvider>,
  providerId: string,
  sectionId: string,
  section: GetConfigSectionResponse,
): OidcConfigProvider {
  check(provider.providerType === "OIDC" && provider.settings.source === "PERSISTED")
  const fields = section?.values
  check(
    section?.name === "configSections/" + sectionId &&
      fields &&
      typeof fields === "object" &&
      !Array.isArray(fields) &&
      Object.values(fields).every((value) => typeof value === "string") &&
      fields.config_url &&
      fields.client_id &&
      !("client_secret" in fields) &&
      Array.isArray(section.secretKeys) &&
      section.secretKeys.every((name) => name === "client_secret"),
  )
  return {
    provider_id: providerId,
    etag: revision(provider.etag),
    source: "persisted",
    editable: true,
    enabled: provider.enabled,
    display_name: provider.settings.displayName,
    hide_from_ui: provider.settings.hideFromUi,
    redirect_uri_dynamic: provider.settings.redirectUriDynamic,
    client_secret_configured: provider.credentialsConfigured,
    config_url: fields.config_url,
    issuer: fields.issuer,
    client_id: fields.client_id,
    scopes: parseOidcList(fields.scopes ?? ""),
    other_audiences: parseOidcList(fields.other_audiences ?? ""),
    redirect_uri: fields.redirect_uri ?? null,
    claim_name: fields.claim_name ?? "",
    claim_prefix: fields.claim_prefix ?? "",
    role_policy: fields.role_policy ?? "",
    groups_claim: fields.groups_claim ?? "",
    roles_claim: fields.roles_claim,
    allowed_groups: parseOidcList(fields.allowed_groups ?? ""),
    allowed_groups_claim: fields.allowed_groups_claim,
    email_claim: fields.email_claim ?? "",
    username_claim: fields.username_claim ?? "",
  }
}

export function oidcClient(
  supports: (method: Method | "GetIdentityProvider") => Promise<boolean>,
  send: Send,
  read: (id: string) => Promise<ReturnType<typeof identityProvider> | undefined>,
) {
  async function getOidcProviderForEdit(current: OidcConfigProvider) {
    if (!current.editable || current.source !== "persisted") return current
    const [update, remove] = await Promise.all([supports("UpdateIdentityProvider"), supports("DeleteIdentityProvider")])
    if (!update && !remove) return current
    check(await supports("GetConfigSection"))
    const id = oidcId(current.provider_id)
    const before = await read(id)
    check(before?.providerType === "OIDC" && before.settings.source === "PERSISTED")
    const etag = revision(before.etag)
    const section = current.provider_id === "default" ? "identity_openid" : "identity_openid:" + current.provider_id
    const value = await send(adminV5.GetConfigSection, { id: section })
    const after = await read(id)
    check(after && after.etag === etag)
    return {
      ...editor(after, current.provider_id, section, value as GetConfigSectionResponse),
      conditionalActions: { update, remove },
    }
  }

  // Once selected, every write is sent exactly once. Neither the transport error
  // nor an unexpected response body is safe to display alongside a client secret.
  async function submit(method: Method, input: { id?: string; query?: URLSearchParams; body?: object }) {
    const body = input.body && JSON.stringify(input.body)
    if (body) check(new TextEncoder().encode(body).length <= (method === "RevokeIdentityProviderTokens" ? 1024 : 65536))
    try {
      return await send(adminV5[method], { ...input, body })
    } catch (error) {
      const status = (error as { status?: unknown })?.status
      throw Object.assign(new Error("OIDC provider request failed"), {
        status: typeof status === "number" ? status : undefined,
      })
    }
  }

  function saved(value: unknown, id: string) {
    const row = identityProvider(value as GetIdentityProviderResponse, id)
    check(row.providerType === "OIDC" && row.settings.source === "PERSISTED")
    revision(row.etag)
    return true
  }

  async function createOidcProvider(providerId: string, input: SaveOidcConfigPayload) {
    if (!(await supports("CreateIdentityProvider"))) return false
    const id = oidcId(providerId)
    const query = new URLSearchParams({ providerId, requestId: randomUUID() })
    const body: CreateIdentityProviderRequest = {
      providerType: "OIDC",
      settings: { ...settings(input), enabled: input.enabled },
      credentials: input.client_secret,
    }
    return saved(await submit("CreateIdentityProvider", { query, body }), id)
  }

  async function updateOidcProvider(current: OidcConfigProvider, input: SaveOidcConfigPayload) {
    if (!(await supports("UpdateIdentityProvider"))) {
      check(!current.conditionalActions?.update)
      return false
    }
    check(current.source === "persisted" && current.editable)
    const id = oidcId(current.provider_id)
    const body = patch(current, input)
    const updateMask = ["settings", "enabled", "credentials"].filter((field) => field in body).join(",")
    check(updateMask)
    const query = new URLSearchParams({ updateMask, requestId: randomUUID() })
    return saved(await submit("UpdateIdentityProvider", { id, query, body }), id)
  }

  async function deleteOidcProvider(current: OidcConfigProvider) {
    if (!(await supports("DeleteIdentityProvider"))) {
      check(!current.conditionalActions?.remove)
      return false
    }
    check(current.source === "persisted" && current.editable && !current.enabled)
    const query = new URLSearchParams({ etag: revision(current.etag), requestId: randomUUID() })
    const reply = await submit("DeleteIdentityProvider", { id: oidcId(current.provider_id), query })
    check(reply && typeof reply === "object" && !Array.isArray(reply) && !Object.keys(reply).length)
    return true
  }

  async function validateOidcProvider(input: ValidateOidcConfigPayload) {
    if (!(await supports("ValidateIdentityProvider"))) return undefined
    const body: CreateIdentityProviderRequest = {
      providerType: "OIDC",
      settings: settings(input),
      credentials: input.client_secret,
    }
    const result = (await submit("ValidateIdentityProvider", { body })) as ValidateIdentityProviderResponse
    check(
      typeof result?.valid === "boolean" &&
        Array.isArray(result.issues) &&
        result.valid === (result.issues.length === 0),
    )
    return { valid: result.valid }
  }

  async function revokeIdentityProviderTokens(id: string, etag: string, reason: string, user?: string) {
    if (!(await supports("RevokeIdentityProviderTokens"))) return false
    check(id.startsWith("oidc:") && oidcId(id.slice(5)) === id)
    check(reason.trim() && !/[\p{Cc}\p{Cs}]/u.test(reason) && new TextEncoder().encode(reason).length <= 512)
    const body: RevokeIdentityProviderTokensRequest = {
      etag: revision(etag),
      reason,
      requestId: randomUUID(),
      ...(user !== undefined && { principal: "users/" + directoryId(user) }),
    }
    const receipt = await submit("RevokeIdentityProviderTokens", { id, body })
    check(receipt && typeof receipt === "object" && "accepted" in receipt && receipt.accepted === true)
    return true
  }

  return {
    getOidcProviderForEdit,
    createOidcProvider,
    updateOidcProvider,
    deleteOidcProvider,
    validateOidcProvider,
    revokeIdentityProviderTokens,
  }
}
