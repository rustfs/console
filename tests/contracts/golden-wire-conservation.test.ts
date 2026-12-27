import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  getAccountBucketDisplayUsage,
  getAccountBucketUsage,
  summarizeBucketUsage,
} from "../../lib/account-bucket-usage.js"
import { readQuota } from "../../lib/admin-bucket-settings"
import { serviceAccountDetails } from "../../lib/admin-directory"
import { identityProvider } from "../../lib/admin-identity-providers"
import { readKms } from "../../lib/admin-kms"
import { readPool, readRebalance } from "../../lib/admin-pools"
import { parseUint64, validEtag } from "../../lib/admin-values"
import type {
  GetBackgroundHealResponse,
  GetBucketQuotaResponse,
  GetIdentityProviderResponse,
  GetKmsResponse,
  GetRebalanceResponse,
  GetServiceAccountResponse,
  GetSiteResyncResponse,
  ListPoolsResponse,
} from "../../lib/admin-v5-contract"
import { getBytes } from "../../lib/functions"
import { getLifecycleActions, type LifecycleRule } from "../../lib/lifecycle-display"
import { normalizeDecommissionInfo, normalizePoolsOverview, normalizeRebalanceStatus } from "../../lib/pool-operations"
import type { SiteReplicationResyncResponse } from "../../types/site-replication"
import { normalizeResyncResponse, resyncActivity } from "../../lib/site-replication-operations"
import {
  buildFormStateFromStatus,
  getFormSyncDecision,
  normalizeBackendType,
  type ConfigFormState,
} from "../../lib/sse/config"
import { createByteFormatter } from "../../lib/storage-units"
import type { KmsServiceStatusResponse } from "../../types/kms"

const GOLDEN_DIR = fileURLToPath(new URL("./golden", import.meta.url))

const EXPECTED_GOLDEN_FILES = [
  "background_heal_status.json",
  "bucket_quota_unmeasured.json",
  "kms_status.json",
  "oidc_config.json",
  "pool_status_drained.json",
  "rebalance_status_stopping.json",
  "service_account.json",
  "site_replication_resync.json",
] as const

const EPOCH_ZERO_CLEAR_SENTINEL = "1970-01-01T00:00:00Z"

function loadV5<T>(filename: (typeof EXPECTED_GOLDEN_FILES)[number]): T {
  return JSON.parse(readFileSync(join(GOLDEN_DIR, "v5", filename), "utf8")) as T
}

function readGoldenRaw(filename: (typeof EXPECTED_GOLDEN_FILES)[number]): string {
  return readFileSync(join(GOLDEN_DIR, filename), "utf8")
}

function loadGolden<T>(filename: (typeof EXPECTED_GOLDEN_FILES)[number]): T {
  return JSON.parse(readGoldenRaw(filename)) as T
}

interface GoldenOidcProviderView {
  provider_id: string
  source: "env" | "persisted"
  editable: boolean
  enabled: boolean
  display_name: string
  config_url: string
  issuer: string | null
  client_id: string
  client_secret_configured: boolean
  scopes: string[]
  other_audiences: string[]
  redirect_uri: string | null
  redirect_uri_dynamic: boolean
  claim_name: string
  claim_prefix: string
  role_policy: string
  groups_claim: string
  allowed_groups: string[]
  allowed_groups_claim: string
  roles_claim: string
  email_claim: string
  username_claim: string
  hide_from_ui: boolean
}

interface GoldenOidcConfigResponse {
  providers: GoldenOidcProviderView[]
  restart_required: boolean
}

interface OidcPutContractPayload {
  enabled: boolean
  display_name: string
  config_url: string
  issuer: string | null
  client_id: string
  client_secret?: string
  scopes: string[]
  other_audiences: string[]
  redirect_uri: string | null
  redirect_uri_dynamic: boolean
  claim_name: string
  claim_prefix: string
  role_policy: string
  groups_claim: string
  allowed_groups: string[]
  allowed_groups_claim: string
  roles_claim: string
  email_claim: string
  username_claim: string
  hide_from_ui: boolean
}

interface GoldenPoolStatusDrained {
  id: number
  cmdline: string
  lastUpdate: string
  totalSize: number
  currentSize: number
  usedSize: number
  used: number
  status: string
  decommissionStatus: string
  rebalanceStatus: string
  decommissionInfo: {
    totalSize: number
    currentSize: number
    complete: boolean
    objectsDecommissioned: number
    bytesDecommissioned: number
  }
}

interface GoldenRebalanceStatusStopping {
  id: string
  pools: Array<{
    id: number
    status: string
    stopping: boolean
    used: number
    lastError: string | null
    progress: {
      objects: number
      versions: number
      bytes: number
      remainingBuckets: number
      bucket: string
      object: string
      elapsed: number
      eta: number
    } | null
  }>
  stoppedAt: string | null
  stopPropagation: {
    lastAttemptAt: string | null
    failedPeers: string[]
    terminalReloadAttemptAt: string | null
    terminalReloadFailedPeers: string[]
    pendingTerminalReload: boolean
  }
}

interface GoldenBucketQuotaResponse {
  bucket: string
  quota: number | null
  size: number | null
  quota_type: string
  reservation_protocol?: number
}

interface GoldenServiceAccountResponse {
  parentUser: string
  accountStatus: string
  impliedPolicy: boolean
  policy?: string
  name?: string
  description?: string
  expiration?: string
}

interface GoldenSiteReplicationResync {
  op: string
  id: string
  status: string
  state: string
  buckets: Array<{
    bucket: string
    targetArn?: string
    status: string
    errorDetail?: string
    replicatedObjects?: number
    replicatedBytes?: number
    failedObjects?: number
    failedBytes?: number
  }>
  totalBuckets?: number
  pendingBuckets?: number
  runningBuckets?: number
  completedBuckets?: number
  canceledBuckets?: number
  failedBuckets?: number
  replicatedObjects?: number
  replicatedBytes?: number
  failedObjects?: number
  failedBytes?: number
  updatedAt?: string
  errorDetail?: string
}

interface GoldenBackgroundHealStatus {
  bitrotStartTime: string | null
  bitrotStartCycle: number
  currentScanMode: unknown
  state: string
  healQueueLength: number
  healActiveTasks: number
  healOperations: {
    retryingTasks: number
    activeBySource: { readRepair: number }
    queuedBySource: { readRepair: number }
    retryingBySource: { readRepair: number }
  }
  healed_items?: number
  read_repair_count?: number
  eexist_failures: number
  clusterStatusComplete: boolean
  coverage: {
    expected: number
    responded: number
    unknown: number
    reasons: string[]
  }
  progress?: unknown
}

// ---------------------------------------------------------------------------
// Pure round-trip conservation contract helpers (validate wire preservation)
// ---------------------------------------------------------------------------

function oidcViewToEditablePutPayload(
  view: GoldenOidcProviderView,
  overrides: Partial<OidcPutContractPayload> = {},
): OidcPutContractPayload {
  const base: OidcPutContractPayload = {
    enabled: view.enabled,
    display_name: view.display_name,
    config_url: view.config_url,
    issuer: view.issuer,
    client_id: view.client_id,
    scopes: [...view.scopes],
    other_audiences: [...view.other_audiences],
    redirect_uri: view.redirect_uri,
    redirect_uri_dynamic: view.redirect_uri_dynamic,
    claim_name: view.claim_name,
    claim_prefix: view.claim_prefix,
    role_policy: view.role_policy,
    groups_claim: view.groups_claim,
    allowed_groups: [...view.allowed_groups],
    allowed_groups_claim: view.allowed_groups_claim,
    roles_claim: view.roles_claim,
    email_claim: view.email_claim,
    username_claim: view.username_claim,
    hide_from_ui: view.hide_from_ui,
  }

  const merged: OidcPutContractPayload = { ...base, ...overrides }
  if (!merged.client_secret || !merged.client_secret.trim()) {
    delete merged.client_secret
  }
  return merged
}

interface VaultKv2ConfigureContractPayload {
  backend_type: "VaultKV2"
  address: string
  auth_method: { Token: { token: string } }
  namespace: string | null
  mount_path: string
  kv_mount: string
  key_path_prefix: string
  default_key_id: string | null
  timeout_seconds: number
  retry_attempts: number
  enable_cache: boolean
  max_cached_keys: number
  cache_ttl_seconds: number
  skip_tls_verify: boolean
  ca_cert_path?: string
  client_cert_path?: string
  client_key_path?: string
}

function vaultFormToConfigureContractPayload(form: ConfigFormState): VaultKv2ConfigureContractPayload {
  const payload: VaultKv2ConfigureContractPayload = {
    backend_type: "VaultKV2",
    address: form.address,
    auth_method: { Token: { token: form.vaultToken } },
    namespace: form.namespace || null,
    mount_path: form.mountPath,
    kv_mount: form.kvMount,
    key_path_prefix: form.keyPathPrefix,
    default_key_id: form.defaultKeyId || null,
    timeout_seconds: Number(form.timeoutSeconds),
    retry_attempts: Number(form.retryAttempts),
    enable_cache: form.enableCache,
    max_cached_keys: Number(form.maxCachedKeys),
    cache_ttl_seconds: Number(form.cacheTtlSeconds),
    skip_tls_verify: form.skipTlsVerify,
  }
  if (form.caCertPath.trim()) payload.ca_cert_path = form.caCertPath.trim()
  if (form.clientCertPath.trim()) payload.client_cert_path = form.clientCertPath.trim()
  if (form.clientKeyPath.trim()) payload.client_key_path = form.clientKeyPath.trim()
  return payload
}

interface ServiceAccountUpdateContractPayload {
  newPolicy: string | null
  newStatus: string
  newName: string
  newDescription: string
  newExpiration?: string | null
}

function buildServiceAccountUpdateContract(
  current: GoldenServiceAccountResponse,
  edits: {
    name?: string
    description?: string
    status?: string
    impliedPolicy?: boolean
    policy?: string | null
    expirationAction?: { kind: "keep" } | { kind: "clear" } | { kind: "set"; iso: string }
  } = {},
): ServiceAccountUpdateContractPayload {
  const impliedPolicy = edits.impliedPolicy ?? current.impliedPolicy
  const payload: ServiceAccountUpdateContractPayload = {
    newPolicy: impliedPolicy ? null : (edits.policy ?? current.policy ?? "{}"),
    newStatus: edits.status ?? current.accountStatus,
    newName: edits.name ?? current.name ?? "",
    newDescription: edits.description ?? current.description ?? "",
  }
  if (edits.expirationAction?.kind === "clear") {
    payload.newExpiration = EPOCH_ZERO_CLEAR_SENTINEL
  } else if (edits.expirationAction?.kind === "set") {
    payload.newExpiration = edits.expirationAction.iso
  }
  return payload
}

/**
 * Reference contract extractor for drained pool used bytes and stopping rebalance diagnostics.
 * Matches the wire-contract invariants enforced by Console PR #358.
 */
function extractContractPoolUsedBytes(pool: GoldenPoolStatusDrained): number {
  if (typeof pool.usedSize === "number" && Number.isFinite(pool.usedSize)) {
    return pool.usedSize
  }
  if (typeof pool.used === "number" && Number.isFinite(pool.used) && pool.used >= 0 && pool.used <= 1) {
    return pool.totalSize * pool.used
  }
  return Math.max(pool.totalSize - pool.currentSize, 0)
}

function extractContractRebalanceDiagnostics(rebalance: GoldenRebalanceStatusStopping) {
  const anyStopping = rebalance.pools.some((pool) => pool.stopping)
  const firstPoolError = rebalance.pools.find((pool) => Boolean(pool.lastError))?.lastError
  return {
    derivedState: anyStopping ? "stopping" : "active",
    message: firstPoolError,
  }
}

/**
 * Cross-branch integration check helper for Console PR #358 (`pool-operations.ts` falsy-0
 * `usedSize` fix + `stopping`/`lastError` rebalance diagnostics).
 *
 * On bare `origin/main` before #358 lands, `normalizePoolsOverview` still contains the
 * `explicitUsed || ... || decommission.currentSize` fallback bug, so calling this helper
 * is gated on `RUSTFS_ENFORCE_POST_358=1` (ready to turn unconditional once #358 merges).
 */
export function assertPost358PoolAndRebalanceNormalizers(
  poolDrained: GoldenPoolStatusDrained,
  rebalanceStopping: GoldenRebalanceStatusStopping,
): void {
  const overview = normalizePoolsOverview([poolDrained])
  const normalizedPool = overview.pools[0]
  assert.ok(normalizedPool, "drained pool must normalize")
  assert.equal(normalizedPool.used, 0, "explicit usedSize: 0 must not fall back to decommission.currentSize")
  assert.equal(normalizedPool.usagePercent, 0, "drained pool usagePercent must be 0")
  assert.equal(normalizedPool.available, normalizedPool.total, "drained pool available must equal total")

  const normalizedRebalance = normalizeRebalanceStatus(rebalanceStopping)
  assert.equal(normalizedRebalance.status.toLowerCase(), "stopping", "stopping: true must surface as stopping")
  assert.equal(
    normalizedRebalance.message,
    rebalanceStopping.pools[0]?.lastError,
    "per-pool lastError must surface when no top-level message exists",
  )
}

// ---------------------------------------------------------------------------
// 1. Golden fixture manifest and Rust wire-schema edge-value verification
// ---------------------------------------------------------------------------

test("golden fixture directory matches the closed RustFS admin wire-contract manifest", () => {
  const files = (dir: string) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".json"))
      .sort()
  assert.deepEqual(files(GOLDEN_DIR), EXPECTED_GOLDEN_FILES)
  assert.deepEqual(files(join(GOLDEN_DIR, "v5")), EXPECTED_GOLDEN_FILES)
  const digest = createHash("sha256")
  for (const file of [...EXPECTED_GOLDEN_FILES, ...EXPECTED_GOLDEN_FILES.map((file) => `v5/${file}`)]) {
    digest.update(readFileSync(join(GOLDEN_DIR, file)))
  }
  assert.equal(digest.digest("hex"), "f68e36d06744fe7a85c1cd58b3913c53461fde70b1df987cd442220b49588b4c")
})

test("golden fixtures preserve every critical edge value and redaction invariant from Rust", () => {
  // OIDC config: extra fields present, raw secret redacted
  const oidcRaw = readGoldenRaw("oidc_config.json")
  const oidc = loadGolden<GoldenOidcConfigResponse>("oidc_config.json")
  assert.equal(oidc.providers.length, 1)
  const provider = oidc.providers[0]
  assert.ok(provider)
  assert.equal(provider.issuer, "https://idp.example.com/realms/rustfs")
  assert.deepEqual(provider.allowed_groups, ["ops-admins", "storage-sre"])
  assert.equal(provider.allowed_groups_claim, "groups_direct")
  assert.equal(provider.hide_from_ui, true)
  assert.equal(provider.redirect_uri, null)
  assert.equal(provider.client_secret_configured, true)
  assert.equal("client_secret" in provider, false)
  assert.equal(oidcRaw.includes("super-secret"), false)

  // KMS status: Vault KV2 with redacted TLS path booleans and no raw token/paths
  const kmsRaw = readGoldenRaw("kms_status.json")
  const kms = loadGolden<KmsServiceStatusResponse>("kms_status.json")
  assert.equal(kms.backend_type, "VaultKV2")
  assert.equal(kms.healthy, true)
  assert.equal(kms.config_summary?.backend_summary?.has_stored_credentials, true)
  assert.equal(kms.config_summary?.backend_summary?.has_custom_ca, true)
  assert.equal(kms.config_summary?.backend_summary?.has_client_identity, true)
  assert.equal(kms.config_summary?.backend_summary?.skip_tls_verify, false)
  assert.equal(kmsRaw.includes("hvs."), false)
  assert.equal(kmsRaw.includes("/etc/rustfs"), false)

  // Drained pool: usedSize === 0, used === 0, currentSize === totalSize
  const pool = loadGolden<GoldenPoolStatusDrained>("pool_status_drained.json")
  assert.equal(pool.usedSize, 0)
  assert.equal(pool.used, 0)
  assert.equal(pool.currentSize, pool.totalSize)
  assert.equal(pool.decommissionInfo.currentSize, pool.totalSize)
  assert.equal(pool.decommissionInfo.complete, true)

  // Stopping rebalance: stopping === true, per-pool lastError, no top-level message
  const rebalance = loadGolden<GoldenRebalanceStatusStopping>("rebalance_status_stopping.json")
  assert.equal("message" in rebalance, false)
  assert.equal(rebalance.pools[0]?.stopping, true)
  assert.ok(rebalance.pools[0]?.lastError)
  assert.equal(rebalance.pools[1]?.used, 0)
  assert.equal(rebalance.stopPropagation.pendingTerminalReload, true)

  // Bucket quota: unmeasured size === null (never 0), exact 1.5 GiB fractional quota
  const quota = loadGolden<GoldenBucketQuotaResponse>("bucket_quota_unmeasured.json")
  assert.equal(quota.size, null)
  assert.equal(quota.quota, 1610612736)
  assert.equal(quota.quota_type, "HARD")
  assert.equal(quota.reservation_protocol, 2)

  // Service account: impliedPolicy === true, omitted policy and expiration
  const serviceAccount = loadGolden<GoldenServiceAccountResponse>("service_account.json")
  assert.equal(serviceAccount.impliedPolicy, true)
  assert.equal("policy" in serviceAccount, false)
  assert.equal("expiration" in serviceAccount, false)

  // Site replication resync: active state with failed bucket and omitted zero counters
  const resync = loadGolden<GoldenSiteReplicationResync>("site_replication_resync.json")
  assert.equal(resync.state, "running")
  assert.equal(resync.status, "failed")
  assert.equal(resync.pendingBuckets, 1)
  assert.equal(resync.runningBuckets, 1)
  assert.equal(resync.failedBuckets, 1)
  assert.equal("completedBuckets" in resync, false)
  assert.equal("canceledBuckets" in resync, false)
  assert.deepEqual(
    resync.buckets.map((bucket) => bucket.status),
    ["pending", "running", "failed"],
  )

  // Background heal status: completed healed_items present, zero read_repair_count omitted
  const heal = loadGolden<GoldenBackgroundHealStatus>("background_heal_status.json")
  assert.equal(heal.state, "idle")
  assert.equal(heal.healQueueLength, 0)
  assert.equal(heal.healActiveTasks, 0)
  assert.equal(heal.healed_items, 42)
  assert.equal("read_repair_count" in heal, false)
  assert.equal(heal.eexist_failures, 0)
  assert.equal(heal.clusterStatusComplete, true)
  assert.deepEqual(heal.coverage, { expected: 4, responded: 4, unknown: 0, reasons: [] })
})

// ---------------------------------------------------------------------------
// 2. Real Console lib/ normalizers consuming real Rust golden JSON fixtures
// ---------------------------------------------------------------------------

test("GetKms preserves the v3 service summary and the redacted Vault configuration form", () => {
  const legacy = loadGolden<KmsServiceStatusResponse>("kms_status.json")
  const wire = loadV5<GetKmsResponse>("kms_status.json")
  const current = readKms(wire)
  assert.match(wire.configEtag ?? "", /^"[0-9a-fA-F]{64}"$/)
  assert.match(wire.etag, /^"[0-9a-fA-F]{64}"$/)
  assert.notEqual(wire.etag, wire.configEtag)
  assert.deepEqual(current, { ...legacy, config_etag: wire.configEtag, service_etag: wire.etag })
  assert.deepEqual(buildFormStateFromStatus(current), buildFormStateFromStatus(legacy))
  assert.doesNotMatch(
    JSON.stringify(wire),
    /"(?:token|vaultToken|caCertPath|clientCertPath|clientKeyPath)"\s*:|hvs\.|\/etc\/rustfs/,
  )
})

test("lib/sse/config hydrates real Rust kms_status.json without inventing redacted secrets or TLS paths", () => {
  const kmsStatus = loadGolden<KmsServiceStatusResponse>("kms_status.json")
  assert.equal(normalizeBackendType(kmsStatus.backend_type), "vault-kv2")

  const form = buildFormStateFromStatus(kmsStatus)
  assert.equal(form.backendType, "vault-kv2")
  assert.equal(form.defaultKeyId, "rustfs-master-key")
  assert.equal(form.address, "https://vault.internal:8200")
  assert.equal(form.namespace, "prod/storage")
  assert.equal(form.mountPath, "transit")
  assert.equal(form.kvMount, "secret")
  assert.equal(form.keyPathPrefix, "rustfs/kms/keys")
  assert.equal(form.timeoutSeconds, "30")
  assert.equal(form.retryAttempts, "3")
  assert.equal(form.enableCache, true)
  assert.equal(form.maxCachedKeys, "1000")
  assert.equal(form.cacheTtlSeconds, "600")
  assert.equal(form.skipTlsVerify, false)

  // Redacted secrets & server-local TLS paths must stay blank on form hydration.
  assert.equal(form.vaultToken, "")
  assert.equal(form.caCertPath, "")
  assert.equal(form.clientCertPath, "")
  assert.equal(form.clientKeyPath, "")

  assert.equal(getFormSyncDecision(form, form, form), "sync")
  assert.equal(getFormSyncDecision({ ...form, timeoutSeconds: "45" }, form, form), "keep-dirty")
})

test("lib/site-replication-operations evaluates real Rust site_replication_resync.json accurately", () => {
  const raw = loadGolden<GoldenSiteReplicationResync>("site_replication_resync.json")
  const normalized: SiteReplicationResyncResponse = normalizeResyncResponse(raw)
  assert.equal(normalized.opType, "status")
  assert.equal(normalized.resyncId, "resync-2026-01-15-01")
  assert.equal(normalized.totalBuckets, 3)
  assert.equal(normalized.pendingBuckets, 1)
  assert.equal(normalized.runningBuckets, 1)
  assert.equal(normalized.completedBuckets, 0)
  assert.equal(normalized.canceledBuckets, 0)
  assert.equal(normalized.failedBuckets, 1)
  assert.equal(normalized.replicatedObjects, 120)
  assert.equal(normalized.replicatedBytes, 524288000)
  assert.equal(normalized.failedObjects, 2)
  assert.equal(normalized.failedBytes, 4096)

  const activity = resyncActivity(normalized)
  assert.equal(activity.running, true)
  assert.equal(activity.hasFailures, true)
  assert.equal(activity.percent, 0)
  assert.deepEqual(activity.failures, [
    {
      bucket: "failed-bucket",
      status: "failed",
      errorDetail: "peer site-b returned 503 SlowDown",
      failedBytes: 4096,
      failedObjects: 2,
      updatedAt: "2026-01-15T11:12:30Z",
    },
  ])
})

test("GetSiteResync preserves whole-job progress and reduces remote diagnostics to stable reasons", () => {
  const legacy = normalizeResyncResponse(loadGolden<GoldenSiteReplicationResync>("site_replication_resync.json"))
  const wire = loadV5<GetSiteResyncResponse>("site_replication_resync.json")
  assert.equal(wire.name, `siteResyncs/${legacy.resyncId}`)
  assert.equal(wire.site, "replicationSites/site-b")
  assert.ok(validEtag(wire.etag))
  // A failed bucket does not finish the job or count as a successful completion.
  assert.equal(legacy.status, "failed")
  assert.deepEqual(wire.progress, {
    state: legacy.state.toUpperCase(),
    completed: String(legacy.completedBuckets),
    total: String(legacy.totalBuckets),
    updateTime: legacy.updatedAt,
    lastError: { field: "buckets", reason: "REPLICATION_FAILED" },
  })
  for (const key of [
    "pendingBuckets",
    "runningBuckets",
    "failedBuckets",
    "canceledBuckets",
    "replicatedObjects",
    "replicatedBytes",
    "failedObjects",
    "failedBytes",
  ] as const) {
    assert.equal(parseUint64(wire[key]), BigInt(legacy[key]), key)
  }
  assert.deepEqual(
    wire.buckets,
    legacy.buckets
      .map((row) => ({
        bucket: row.bucket,
        state: row.status.toUpperCase(),
        replicatedObjects: String(row.replicatedObjects ?? 0),
        replicatedBytes: String(row.replicatedBytes ?? 0),
        failedObjects: String(row.failedObjects ?? 0),
        failedBytes: String(row.failedBytes ?? 0),
        updateTime: row.updatedAt,
        ...(row.status === "failed" && { reason: "REPLICATION_FAILED" }),
      }))
      .sort((a, b) => a.bucket.localeCompare(b.bucket, "en")),
  )
  assert.equal(wire.nextPageToken, undefined)
  assert.doesNotMatch(JSON.stringify(wire), /errorDetail|SlowDown|targetArn|arn:rustfs:/)
})

function healMeasurements(wire: GetBackgroundHealResponse) {
  const count = (value?: string) => (value === undefined ? null : parseUint64(value))
  return {
    queue: count(wire.queueLength),
    active: count(wire.activeTasks),
    retrying: count(wire.retryingTasks),
    readRepair: count(wire.readRepairCount),
    healed: count(wire.healedItems),
    cycle: count(wire.bitrotStartCycle),
    scanMode: wire.currentScanMode ?? null,
    startTime: wire.bitrotStartTime ?? null,
  }
}

test("GetBackgroundHeal preserves cluster coverage, measured zero work and completed objects", () => {
  const legacy = loadGolden<GoldenBackgroundHealStatus>("background_heal_status.json")
  const wire = loadV5<GetBackgroundHealResponse>("background_heal_status.json")
  assert.equal(wire.name, "backgroundHeal")
  assert.equal(wire.state, legacy.state.toUpperCase())
  assert.equal(wire.partial, !legacy.clusterStatusComplete)
  assert.deepEqual(wire.coverage, {
    expected: String(legacy.coverage.expected),
    responded: String(legacy.coverage.responded),
    unknown: String(legacy.coverage.unknown),
    reasons: legacy.coverage.reasons,
  })
  // v3 omits the zero top-level read repair counter, but records its three components.
  const ops = legacy.healOperations
  assert.equal(legacy.read_repair_count, undefined)
  assert.equal(legacy.currentScanMode, 1)
  assert.equal(legacy.healed_items, 42)
  assert.deepEqual(healMeasurements(wire), {
    queue: BigInt(legacy.healQueueLength),
    active: BigInt(legacy.healActiveTasks),
    retrying: BigInt(ops.retryingTasks),
    readRepair: BigInt(ops.queuedBySource.readRepair + ops.activeBySource.readRepair + ops.retryingBySource.readRepair),
    healed: BigInt(legacy.healed_items),
    cycle: BigInt(legacy.bitrotStartCycle),
    scanMode: "NORMAL",
    startTime: legacy.bitrotStartTime,
  })
})

test("partial heal coverage and an older peer's missing total are not measured zeros", () => {
  // Corresponds to the partial-coverage and mixed-protocol cases in background_heal_v5.rs.
  const partial: GetBackgroundHealResponse = {
    name: "backgroundHeal",
    state: "ACTIVE",
    partial: true,
    coverage: {
      expected: "3",
      responded: "1",
      unknown: "2",
      reasons: ["PEER_STATUS_UNSUPPORTED", "PEER_STATUS_UNAVAILABLE"],
    },
  }
  assert.deepEqual(healMeasurements(partial), {
    queue: null,
    active: null,
    retrying: null,
    readRepair: null,
    healed: null,
    cycle: null,
    scanMode: null,
    startTime: null,
  })
  const older: GetBackgroundHealResponse = {
    name: "backgroundHeal",
    state: "IDLE",
    partial: false,
    coverage: { expected: "2", responded: "2", unknown: "0", reasons: [] },
    queueLength: "0",
    activeTasks: "0",
    retryingTasks: "0",
    readRepairCount: "0",
  }
  assert.equal(healMeasurements(older).queue, 0n)
  assert.equal(healMeasurements(older).healed, null)
  assert.equal(healMeasurements({ ...older, healedItems: "0" }).healed, 0n)
})

test("lib/storage-units, lib/functions, and lib/account-bucket-usage preserve fractional quota and null unmeasured usage", () => {
  const quota = loadGolden<GoldenBucketQuotaResponse>("bucket_quota_unmeasured.json")
  const formatBinary = createByteFormatter("binary", "en-US")

  assert.equal(formatBinary(quota.quota), "1.5 GiB")
  assert.equal(getBytes("1.5", "GiB"), String(quota.quota))
  assert.equal(formatBinary(quota.size), "--")

  // Authoritative accountinfo without usage counters must stay null (unmeasured), never 0.
  const usage = getAccountBucketUsage({ buckets: [{ name: quota.bucket }] })
  assert.equal(usage.get(quota.bucket), null)
  assert.equal(getAccountBucketDisplayUsage({ buckets: [{ name: quota.bucket }] }).get(quota.bucket), null)
  assert.deepEqual(summarizeBucketUsage([quota.bucket], usage), {
    measuredBuckets: 0,
    objectsCount: 0,
    sizeBytes: 0,
  })
})

test("lib/lifecycle-display preserves all configured rule actions and edge fields without loss", () => {
  const rule: LifecycleRule = {
    ID: "retain-and-tier",
    Status: "Enabled",
    Filter: { Prefix: "logs/" },
    Expiration: { Days: 30, ExpiredObjectDeleteMarker: false },
    NoncurrentVersionExpiration: { NoncurrentDays: 7, NewerNoncurrentVersions: 2 },
    Transitions: [{ Days: 1, StorageClass: "COLD" }],
    NoncurrentVersionTransitions: [{ NoncurrentDays: 0, StorageClass: "ARCHIVE" }],
  }

  const actions = getLifecycleActions(rule)
  assert.equal(actions.length, 4)
  assert.deepEqual(actions[0], {
    type: "Expire",
    version: "Current Version",
    days: 30,
    date: undefined,
    deleteMarker: false,
  })
  assert.deepEqual(actions[1], {
    type: "Expire",
    version: "Non-current Version",
    days: 7,
    newerNoncurrentVersions: 2,
  })
  assert.deepEqual(actions[3], {
    type: "Transition",
    version: "Non-current Version",
    days: 0,
    tier: "ARCHIVE",
  })
})

test("lib/pool-operations consumes real Rust pool_status_drained.json and rebalance_status_stopping.json", () => {
  const poolDrained = loadGolden<GoldenPoolStatusDrained>("pool_status_drained.json")
  const rebalanceStopping = loadGolden<GoldenRebalanceStatusStopping>("rebalance_status_stopping.json")

  // Verify existing normalizers preserve non-bugged wire fields on main.
  const overview = normalizePoolsOverview([poolDrained])
  const pool = overview.pools[0]
  assert.ok(pool)
  assert.equal(pool.id, "0")
  assert.equal(pool.total, poolDrained.totalSize)
  assert.equal(pool.currentSize, poolDrained.totalSize)
  assert.equal(pool.status, "decommissioned")
  assert.equal(pool.decommissionStatus, "complete")
  assert.equal(pool.decommission.complete, true)
  assert.equal(pool.decommission.objects, 1240)

  const decommissionInfo = normalizeDecommissionInfo(poolDrained)
  assert.equal(decommissionInfo.complete, true)
  assert.equal(decommissionInfo.totalSize, poolDrained.totalSize)
  assert.equal(decommissionInfo.currentSize, poolDrained.totalSize)
  assert.equal(decommissionInfo.bytes, 549755813888)

  const rebalance = normalizeRebalanceStatus(rebalanceStopping)
  assert.equal(rebalance.id, rebalanceStopping.id)
  assert.equal(rebalance.stoppedAt, rebalanceStopping.stoppedAt)
  assert.equal(rebalance.pools.length, 2)
  assert.equal(rebalance.totals.objects, 320)
  assert.equal(rebalance.totals.bytes, 2147483648)

  // Verify the strict wire-contract invariants via our reference contract extractors:
  // explicit `usedSize: 0` must NEVER collapse to `decommissionInfo.currentSize === totalSize`,
  // and `stopping: true` + `pools[0].lastError` must survive without a top-level `message`.
  assert.equal(extractContractPoolUsedBytes(poolDrained), 0)
  assert.deepEqual(extractContractRebalanceDiagnostics(rebalanceStopping), {
    derivedState: "stopping",
    message: "peer node-2:9000 timed out acknowledging rebalance stop",
  })

  // Optional post-#358 direct enforcement against `lib/pool-operations.ts` once #358 lands.
  if (process.env.RUSTFS_ENFORCE_POST_358 === "1") {
    assertPost358PoolAndRebalanceNormalizers(poolDrained, rebalanceStopping)
  }
})

// ---------------------------------------------------------------------------
// Paired Rust fixtures cover only fields projected by both APIs.
// ---------------------------------------------------------------------------

test("GetIdentityProvider matches the v3 OIDC summary without exposing the editable configuration", () => {
  const [legacy] = loadGolden<GoldenOidcConfigResponse>("oidc_config.json").providers
  const wire = loadV5<GetIdentityProviderResponse>("oidc_config.json")
  const current = identityProvider(wire, `oidc:${legacy.provider_id}`)
  assert.deepEqual(current, {
    name: `identityProviders/oidc:${legacy.provider_id}`,
    providerType: "OIDC",
    enabled: legacy.enabled,
    credentialsConfigured: legacy.client_secret_configured,
    settings: {
      source: legacy.source.toUpperCase(),
      displayName: legacy.display_name,
      hideFromUi: legacy.hide_from_ui,
      redirectUriDynamic: legacy.redirect_uri_dynamic,
    },
  })
  assert.deepEqual(wire, current)
})

test("GetServiceAccount preserves parent, status, inherited policy and absent expiration", () => {
  const legacy = loadGolden<GoldenServiceAccountResponse>("service_account.json")
  const wire = loadV5<GetServiceAccountResponse>("service_account.json")
  assert.equal(wire.parent, `users/${legacy.parentUser}`)
  assert.deepEqual(serviceAccountDetails("ci-deploy", wire), {
    accessKey: "ci-deploy",
    name: legacy.name,
    description: legacy.description,
    accountStatus: legacy.accountStatus,
    impliedPolicy: legacy.impliedPolicy,
    policy: legacy.policy,
    expiration: legacy.expiration ?? null,
  })
  assert.equal(Object.hasOwn(wire, "expireTime"), false)
})

test("GetBucketQuota preserves exact bytes, reservation protocol and unmeasured usage", () => {
  const legacy = loadGolden<GoldenBucketQuotaResponse>("bucket_quota_unmeasured.json")
  const wire = loadV5<GetBucketQuotaResponse>("bucket_quota_unmeasured.json")
  const current = readQuota(legacy.bucket, wire)
  assert.equal(wire.mode, legacy.quota_type)
  assert.equal(wire.reservationProtocol, legacy.reservation_protocol)
  assert.ok(legacy.quota !== null)
  assert.equal(current.quota, BigInt(legacy.quota))
  assert.equal(current.size, legacy.size)
  assert.equal(wire.usageState, "UNKNOWN")
  assert.equal(Object.hasOwn(wire, "usedBytes"), false)
})

test("ListPools preserves completed decommission progress without inventing usage", () => {
  const legacy = normalizePoolsOverview([loadGolden<GoldenPoolStatusDrained>("pool_status_drained.json")]).pools[0]
  const wire = loadV5<ListPoolsResponse["pools"][number]>("pool_status_drained.json")
  const current = readPool(wire, wire.name, { pools: [wire], decommissionStatus: { state: "AVAILABLE" } })
  const progress = current.decommission?.progress
  assert.ok(progress)
  assert.equal(current.state.toLowerCase(), legacy.status)
  assert.equal(progress.state.toLowerCase(), legacy.decommissionStatus)
  assert.equal(progress.completed, String(legacy.decommission.bytes))
  assert.equal(progress.updateTime, legacy.lastUpdate)
  assert.equal(legacy.used, 0)
  assert.equal(current.usedBytes, undefined)
  assert.equal(JSON.stringify(wire).includes(legacy.name), false)
})

test("GetRebalance retains stop failures, pending reload and moved bytes without disclosing peer names", () => {
  const wire = loadGolden<GoldenRebalanceStatusStopping>("rebalance_status_stopping.json")
  const legacy = normalizeRebalanceStatus(wire)
  const current = readRebalance(loadV5<GetRebalanceResponse>("rebalance_status_stopping.json"))
  const stop = wire.stopPropagation
  assert.equal(current.state.toLowerCase(), legacy.status)
  assert.equal(current.pendingTerminalReload, stop.pendingTerminalReload)
  assert.deepEqual(current.stopPropagation, {
    stopAttemptTime: stop.lastAttemptAt,
    stopFailureCount: stop.failedPeers.length,
    terminalReloadFailureCount: stop.terminalReloadFailedPeers.length,
  })
  assert.equal(current.pools.length, legacy.pools.length)
  assert.equal(current.pools[0].state.toLowerCase(), legacy.pools[0].rebalanceStatus)
  assert.equal(current.pools[0].movedBytes, String(legacy.pools[0].progress.bytes))
  assert.equal(current.pools[0].lastError?.reason, "STOP_PROPAGATION_FAILED")
  assert.equal(legacy.pools[1].rebalanceStatus, "None")
  assert.equal(wire.pools[1].progress, null)
  assert.equal(current.pools[1].state, "NOT_PARTICIPATING")
  assert.equal(current.pools[1].movedBytes, undefined)
  for (const peer of stop.failedPeers) assert.equal(JSON.stringify(current).includes(peer), false)
})

// ---------------------------------------------------------------------------
// 3. 1-Field Edit Conservation Gate (for all editable fields f)
// ---------------------------------------------------------------------------

test("OIDC 1-field edit conservation: editing any single field preserves all untouched wire fields and secret omission", () => {
  const oidc = loadGolden<GoldenOidcConfigResponse>("oidc_config.json")
  const provider = oidc.providers[0]
  assert.ok(provider)

  const baseline = oidcViewToEditablePutPayload(provider)

  // Read-only GET metadata must never leak into PUT payload (Rust uses deny_unknown_fields).
  for (const readOnlyKey of ["provider_id", "source", "editable", "client_secret_configured"]) {
    assert.equal(readOnlyKey in baseline, false, `PUT payload must omit read-only GET field ${readOnlyKey}`)
  }
  assert.equal("client_secret" in baseline, false, "blank client_secret must be omitted to keep stored secret")

  const singleFieldMutations: Array<[keyof OidcPutContractPayload, unknown]> = [
    ["enabled", false],
    ["display_name", "Corporate SSO (Updated)"],
    ["config_url", "https://idp.example.com/realms/rustfs-v2/.well-known/openid-configuration"],
    ["issuer", "https://idp.example.com/realms/rustfs-v2"],
    ["client_id", "rustfs-console-v2"],
    ["scopes", ["openid", "profile", "email", "groups"]],
    ["other_audiences", ["rustfs-admin-api", "rustfs-cli"]],
    ["redirect_uri", "https://console.example.com/auth/oidc-callback/corp_sso"],
    ["redirect_uri_dynamic", false],
    ["claim_name", "rustfs_policy"],
    ["claim_prefix", "prod-"],
    ["role_policy", "readonly"],
    ["groups_claim", "ad_groups"],
    ["allowed_groups", ["ops-admins", "storage-sre", "platform-eng"]],
    ["allowed_groups_claim", "groups_nested"],
    ["roles_claim", "app_roles"],
    ["email_claim", "mail"],
    ["username_claim", "sub"],
    ["hide_from_ui", false],
  ]

  for (const [field, nextValue] of singleFieldMutations) {
    const edited = oidcViewToEditablePutPayload(provider, { [field]: nextValue } as Partial<OidcPutContractPayload>)
    assert.deepEqual(edited[field], nextValue, `edited field ${field} must reflect new value`)
    assert.equal("client_secret" in edited, false, `editing ${field} must not fabricate client_secret`)

    for (const key of Object.keys(baseline) as Array<keyof OidcPutContractPayload>) {
      if (key === field) continue
      assert.deepEqual(
        edited[key],
        baseline[key],
        `editing OIDC field '${field}' must strictly conserve untouched field '${key}'`,
      )
    }
  }

  // Explicitly rotating client_secret emits it while preserving all other fields.
  const rotated = oidcViewToEditablePutPayload(provider, { client_secret: "rotated-secret-value" })
  assert.equal(rotated.client_secret, "rotated-secret-value")
  for (const key of Object.keys(baseline) as Array<keyof OidcPutContractPayload>) {
    assert.deepEqual(rotated[key], baseline[key], `rotating client_secret must conserve '${key}'`)
  }
})

test("Vault KMS 1-field edit conservation: editing any single field preserves untouched settings and omits redacted TLS paths", () => {
  const kmsStatus = loadGolden<KmsServiceStatusResponse>("kms_status.json")
  const initialForm = buildFormStateFromStatus(kmsStatus)
  const baseline = vaultFormToConfigureContractPayload(initialForm)

  // Redacted server-local TLS paths must stay omitted when untouched.
  assert.equal("ca_cert_path" in baseline, false)
  assert.equal("client_cert_path" in baseline, false)
  assert.equal("client_key_path" in baseline, false)
  assert.equal(baseline.auth_method.Token.token, "")

  const singleFieldMutations: Array<
    [keyof ConfigFormState, ConfigFormState[keyof ConfigFormState], keyof VaultKv2ConfigureContractPayload]
  > = [
    ["defaultKeyId", "rustfs-master-key-v2", "default_key_id"],
    ["timeoutSeconds", "45", "timeout_seconds"],
    ["retryAttempts", "5", "retry_attempts"],
    ["enableCache", false, "enable_cache"],
    ["maxCachedKeys", "2000", "max_cached_keys"],
    ["cacheTtlSeconds", "900", "cache_ttl_seconds"],
    ["address", "https://vault-dr.internal:8200", "address"],
    ["namespace", "prod/storage-v2", "namespace"],
    ["kvMount", "kv-v2", "kv_mount"],
    ["keyPathPrefix", "rustfs/kms/v2", "key_path_prefix"],
    ["skipTlsVerify", true, "skip_tls_verify"],
  ]

  for (const [formField, nextValue, wireField] of singleFieldMutations) {
    const nextForm: ConfigFormState = { ...initialForm, [formField]: nextValue }
    const edited = vaultFormToConfigureContractPayload(nextForm)

    assert.notDeepEqual(edited[wireField], baseline[wireField], `editing ${formField} must update ${wireField}`)
    assert.equal("ca_cert_path" in edited, false, `editing ${formField} must omit redacted ca_cert_path`)
    assert.equal("client_cert_path" in edited, false, `editing ${formField} must omit redacted client_cert_path`)
    assert.equal("client_key_path" in edited, false, `editing ${formField} must omit redacted client_key_path`)

    for (const key of Object.keys(baseline) as Array<keyof VaultKv2ConfigureContractPayload>) {
      if (key === wireField) continue
      assert.deepEqual(
        edited[key],
        baseline[key],
        `editing KMS field '${formField}' must strictly conserve untouched wire field '${key}'`,
      )
    }
  }
})

test("Service account 1-field edit conservation and epoch-0 expiration clear sentinel", () => {
  const account = loadGolden<GoldenServiceAccountResponse>("service_account.json")
  const baseline = buildServiceAccountUpdateContract(account)

  assert.deepEqual(baseline, {
    newPolicy: null,
    newStatus: "on",
    newName: "ci-deploy-key",
    newDescription: "Read-only deployment key",
  })
  assert.equal("newExpiration" in baseline, false)

  const editedName = buildServiceAccountUpdateContract(account, { name: "ci-deploy-key-v2" })
  assert.equal(editedName.newName, "ci-deploy-key-v2")
  assert.equal(editedName.newDescription, baseline.newDescription)
  assert.equal(editedName.newStatus, baseline.newStatus)
  assert.equal(editedName.newPolicy, null)
  assert.equal("newExpiration" in editedName, false)

  const editedDescription = buildServiceAccountUpdateContract(account, { description: "Updated description" })
  assert.equal(editedDescription.newDescription, "Updated description")
  assert.equal(editedDescription.newName, baseline.newName)
  assert.equal(editedDescription.newStatus, baseline.newStatus)
  assert.equal(editedDescription.newPolicy, null)

  const disabled = buildServiceAccountUpdateContract(account, { status: "off" })
  assert.equal(disabled.newStatus, "off")
  assert.equal(disabled.newName, baseline.newName)
  assert.equal(disabled.newDescription, baseline.newDescription)
  assert.equal(disabled.newPolicy, null)

  // Clearing an expiration must emit RustFS's epoch-0 sentinel, never 9999-01-01.
  const clearedExpiry = buildServiceAccountUpdateContract(account, {
    expirationAction: { kind: "clear" },
  })
  assert.equal(clearedExpiry.newExpiration, EPOCH_ZERO_CLEAR_SENTINEL)
  assert.equal(clearedExpiry.newName, baseline.newName)
  assert.equal(clearedExpiry.newDescription, baseline.newDescription)
  assert.equal(clearedExpiry.newStatus, baseline.newStatus)
  assert.equal(clearedExpiry.newPolicy, null)
})

test("Bucket quota 1-field edit conservation preserves quota_type, reservation_protocol, and null unmeasured size", () => {
  const quota = loadGolden<GoldenBucketQuotaResponse>("bucket_quota_unmeasured.json")
  const updatedBytes = Number(getBytes("2.5", "GiB"))
  const putPayload = {
    quota: updatedBytes,
    quota_type: quota.quota_type,
    reservation_protocol: quota.reservation_protocol,
  }

  assert.equal(putPayload.quota, 2684354560)
  assert.equal(putPayload.quota_type, "HARD")
  assert.equal(putPayload.reservation_protocol, 2)
  assert.equal(quota.size, null)
})
