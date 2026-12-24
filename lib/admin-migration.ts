import type { CancelBucketBackfillResponse, GetBucketMigrationStatusResponse } from "./admin-v5-contract"
import { migrationSourceChangeAllowed } from "./on-demand-migration"
import type {
  OnDemandMigrationConfigView,
  OnDemandMigrationJobView,
  OnDemandMigrationStatus,
} from "@/types/on-demand-migration"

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

export function cancelledBackfill(bucket: string, runId: string, value: CancelBucketBackfillResponse) {
  const job = migrationJob(value.job)
  if (
    value.name !== `buckets/${bucket}/backfill` ||
    typeof value.bucketIncarnationId !== "string" ||
    !value.bucketIncarnationId ||
    !job ||
    job.job_id !== runId ||
    !job.state ||
    !migrationSourceChangeAllowed(job.state)
  ) {
    throw new Error("Invalid migration backfill binding")
  }
  return job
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
  const status: OnDemandMigrationStatus = {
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
