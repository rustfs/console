import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { buildOidcSavePayload, buildOidcValidatePayload, providerToOidcFormValues } from "@/lib/oidc-wire"
import type { OidcConfigProvider } from "@/types/oidc"

const base = "https://admin.example.test/prefix/rustfs/admin/v5/"
const methods = [
  "GetIdentityProvider",
  "GetConfigSection",
  "CreateIdentityProvider",
  "UpdateIdentityProvider",
  "DeleteIdentityProvider",
  "ValidateIdentityProvider",
  "RevokeIdentityProviderTokens",
]
const etag = '"' + "a".repeat(64) + '"'
const next = '"' + "b".repeat(64) + '"'
const record = {
  name: "identityProviders/oidc:team",
  providerType: "OIDC",
  enabled: false,
  credentialsConfigured: true,
  settings: { source: "PERSISTED", displayName: "Sample", hideFromUi: false, redirectUriDynamic: true },
  etag,
}
const section = {
  name: "configSections/identity_openid:team",
  etag: next,
  values: {
    config_url: "https://idp.example.test/config",
    issuer: "https://idp.example.test",
    client_id: "id",
    scopes: "openid,profile",
    other_audiences: "",
    allowed_groups: "one,two",
    allowed_groups_claim: "team",
    role_policy: "reader",
    roles_claim: "roles",
    groups_claim: "groups",
    claim_name: "groups",
    claim_prefix: "",
    username_claim: "sub",
    email_claim: "email",
    redirect_uri: "",
  },
  secretKeys: ["client_secret"],
}
const original: OidcConfigProvider = {
  ...section.values,
  config_url: "https://stale.example.test",
  source: "persisted",
  editable: true,
  provider_id: "team",
  display_name: "Sample",
  enabled: false,
  client_secret_configured: true,
  scopes: ["stale"],
  other_audiences: [],
  allowed_groups: [],
  redirect_uri_dynamic: true,
}
const secret = "test-only-placeholder"
const values = providerToOidcFormValues(original)
const input = buildOidcSavePayload({ ...values, client_secret: secret })

function fixture(responses: unknown[], advertised = methods) {
  const calls: Array<{ verb: string; route: string; query: Record<string, string>; body?: Record<string, unknown> }> =
    []
  const transport: ApiTransport = {
    async fetch(input, init) {
      const url = String(input)
      if (url === base + "apiCapabilities")
        return Response.json({
          name: "apiCapabilities",
          apiVersion: "v5",
          methods: ["GetApiCapabilities", ...advertised],
          supportedViews: [],
        })
      assert.ok(url.startsWith(base))
      const [route, params] = url.slice(base.length).split("?")
      const body = init?.body ? String(init.body) : undefined
      calls.push({
        route,
        verb: init?.method ?? "GET",
        query: Object.fromEntries(new URLSearchParams(params)),
        body: body ? JSON.parse(body) : undefined,
      })
      assert.equal(init?.cache, "no-store")
      assert.equal(init?.redirect, "error")
      if (body)
        assert.equal(
          new Headers(init?.headers).get("x-amz-content-sha256"),
          createHash("sha256").update(body).digest("hex"),
        )
      const result = responses.shift()
      if (result instanceof Error) throw result
      return result instanceof Response ? result : Response.json(result)
    },
  }
  const errorHandler = new ApiErrorHandler({})
  const old = new ApiClient(transport, { baseUrl: base.replace("/v5/", "/v3"), errorHandler })
  const api = createAdminClient(old, transport, {
    mode: "auto",
    accessKeyId: "alice",
    signal: new AbortController().signal,
    methods: methods.join(","),
    errorHandler,
  })
  return { api, calls }
}

test("OIDC editor binds a single persisted section to the provider revision and sends only actual changes", async () => {
  const { api, calls } = fixture([record, section, record, { ...record, enabled: true, etag: next }])
  const provider = await api.getOidcProviderForEdit(original)
  assert.equal(provider.etag, etag)
  assert.equal(provider.config_url, section.values.config_url)
  assert.deepEqual(provider.allowed_groups, ["one", "two"])
  assert.deepEqual(provider.scopes, ["openid", "profile"])
  const form = providerToOidcFormValues(provider)
  assert.equal(form.client_secret, "")
  const changed = buildOidcSavePayload({ ...form, enabled: true, allowed_groups_claim: "" })
  assert.equal(await api.updateOidcProvider(provider, changed), true)
  assert.deepEqual(
    calls.map((r) => r.route),
    [
      "identityProviders/oidc%3Ateam",
      "configSections/identity_openid%3Ateam",
      "identityProviders/oidc%3Ateam",
      "identityProviders/oidc%3Ateam",
    ],
  )
  assert.equal(calls[3].verb, "PATCH")
  assert.deepEqual(calls[3].body, { name: record.name, etag, enabled: true, settings: { allowedGroupsClaim: "" } })
  assert.deepEqual(calls[3].query.updateMask.split(",").sort(), ["enabled", "settings"])
  assert.match(calls[3].query.requestId, /^[0-9a-f-]{36}$/)
})

test("OIDC editor rejects stale snapshots, mismatched sections, redacted inputs and missing provider revisions", async () => {
  for (const replies of [
    [record, section, { ...record, etag: next }],
    [record, { ...section, name: "configSections/identity_openid:other" }, record],
    [record, { ...section, secretKeys: ["config_url"] }, record],
    [{ ...record, etag: undefined }],
  ]) {
    const { api, calls } = fixture(replies)
    await assert.rejects(api.getOidcProviderForEdit(original))
    await assert.rejects(api.updateOidcProvider(original, input))
    await assert.rejects(api.deleteOidcProvider(original))
    assert.ok(calls.every((row) => row.verb === "GET"))
  }
})

test("OIDC creation and validation use a signed write-only credential and no validation mutation", async () => {
  const { api, calls } = fixture([{ valid: true, issues: [] }, record])
  const validated = await api.validateOidcProvider(buildOidcValidatePayload({ ...values, client_secret: secret }))
  assert.equal(validated?.valid, true)
  assert.equal(await api.createOidcProvider("team", input), true)
  assert.equal(calls[0].route, "identityProviders:validate")
  assert.deepEqual(calls[0].query, {})
  assert.equal(calls[1].route, "identityProviders")
  assert.equal(calls[1].query.providerId, "team")
  for (const call of calls) {
    assert.equal(call.verb, "POST")
    assert.equal(call.body?.providerType, "OIDC")
    assert.equal(call.body?.credentials, secret)
    assert.equal(JSON.stringify(call.body?.settings).includes(secret), false)
    assert.equal(JSON.stringify(call.query).includes(secret), false)
  }
})

test("a default provider has no section suffix and a changed issuer must not inherit its credential", async () => {
  const row = { ...record, name: "identityProviders/oidc:default" }
  const { api, calls } = fixture([
    row,
    { ...section, name: "configSections/identity_openid" },
    row,
    { ...row, etag: next },
  ])
  const provider = await api.getOidcProviderForEdit({ ...original, provider_id: "default" })
  assert.equal(calls[1].route, "configSections/identity_openid")
  const changes = buildOidcSavePayload({ ...providerToOidcFormValues(provider), issuer: "https://other.example.test" })
  await assert.rejects(api.updateOidcProvider(provider, changes))
  assert.equal(calls.length, 3)
  assert.equal(await api.updateOidcProvider(provider, { ...changes, client_secret: secret }), true)
  assert.deepEqual(calls[3].body, { name: row.name, etag, settings: { issuer: changes.issuer }, credentials: secret })
  assert.equal(calls[3].query.updateMask, "settings,credentials")
})

test("OIDC removal rejects enabled providers, and token revocation cannot target LDAP or an empty user", async () => {
  const { api, calls } = fixture([])
  await assert.rejects(api.deleteOidcProvider({ ...original, etag, enabled: true }))
  await assert.rejects(api.revokeIdentityProviderTokens("ldap:team", etag, "reset"))
  await assert.rejects(api.revokeIdentityProviderTokens("oidc:team", etag, "reset", ""))
  assert.deepEqual(calls, [])
})

test("OIDC revocation accepts 256 UTF-8 bytes of reason and rejects 257 before sending", async () => {
  const { api, calls } = fixture([{ accepted: true }])
  const reason = "设".repeat(85) + "a"
  assert.equal(await api.revokeIdentityProviderTokens("oidc:team", etag, reason), true)
  assert.equal(calls[0].body?.reason, reason)
  await assert.rejects(api.revokeIdentityProviderTokens("oidc:team", etag, reason + "b"))
  assert.equal(calls.length, 1)
})

test("OIDC revocation scopes the principal and reason to the provider without adding either to its URL", async () => {
  const { api, calls } = fixture([{ accepted: true }, {}])
  const current = { ...original, etag }
  await assert.rejects(api.revokeIdentityProviderTokens("oidc:team", etag, "\n"))
  assert.equal(await api.revokeIdentityProviderTokens("oidc:team", etag, "revoke session", "bob"), true)
  assert.equal(calls[0].route, "identityProviders/oidc%3Ateam:revokeTokens")
  assert.deepEqual(calls[0].query, {})
  assert.equal(calls[0].body?.principal, "users/bob")
  assert.equal(calls[0].body?.etag, etag)
  assert.equal(calls[0].body?.reason, "revoke session")
  assert.equal(await api.deleteOidcProvider(current), true)
  assert.equal(calls[1].verb, "DELETE")
  assert.equal(calls[1].query.etag, etag)
  assert.equal(calls[1].body, undefined)
})

test("OIDC controls leave legacy and environment sources unchanged when no write is selected", async () => {
  const { api, calls } = fixture([], [])
  assert.equal(await api.getOidcProviderForEdit(original), original)
  assert.equal(await api.updateOidcProvider(original, input), false)
  assert.equal(await api.createOidcProvider("team", input), false)
  assert.equal(await api.deleteOidcProvider(original), false)
  assert.equal(await api.validateOidcProvider(buildOidcValidatePayload(values)), undefined)
  assert.deepEqual(calls, [])
  const active = fixture([])
  const env = { ...original, source: "env" as const, editable: false, etag }
  assert.equal(await active.api.getOidcProviderForEdit(env), env)
  await assert.rejects(active.api.updateOidcProvider(env, input))
  await assert.rejects(active.api.deleteOidcProvider(env))
  assert.deepEqual(active.calls, [])
})

test("selected OIDC writes suppress untrusted details, never retry and never downgrade", async () => {
  for (const failure of [
    Response.json({ error: { message: secret } }, { status: 409 }),
    new Error(secret),
    Response.json({}, { status: 403 }),
  ]) {
    const { api, calls } = fixture([failure])
    await assert.rejects(
      api.createOidcProvider("team", input),
      (error) => error instanceof Error && !error.message.includes(secret),
    )
    assert.equal(calls.length, 1)
  }
})
