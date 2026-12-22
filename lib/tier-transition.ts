import type { ManualTransitionRunReport } from "../hooks/use-tiers"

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
