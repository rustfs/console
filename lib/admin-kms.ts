import type {
  KmsBackendSummary,
  KmsConfigResponse,
  KmsDetailedStatusResponse,
  KmsServiceStatusResponse,
} from "@/types/kms"
import type {
  CreateKmsKeyResponse,
  GetKmsConfigResponse,
  GetKmsResponse,
  GetKmsStatusResponse,
} from "./admin-v5-contract"
import { parseUint64, validEtag } from "./admin-values"

const providers = {
  local: "Local",
  "vault-kv2": "VaultKV2",
  "vault-transit": "VaultTransit",
  static: "Static",
  aws: "AWS",
  unknown: null,
} as const
const states = {
  NOT_CONFIGURED: "NotConfigured",
  CONFIGURED: "Configured",
  RUNNING: "Running",
  ERROR: "Error",
} as const

function expect(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid KMS response")
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

// The existing configuration form submits numbers. Never round a uint64 into a different setting.
function setting(value: string) {
  const number = Number(parseUint64(value))
  expect(Number.isSafeInteger(number))
  return number
}

function endpoint(value: unknown) {
  expect(text(value) && /^https?:\/\/[^\\/?#@\s\p{Cc}]+\/?$/iu.test(value) && URL.canParse(value))
  return value
}

function uint32(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff
}

type Configuration = NonNullable<GetKmsResponse["configuration"]>

function backendSummary(row: Configuration["backendSummary"]): KmsBackendSummary {
  const backend_type = row.backendType
  switch (row.backendType) {
    case "local":
      expect(text(row.keyDir) && typeof row.hasMasterKey === "boolean")
      expect(row.filePermissions === undefined || uint32(row.filePermissions))
      return {
        backend_type,
        key_dir: row.keyDir,
        file_permissions: row.filePermissions,
        has_master_key: row.hasMasterKey,
      }
    case "vault-kv2":
    case "vault-transit":
      expect(text(row.authMethodType) && text(row.mountPath))
      expect(row.namespace === undefined || typeof row.namespace === "string")
      expect(row.backendType !== "vault-kv2" || (text(row.kvMount) && text(row.keyPathPrefix)))
      expect(
        [row.skipTlsVerify, row.hasStoredCredentials, row.hasCustomCa, row.hasClientIdentity].every(
          (value) => typeof value === "boolean",
        ),
      )
      return {
        backend_type,
        address: endpoint(row.address),
        auth_method_type: row.authMethodType,
        namespace: row.namespace,
        mount_path: row.mountPath,
        ...(row.backendType === "vault-kv2" && { kv_mount: row.kvMount, key_path_prefix: row.keyPathPrefix }),
        skip_tls_verify: row.skipTlsVerify,
        has_stored_credentials: row.hasStoredCredentials,
        has_custom_ca: row.hasCustomCa,
        has_client_identity: row.hasClientIdentity,
      }
    case "aws":
      expect(row.region === undefined || text(row.region))
      return {
        backend_type,
        region: row.region,
        endpoint_url: row.endpointUrl === undefined ? undefined : endpoint(row.endpointUrl),
      }
    case "static":
      expect(text(row.keyId))
      return { backend_type, key_id: row.keyId }
    default:
      throw new Error("Invalid KMS backend")
  }
}

export function readKms(value: GetKmsResponse): KmsServiceStatusResponse {
  expect(value?.name === "kms" && validEtag(value.etag))
  expect(typeof value.provider === "string" && Object.hasOwn(providers, value.provider))
  expect(typeof value.state === "string" && Object.hasOwn(states, value.state))
  expect(value.healthy === undefined || typeof value.healthy === "boolean")
  const backend_type = providers[value.provider]
  const status = states[value.state]
  const healthy = value.healthy ?? null
  const revision = validKmsRevision(value.etag) ? { service_etag: value.etag } : {}
  const config = value.configuration
  if (status === "NotConfigured") expect(backend_type === null && config === undefined)
  if (config === undefined) {
    expect(value.configEtag === undefined && value.defaultKey === undefined)
    return { status, backend_type, healthy, ...revision, config_summary: null }
  }
  expect(backend_type && config?.backendSummary?.backendType === value.provider && validEtag(value.configEtag))
  expect(value.defaultKey === undefined || text(value.defaultKey))
  expect(typeof config.enableCache === "boolean" && uint32(config.retryAttempts))
  const cache = config.cacheSummary
  expect(cache === undefined || typeof cache?.enableMetrics === "boolean")
  return {
    status,
    backend_type,
    healthy,
    ...revision,
    config_etag: value.configEtag,
    config_summary: {
      backend_type,
      default_key_id: value.defaultKey,
      timeout_seconds: setting(config.timeoutSeconds),
      retry_attempts: config.retryAttempts,
      enable_cache: config.enableCache,
      max_cached_keys: setting(config.maxCachedKeys),
      cache_ttl_seconds: setting(config.cacheTtlSeconds),
      cache_summary: cache && {
        max_keys: setting(cache.maxKeys),
        ttl_seconds: setting(cache.ttlSeconds),
        enable_metrics: cache.enableMetrics,
      },
      backend_summary: backendSummary(config.backendSummary),
    },
  }
}

// Configure-only readers get a redacted summary, never a reconfiguration baseline.
export function readKmsConfig(value: GetKmsConfigResponse): KmsConfigResponse {
  expect(value && "name" in value && value.name === "kms/config" && validEtag(value.etag))
  expect(typeof value.provider === "string" && Object.hasOwn(providers, value.provider))
  expect(typeof value.credentialsConfigured === "boolean" && typeof value.settings?.cacheEnabled === "boolean")
  expect(value.defaultKey === undefined || text(value.defaultKey))
  return {
    backend: value.provider,
    default_key_id: value.defaultKey ?? null,
    cache_enabled: value.settings.cacheEnabled,
    cache_max_keys: setting(value.settings.cacheMaxKeys),
    cache_ttl_seconds: setting(value.settings.cacheTtlSeconds),
  }
}

export function readKmsStatus(value: GetKmsStatusResponse): KmsDetailedStatusResponse {
  expect(value?.name === "kms/status" && value.state === "RUNNING")
  expect(typeof value.provider === "string" && Object.hasOwn(providers, value.provider))
  expect(["healthy", "unhealthy", "error"].includes(value.backendStatus))
  expect(typeof value.cacheEnabled === "boolean" && typeof value.clusterConfig?.consistent === "boolean")
  expect(Array.isArray(value.checks))
  const checks = value.checks.map((check) => {
    expect(text(check?.field) && text(check.reason))
    return { field: check.field, reason: check.reason }
  })
  const c = value.capabilities
  expect(c)
  const capabilities = {
    encrypt: c.encrypt,
    decrypt: c.decrypt,
    generate_data_key: c.generateDataKey,
    rotate: c.rotate,
    enable_disable: c.enableDisable,
    schedule_deletion: c.scheduleDeletion,
    versioning: c.versioning,
    physical_delete: c.physicalDelete,
    update_key_metadata: c.updateKeyMetadata,
    rewrap: c.rewrap,
    production_supported: c.productionSupported,
  }
  expect(Object.values(capabilities).every((flag) => typeof flag === "boolean"))
  const stats = value.cacheStats
  if (stats !== undefined) {
    expect(stats)
    for (const count of [stats.hitCount, stats.missCount, stats.entryCount, stats.evictionCount]) parseUint64(count)
  }
  return {
    backend_type: value.provider,
    backend_status: value.backendStatus,
    cache_enabled: value.cacheEnabled,
    cache_stats: stats && {
      hit_count: stats.hitCount,
      miss_count: stats.missCount,
      entry_count: stats.entryCount,
      eviction_count: stats.evictionCount,
    },
    checks,
    capabilities,
    cluster_config: { consistent: value.clusterConfig.consistent },
  }
}

export type KmsKeyRecovery =
  | { state: "UNCONFIRMED"; check: () => Promise<KmsKeyResult> }
  | { state: "FAILED"; keyId: string; assign: (etag: string) => Promise<KmsKeyResult> }

export type KmsKeyResult = Exclude<KmsCreatedKey, { state: "FAILED" }> | KmsKeyRecovery

export class KmsDefaultUnavailable extends Error {}

// The confirmation belongs to this session, exact request body and request ID.
// A failed transport does not authorize a background retry or a legacy write.
export function submitKmsChange(signal: AbortSignal, write: () => Promise<KmsKeyResult>) {
  async function submit(): Promise<KmsKeyResult> {
    signal.throwIfAborted()
    try {
      const result = await write()
      signal.throwIfAborted()
      return result
    } catch (error) {
      signal.throwIfAborted()
      const status = (error as { status?: number })?.status
      if (typeof status === "number" && status < 500) throw error
      return { state: "UNCONFIRMED", check: submit }
    }
  }
  return submit()
}

type KmsCreatedKey =
  | { state: "CREATED"; keyId: string }
  | { state: "APPLIED"; keyId: string; configEtag: string }
  | { state: "FAILED"; keyId: string }

export function validKmsRevision(value: unknown): value is string {
  return typeof value === "string" && /^"[0-9a-fA-F]{64}"$/.test(value)
}

export function kmsKeySegment(keyId: string) {
  expect(
    text(keyId) &&
      keyId !== "." &&
      keyId !== ".." &&
      !/\p{Cc}/u.test(keyId) &&
      new TextEncoder().encode(keyId).byteLength <= 2048,
  )
  return encodeURIComponent(keyId).replace(/[!'()*]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase())
}

export function kmsKeyId(name: string) {
  expect(text(name))
  const keyId = decodeURIComponent(name.slice("kmsKeys/".length))
  expect(name === "kmsKeys/" + kmsKeySegment(keyId))
  return keyId
}

export function readCreatedKmsKey(value: CreateKmsKeyResponse, requestedDefault: boolean): KmsCreatedKey {
  expect(
    text(value?.name) &&
      ["ENABLED", "DISABLED", "PENDING_DELETION", "PENDING_IMPORT", "UNAVAILABLE"].includes(value.state),
  )
  expect(value.keyUsage === undefined || value.keyUsage === "ENCRYPT_DECRYPT")
  const keyId = kmsKeyId(value.name)
  const assignment = value.defaultAssignment
  if (!requestedDefault) {
    expect(assignment === undefined)
    return { state: "CREATED", keyId }
  }
  expect(assignment && (assignment.configEtag === undefined || validKmsRevision(assignment.configEtag)))
  if (assignment.state === "FAILED") {
    const error = assignment.error
    expect(
      error === undefined ||
        ((error?.code === 9 || error?.code === 10) &&
          typeof error.message === "string" &&
          Array.isArray(error.details)),
    )
    return { state: "FAILED", keyId }
  }
  expect(assignment.state === "APPLIED" && assignment.error === undefined && validKmsRevision(assignment.configEtag))
  return { state: "APPLIED", keyId, configEtag: assignment.configEtag }
}
