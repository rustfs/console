export const healTaskSources = ["scanner", "readRepair", "mrf", "autoHeal", "admin", "internal"] as const
type HealTaskSource = (typeof healTaskSources)[number]

export interface HealSourceActivity {
  source: HealTaskSource
  queued?: number
  active?: number
  retrying?: number
}

export interface ScannerRecoveryObservation {
  enabled?: boolean
  observer: "active" | "not_started" | "stopped" | "unknown"
  sampledAt?: number
  pendingCandidates?: number
  pendingTasks?: number
  lostNotifications?: number
}

export interface BackgroundHealActivity {
  state: "active" | "idle" | "degraded" | "disabled" | "uninitialized" | "unknown"
  scope: "complete" | "partial" | "unknown"
  coverage?: { expected: number; responded: number }
  reasons: string[]
  queued?: number
  active?: number
  retrying?: number
  sources: HealSourceActivity[]
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function counter(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

export function normalizeScannerRecoveryObservation(response: unknown): ScannerRecoveryObservation | undefined {
  const value = record(response)
  const observation = record(value?.heal_observation)
  if (!observation) return undefined

  const sampledSeconds = counter(observation.sampled_at_unix_secs)
  const sampledAt = sampledSeconds === undefined ? undefined : sampledSeconds * 1000
  const state = observation.state
  return {
    enabled: typeof value?.enabled === "boolean" ? value.enabled : undefined,
    observer: state === "active" || state === "not_started" || state === "stopped" ? state : "unknown",
    sampledAt: sampledAt !== undefined && Number.isFinite(new Date(sampledAt).valueOf()) ? sampledAt : undefined,
    pendingCandidates: counter(observation.retained_pending_candidates),
    pendingTasks: counter(observation.retained_pending_tasks),
    lostNotifications: counter(observation.lost_completion_notifications),
  }
}

export function normalizeBackgroundHealActivity(response: unknown): BackgroundHealActivity | undefined {
  const value = record(response)
  if (!value) return undefined

  const operations = record(value.healOperations)
  const queued = counter(operations?.queueLength ?? value.healQueueLength)
  const active = counter(operations?.activeTasks ?? value.healActiveTasks)
  const retrying = counter(operations?.retryingTasks)
  const recordedState = value.state
  if (queued === undefined && active === undefined && retrying === undefined && typeof recordedState !== "string") {
    return undefined
  }

  const coverage = record(value.coverage)
  const expected = counter(coverage?.expected)
  const responded = counter(coverage?.responded)
  const unknown = counter(coverage?.unknown)
  const validCoverage =
    expected !== undefined &&
    expected > 0 &&
    responded !== undefined &&
    responded > 0 &&
    responded <= expected &&
    unknown === expected - responded
      ? { expected, responded }
      : undefined
  const reportedComplete = value.clusterStatusComplete
  const scope =
    reportedComplete === true && validCoverage && unknown === 0
      ? "complete"
      : reportedComplete === false || (validCoverage && unknown !== 0)
        ? "partial"
        : "unknown"
  const reasons = Array.isArray(coverage?.reasons)
    ? [...new Set(coverage.reasons.filter((reason): reason is string => typeof reason === "string"))].slice(0, 8)
    : []

  let state: BackgroundHealActivity["state"] = "unknown"
  if (recordedState === "active" || recordedState === "degraded") {
    state = recordedState
  } else if (
    scope === "complete" &&
    (recordedState === "idle" || recordedState === "disabled" || recordedState === "uninitialized")
  ) {
    state = recordedState
  }

  const queuedBySource = record(operations?.queuedBySource)
  const activeBySource = record(operations?.activeBySource)
  const retryingBySource = record(operations?.retryingBySource)
  const sources = healTaskSources
    .map((source) => ({
      source,
      queued: counter(queuedBySource?.[source]),
      active: counter(activeBySource?.[source]),
      retrying: counter(retryingBySource?.[source]),
    }))
    .filter((row) => row.queued !== undefined || row.active !== undefined || row.retrying !== undefined)

  return { state, scope, coverage: validCoverage, reasons, queued, active, retrying, sources }
}
