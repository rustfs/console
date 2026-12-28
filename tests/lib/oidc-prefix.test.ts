import test from "node:test"
import assert from "node:assert/strict"
import { buildOidcLoginUrl, buildOidcLogoutUrl, fetchOidcProviders } from "../../lib/oidc"

function withApiPrefix<T>(value: string | undefined, fn: () => T): T {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  if (value === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
  else process.env.NEXT_PUBLIC_API_PREFIX = value
  try {
    return fn()
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  }
}

test("OIDC login and logout URLs keep the configured API prefix", () => {
  withApiPrefix("/tools/rustfs/api/", () => {
    assert.equal(
      buildOidcLoginUrl("https://console.example.test/", "corp", "/browser/"),
      "https://console.example.test/tools/rustfs/api/rustfs/admin/auth/v5/oidc/authorize/corp?redirect_after=%2Fbrowser%2F",
    )
    assert.equal(
      buildOidcLogoutUrl("https://console.example.test/", "logout-token"),
      "https://console.example.test/tools/rustfs/api/rustfs/admin/auth/v5/oidc/logout?logout_token=logout-token",
    )
  })
})

test("OIDC keeps a subpath Console host before the API prefix", () => {
  withApiPrefix("/proxy///", () => {
    const host = "https://console.example.test/tenant"
    assert.equal(buildOidcLoginUrl(host, "corp"), `${host}/proxy/rustfs/admin/auth/v5/oidc/authorize/corp`)
    assert.equal(buildOidcLogoutUrl(host, "token"), `${host}/proxy/rustfs/admin/auth/v5/oidc/logout?logout_token=token`)
  })
})

test("OIDC preserves an existing deployment path when no API prefix is configured", () => {
  for (const prefix of [undefined, ""]) {
    withApiPrefix(prefix, () => {
      const host = "https://console.example.test/proxy"
      assert.equal(buildOidcLoginUrl(host, "corp"), `${host}/rustfs/admin/auth/v5/oidc/authorize/corp`)
    })
  }
})

test("OIDC matches complete path segments and normalizes trailing prefix slashes", () => {
  withApiPrefix("/proxy///", () => {
    const host = "https://console.example.test/proxy-old"
    assert.equal(buildOidcLoginUrl(host, "corp"), `${host}/proxy/rustfs/admin/auth/v5/oidc/authorize/corp`)
  })
})

test("OIDC rejects malformed API prefixes before constructing login or logout URLs", () => {
  const host = "https://console.example.test"
  for (const prefix of [
    "proxy",
    "//proxy",
    "/one//two",
    "/a b",
    "/a@b",
    "/a?b",
    "/a#b",
    "/a/../b",
    "/a\\b",
    "/a%2Fb",
  ]) {
    withApiPrefix(prefix, () => {
      assert.throws(() => buildOidcLoginUrl(host, "corp"), prefix)
      assert.throws(() => buildOidcLogoutUrl(host, "token"), prefix)
    })
  }
})

test("OIDC provider discovery requests the prefixed admin path", async () => {
  const originalFetch = globalThis.fetch
  const requested: string[] = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    requested.push(input instanceof Request ? input.url : String(input))
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  try {
    await withApiPrefix("/tools/rustfs/api", () => fetchOidcProviders("https://console.example.test"))
    const host = "https://console.example.test/tools/rustfs/api"
    await withApiPrefix("/tools/rustfs/api", () => fetchOidcProviders(`${host}/`))
    const expected = `${host}/rustfs/admin/auth/v5/oidc/providers`
    assert.deepEqual(requested, [expected, expected])
  } finally {
    globalThis.fetch = originalFetch
  }
})

for (const status of [404, 403, 501]) {
  test(`OIDC discovery status ${status} does not downgrade login or logout`, async (t) => {
    const host = "https://one.test/mount"
    const calls: string[] = []
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      calls.push(url)
      assert.equal(init.redirect, "error")
      return new Response(null, { status })
    })
    assert.deepEqual(await fetchOidcProviders(host), [])
    assert.equal(buildOidcLoginUrl(host, "corp"), host + "/rustfs/admin/auth/v5/oidc/authorize/corp")
    assert.equal(buildOidcLogoutUrl(host, "token"), host + "/rustfs/admin/auth/v5/oidc/logout?logout_token=token")
    assert.deepEqual(calls, [host + "/rustfs/admin/auth/v5/oidc/providers"])
  })
}
