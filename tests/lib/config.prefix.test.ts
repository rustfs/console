import test from "node:test"
import assert from "node:assert/strict"
import { Window } from "happy-dom"
import { consoleApiBase, getApiPrefix, resolveAwsEndpoint } from "../../lib/api-prefix"
import { AwsV4Signer } from "../../lib/aws4fetch"
import { configManager } from "../../lib/config"
import { createDefaultConfig } from "../../lib/config-helpers"
import { buildOidcLoginUrl, buildOidcLogoutUrl } from "../../lib/oidc"
import { buildTableCatalogPath } from "../../lib/table-catalog-paths"

const PREFIX_ENV = "NEXT_PUBLIC_API_PREFIX"
const HOST_ENV = "NEXT_PUBLIC_SERVER_HOST"

function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const prev: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k]
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  try {
    return fn()
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test("config: backward-compat — empty prefix yields the original URLs", () => {
  configManager.clearCache()
  withEnv({ [PREFIX_ENV]: "", [HOST_ENV]: "https://app.example.com" }, () => {
    const cfg = configManager.loadRuntimeConfig()
    assert.ok(cfg)
    assert.equal(cfg.s3.endpoint, "https://app.example.com")
    assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/admin/v5")
  })
})

test("config: loadRuntimeConfig adds the prefix to api.baseURL only (s3.endpoint stays clean)", () => {
  configManager.clearCache()
  withEnv({ [PREFIX_ENV]: "/rustfs/api", [HOST_ENV]: "https://app.example.com" }, () => {
    const cfg = configManager.loadRuntimeConfig()
    assert.ok(cfg)
    assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/api/rustfs/admin/v5")
    assert.equal(cfg.s3.endpoint, "https://app.example.com")
  })
})

test("config: createDefaultConfig adds the prefix to api.baseURL only (browser-fallback path)", () => {
  withEnv({ [PREFIX_ENV]: "/rustfs/api" }, () => {
    const cfg = createDefaultConfig("https://app.example.com")
    assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/api/rustfs/admin/v5")
    assert.equal(cfg.s3.endpoint, "https://app.example.com")
  })
})

test("inferred Console hosts keep one proxy path for OIDC, admin signing and SDK requests", () => {
  const host = "https://console.example.test:9001"
  for (const path of ["/proxy", "/cluster/proxy"]) {
    const base = `${host}${path}/rustfs/admin/v5`
    withEnv({ [HOST_ENV]: undefined, [PREFIX_ENV]: "/proxy", NEXT_PUBLIC_API_BASE_URL: base }, () => {
      const cfg = configManager.loadRuntimeConfig()
      assert.ok(cfg)
      assert.equal(cfg.api.baseURL, base)
      assert.equal(buildOidcLoginUrl(cfg.serverHost, "corp"), `${host}${path}/rustfs/admin/auth/v5/oidc/authorize/corp`)
      assert.equal(
        buildOidcLogoutUrl(cfg.serverHost, "token"),
        `${host}${path}/rustfs/admin/auth/v5/oidc/logout?logout_token=token`,
      )
      assert.deepEqual(resolveAwsEndpoint(cfg.serverHost, cfg.s3.endpoint), { endpoint: host, prefix: path })
      const signer = new AwsV4Signer({
        url: `${base}/account:beginMfaChallenge`,
        service: "s3",
        region: "us-east-1",
        accessKeyId: "fixture",
        secretAccessKey: "fixture",
      })
      assert.equal(signer.encodedPath, "/rustfs/admin/v5/account%3AbeginMfaChallenge")
    })
  }
})

test("subpath Console hosts keep the host path before the API prefix across clients", () => {
  const host = "https://console.example.test"
  const serverHost = `${host}/tenant`
  withEnv(
    {
      [PREFIX_ENV]: "/proxy",
      [HOST_ENV]: serverHost,
      NEXT_PUBLIC_API_BASE_URL: undefined,
      NEXT_PUBLIC_S3_ENDPOINT: undefined,
    },
    () => {
      configManager.clearCache()
      const cfg = configManager.loadRuntimeConfig()
      assert.ok(cfg)
      assert.equal(cfg.serverHost, serverHost)
      assert.equal(cfg.api.baseURL, `${serverHost}/proxy/rustfs/admin/v5`)
      assert.equal(consoleApiBase(serverHost), `${serverHost}/proxy`)
      assert.equal(
        buildOidcLoginUrl(cfg.serverHost, "corp"),
        `${serverHost}/proxy/rustfs/admin/auth/v5/oidc/authorize/corp`,
      )
      assert.equal(
        buildOidcLogoutUrl(cfg.serverHost, "token"),
        `${serverHost}/proxy/rustfs/admin/auth/v5/oidc/logout?logout_token=token`,
      )
      assert.deepEqual(resolveAwsEndpoint(cfg.serverHost, cfg.s3.endpoint), {
        endpoint: host,
        prefix: "/tenant/proxy",
      })
      assert.deepEqual(resolveAwsEndpoint(cfg.serverHost, `${serverHost}/proxy`), {
        endpoint: host,
        prefix: "/tenant/proxy",
      })
      assert.deepEqual(resolveAwsEndpoint(cfg.serverHost, `${host}/data`), {
        endpoint: `${host}/data`,
        prefix: "",
      })
      assert.equal(buildTableCatalogPath("config"), "/tenant/proxy/iceberg/v1/config")
      const signer = new AwsV4Signer({
        url: `${serverHost}/proxy/rustfs/admin/v5/account:beginMfaChallenge`,
        service: "s3",
        region: "us-east-1",
        accessKeyId: "fixture",
        secretAccessKey: "fixture",
      })
      assert.equal(signer.encodedPath, "/rustfs/admin/v5/account%3AbeginMfaChallenge")
    },
  )
})

test("malformed mount paths are rejected and relative admin URLs do not throw", () => {
  withEnv(
    {
      [PREFIX_ENV]: "/proxy",
      [HOST_ENV]: undefined,
      NEXT_PUBLIC_API_BASE_URL: "https://console.example.test//evil.com/proxy/rustfs/admin/v5",
    },
    () => {
      assert.throws(() => getApiPrefix(), /URL-safe segments/)
      assert.throws(() => consoleApiBase("https://console.example.test//evil.com/proxy"), /URL-safe segments/)
      assert.throws(() => buildTableCatalogPath("config"), /URL-safe segments/)
    },
  )
  withEnv(
    {
      [PREFIX_ENV]: "/proxy",
      [HOST_ENV]: undefined,
      NEXT_PUBLIC_API_BASE_URL: "/proxy/rustfs/admin/v5",
      NEXT_PUBLIC_S3_ENDPOINT: undefined,
    },
    () => {
      assert.equal(getApiPrefix(), "/proxy")
      assert.equal(consoleApiBase("https://console.example.test"), "https://console.example.test/proxy")
    },
  )
  assert.throws(() => consoleApiBase("ftp://console.example.test"), /HTTP\(S\)/)
  assert.throws(() => consoleApiBase("/relative"), /HTTP\(S\)/)
})

test("relative admin base URLs fall back to the browser host without an uncaught URL error", async (t) => {
  const browser = new Window({ url: "https://console.example.test/" })
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
  const previousLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  Object.defineProperty(globalThis, "window", { configurable: true, value: browser })
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: browser.localStorage })
  configManager.clearCache()
  t.after(async () => {
    await browser.happyDOM.close()
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow)
    else Reflect.deleteProperty(globalThis, "window")
    if (previousLocalStorage) Object.defineProperty(globalThis, "localStorage", previousLocalStorage)
    else Reflect.deleteProperty(globalThis, "localStorage")
    configManager.clearCache()
  })
  const previous = {
    [PREFIX_ENV]: process.env[PREFIX_ENV],
    [HOST_ENV]: process.env[HOST_ENV],
    NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
    NEXT_PUBLIC_S3_ENDPOINT: process.env.NEXT_PUBLIC_S3_ENDPOINT,
  }
  process.env[PREFIX_ENV] = "/proxy"
  delete process.env[HOST_ENV]
  process.env.NEXT_PUBLIC_API_BASE_URL = "/proxy/rustfs/admin/v5"
  delete process.env.NEXT_PUBLIC_S3_ENDPOINT
  try {
    const cfg = await configManager.loadConfig()
    assert.equal(cfg.serverHost, "https://console.example.test")
    assert.equal(cfg.api.baseURL, "https://console.example.test/proxy/rustfs/admin/v5")
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("existing explicit server and S3 build settings preserve the configured STS endpoint", () => {
  withEnv({ [HOST_ENV]: "https://admin.example.com", NEXT_PUBLIC_S3_ENDPOINT: "https://data.example.com" }, () => {
    const cfg = configManager.loadRuntimeConfig()
    assert.ok(cfg)
    assert.equal(cfg.stsEndpoint, "https://data.example.com")
    assert.equal(cfg.s3.endpoint, "https://data.example.com")
  })
})

test("independent public endpoints keep management, object data, and STS on their configured destinations", () => {
  const admin = "https://management.example.com/proxy/rustfs/admin/v5"
  const data = "https://objects.example.com/s3"
  const sts = "https://sessions.example.com/sts"
  withEnv(
    {
      [HOST_ENV]: "https://management.example.com",
      NEXT_PUBLIC_API_BASE_URL: admin,
      NEXT_PUBLIC_S3_ENDPOINT: data,
      NEXT_PUBLIC_STS_ENDPOINT: sts,
    },
    () => {
      const cfg = configManager.loadRuntimeConfig()
      assert.ok(cfg)
      assert.equal(cfg.api.baseURL, admin)
      assert.equal(cfg.s3.endpoint, data)
      assert.equal(cfg.stsEndpoint, sts)
    },
  )
})

test("the explicit STS endpoint also applies when loading defaults from the browser host", () => {
  const host = "https://console.example.com"
  const sts = "https://sessions.example.com/sts"
  withEnv({ [PREFIX_ENV]: "", NEXT_PUBLIC_STS_ENDPOINT: sts }, () => {
    const cfg = createDefaultConfig(host)
    assert.equal(cfg.api.baseURL, host + "/rustfs/admin/v5")
    assert.equal(cfg.stsEndpoint, sts)
  })
})

test("config: createDefaultConfig with empty prefix yields the original URLs", () => {
  withEnv({ [PREFIX_ENV]: "" }, () => {
    const cfg = createDefaultConfig("https://app.example.com")
    assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/admin/v5")
    assert.equal(cfg.s3.endpoint, "https://app.example.com")
  })
})

test("config: trailing slashes on the prefix are normalized away", () => {
  for (const prefix of ["/rustfs/api/", "/rustfs/api///"]) {
    withEnv({ [PREFIX_ENV]: prefix }, () => {
      const cfg = createDefaultConfig("https://app.example.com")
      assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/api/rustfs/admin/v5")
    })
  }
})
