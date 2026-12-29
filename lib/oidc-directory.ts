import type { OidcConfigResponse } from "@/types/oidc"
import type { AdminClient } from "./admin-client"

type List = AdminClient["listIdentityProviders"]
type Directory = NonNullable<Awaited<ReturnType<List>>>
export type ReadOidcPage = (signal: AbortSignal) => Promise<OidcPage>
export interface OidcPage extends OidcConfigResponse {
  page: number
  previous?: ReadOidcPage
  next?: ReadOidcPage
}

export async function readOidcDirectory(
  list: List,
  readRuntime: () => Promise<OidcConfigResponse>,
  signal: AbortSignal,
): Promise<OidcPage> {
  const query = { providerType: "OIDC", pageSize: 50 } as const
  const first = await list(query, signal)
  signal.throwIfAborted()
  // Only the runtime projection has restart status and the read-only form fields.
  // Read it once per refresh, never as recovery from a failed directory request.
  if (!first) throw new Error("OIDC directory unavailable")
  const runtime = await readRuntime()
  signal.throwIfAborted()
  const byId = new Map(runtime.providers.map((row) => [row.provider_id, row]))
  if (byId.size !== runtime.providers.length || typeof runtime.restart_required !== "boolean")
    throw new Error("Invalid OIDC runtime configuration")

  function load(tokens: string[]): ReadOidcPage {
    return async (request) => {
      const result = await list({ ...query, pageToken: tokens.at(-1) }, request)
      request.throwIfAborted()
      if (!result) throw new Error("OIDC directory capability changed")
      return project(result, tokens)
    }
  }

  function project({ identityProviders, nextPageToken }: Directory, tokens: string[]): OidcPage {
    if (nextPageToken && tokens.includes(nextPageToken)) throw new Error("Repeated OIDC directory cursor")
    if (!tokens.length && !nextPageToken && identityProviders.length !== byId.size)
      throw new Error("OIDC directory changed, reload the directory")
    const providers = identityProviders.map((provider) => {
      const row = byId.get(provider.name.slice("identityProviders/oidc:".length))
      if (
        !row ||
        provider.providerType !== "OIDC" ||
        row.source !== (provider.settings.source === "ENV" ? "env" : "persisted") ||
        typeof row.editable !== "boolean" ||
        (row.source === "env" && row.editable) ||
        row.enabled !== provider.enabled ||
        row.client_secret_configured !== provider.credentialsConfigured ||
        row.display_name !== provider.settings.displayName ||
        row.redirect_uri_dynamic !== provider.settings.redirectUriDynamic ||
        (row.hide_from_ui ?? false) !== provider.settings.hideFromUi ||
        "client_secret" in row ||
        "etag" in row ||
        "conditionalActions" in row
      )
        throw new Error("OIDC provider changed, reload the directory")
      // The directory etag cannot authorize edits to a runtime projection.
      return row
    })
    return {
      providers,
      restart_required: runtime.restart_required,
      page: tokens.length + 1,
      previous: tokens.length ? load(tokens.slice(0, -1)) : undefined,
      next: nextPageToken ? load([...tokens, nextPageToken]) : undefined,
    }
  }

  return project(first, [])
}
