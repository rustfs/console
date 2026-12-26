import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { Window } from "happy-dom"
import { resolveAwsEndpoint } from "../../lib/api-prefix"
import { configManager } from "../../lib/config"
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

test("a standalone build-time S3 endpoint overrides the saved S3 address while STS and admin use the browser host", async (t) => {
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

test("a saved S3 endpoint bypasses the proxy while STS keeps the Console route", async (t) => {
  setupBrowser(t)
  const env = process.env
  t.after(() => {
    process.env = env
  })
  process.env = { ...env, NEXT_PUBLIC_API_PREFIX: "/proxy", NEXT_PUBLIC_S3_ENDPOINT: "" }
  setStoredS3Endpoint(consoleHost, dataHost + "/s3")
  const config = await configManager.loadConfig()
  assert.deepEqual(resolveAwsEndpoint(config.serverHost, config.s3.endpoint), {
    endpoint: dataHost + "/s3",
    prefix: "",
  })
  assert.equal(config.stsEndpoint, consoleHost)
  assert.equal(resolveAwsEndpoint(config.serverHost, config.stsEndpoint).prefix, "/proxy")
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
