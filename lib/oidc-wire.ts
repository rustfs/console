import {
  DEFAULT_OIDC_FORM_VALUES,
  type OidcConfigProvider,
  type OidcProviderFormValues,
  type SaveOidcConfigPayload,
  type ValidateOidcConfigPayload,
} from "@/types/oidc"

export function trimOrEmpty(value: string) {
  return value.trim()
}

export function parseOidcList(values: string) {
  return values
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
}

function normalizeStringArray(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((item) => item.trim()).filter(Boolean)
}

export function cloneDefaultOidcFormValues(): OidcProviderFormValues {
  return {
    ...DEFAULT_OIDC_FORM_VALUES,
    allowed_groups: [...DEFAULT_OIDC_FORM_VALUES.allowed_groups],
  }
}

export function providerToOidcFormValues(provider: OidcConfigProvider): OidcProviderFormValues {
  return {
    provider_id: provider.provider_id,
    enabled: provider.enabled,
    display_name: provider.display_name,
    config_url: provider.config_url,
    issuer: provider.issuer ?? "",
    client_id: provider.client_id,
    client_secret: "",
    scopes: provider.scopes.join(","),
    other_audiences: provider.other_audiences.join(","),
    redirect_uri: provider.redirect_uri ?? "",
    redirect_uri_dynamic: provider.redirect_uri_dynamic,
    claim_name: provider.claim_name,
    claim_prefix: provider.claim_prefix,
    role_policy: provider.role_policy,
    groups_claim: provider.groups_claim,
    roles_claim: provider.roles_claim ?? "",
    allowed_groups: [...(provider.allowed_groups ?? [])],
    allowed_groups_claim: provider.allowed_groups_claim ?? "",
    email_claim: provider.email_claim,
    username_claim: provider.username_claim,
    hide_from_ui: provider.hide_from_ui ?? false,
  }
}

export function buildOidcSavePayload(values: OidcProviderFormValues): SaveOidcConfigPayload {
  const payload: SaveOidcConfigPayload = {
    enabled: values.enabled,
    display_name: trimOrEmpty(values.display_name),
    config_url: trimOrEmpty(values.config_url),
    client_id: trimOrEmpty(values.client_id),
    scopes: parseOidcList(values.scopes),
    other_audiences: parseOidcList(values.other_audiences),
    redirect_uri: trimOrEmpty(values.redirect_uri),
    redirect_uri_dynamic: values.redirect_uri_dynamic,
    claim_name: trimOrEmpty(values.claim_name),
    claim_prefix: trimOrEmpty(values.claim_prefix),
    role_policy: trimOrEmpty(values.role_policy),
    groups_claim: trimOrEmpty(values.groups_claim),
    roles_claim: trimOrEmpty(values.roles_claim),
    allowed_groups: normalizeStringArray(values.allowed_groups),
    email_claim: trimOrEmpty(values.email_claim),
    username_claim: trimOrEmpty(values.username_claim),
    hide_from_ui: Boolean(values.hide_from_ui),
  }

  const issuer = trimOrEmpty(values.issuer)
  if (issuer) {
    payload.issuer = issuer
  }

  const allowedGroupsClaim = trimOrEmpty(values.allowed_groups_claim)
  if (allowedGroupsClaim) {
    payload.allowed_groups_claim = allowedGroupsClaim
  }

  const clientSecret = trimOrEmpty(values.client_secret)
  if (clientSecret) {
    payload.client_secret = clientSecret
  }

  return payload
}

export function buildOidcValidatePayload(values: OidcProviderFormValues): ValidateOidcConfigPayload {
  const payload: ValidateOidcConfigPayload = {
    provider_id: trimOrEmpty(values.provider_id),
    config_url: trimOrEmpty(values.config_url),
    client_id: trimOrEmpty(values.client_id),
    client_secret: trimOrEmpty(values.client_secret),
    scopes: parseOidcList(values.scopes),
    other_audiences: parseOidcList(values.other_audiences),
    redirect_uri: trimOrEmpty(values.redirect_uri),
    redirect_uri_dynamic: values.redirect_uri_dynamic,
    allowed_groups: normalizeStringArray(values.allowed_groups),
    hide_from_ui: Boolean(values.hide_from_ui),
  }

  const issuer = trimOrEmpty(values.issuer)
  if (issuer) {
    payload.issuer = issuer
  }

  const allowedGroupsClaim = trimOrEmpty(values.allowed_groups_claim)
  if (allowedGroupsClaim) {
    payload.allowed_groups_claim = allowedGroupsClaim
  }

  return payload
}
