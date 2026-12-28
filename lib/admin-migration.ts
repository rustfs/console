import type {
  GetBucketBackfillResponse,
  GetBucketMigrationStatusResponse,
  GetBucketMigrationResponse,
  StartBucketBackfillResponse,
  UpdateBucketMigrationRequest,
  UpdateBucketMigrationResponse,
} from "./admin-v5-contract"
import { validEtag } from "./admin-values"
import { migrationSourceChangeAllowed, ON_DEMAND_MIGRATION_PROVIDERS } from "./on-demand-migration"
import type {
  OnDemandMigrationConfig,
  OnDemandMigrationConfigView,
  OnDemandMigrationJobView,
  OnDemandMigrationStatus,
} from "@/types/on-demand-migration"

export interface MigrationRevision {
  bucket: string
  bucketIncarnationId: string
  statusEtag: string
  configEtag?: string
}

export type MigrationStatus = OnDemandMigrationStatus & { revision?: MigrationRevision }

export function migrationEtag(
  bucket: string,
  revision: MigrationRevision | undefined,
  field: "configEtag" | "statusEtag",
) {
  const etag = revision?.[field]
  if (!revision?.bucketIncarnationId || revision.bucket !== bucket || !validEtag(etag)) {
    throw new Error("Invalid migration revision")
  }
  return etag
}

export function migrationEditor(
  bucket: string,
  revision: MigrationRevision | undefined,
  value: GetBucketMigrationResponse,
) {
  const config = value?.config as OnDemandMigrationConfig | null
  if (
    value?.name !== `buckets/${bucket}/migration` ||
    !value.bucketIncarnationId ||
    !validEtag(value.etag) ||
    (revision &&
      (revision.bucket !== bucket ||
        revision.bucketIncarnationId !== value.bucketIncarnationId ||
        (revision.configEtag !== undefined && revision.configEtag !== value.etag))) ||
    value.configured !== true ||
    !value.updatedAt ||
    config?.version !== 1 ||
    !ON_DEMAND_MIGRATION_PROVIDERS.includes(config.source?.provider) ||
    !config.source.tls ||
    !config.filter ||
    !config.policy?.source_timeout ||
    config.source.credentials != null ||
    config.source.gcs != null ||
    config.source.azure?.account_key != null ||
    config.source.azure?.sas_token != null
  )
    throw new Error("Invalid migration configuration binding")
  return { bucket, config, updated_at: value.updatedAt }
}

export function migrationUpdate(
  bucket: string,
  config: OnDemandMigrationConfig,
  revision?: MigrationRevision,
): UpdateBucketMigrationRequest {
  const { source, enabled, filter, policy } = config
  const provider = {
    s3: "S3",
    aws: "AWS",
    minio: "MINIO",
    rustfs: "RUSTFS",
    r2: "R2",
    gcs: "GCS",
    gcs_native: "GCS_NATIVE",
    azure: "AZURE",
  } as const
  const style = { auto: "AUTO", path: "PATH", virtual: "VIRTUAL" } as const
  const { azure, gcs, credentials } = source
  let secret: UpdateBucketMigrationRequest["credentials"]
  if (source.provider === "azure" && azure?.account && azure.account_key && !azure.sas_token) {
    secret = { accountKey: azure.account_key }
  } else if (source.provider === "azure" && azure?.account && azure.sas_token && !azure.account_key) {
    secret = { sasToken: azure.sas_token }
  } else if (source.provider === "gcs_native" && gcs?.service_account_json) {
    secret = { serviceAccountJson: gcs.service_account_json }
  } else if (
    source.provider !== "azure" &&
    source.provider !== "gcs_native" &&
    credentials?.access_key &&
    credentials.secret_key
  ) {
    secret = {
      accessKey: credentials.access_key,
      secretKey: credentials.secret_key,
      sessionToken: credentials.session_token,
    }
  } else throw new Error("Missing migration source credentials")
  return {
    name: `buckets/${bucket}/migration`,
    etag: migrationEtag(bucket, revision, "configEtag"),
    enabled,
    source: {
      provider: provider[source.provider],
      endpoint: source.endpoint,
      bucket: source.bucket,
      region: source.region,
      pathStyle: style[source.path_style],
      options: {
        skipTlsVerify: source.tls.skip_verify,
        caCertPem: source.tls.ca_cert_pem,
        ...(source.provider === "azure" ? { account: azure?.account } : {}),
      },
    },
    credentials: secret,
    filter,
    policy,
  }
}

export function migrationSaved(
  input: UpdateBucketMigrationRequest,
  revision: MigrationRevision | undefined,
  value: UpdateBucketMigrationResponse,
  validateOnly: boolean,
) {
  if (
    value?.name !== input.name ||
    !value.bucketIncarnationId ||
    value.bucketIncarnationId !== revision?.bucketIncarnationId ||
    !validEtag(value.etag) ||
    (validateOnly && input.etag !== value.etag) ||
    value.configured !== true ||
    value.credentialsConfigured !== true ||
    value.enabled !== input.enabled
  )
    throw new Error("Invalid migration configuration binding")
  return true
}

function count(value: string): number {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/.test(value) || BigInt(value) > 18446744073709551615n) {
    throw new Error("Invalid migration counter")
  }
  return Number(value)
}

function counts(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).map(([label, value]) => [label, count(value)]))
}

function migrationJob(value: GetBucketMigrationStatusResponse["backfill"]): OnDemandMigrationJobView | null {
  if (!value) return null
  if (typeof value.runId !== "string" || !value.runId || typeof value.dryRun !== "boolean") {
    throw new Error("Invalid migration backfill")
  }
  return {
    job_id: value.runId,
    state: value.state,
    prefix: value.prefix,
    dry_run: value.dryRun,
    listed: count(value.listed),
    enqueued: count(value.enqueued),
    pulled: count(value.pulled),
    skipped_existing: count(value.skippedExisting),
    failed: count(value.failed),
    bytes: count(value.bytes),
    updated_at: value.updatedAt,
    last_error: value.lastError,
  }
}

export function backfillProgress(
  bucket: string,
  runId: string,
  value: GetBucketBackfillResponse,
  incarnation?: string,
) {
  const job = migrationJob(value?.job)
  if (
    value.name !== `buckets/${bucket}/backfill` ||
    typeof value.bucketIncarnationId !== "string" ||
    !value.bucketIncarnationId ||
    (incarnation !== undefined && value.bucketIncarnationId !== incarnation) ||
    !job ||
    job.job_id !== runId ||
    !["pending", "running", "paused", "cancelled", "completed", "completed_with_failures", "failed"].includes(job.state)
  ) {
    throw new Error("Invalid migration backfill binding")
  }
  return job
}

export function cancelledBackfill(
  bucket: string,
  runId: string,
  value: GetBucketBackfillResponse,
  incarnation?: string,
) {
  const job = backfillProgress(bucket, runId, value, incarnation)
  if (!migrationSourceChangeAllowed(job.state)) throw new Error("Invalid migration backfill binding")
  return job
}

export function backfillStarted(
  bucket: string,
  requestId: string,
  revision: MigrationRevision | undefined,
  operation: StartBucketBackfillResponse,
) {
  const metadata = operation?.metadata
  const runId = metadata && "runId" in metadata ? metadata.runId : undefined
  if (
    operation?.name !== `operations/start-bucket-backfill-${requestId}` ||
    metadata?.target !== `buckets/${bucket}/backfill` ||
    typeof runId !== "string" ||
    !runId ||
    operation.error
  )
    throw new Error("Invalid migration backfill operation")
  if (operation.done === true) {
    const result = operation.response
    if (!result || !("job" in result) || !("bucketIncarnationId" in result) || !("name" in result))
      throw new Error("Invalid migration backfill result")
    const { name, bucketIncarnationId, job: checkpoint } = result
    const job = backfillProgress(
      bucket,
      runId,
      { name, bucketIncarnationId, job: checkpoint },
      revision?.bucketIncarnationId,
    )
    if (
      !(
        (metadata.state === "SUCCEEDED" && job.state === "completed") ||
        (metadata.state === "PARTIAL" && job.state === "completed_with_failures")
      )
    )
      throw new Error("Invalid migration backfill result")
  } else if (
    operation.done !== false ||
    operation.response !== undefined ||
    !["PENDING", "RUNNING", "UNKNOWN"].includes(metadata.state)
  )
    throw new Error("Invalid migration backfill operation")
  return runId
}

function migrationConfig(
  bucket: string,
  value: GetBucketMigrationStatusResponse,
  management: boolean,
): OnDemandMigrationConfigView | null {
  const migration = value.migration
  if (!management) return null
  if (
    migration?.name !== `buckets/${bucket}/migration` ||
    migration.bucketIncarnationId !== value.bucketIncarnationId ||
    migration.configured !== value.configured ||
    migration.updatedAt !== value.updatedAt
  ) {
    throw new Error("Invalid migration configuration binding")
  }
  if (!migration.configured) return null
  const config = migration.config
  const { prefix, source_prefix } = config?.filter ?? {}
  const { max_concurrent_pulls, range_get } = config?.policy ?? {}
  if (
    !config ||
    !migration.updatedAt ||
    typeof config.source?.bucket !== "string" ||
    typeof config.source.region !== "string" ||
    typeof config.source.provider !== "string" ||
    (prefix !== null && typeof prefix !== "string") ||
    (source_prefix !== null && typeof source_prefix !== "string") ||
    typeof max_concurrent_pulls !== "number" ||
    typeof range_get !== "string"
  ) {
    throw new Error("Invalid migration configuration")
  }
  return {
    updated_at: migration.updatedAt,
    config: {
      source: { provider: config.source.provider, bucket: config.source.bucket, region: config.source.region },
      filter: { prefix, source_prefix },
      policy: { max_concurrent_pulls, range_get },
    },
  }
}

export function migrationStatus(bucket: string, value: GetBucketMigrationStatusResponse, management = false) {
  if (
    value?.name !== `buckets/${bucket}/migrationStatus` ||
    typeof value.bucketIncarnationId !== "string" ||
    !value.bucketIncarnationId ||
    typeof value.configured !== "boolean" ||
    typeof value.enabled !== "boolean" ||
    typeof value.moduleEnabled !== "boolean"
  ) {
    throw new Error("Invalid migration status")
  }
  const config = migrationConfig(bucket, value, management)
  const job = migrationJob(value.backfill)
  const counters = value.counters
  const breaker = value.breaker
  const status: MigrationStatus = {
    revision: {
      bucket,
      bucketIncarnationId: value.bucketIncarnationId,
      configEtag: management ? value.migration?.etag : undefined,
      statusEtag: value.etag,
    },
    configured: value.configured,
    enabled: value.enabled,
    module_enabled: value.moduleEnabled,
    provider: value.provider,
    endpoint_host: value.endpointHost,
    updated_at: value.updatedAt,
    breaker:
      breaker && (breaker.state === "closed" || breaker.state === "open" || breaker.state === "half_open")
        ? { state: breaker.state, opened_at: breaker.openedAt }
        : null,
    counters: counters
      ? {
          requests_total: Object.fromEntries(
            Object.entries(counters.requestsTotal).map(([operation, values]) => [operation, counts(values)]),
          ),
          pulled_bytes_total: count(counters.pulledBytesTotal),
          pulled_objects_total: counts(counters.pulledObjectsTotal),
          pull_failures_total: counts(counters.pullFailuresTotal),
          source_latency: {
            buckets: counters.sourceLatency.buckets.map((item) => ({
              le_ms: count(item.leMs),
              count: count(item.count),
            })),
            count: count(counters.sourceLatency.count),
            sum_ms: count(counters.sourceLatency.sumMs),
          },
        }
      : null,
    last_source_error: value.lastSourceError,
    inflight_pulls: count(value.inflightPulls),
    queue_depth: count(value.queueDepth),
    served_by_source_ratio: null,
    ...(job ? { backfill: job } : {}),
  }
  return { status, config, job }
}
