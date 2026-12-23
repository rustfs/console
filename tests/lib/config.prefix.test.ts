import test from "node:test"
import assert from "node:assert/strict"
import { resolveAwsEndpoint } from "../../lib/api-prefix"
import { AwsV4Signer } from "../../lib/aws4fetch"
import { configManager } from "../../lib/config"
import { createDefaultConfig } from "../../lib/config-helpers"
import { buildOidcLoginUrl, buildOidcLogoutUrl } from "../../lib/oidc"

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
    assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/admin/v3")
  })
})

test("config: loadRuntimeConfig adds the prefix to api.baseURL only (s3.endpoint stays clean)", () => {
  configManager.clearCache()
  withEnv({ [PREFIX_ENV]: "/rustfs/api", [HOST_ENV]: "https://app.example.com" }, () => {
    const cfg = configManager.loadRuntimeConfig()
    assert.ok(cfg)
    assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/api/rustfs/admin/v3")
    assert.equal(cfg.s3.endpoint, "https://app.example.com")
  })
})

test("config: createDefaultConfig adds the prefix to api.baseURL only (browser-fallback path)", () => {
  withEnv({ [PREFIX_ENV]: "/rustfs/api" }, () => {
    const cfg = createDefaultConfig("https://app.example.com")
    assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/api/rustfs/admin/v3")
    assert.equal(cfg.s3.endpoint, "https://app.example.com")
  })
})

test("inferred Console hosts keep one proxy path for OIDC, admin signing and SDK requests", () => {
  const host = "https://console.example.test:9001"
  for (const path of ["/proxy", "/cluster/proxy"]) {
    const base = `${host}${path}/rustfs/admin/v3`
    withEnv({ [HOST_ENV]: undefined, [PREFIX_ENV]: "/proxy", NEXT_PUBLIC_API_BASE_URL: base }, () => {
      const cfg = configManager.loadRuntimeConfig()
      assert.ok(cfg)
      assert.equal(cfg.api.baseURL, base)
      assert.equal(buildOidcLoginUrl(cfg.serverHost, "corp"), `${base}/oidc/authorize/corp`)
      assert.equal(buildOidcLogoutUrl(cfg.serverHost, "token"), `${base}/oidc/logout?logout_token=token`)
      assert.deepEqual(resolveAwsEndpoint(cfg.serverHost, cfg.s3.endpoint), { endpoint: host, prefix: path })
      const signer = new AwsV4Signer({
        url: `${base}/mfa/challenge`,
        service: "s3",
        region: "us-east-1",
        accessKeyId: "fixture",
        secretAccessKey: "fixture",
      })
      assert.equal(signer.encodedPath, "/rustfs/admin/v3/mfa/challenge")
    })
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

test("config: createDefaultConfig with empty prefix yields the original URLs", () => {
  withEnv({ [PREFIX_ENV]: "" }, () => {
    const cfg = createDefaultConfig("https://app.example.com")
    assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/admin/v3")
    assert.equal(cfg.s3.endpoint, "https://app.example.com")
  })
})

test("config: trailing slashes on the prefix are normalized away", () => {
  for (const prefix of ["/rustfs/api/", "/rustfs/api///"]) {
    withEnv({ [PREFIX_ENV]: prefix }, () => {
      const cfg = createDefaultConfig("https://app.example.com")
      assert.equal(cfg.api.baseURL, "https://app.example.com/rustfs/api/rustfs/admin/v3")
    })
  }
})
