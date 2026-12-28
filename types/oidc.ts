export type OidcConfigSource = "env" | "persisted"

export interface OidcConfigProvider {
  provider_id: string
  etag?: string
  conditionalActions?: { update: boolean; remove: boolean }
  source: OidcConfigSource
  editable: boolean
  enabled: boolean
  display_name: string
  config_url: string
  /** Optional issuer override when discovery issuer differs from config_url. Omitted by older servers. */
  issuer?: string | null
  client_id: string
  client_secret_configured: boolean
  scopes: string[]
  other_audiences: string[]
  redirect_uri: string | null
  redirect_uri_dynamic: boolean
  claim_name: string
  claim_prefix: string
  role_policy: string
  groups_claim: string
  /** Secondary claim for role values (e.g. Entra `roles`). Omitted by older servers. */
  roles_claim?: string
  /** Restricts OIDC login to members of these groups when non-empty. Omitted by older servers. */
  allowed_groups?: string[]
  /** Optional claim name evaluated against `allowed_groups`. Omitted by older servers. */
  allowed_groups_claim?: string | null
  email_claim: string
  username_claim: string
  /** Hides the provider button from the login UI when true. Omitted by older servers. */
  hide_from_ui?: boolean
}

export interface OidcConfigResponse {
  providers: OidcConfigProvider[]
  restart_required: boolean
}

export interface SaveOidcConfigPayload {
  enabled: boolean
  display_name: string
  config_url: string
  issuer?: string
  client_id: string
  client_secret?: string
  scopes: string[]
  other_audiences: string[]
  redirect_uri: string
  redirect_uri_dynamic: boolean
  claim_name: string
  claim_prefix: string
  role_policy: string
  groups_claim: string
  roles_claim: string
  allowed_groups: string[]
  allowed_groups_claim?: string
  email_claim: string
  username_claim: string
  hide_from_ui: boolean
}

export interface DeleteOidcConfigResponse {
  success: boolean
  message: string
  restart_required: boolean
}

export interface SaveOidcConfigResponse {
  success: boolean
  message: string
  restart_required: boolean
}

export interface ValidateOidcConfigPayload {
  provider_id: string
  config_url: string
  issuer?: string
  client_id: string
  client_secret: string
  scopes: string[]
  other_audiences: string[]
  redirect_uri: string
  redirect_uri_dynamic: boolean
  allowed_groups?: string[]
  allowed_groups_claim?: string
  hide_from_ui?: boolean
}

export interface ValidateOidcConfigResponse {
  valid: boolean
  message: string
  issuer?: string
  authorization_endpoint?: string
  token_endpoint?: string
}

export interface OidcProviderFormValues {
  provider_id: string
  enabled: boolean
  display_name: string
  config_url: string
  issuer: string
  client_id: string
  client_secret: string
  scopes: string
  other_audiences: string
  redirect_uri: string
  redirect_uri_dynamic: boolean
  claim_name: string
  claim_prefix: string
  role_policy: string
  groups_claim: string
  roles_claim: string
  allowed_groups: string[]
  allowed_groups_claim: string
  email_claim: string
  username_claim: string
  hide_from_ui: boolean
}

export type OidcProviderFormErrors = Partial<Record<keyof OidcProviderFormValues, string>>

export const DEFAULT_OIDC_FORM_VALUES: OidcProviderFormValues = {
  provider_id: "",
  enabled: true,
  display_name: "",
  config_url: "",
  issuer: "",
  client_id: "",
  client_secret: "",
  scopes: "openid,profile,email",
  other_audiences: "",
  redirect_uri: "",
  redirect_uri_dynamic: false,
  claim_name: "groups",
  claim_prefix: "",
  role_policy: "",
  groups_claim: "groups",
  roles_claim: "",
  allowed_groups: [],
  allowed_groups_claim: "",
  email_claim: "email",
  username_claim: "preferred_username",
  hide_from_ui: false,
}
