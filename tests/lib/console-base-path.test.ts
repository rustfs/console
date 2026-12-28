import test from "node:test"
import type { TestContext } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import { AwsClient } from "../../lib/aws4fetch"
import { sessionScope } from "../../lib/auth-session"
import { checkServerHealth, createDefaultConfig, fetchVersionConfigFromServer } from "../../lib/config-helpers"
import { getLoginRoute, isSafeRedirectPath } from "../../lib/routes"

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "/rustfs/console"
const serverHost = "https://console.example.com"

function stubGlobal(t: TestContext, name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else Reflect.deleteProperty(globalThis, name)
  })
}

function stubSession(t: TestContext, active: boolean) {
  stubGlobal(t, "window", { location: { origin: serverHost, pathname: basePath + "/" } })
  const storage = new Map([
    ["auth.permanent", JSON.stringify({ AccessKeyId: "legacy-access", SecretAccessKey: "legacy-secret" })],
  ])
  if (active) {
    const { key, targets } = sessionScope(createDefaultConfig(serverHost))
    storage.set(
      key,
      JSON.stringify({
        targets,
        credentials: {
          AccessKeyId: "test-access",
          SecretAccessKey: "test-secret",
          SessionToken: "test-session",
          Expiration: "2099-01-01T00:00:00Z",
        },
      }),
    )
  }
  stubGlobal(t, "localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => storage.delete(key),
  })
  return storage
}

test("console health checks use the configured base path", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 200 }))

  const result = await checkServerHealth(serverHost)

  assert.equal(result.url, `${serverHost}${basePath}/health`)
  assert.equal(fetchMock.mock.calls[0].arguments[0], result.url)
  assert.equal(fetchMock.mock.calls[0].arguments[1]?.method, "HEAD")
})

test("console health checks retain the root health fallback", async (t) => {
  const requests: string[] = []
  t.mock.method(globalThis, "fetch", async (input: unknown) => {
    requests.push(String(input))
    return new Response(null, { status: requests.length === 1 ? 404 : 200 })
  })

  const result = await checkServerHealth(serverHost)

  assert.equal(result.healthy, true)
  assert.deepEqual(requests, [`${serverHost}${basePath}/health`, `${serverHost}/health`])
})

test("console version requests use the configured base path", async (t) => {
  const storage = stubSession(t, true)
  const fetchMock = t.mock.method(AwsClient.prototype, "fetch", async function (this: AwsClient) {
    assert.equal(this.accessKeyId, "test-access")
    assert.equal(this.sessionToken, "test-session")
    return Response.json({ version: "test" })
  })

  assert.deepEqual(await fetchVersionConfigFromServer(createDefaultConfig(serverHost)), { version: "test" })
  assert.equal(fetchMock.mock.calls[0].arguments[0], `${serverHost}${basePath}/version`)
  assert.equal(storage.has("auth.permanent"), false)
  assert.equal(storage.has(sessionScope(createDefaultConfig(serverHost)).key), true)
})

test("the embedded version request uses this tab's OIDC identity before a shared login", async (t) => {
  const storage = stubSession(t, true)
  const config = createDefaultConfig(serverHost)
  const { key } = sessionScope(config)
  const ordinary = storage.get(key)!
  const tab = JSON.parse(ordinary)
  tab.oidc = true
  tab.credentials.AccessKeyId = "this-tab"
  Object.defineProperty(window, "sessionStorage", {
    value: { getItem: (name: string) => (name === key ? JSON.stringify(tab) : null) },
  })
  t.mock.method(AwsClient.prototype, "fetch", async function (this: AwsClient) {
    assert.equal(this.accessKeyId, "this-tab")
    return Response.json({ version: "test" })
  })
  assert.deepEqual(await fetchVersionConfigFromServer(config), { version: "test" })
  assert.equal(storage.get(key), ordinary)
})

test("auto mode only requests the embedded Console version on its own origin", async (t) => {
  const previous = process.env.NEXT_PUBLIC_ADMIN_API_MODE
  process.env.NEXT_PUBLIC_ADMIN_API_MODE = "auto"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_ADMIN_API_MODE
    else process.env.NEXT_PUBLIC_ADMIN_API_MODE = previous
  })
  const storage = stubSession(t, true)
  const fetchMock = t.mock.method(AwsClient.prototype, "fetch", async () => Response.json({ version: "test" }))

  assert.equal(await fetchVersionConfigFromServer(createDefaultConfig("https://management.example.com")), null)
  assert.equal(storage.has("auth.permanent"), false)
  assert.equal(fetchMock.mock.callCount(), 0)
  assert.deepEqual(await fetchVersionConfigFromServer(createDefaultConfig(serverHost)), { version: "test" })
  assert.equal(fetchMock.mock.callCount(), 1)
})

test("a legacy permanent key is removed without signing a version request", async (t) => {
  const storage = stubSession(t, false)
  storage.set(
    "auth.credentials",
    JSON.stringify({
      AccessKeyId: "old",
      SecretAccessKey: "old",
      SessionToken: "old",
      Expiration: "2099-01-01T00:00:00Z",
    }),
  )
  storage.set("auth.oidcSession", JSON.stringify({ logoutToken: "legacy" }))
  storage.set("auth.isAdmin", "true")
  const fetchMock = t.mock.method(AwsClient.prototype, "fetch", async () => Response.json({ version: "test" }))

  assert.equal(await fetchVersionConfigFromServer(createDefaultConfig(serverHost)), null)
  assert.equal(storage.size, 0)
  assert.equal(fetchMock.mock.callCount(), 0)
})

test("version signing cannot borrow a session from another deployment or data endpoint", async (t) => {
  const storage = stubSession(t, true)
  const config = createDefaultConfig(serverHost)
  const fetch = t.mock.method(AwsClient.prototype, "fetch", async () => Response.json({ version: "1" }))
  for (const changed of [
    { ...config, serverHost: "https://other.example.test" },
    { ...config, api: { baseURL: serverHost + "/different/rustfs/admin/v3" } },
    { ...config, stsEndpoint: serverHost + "/sts" },
    { ...config, s3: { ...config.s3, endpoint: serverHost + "/data" } },
  ])
    assert.equal(await fetchVersionConfigFromServer(changed), null)
  assert.equal(fetch.mock.callCount(), 0)
  assert.ok(storage.has(sessionScope(config).key))
  assert.deepEqual(await fetchVersionConfigFromServer(config), { version: "1" })
})

test("console login links retain the configured base path", (t) => {
  stubGlobal(t, "window", { location: { pathname: `${basePath}/buckets/` } })
  assert.equal(getLoginRoute(), `${basePath}/auth/login`)
})

test("stripping the OIDC return prefix cannot expose a different authority", () => {
  for (const path of ["//other.test", "/\\other.test", "/%5Cother.test", "/%2fother.test", "/\t/other.test"]) {
    assert.equal(isSafeRedirectPath(basePath + path), "/")
  }
  assert.equal(isSafeRedirectPath(basePath + "/browser/?bucket=data"), "/browser/?bucket=data")
})

test("static export preparation puts assets under the configured base path", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "console-base-path-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(join(directory, "out", "_next"), { recursive: true })
  writeFileSync(join(directory, "out", "index.html"), "<html>console</html>")
  writeFileSync(join(directory, "out", "_next", "app.js"), "console.log('asset')")

  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("../../scripts/prepare-static-basepath.js", import.meta.url))],
    {
      cwd: directory,
      env: { ...process.env, NEXT_PUBLIC_BASE_PATH: basePath },
    },
  )

  const exportedPath = join(directory, "out", basePath.slice(1))
  assert.equal(readFileSync(join(exportedPath, "index.html"), "utf8"), "<html>console</html>")
  assert.equal(readFileSync(join(exportedPath, "_next", "app.js"), "utf8"), "console.log('asset')")
})

for (const prefix of ["", "/ops/console"]) {
  test(`the exported OIDC callback clears credentials before subresources at ${prefix || "/"}`, (t) => {
    const directory = mkdtempSync(join(tmpdir(), "console-oidc-"))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    const route = "auth/oidc-callback"
    const output = join(directory, "out", route)
    mkdirSync(output, { recursive: true })
    writeFileSync(
      join(output, "index.html"),
      '<html><head><link rel="preload" href="/app.js"></head><body><script async src="/app.js"></script></body></html>',
    )
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL("../../scripts/prepare-static-basepath.js", import.meta.url))],
      {
        cwd: directory,
        env: { ...process.env, NEXT_PUBLIC_BASE_PATH: prefix },
      },
    )
    const html = readFileSync(join(directory, "out", prefix, route, "index.html"), "utf8")
    const script = html.match(/<head><meta name="referrer" content="no-referrer"><script>([\s\S]*?)<\/script><link/)
    assert.ok(script)
    assert.match(html, /<link rel="preload" data-oidc-href="\/app.js">/)
    assert.match(html, /<script async data-oidc-src="\/app.js">/)
    assert.doesNotMatch(html, /<(?:link|script)\b[^>]*\s(?:href|src)=/)
    const location = new URL(
      "https://console.example.test" + prefix + "/" + route + "/?code=opaque&state=private#sessionToken=temporary",
    )
    const history = {
      state: { original: true },
      replaceState: (state: unknown, _unused: string, url: string) => {
        assert.equal(state, history.state)
        location.href = new URL(url, location).href
      },
    }
    const window: {
      location: URL
      history: typeof history
      addEventListener(): void
      takeRustfsOidcFragment?: () => string
    } = { location, history, addEventListener() {} }
    runInNewContext(script[1], { window, URLSearchParams })
    assert.equal(location.search + location.hash, "")
    assert.equal(window.takeRustfsOidcFragment?.(), "#sessionToken=temporary")
    assert.equal(window.takeRustfsOidcFragment?.(), undefined)
  })
}
