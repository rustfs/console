import type {
  ManualTransitionJobResponse,
  ManualTransitionRunOptions,
  ManualTransitionRunReport,
} from "../hooks/use-tiers"
import { validBucket } from "./admin-listings"
import type { CreateTransitionJobRequest, GetTransitionJobResponse } from "./admin-v5-contract"
import { listingTimestamp, parseUint64 } from "./admin-values"
import { TierChangeError } from "./admin-tier-changes"

// Only the verified v5 resource carries a cancellation revision, never a legacy JSON field.
export const transitionRevision = Symbol("transitionRevision")
export type TransitionView = ManualTransitionJobResponse & { [transitionRevision]?: string }

export class UnconfirmedTransitionStart extends TierChangeError {
  readonly retry: () => Promise<TransitionView>

  constructor(retry: () => Promise<TransitionView>) {
    super("The transition job is unconfirmed. Retrying the original request may start it.")
    this.retry = retry
  }
}

export function transitionRequest(input: ManualTransitionRunOptions): CreateTransitionJobRequest {
  const { bucket, prefix, tier, dryRun, maxObjects } = input
  if (
    !validBucket(bucket) ||
    (prefix !== undefined && new TextEncoder().encode(prefix).length > 1024) ||
    (tier !== undefined && (!tier || tier.trim() !== tier || /[/\p{Cc}]/u.test(tier))) ||
    (maxObjects !== undefined && (!Number.isInteger(maxObjects) || !transitionLimit(String(maxObjects))))
  )
    throw new TierChangeError("Transition job failed")
  return { bucket, mode: "ASYNC", prefix, tier, dryRun, maxObjects }
}

const jobStates = {
  RUNNING: "running",
  CANCELLING: "running",
  CANCELLED: "cancelled",
  SUCCEEDED: "completed",
  PARTIAL: "partial",
  FAILED: "failed",
  UNKNOWN: "unknown",
} as const

export function transitionJobId(id: string) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) || id === "00000000-0000-0000-0000-000000000000")
    throw new Error("Invalid transition job ID")
  return id
}

export function transitionJob(id: string, value: GetTransitionJobResponse): TransitionView {
  const progress = value?.progress
  const error = progress?.lastError
  if (
    value?.name !== `transitionJobs/${id}` ||
    !validBucket(value.bucket) ||
    typeof value.etag !== "string" ||
    !/^"[0-9a-f]{64}"$/.test(value.etag) ||
    typeof progress?.state !== "string" ||
    !Object.hasOwn(jobStates, progress.state) ||
    (error !== undefined &&
      (error?.field !== "progress" || typeof error.reason !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/.test(error.reason)))
  )
    throw new Error("Invalid transition job")
  listingTimestamp(progress.updateTime)
  const completed = progress.completed === undefined ? undefined : parseUint64(progress.completed)
  const total = progress.total === undefined ? undefined : parseUint64(progress.total)
  if (completed !== undefined && total !== undefined && completed > total)
    throw new Error("Invalid transition progress")
  return {
    job_id: id,
    [transitionRevision]: value.etag,
    status: jobStates[progress.state],
    cancel_requested: progress.state === "CANCELLING",
    bucket: value.bucket,
    // A dry run counts eligible objects. A real run counts completed transfers.
    progress: { completed: completed?.toString(), total: total?.toString() },
    failure_reason: error?.reason,
  }
}

function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

const skippedReasons = [
  "not_transition",
  "tier",
  "delete_marker",
  "directory",
  "replication",
  "already_transitioned",
  "already_in_flight",
  "queue_full",
  "queue_closed",
  "queue_timeout",
]

export function transitionCounts(report?: ManualTransitionRunReport) {
  const skipped = skippedReasons.map((reason) => count(report?.["skipped_" + reason]))
  return {
    scanned: count(report?.scanned),
    eligible: count(report?.dry_run === true ? report.dry_run_eligible : report?.eligible),
    enqueued: count(report?.enqueued),
    transitioned: count(report?.transition_completed ?? report?.transitioned),
    failed: count(report?.transition_failed ?? report?.failed),
    tierFailures: count(report?.tier_failure ?? report?.tier_failures),
    skipped:
      count(report?.skipped) ??
      (skipped.every((value) => value !== undefined) ? skipped.reduce((sum, n) => sum + n, 0) : undefined),
  }
}

export function transitionLimit(value: string) {
  const limit = Number(value)
  return Number.isInteger(limit) && limit >= 1 && limit <= 100000 ? limit : undefined
}
