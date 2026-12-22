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
      "https://console.example.test/tools/rustfs/api/rustfs/admin/v3/oidc/authorize/corp?redirect_after=%2Fbrowser%2F",
    )
    assert.equal(
      buildOidcLogoutUrl("https://console.example.test/", "logout-token"),
      "https://console.example.test/tools/rustfs/api/rustfs/admin/v3/oidc/logout?logout_token=logout-token",
    )
  })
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
    assert.deepEqual(requested, ["https://console.example.test/tools/rustfs/api/rustfs/admin/v3/oidc/providers"])
  } finally {
    globalThis.fetch = originalFetch
  }
})
