import assert from "node:assert/strict"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { readOidcDirectory } from "@/lib/oidc-directory"
import type { OidcConfigProvider } from "@/types/oidc"

const base = "https://admin.example.test:9043/proxy/rustfs/admin/"
const path = base + "v5/identityProviders"
const probe = base + "v5/apiCapabilities"
const runtime = base + "v3/oidc/config"
const method = "ListIdentityProviders"
const offered = () => Response.json({ name: "apiCapabilities", apiVersion: "v5", methods: [method] })
const signal = new AbortController().signal
const disabled: OidcConfigProvider = {
  provider_id: "default",
  source: "env",
  editable: false,
  enabled: false,
  display_name: "Environment SSO",
  hide_from_ui: true,
  config_url: "https://identity.example.test/.well-known/openid-configuration",
  client_id: "console",
  client_secret_configured: true,
  scopes: ["openid"],
  other_audiences: [],
  redirect_uri: null,
  redirect_uri_dynamic: true,
  claim_name: "policy",
  claim_prefix: "",
  role_policy: "readonly",
  groups_claim: "groups",
  email_claim: "email",
  username_claim: "name",
}
const stored: OidcConfigProvider = {
  ...disabled,
  provider_id: "team",
  source: "persisted",
  enabled: true,
  editable: true,
}
const summary = (provider: OidcConfigProvider) => ({
  name: "identityProviders/oidc:" + provider.provider_id,
  providerType: "OIDC",
  etag: '"' + "a".repeat(64) + '"',
  enabled: provider.enabled,
  credentialsConfigured: provider.client_secret_configured,
  settings: {
    source: provider.source.toUpperCase(),
    displayName: provider.display_name,
    hideFromUi: provider.hide_from_ui,
    redirectUriDynamic: provider.redirect_uri_dynamic,
  },
})
const config = (...providers: OidcConfigProvider[]) => Response.json({ providers, restart_required: true })
const rows = (provider: OidcConfigProvider, nextPageToken?: string) =>
  Response.json({ identityProviders: [summary(provider)], nextPageToken })

function fixture(responses: Response[], methods = method) {
  const requests: string[] = []
  const session = new AbortController()
  const transport: ApiTransport = {
    async fetch(input) {
      requests.push(String(input))
      const response = responses.shift()
      assert.ok(response, "unexpected request")
      return response
    },
  }
  const api = new ApiClient(transport, { baseUrl: base + "v3", management: true })
  const admin = createAdminClient(api, transport, {
    mode: "auto",
    methods,
    accessKeyId: "reader",
    signal: session.signal,
    errorHandler: new ApiErrorHandler(),
  })
  const read = (request = signal) =>
    readOidcDirectory(admin.listIdentityProviders, () => api.get("/oidc/config", { signal: request }), request)
  return { requests, read, session }
}

test("OIDC pages keep disabled environment providers, runtime fields and a single runtime read", async () => {
  const cursor = "next +%&"
  const { read, requests } = fixture([
    offered(),
    rows(disabled, cursor),
    config(stored, disabled),
    rows(stored),
    rows(disabled, cursor),
  ])
  const first = await read()
  assert.equal(first.page, 1)
  assert.deepEqual(first.providers, [disabled])
  assert.equal(first.restart_required, true)
  assert.equal(first.previous, undefined)
  assert.deepEqual(requests, [probe, path + "?pageSize=50&providerType=OIDC", runtime])
  const second = await first.next!(signal)
  assert.equal(second.page, 2)
  assert.deepEqual(second.providers, [stored])
  assert.equal(second.providers[0].etag, undefined)
  assert.equal(second.next, undefined)
  assert.equal(requests.at(-1), path + "?pageSize=50&pageToken=next%20%2B%25%26&providerType=OIDC")
  const back = await second.previous!(signal)
  assert.deepEqual(back.providers, [disabled])
  assert.equal(requests.filter((url) => url === runtime).length, 1)
})

test("an unselected OIDC list keeps the complete legacy response without discovery", async () => {
  const { read, requests } = fixture([config(stored, disabled)], "")
  const result = await read()
  assert.deepEqual(result.providers, [stored, disabled])
  assert.equal(result.next, undefined)
  assert.deepEqual(requests, [runtime])
})

test("a failed OIDC list cannot trigger the legacy runtime read", async () => {
  for (const status of [403, 503]) {
    const { read, requests } = fixture([offered(), new Response(null, { status })])
    await assert.rejects(read())
    assert.deepEqual(requests, [probe, path + "?pageSize=50&providerType=OIDC"])
  }
})

test("mismatched OIDC projections never produce writable or fabricated providers", async () => {
  for (const changed of [
    [stored],
    [disabled, disabled],
    [{ ...disabled, enabled: true }],
    [{ ...disabled, source: "persisted" as const, editable: true }],
    [{ ...disabled, client_secret_configured: false }],
    [{ ...disabled, etag: "untrusted" }],
  ]) {
    const { read } = fixture([offered(), rows(disabled), config(...changed)])
    await assert.rejects(read(), /OIDC/)
  }
})

test("a stale or cancelled OIDC cursor never loads another runtime snapshot", async () => {
  const { read, requests, session } = fixture([offered(), rows(disabled, "more"), config(disabled, stored)])
  const first = await read()
  await assert.rejects(first.next!(AbortSignal.abort()), { name: "AbortError" })
  session.abort()
  await assert.rejects(first.next!(signal), { name: "AbortError" })
  assert.equal(requests.length, 3)
})

test("a session change during method selection cancels the runtime read", async () => {
  const { read, requests, session } = fixture([config(disabled)], "")
  const pending = read()
  session.abort()
  await assert.rejects(pending, { name: "AbortError" })
  assert.deepEqual(requests, [])
})

test("returning to the first OIDC page cannot switch the active directory to legacy", async (t) => {
  let now = 1_000
  t.mock.method(Date, "now", () => now)
  const { read, requests } = fixture([
    offered(),
    rows(disabled, "more"),
    config(disabled, stored),
    rows(stored),
    Response.json({ name: "apiCapabilities", apiVersion: "v5", methods: [] }),
  ])
  const first = await read()
  const second = await first.next!(signal)
  now += 60_000
  await assert.rejects(second.previous!(signal), /capability changed/)
  assert.equal(requests.at(-1), probe)
  assert.equal(requests.filter((url) => url === runtime).length, 1)
})
