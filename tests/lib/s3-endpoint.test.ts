import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { Window } from "happy-dom"
import { STSClient } from "@aws-sdk/client-sts"
import { configManager } from "../../lib/config"
import { fetchMfaChallenge } from "../../lib/mfa-challenge"
import { getStsToken } from "../../lib/sts"
import { consumeOidcFragment } from "../../lib/oidc"
import { getStoredS3Endpoint, normalizeS3Endpoint, setStoredS3Endpoint } from "../../lib/config-helpers"

const consoleHost = "http://storage.example.com:9001"
const dataHost = "http://storage.example.com:9000"

function setupBrowser(t: TestContext) {
  const browser = new Window({ url: consoleHost })
  for (const [key, value] of Object.entries({ window: browser, localStorage: browser.localStorage })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  configManager.clearCache()
  t.after(() => configManager.clearCache())
  t.after(() => browser.happyDOM.close())
  return browser.localStorage
}

test("a legacy standalone S3-only setting preserves same-origin STS and management routing", async (t) => {
  setupBrowser(t)
  setStoredS3Endpoint(consoleHost, "http://old.example.com")
  const previous = process.env.NEXT_PUBLIC_S3_ENDPOINT
  process.env.NEXT_PUBLIC_S3_ENDPOINT = dataHost
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_S3_ENDPOINT
    else process.env.NEXT_PUBLIC_S3_ENDPOINT = previous
  })

  const config = await configManager.loadConfig()
  assert.equal(config.s3.endpoint, dataHost)
  assert.equal(config.stsEndpoint, consoleHost)
  assert.equal(config.api.baseURL, consoleHost + "/rustfs/admin/v3")
})

test("OIDC returns bind the initiating deployment and leave newer sessions intact", (t) => {
  const storage = setupBrowser(t)
  const initial = configManager.getSessionScope()
  const callback = (marked = true) => {
    if (marked) window.sessionStorage.setItem("auth.oidcDeployment", JSON.stringify(initial))
    window.history.replaceState({}, "", "/auth/oidc-callback/#sessionToken=temporary")
    const result = consumeOidcFragment()
    assert.equal(window.location.hash, "")
    assert.equal(window.sessionStorage.getItem("auth.oidcDeployment"), null)
    return result
  }
  storage.setItem("rustfs-server-host", "https://other.example.test")
  assert.equal(callback(), "")
  storage.removeItem("rustfs-server-host")
  assert.equal(callback(), "#sessionToken=temporary")
  assert.equal(callback(false), "#sessionToken=temporary", "legacy callbacks can establish an empty session")
  const newer = JSON.stringify({
    targets: initial.targets,
    credentials: {
      AccessKeyId: "new",
      SecretAccessKey: "test",
      SessionToken: "new-session",
      Expiration: "2099-01-01T00:00:00Z",
    },
  })
  storage.setItem(initial.key, newer)
  assert.equal(callback(), "")
  assert.equal(callback(false), "", "legacy callbacks cannot replace a newer session")
  assert.equal(storage.getItem(initial.key), newer)
})

test("a saved data endpoint applies only to its server and can be reset", async (t) => {
  const storage = setupBrowser(t)
  const otherHost = "https://other.example.com"
  setStoredS3Endpoint(consoleHost + "/", dataHost + "/")
  assert.equal((await configManager.loadConfig()).s3.endpoint, dataHost)

  storage.setItem("rustfs-server-host", otherHost)
  configManager.clearCache()
  assert.equal((await configManager.loadConfig()).s3.endpoint, otherHost)
  setStoredS3Endpoint(otherHost, "https://s3.other.example.com")
  setStoredS3Endpoint(consoleHost, "")
  assert.equal(getStoredS3Endpoint(consoleHost), "")
  assert.equal(getStoredS3Endpoint(otherHost), "https://s3.other.example.com")
})

test("S3 endpoint input supports IPv6, custom ports and paths, and rejects credentials or query components", () => {
  assert.equal(normalizeS3Endpoint(" https://[::1]:9443/s3/ "), "https://[::1]:9443/s3")
  assert.equal(normalizeS3Endpoint("  "), "")
  for (const invalid of [
    "file:///tmp",
    "ftp://host",
    "/relative",
    "https://user:pass@host",
    "https://host/?a",
    "https://host/#",
  ]) {
    assert.throws(() => normalizeS3Endpoint(invalid))
  }
})

function endpointMeta(name: "s3" | "sts", value?: string) {
  const item = window.document.createElement("meta")
  item.name = "rustfs-" + name + "-endpoint"
  if (value !== undefined) item.content = value
  window.document.head.appendChild(item)
  return item
}

function buildEndpoints(t: TestContext, settings: Record<string, string>) {
  for (const [name, value] of Object.entries(settings)) {
    const before = process.env[name]
    process.env[name] = value
    t.after(() => {
      if (before === undefined) delete process.env[name]
      else process.env[name] = before
    })
  }
}

for (const mode of ["legacy", "auto"]) {
  test(`${mode} signs only the selected management and STS routes when switching deployments`, async (t) => {
    setupBrowser(t)
    const credentials = { accessKeyId: "fixture", secretAccessKey: "test" }
    const sdk = new STSClient({ credentials, region: "us-east-1" })
    t.after(() => sdk.destroy())
    const sent: string[] = []
    const expected: string[] = []
    t.mock.method(globalThis, "fetch", async (request: Request) => {
      sent.push(request.method + " " + request.url)
      assert.ok(request.headers.has("authorization"))
      return request.url.endsWith("apiCapabilities")
        ? Response.json({ name: "apiCapabilities", apiVersion: "v5", methods: ["BeginMfaChallenge"] })
        : Response.json({ required: false })
    })
    t.mock.method(
      Object.getPrototypeOf(sdk.config.requestHandler),
      "handle",
      async (request: { hostname: string; path: string; headers: Record<string, string> }) => {
        sent.push("STS " + request.hostname + request.path)
        assert.match(request.headers.authorization, /\/sts\/aws4_request/)
        throw new Error("denied")
      },
    )
    for (const site of ["east", "west"]) {
      await t.test(site, async (child) => {
        const admin = `https://${site}-admin.example.test`
        const api = admin + "/tenant/rustfs/admin"
        const s3 = `https://${site}-s3.example.test/objects`
        const sts = `${site}-sts.example.test`
        buildEndpoints(child, {
          NEXT_PUBLIC_SERVER_HOST: admin,
          NEXT_PUBLIC_API_BASE_URL: api + "/v3",
          NEXT_PUBLIC_S3_ENDPOINT: s3,
          NEXT_PUBLIC_STS_ENDPOINT: "https://" + sts,
          NEXT_PUBLIC_ADMIN_API_MODE: mode,
          NEXT_PUBLIC_ADMIN_API_METHODS: "BeginMfaChallenge",
        })
        configManager.clearCache()
        const config = await configManager.loadConfig()
        assert.equal(window.location.origin, consoleHost)
        assert.equal(config.s3.endpoint, s3)
        assert.deepEqual(await fetchMfaChallenge(credentials, config), { required: false })
        await assert.rejects(getStsToken(credentials, "arn:aws:iam::*:role/Admin", config), /denied/)
        if (mode === "auto")
          expected.push("GET " + api + "/v5/apiCapabilities", "POST " + api + "/v5/account:beginMfaChallenge")
        else expected.push("GET " + api + "/v3/mfa/challenge")
        expected.push("STS " + sts + "/")
        assert.deepEqual(sent, expected)
      })
    }
  })
}

test("same-origin Console endpoint hints route S3 and STS independently without changing Admin", async (t) => {
  setupBrowser(t)
  buildEndpoints(t, { NEXT_PUBLIC_API_PREFIX: "/management" })
  const s3 = endpointMeta("s3", dataHost + "/objects/")
  let config = await configManager.loadConfig()
  assert.equal(config.s3.endpoint, dataHost + "/objects")
  assert.equal(config.stsEndpoint, consoleHost)
  assert.equal(config.api.baseURL, consoleHost + "/management/rustfs/admin/v3")
  assert.equal(config.s3.runtimeEndpoint, true)
  assert.ok(!config.runtimeStsEndpoint)

  endpointMeta("sts", "https://[::1]:9443/session/")
  configManager.clearCache()
  config = await configManager.loadConfig()
  assert.equal(config.s3.endpoint, dataHost + "/objects")
  assert.equal(config.stsEndpoint, "https://[::1]:9443/session")
  assert.equal(config.runtimeStsEndpoint, true)
  s3.remove()
  configManager.clearCache()
  config = await configManager.loadConfig()
  assert.equal(config.s3.endpoint, consoleHost)
  assert.equal(config.stsEndpoint, "https://[::1]:9443/session")
  assert.ok(!config.s3.runtimeEndpoint)

  endpointMeta("s3", consoleHost)
  configManager.clearCache()
  assert.equal((await configManager.loadConfig()).s3.runtimeEndpoint, true)
})

test("stored or built S3 wins over its meta without becoming a runtime STS override", async (t) => {
  setupBrowser(t)
  setStoredS3Endpoint(consoleHost, dataHost)
  endpointMeta("s3", "broken")
  endpointMeta("s3", "https://ignored.example.test")
  let config = await configManager.loadConfig()
  assert.equal(config.s3.endpoint, dataHost)
  assert.equal(config.stsEndpoint, consoleHost)
  assert.ok(!config.s3.runtimeEndpoint)

  endpointMeta("sts", "https://auth.example.test")
  buildEndpoints(t, { NEXT_PUBLIC_S3_ENDPOINT: "https://objects.example.test" })
  configManager.clearCache()
  config = await configManager.loadConfig()
  assert.equal(config.s3.endpoint, "https://objects.example.test")
  assert.equal(config.stsEndpoint, "https://auth.example.test")
  assert.equal(config.runtimeStsEndpoint, true)

  buildEndpoints(t, { NEXT_PUBLIC_SERVER_HOST: consoleHost })
  endpointMeta("sts", "broken")
  configManager.clearCache()
  config = await configManager.loadConfig()
  assert.equal(config.stsEndpoint, "https://objects.example.test")
  assert.ok(!config.runtimeStsEndpoint)
  buildEndpoints(t, { NEXT_PUBLIC_STS_ENDPOINT: "https://sts.example.test" })
  configManager.clearCache()
  assert.equal((await configManager.loadConfig()).stsEndpoint, "https://sts.example.test")
})

test("a standalone explicit STS keeps its own address and accepts only the S3 hint", async (t) => {
  setupBrowser(t)
  buildEndpoints(t, { NEXT_PUBLIC_STS_ENDPOINT: "https://sts.example.test" })
  endpointMeta("s3", dataHost)
  endpointMeta("sts", "")
  const config = await configManager.loadConfig()
  assert.equal(config.stsEndpoint, "https://sts.example.test")
  assert.equal(config.s3.endpoint, dataHost)
  assert.ok(!config.runtimeStsEndpoint)
})

test("a different stored server or effective Admin API cannot inherit page endpoints", async (t) => {
  const storage = setupBrowser(t)
  const foreign = "https://other.example.test"
  endpointMeta("s3", dataHost)
  endpointMeta("sts", "malformed")
  storage.setItem("rustfs-server-host", foreign)
  let config = await configManager.loadConfig()
  assert.equal(config.s3.endpoint, foreign)
  assert.equal(config.stsEndpoint, foreign)
  buildEndpoints(t, { NEXT_PUBLIC_SERVER_HOST: consoleHost, NEXT_PUBLIC_API_BASE_URL: foreign + "/custom/admin" })
  configManager.clearCache()
  config = await configManager.loadConfig()
  assert.equal(config.s3.endpoint, consoleHost)
  assert.equal(config.stsEndpoint, consoleHost)
})

test("invalid or repeated active endpoint hints fail before signing and can be corrected", async (t) => {
  const storage = setupBrowser(t)
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }))
  const original = endpointMeta("s3", dataHost)
  const { key, targets } = configManager.getSessionScope()
  original.remove()
  storage.setItem(
    key,
    JSON.stringify({
      targets,
      credentials: {
        AccessKeyId: "fixture",
        SecretAccessKey: "example",
        SessionToken: "test",
        Expiration: "2099-01-01T00:00:00Z",
      },
    }),
  )
  for (const name of ["s3", "sts"] as const) {
    const node = endpointMeta(name)
    for (const value of [
      undefined,
      "",
      "  ",
      "/path",
      "https:host",
      "https://",
      "https://user:pass@host",
      "https://@host",
      "https://*",
      "https://*.invalid.test",
      "https://%2a.invalid.test",
      "http://0.0.0.0:9000",
      "http://0",
      "http://[::]:9000",
      "http://[0:0:0:0:0:0:0:0]",
      "https://host:0",
      "https://host\\other",
      "https:///host",
      "https://host/edge\u0085",
      "https://host/?",
      "https://host/#",
      "http://ex\nample.test/path",
      "ftp://host",
    ]) {
      if (value !== undefined) node.content = value
      await assert.rejects(configManager.loadConfig(), {
        name: "InvalidConsoleEndpointError",
        endpoint: node.name,
        duplicate: false,
      })
    }
    node.content = dataHost
    const extra = endpointMeta(name, dataHost)
    await assert.rejects(configManager.loadConfig(), {
      name: "InvalidConsoleEndpointError",
      endpoint: node.name,
      duplicate: true,
    })
    const report = t.mock.fn()
    assert.equal(await configManager.loadSessionConfig(report), null)
    assert.equal(report.mock.callCount(), 1)
    assert.equal(await configManager.loadSessionConfig(), null)
    extra.remove()
    node.remove()
  }
  assert.equal(fetch.mock.callCount(), 0)
  assert.ok(storage.getItem(key))
  endpointMeta("s3", dataHost)
  assert.equal((await configManager.loadConfig()).s3.endpoint, dataHost)
  assert.equal(fetch.mock.callCount(), 1)
})

test("rejects the escaped wildcard hostname returned by Chromium", async (t) => {
  setupBrowser(t)
  endpointMeta("sts", "https://*.example.test")
  const hostname = Object.getOwnPropertyDescriptor(URL.prototype, "hostname")!.get!
  t.mock.getter(URL.prototype, "hostname", function (this: URL) {
    return hostname.call(this).replaceAll("*", "%2A")
  })
  await assert.rejects(configManager.loadConfig(), {
    name: "InvalidConsoleEndpointError",
    endpoint: "rustfs-sts-endpoint",
  })
})
