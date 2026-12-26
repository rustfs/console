import assert from "node:assert/strict"
import test from "node:test"
import { readKms, readKmsConfig } from "../../lib/admin-kms"
import { buildFormStateFromStatus } from "../../lib/sse/config"

const service = { name: "kms", state: "CONFIGURED", provider: "local", etag: '"v1"' } as const
const local = { backendType: "local", keyDir: "/srv/keys", hasMasterKey: false } as const
const vault = {
  backendType: "vault-transit",
  address: "https://vault.example.test:8200",
  mountPath: "transit",
  authMethodType: "token",
  skipTlsVerify: false,
  hasStoredCredentials: true,
  hasCustomCa: true,
  hasClientIdentity: false,
} as const
const configuration = {
  timeoutSeconds: "12",
  retryAttempts: 0,
  enableCache: false,
  maxCachedKeys: "100",
  cacheTtlSeconds: "90",
  backendSummary: local,
}
const configured = { ...service, configEtag: '"cfg1"', configuration }

test("GetKmsConfig returns the redacted legacy view with exact settings and no reusable credentials", () => {
  const value = {
    name: "kms/config",
    provider: "vault-kv2",
    defaultKey: "key/id",
    credentialsConfigured: true,
    etag: '"config-v2"',
    settings: { cacheEnabled: true, cacheMaxKeys: "9007199254740991", cacheTtlSeconds: "0" },
  } as const
  const extended = {
    ...value,
    extra: "private backend detail",
    settings: { ...value.settings, endpoint: "private endpoint" },
  }
  assert.deepEqual(readKmsConfig(extended), {
    backend: "vault-kv2",
    default_key_id: "key/id",
    cache_enabled: true,
    cache_max_keys: Number.MAX_SAFE_INTEGER,
    cache_ttl_seconds: 0,
  })
  for (const changes of [
    { name: "kms" },
    { provider: "other" },
    { provider: "constructor" },
    { defaultKey: " " },
    { credentialsConfigured: null },
    { etag: "plain" },
    { settings: undefined },
    { settings: { ...value.settings, cacheEnabled: "true" } },
    { settings: { ...value.settings, cacheMaxKeys: 100 } },
    { settings: { ...value.settings, cacheMaxKeys: "9007199254740992" } },
    { settings: { ...value.settings, cacheTtlSeconds: "-1" } },
    { settings: { ...value.settings, cacheTtlSeconds: "18446744073709551615" } },
  ]) {
    const invalid = { ...value, ...changes } as Parameters<typeof readKmsConfig>[0]
    assert.throws(() => readKmsConfig(invalid), /Invalid KMS|[Uu]int64/)
  }
})

test("GetKms distinguishes absent configuration, redacted configuration and failure", () => {
  assert.deepEqual(readKms({ ...service, state: "NOT_CONFIGURED", provider: "unknown" }), {
    status: "NotConfigured",
    backend_type: null,
    healthy: null,
    config_summary: null,
  })
  assert.deepEqual(readKms(service), {
    status: "Configured",
    backend_type: "Local",
    healthy: null,
    config_summary: null,
  })
  assert.equal(readKms({ ...service, state: "ERROR" }).status, "Error")
  assert.throws(() => readKms({ ...service, defaultKey: "hidden" }), /Invalid KMS/)
  assert.throws(() => readKms({ ...service, configEtag: '"stale"' }), /Invalid KMS/)
  assert.throws(() => readKms({ ...configured, state: "NOT_CONFIGURED" }), /Invalid KMS/)
})

test("GetKms hydrates each provider with the old form fields and never supplies secret values", () => {
  const summary = readKms(configured).config_summary
  assert.equal(summary?.backend_summary?.has_master_key, false)
  assert.equal(summary?.backend_summary?.file_permissions, undefined)
  for (const [backendSummary, expected] of [
    [local, { backendType: "local", keyDir: "/srv/keys" }],
    [vault, { backendType: "vault-transit", address: vault.address, mountPath: "transit" }],
    [
      { ...vault, backendType: "vault-kv2", kvMount: "v2", keyPathPrefix: "data/keys", namespace: "ops" },
      { backendType: "vault-kv2", kvMount: "v2", keyPathPrefix: "data/keys", namespace: "ops" },
    ],
    [
      { backendType: "aws", region: "us-west-2", endpointUrl: "https://kms.example.test" },
      { backendType: "aws", awsRegion: "us-west-2", awsEndpointUrl: "https://kms.example.test" },
    ],
    [
      { backendType: "static", keyId: "test-key" },
      { backendType: "static", staticKeyId: "test-key" },
    ],
  ] as const) {
    const form = buildFormStateFromStatus(
      readKms({
        ...configured,
        provider: backendSummary.backendType,
        defaultKey: "alias/data",
        configuration: { ...configuration, backendSummary },
      }),
    )
    assert.partialDeepStrictEqual(form, {
      ...expected,
      defaultKeyId: "alias/data",
      timeoutSeconds: "12",
      retryAttempts: "0",
      enableCache: false,
      maxCachedKeys: "100",
      cacheTtlSeconds: "90",
      secretKey: "",
      vaultToken: "",
      caCertPath: "",
      clientCertPath: "",
      clientKeyPath: "",
    })
  }
})

test("GetKms rejects unbound, incomplete or lossy configuration before populating a form", () => {
  for (const changes of [
    { name: "other" },
    { provider: "unsupported" },
    { provider: "aws" },
    { etag: "bad" },
    { configEtag: undefined },
    { configuration: { ...configuration, timeoutSeconds: "9007199254740993" } },
    { configuration: { ...configuration, maxCachedKeys: 0 } },
    { configuration: { ...configuration, retryAttempts: -1 } },
    { configuration: { ...configuration, retryAttempts: 4294967296 } },
    { configuration: { ...configuration, backendSummary: { ...local, hasMasterKey: undefined } } },
    { configuration: { ...configuration, backendSummary: { ...local, filePermissions: "384" } } },
    ...[
      { skipTlsVerify: undefined },
      { hasStoredCredentials: undefined },
      { hasCustomCa: undefined },
      { hasClientIdentity: undefined },
      { address: "https://user@vault.example.test" },
      { address: "https://vault.example.test/?query" },
      { address: "https://vault.example.test/v1/" },
      { address: " https://vault.example.test" },
      { address: "https://vault.example.test/#path" },
      { address: undefined },
      { backendType: "vault-kv2" },
    ].map((patch) => ({
      provider: "backendType" in patch ? patch.backendType : vault.backendType,
      configuration: { ...configuration, backendSummary: { ...vault, ...patch } },
    })),
  ]) {
    // Like JSON.parse, the transport cannot establish any of the schema invariants.
    const value = { ...configured, ...changes } as Parameters<typeof readKms>[0]
    assert.throws(() => readKms(value), /Invalid KMS|[Uu]int64/)
  }
})
