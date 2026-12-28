import { parseUint64 } from "./admin-values"
import type { UpdateScannerConfigRequest } from "./admin-v5-contract"

export type ScannerSpeedProfile = "slowest" | "slow" | "default" | "fast" | "fastest"

export type ScannerConfigSource = "env" | "config" | "scanner_compat_config" | "default" | "unknown"

export interface ScannerConfigValue<T> {
  value: T
  source: ScannerConfigSource
}

export interface ScannerConfigSnapshot {
  speed: ScannerConfigValue<ScannerSpeedProfile>
  delayFactor: ScannerConfigValue<number>
  maxWaitSeconds: ScannerConfigValue<number>
  startDelaySeconds: ScannerConfigValue<number | null>
  envManagedConfig: string[]
  cycleIntervalSeconds: ScannerConfigValue<number>
  maxConcurrentSetScans: ScannerConfigValue<number>
  maxConcurrentDiskScans: ScannerConfigValue<number>
  walkersPerDisk: ScannerConfigValue<number>
  diskIoBudgetIops: ScannerConfigValue<string>
  diskIoBudgetBytesPerSec: ScannerConfigValue<string>
  canUpdate: boolean
}

export type ScannerConfigField =
  | "speed"
  | "max_concurrent_set_scans"
  | "max_concurrent_disk_scans"
  | "walkers_per_disk"
  | "disk_io_budget_iops"
  | "disk_io_budget_bytes_per_sec"

export interface ScannerConfigDraft {
  speed: string
  max_concurrent_set_scans: string
  max_concurrent_disk_scans: string
  walkers_per_disk: string
  disk_io_budget_iops: string
  disk_io_budget_bytes_per_sec: string
}

export type ScannerConfigErrors = Partial<Record<ScannerConfigField, string>>

export type ScannerConfigUpdatePayload = UpdateScannerConfigRequest

export interface ScannerBucketProgress {
  total: number
  completed: number
  active: number
  remaining: number
}

export interface ScannerObjectProgress {
  scanned?: number
  estimatedTotal?: number
  estimatedRemaining?: number
  observedRatePerSecond?: number
}

export interface ScannerEta {
  state: "available" | "insufficient_information"
  seconds?: number
  reason?: string
}

export interface ScannerCheckpoint {
  resumeAfter: string
  reason: string
  lastEvent: string
  persistedSets: number
  used: number
  ignored: number
  stale: number
  cleared: number
  saveFailures: number
}

export interface ScannerProgressAttempt {
  cycle?: number
  result: string
  partialReason?: string
  durationSeconds?: number
}

export interface ScannerProgressSnapshot {
  enabled: boolean
  disabledReason?: string
  state: "scanning" | "idle" | "unknown"
  cycle?: number
  startedAt?: string
  sampledAt?: string
  nodesTotal?: number
  nodesResponded?: number
  leader?: string
  lastAttempt?: ScannerProgressAttempt
  lastSuccessAt?: string
  buckets?: ScannerBucketProgress
  objects: ScannerObjectProgress
  eta: ScannerEta
  checkpoint?: ScannerCheckpoint
}

export const SCANNER_SPEED_PROFILES: readonly {
  id: ScannerSpeedProfile
  labelKey: string
  descriptionKey: string
}[] = [
  {
    id: "slowest",
    labelKey: "Slowest",
    descriptionKey: "Minimal background load with the longest waits and cycle interval.",
  },
  {
    id: "slow",
    labelKey: "Slow",
    descriptionKey: "Low background load for busy clusters.",
  },
  {
    id: "default",
    labelKey: "Default",
    descriptionKey: "Balanced pacing for routine operation.",
  },
  {
    id: "fast",
    labelKey: "Fast",
    descriptionKey: "Faster scanning with less throttling.",
  },
  {
    id: "fastest",
    labelKey: "Fastest",
    descriptionKey: "No preset throttling; explicit I/O budgets still apply.",
  },
]

const SCANNER_SPEED_ENV_KEYS: Record<ScannerConfigField, string> = {
  speed: "RUSTFS_SCANNER_SPEED",
  max_concurrent_set_scans: "RUSTFS_SCANNER_MAX_CONCURRENT_SET_SCANS",
  max_concurrent_disk_scans: "RUSTFS_SCANNER_MAX_CONCURRENT_DISK_SCANS",
  walkers_per_disk: "RUSTFS_SCANNER_WALKERS_PER_DISK",
  disk_io_budget_iops: "RUSTFS_SCANNER_DISK_IO_BUDGET_IOPS",
  disk_io_budget_bytes_per_sec: "RUSTFS_SCANNER_DISK_IO_BUDGET_BYTES_PER_SEC",
}

export const MAX_SCANNER_WALKERS_PER_DISK = 16

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {}
}

function asFiniteNonNegative(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : undefined
  return number !== undefined && Number.isFinite(number) && number >= 0 ? number : undefined
}

function asNonNegativeInteger(value: unknown): number | undefined {
  const number = asFiniteNonNegative(value)
  return number !== undefined && Number.isSafeInteger(number) ? number : undefined
}

function asPositiveInteger(value: unknown): number | undefined {
  const number = asNonNegativeInteger(value)
  return number !== undefined && number > 0 ? number : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined
}

function asTimestamp(value: unknown): string | undefined {
  const timestamp = asString(value)
  return timestamp && !Number.isNaN(Date.parse(timestamp)) ? timestamp : undefined
}

function asSource(value: unknown): ScannerConfigSource {
  return value === "env" || value === "config" || value === "scanner_compat_config" || value === "default"
    ? value
    : "unknown"
}

function asSpeed(value: unknown): ScannerSpeedProfile | undefined {
  return SCANNER_SPEED_PROFILES.some((profile) => profile.id === value) ? (value as ScannerSpeedProfile) : undefined
}

function normalizeConfigValue<T>(
  config: JsonRecord,
  field: string,
  parse: (value: unknown) => T | undefined,
): ScannerConfigValue<T> | undefined {
  const record = asRecord(config[field])
  const parsed = parse(record.value)
  if (parsed === undefined) return undefined
  const managed = Array.isArray(config.env_managed_config) && config.env_managed_config.includes(field)
  return { value: parsed, source: managed ? "env" : asSource(record.source) }
}

function asIoBudget(value: unknown): string | undefined {
  const text = asString(value)
  if (!text) return undefined
  const lower = text.toLowerCase()
  if (lower === "auto" || lower === "off") return lower
  try {
    return parseUint64(lower.replace(/^0+(?=\d)/, "")).toString()
  } catch {
    return undefined
  }
}

export function normalizeScannerConfig(value: unknown): ScannerConfigSnapshot | null {
  const raw = asRecord(value)
  const speed = normalizeConfigValue(raw, "speed", asSpeed)
  const delayFactor = normalizeConfigValue(raw, "delay", asFiniteNonNegative)
  const maxWaitSeconds = normalizeConfigValue(raw, "max_wait_seconds", asFiniteNonNegative)
  const startDelaySeconds = normalizeConfigValue(raw, "start_delay_seconds", (item) =>
    item === null ? null : asNonNegativeInteger(item),
  )
  const cycleIntervalSeconds = normalizeConfigValue(raw, "cycle_interval_seconds", asNonNegativeInteger)
  const maxConcurrentSetScans = normalizeConfigValue(raw, "max_concurrent_set_scans", asNonNegativeInteger)
  const maxConcurrentDiskScans = normalizeConfigValue(raw, "max_concurrent_disk_scans", asNonNegativeInteger)
  const walkersPerDisk = normalizeConfigValue(raw, "walkers_per_disk", (item) => {
    const count = asNonNegativeInteger(item)
    return count !== undefined && count >= 1 && count <= MAX_SCANNER_WALKERS_PER_DISK ? count : undefined
  })
  const diskIoBudgetIops = normalizeConfigValue(raw, "disk_io_budget_iops", asIoBudget)
  const diskIoBudgetBytesPerSec = normalizeConfigValue(raw, "disk_io_budget_bytes_per_sec", asIoBudget)

  if (
    !speed ||
    !delayFactor ||
    !maxWaitSeconds ||
    !startDelaySeconds ||
    !cycleIntervalSeconds ||
    !maxConcurrentSetScans ||
    !maxConcurrentDiskScans ||
    !walkersPerDisk ||
    !diskIoBudgetIops ||
    !diskIoBudgetBytesPerSec
  ) {
    return null
  }

  return {
    speed,
    delayFactor,
    maxWaitSeconds,
    startDelaySeconds,
    envManagedConfig: Array.isArray(raw.env_managed_config) ? raw.env_managed_config : [],
    cycleIntervalSeconds,
    maxConcurrentSetScans,
    maxConcurrentDiskScans,
    walkersPerDisk,
    diskIoBudgetIops,
    diskIoBudgetBytesPerSec,
    canUpdate: raw.can_update === true,
  }
}

export function normalizeScannerProgress(value: unknown): ScannerProgressSnapshot | null {
  const raw = asRecord(value)
  if (typeof raw.enabled !== "boolean") return null
  const state = raw.state
  if (state !== "scanning" && state !== "idle" && state !== "unknown") return null

  const nodesTotal = asPositiveInteger(raw.nodes_total)
  const nodesResponded = asNonNegativeInteger(raw.nodes_responded)
  const validCoverage = nodesTotal !== undefined && nodesResponded !== undefined && nodesResponded <= nodesTotal
  const rawLastAttempt = asRecord(raw.last_attempt)
  const attemptResult = asString(rawLastAttempt.result)
  const lastAttempt: ScannerProgressAttempt | undefined = attemptResult
    ? {
        cycle: asNonNegativeInteger(rawLastAttempt.cycle),
        result: attemptResult,
        partialReason: asString(rawLastAttempt.partial_reason),
        durationSeconds: asFiniteNonNegative(rawLastAttempt.duration_seconds),
      }
    : undefined

  const rawBuckets = asRecord(raw.buckets)
  const bucketTotal = asNonNegativeInteger(rawBuckets.total)
  const bucketCompleted = asNonNegativeInteger(rawBuckets.completed)
  const bucketActive = asNonNegativeInteger(rawBuckets.active)
  const bucketRemaining = asNonNegativeInteger(rawBuckets.remaining)
  const buckets: ScannerBucketProgress | undefined =
    bucketTotal !== undefined &&
    bucketCompleted !== undefined &&
    bucketActive !== undefined &&
    bucketRemaining !== undefined &&
    bucketCompleted + bucketActive <= bucketTotal &&
    bucketCompleted + bucketActive + bucketRemaining === bucketTotal
      ? { total: bucketTotal, completed: bucketCompleted, active: bucketActive, remaining: bucketRemaining }
      : undefined

  const rawObjects = asRecord(raw.objects)
  const objects: ScannerObjectProgress = {
    scanned: asNonNegativeInteger(rawObjects.scanned),
    estimatedTotal: asNonNegativeInteger(rawObjects.estimated_total),
    estimatedRemaining: asNonNegativeInteger(rawObjects.estimated_remaining),
    observedRatePerSecond: asFiniteNonNegative(rawObjects.observed_rate_per_second),
  }
  if (
    objects.estimatedRemaining !== undefined &&
    objects.estimatedTotal !== undefined &&
    objects.estimatedRemaining > objects.estimatedTotal
  ) {
    objects.estimatedRemaining = undefined
  }
  if (objects.observedRatePerSecond !== undefined && objects.observedRatePerSecond === 0) {
    objects.observedRatePerSecond = undefined
  }

  const rawEta = asRecord(raw.eta)
  const etaSeconds = asNonNegativeInteger(rawEta.seconds)
  const eta: ScannerEta =
    rawEta.state === "available" && etaSeconds !== undefined
      ? { state: "available", seconds: etaSeconds }
      : {
          state: "insufficient_information",
          reason: asString(rawEta.reason) ?? "unknown",
        }

  const rawCheckpoint = asRecord(raw.checkpoint)
  const persistedSets = asNonNegativeInteger(rawCheckpoint.persisted_sets)
  const used = asNonNegativeInteger(rawCheckpoint.used)
  const ignored = asNonNegativeInteger(rawCheckpoint.ignored)
  const stale = asNonNegativeInteger(rawCheckpoint.stale)
  const cleared = asNonNegativeInteger(rawCheckpoint.cleared)
  const saveFailures = asNonNegativeInteger(rawCheckpoint.save_failures)
  const checkpoint: ScannerCheckpoint | undefined =
    persistedSets !== undefined &&
    used !== undefined &&
    ignored !== undefined &&
    stale !== undefined &&
    cleared !== undefined &&
    saveFailures !== undefined
      ? {
          resumeAfter: asString(rawCheckpoint.resume_after) ?? "",
          reason: asString(rawCheckpoint.reason) ?? "",
          lastEvent: asString(rawCheckpoint.last_event) ?? "",
          persistedSets,
          used,
          ignored,
          stale,
          cleared,
          saveFailures,
        }
      : undefined

  return {
    enabled: raw.enabled,
    disabledReason: asString(raw.disabled_reason),
    state,
    cycle: asNonNegativeInteger(raw.cycle),
    startedAt: asTimestamp(raw.started_at),
    sampledAt: asTimestamp(raw.sampled_at),
    nodesTotal: validCoverage ? nodesTotal : undefined,
    nodesResponded: validCoverage ? nodesResponded : undefined,
    leader: asString(raw.leader),
    lastAttempt,
    lastSuccessAt: asTimestamp(raw.last_success_at),
    buckets,
    objects,
    eta,
    checkpoint,
  }
}

export function scannerConfigDraft(snapshot: ScannerConfigSnapshot): ScannerConfigDraft {
  return {
    speed: snapshot.speed.value,
    max_concurrent_set_scans: String(snapshot.maxConcurrentSetScans.value),
    max_concurrent_disk_scans: String(snapshot.maxConcurrentDiskScans.value),
    walkers_per_disk: String(snapshot.walkersPerDisk.value),
    disk_io_budget_iops: snapshot.diskIoBudgetIops.value,
    disk_io_budget_bytes_per_sec: snapshot.diskIoBudgetBytesPerSec.value,
  }
}

const SCANNER_CONFIG_FIELDS: ScannerConfigField[] = [
  "speed",
  "max_concurrent_set_scans",
  "max_concurrent_disk_scans",
  "walkers_per_disk",
  "disk_io_budget_iops",
  "disk_io_budget_bytes_per_sec",
]

export function reconcileScannerConfigDraft(
  previous: ScannerConfigSnapshot,
  current: ScannerConfigSnapshot,
  draft: ScannerConfigDraft,
): ScannerConfigDraft {
  const previousBaseline = scannerConfigDraft(previous)
  const nextBaseline = scannerConfigDraft(current)
  const next = { ...draft }
  for (const field of SCANNER_CONFIG_FIELDS) {
    if (scannerConfigFieldSource(current, field) === "env" || draft[field] === previousBaseline[field]) {
      next[field] = nextBaseline[field]
    }
  }
  return next
}

function parseDraftInteger(value: string): number | undefined {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const parsed = Number(trimmed)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

export function validateScannerConfigDraft(
  draft: ScannerConfigDraft,
  snapshot?: ScannerConfigSnapshot,
): ScannerConfigErrors {
  const errors: ScannerConfigErrors = {}
  const managedByEnv = (field: ScannerConfigField) =>
    snapshot !== undefined && scannerConfigFieldSource(snapshot, field) === "env"
  if (!managedByEnv("speed") && !asSpeed(draft.speed)) errors.speed = "Choose a scanner speed profile."
  if (!managedByEnv("max_concurrent_set_scans") && parseDraftInteger(draft.max_concurrent_set_scans) === undefined) {
    errors.max_concurrent_set_scans = "Enter 0 or a positive integer."
  }
  if (!managedByEnv("max_concurrent_disk_scans") && parseDraftInteger(draft.max_concurrent_disk_scans) === undefined) {
    errors.max_concurrent_disk_scans = "Enter 0 or a positive integer."
  }
  const walkers = parseDraftInteger(draft.walkers_per_disk)
  if (
    !managedByEnv("walkers_per_disk") &&
    (walkers === undefined || walkers < 1 || walkers > MAX_SCANNER_WALKERS_PER_DISK)
  ) {
    errors.walkers_per_disk = "Enter a whole number from 1 to 16."
  }
  if (!managedByEnv("disk_io_budget_iops") && asIoBudget(draft.disk_io_budget_iops) === undefined) {
    errors.disk_io_budget_iops = "Enter auto, off, or a non-negative integer."
  }
  if (!managedByEnv("disk_io_budget_bytes_per_sec") && asIoBudget(draft.disk_io_budget_bytes_per_sec) === undefined) {
    errors.disk_io_budget_bytes_per_sec = "Enter auto, off, or a non-negative integer."
  }
  return errors
}

// A profile resets all four pacing settings. Derived values inherit their source, while
// env_managed_config lists the actual overrides on every responding node.
export function scannerConfigEnvKey(snapshot: ScannerConfigSnapshot, field: ScannerConfigField): string | undefined {
  if (field !== "speed") return SCANNER_SPEED_ENV_KEYS[field]
  const keys = []
  const profile = snapshot.speed.source === "env"
  const start = snapshot.startDelaySeconds.source === "env"
  const managed = snapshot.envManagedConfig
  if (profile) keys.push(SCANNER_SPEED_ENV_KEYS.speed)
  if (managed.includes("delay") || (!profile && snapshot.delayFactor.source === "env"))
    keys.push("RUSTFS_SCANNER_DELAY")
  if (managed.includes("max_wait_seconds") || (!profile && snapshot.maxWaitSeconds.source === "env")) {
    keys.push("RUSTFS_SCANNER_MAX_WAIT_SECS")
  }
  if (start) keys.push("RUSTFS_SCANNER_START_DELAY_SECS / RUSTFS_DATA_SCANNER_START_DELAY_SECS")
  if (
    managed.includes("cycle_interval_seconds") ||
    (!profile && !start && snapshot.cycleIntervalSeconds.source === "env")
  ) {
    keys.push("RUSTFS_SCANNER_CYCLE")
  }
  return keys.join(", ") || undefined
}

export function scannerConfigFieldSource(
  snapshot: ScannerConfigSnapshot,
  field: ScannerConfigField,
): ScannerConfigSource {
  switch (field) {
    case "speed":
      return scannerConfigEnvKey(snapshot, field) ? "env" : snapshot.speed.source
    case "max_concurrent_set_scans":
      return snapshot.maxConcurrentSetScans.source
    case "max_concurrent_disk_scans":
      return snapshot.maxConcurrentDiskScans.source
    case "walkers_per_disk":
      return snapshot.walkersPerDisk.source
    case "disk_io_budget_iops":
      return snapshot.diskIoBudgetIops.source
    case "disk_io_budget_bytes_per_sec":
      return snapshot.diskIoBudgetBytesPerSec.source
  }
}

export function scannerConfigUpdate(
  snapshot: ScannerConfigSnapshot,
  draft: ScannerConfigDraft,
): ScannerConfigUpdatePayload | null {
  const errors = validateScannerConfigDraft(draft, snapshot)
  if (Object.keys(errors).length > 0) return null
  const update: ScannerConfigUpdatePayload = {}
  const writable = (field: ScannerConfigField) => scannerConfigFieldSource(snapshot, field) !== "env"

  const speed = asSpeed(draft.speed)
  if (writable("speed") && speed && speed !== snapshot.speed.value) update.speed = speed

  const maxSet = parseDraftInteger(draft.max_concurrent_set_scans)
  if (writable("max_concurrent_set_scans") && maxSet !== undefined && maxSet !== snapshot.maxConcurrentSetScans.value) {
    update.max_concurrent_set_scans = maxSet
  }
  const maxDisk = parseDraftInteger(draft.max_concurrent_disk_scans)
  if (
    writable("max_concurrent_disk_scans") &&
    maxDisk !== undefined &&
    maxDisk !== snapshot.maxConcurrentDiskScans.value
  ) {
    update.max_concurrent_disk_scans = maxDisk
  }
  const walkers = parseDraftInteger(draft.walkers_per_disk)
  if (writable("walkers_per_disk") && walkers !== undefined && walkers !== snapshot.walkersPerDisk.value) {
    update.walkers_per_disk = walkers
  }
  const iops = asIoBudget(draft.disk_io_budget_iops)
  if (writable("disk_io_budget_iops") && iops !== undefined && iops !== snapshot.diskIoBudgetIops.value) {
    update.disk_io_budget_iops = iops
  }
  const bytes = asIoBudget(draft.disk_io_budget_bytes_per_sec)
  if (
    writable("disk_io_budget_bytes_per_sec") &&
    bytes !== undefined &&
    bytes !== snapshot.diskIoBudgetBytesPerSec.value
  ) {
    update.disk_io_budget_bytes_per_sec = bytes
  }
  return Object.keys(update).length > 0 ? update : null
}

export function scannerProgressPercent(buckets: ScannerBucketProgress | undefined): number | undefined {
  if (!buckets || buckets.total <= 0) return undefined
  return Math.max(0, Math.min(100, (buckets.completed / buckets.total) * 100))
}

export const SCANNER_ETA_REASON_KEYS: Record<string, string> = {
  scanner_disabled: "The scanner is disabled.",
  scanner_state_unknown: "The scanner state cannot be determined.",
  not_scanning: "No scan is currently running.",
  no_object_baseline: "A complete object count is required before an estimate can be calculated.",
  no_observed_throughput: "No scanner throughput has been observed yet.",
  insufficient_observation_window: "Not enough scanning time has been observed to estimate completion.",
  baseline_reached: "The previous object baseline has been reached.",
  estimate_unavailable: "The remaining time could not be estimated.",
  unknown: "Insufficient information is available to estimate completion.",
}

export function scannerEtaReasonKey(reason: string | undefined): string {
  return (reason && SCANNER_ETA_REASON_KEYS[reason]) || SCANNER_ETA_REASON_KEYS.unknown
}

export const SCANNER_CHECKPOINT_EVENT_KEYS: Record<string, string> = {
  set: "Checkpoint set",
  saved: "Saved",
  used: "Reused",
  ignored: "Ignored",
  stale: "Stale",
  cleared: "Cleared",
}

export function scannerCheckpointEventKey(event: string): string {
  return SCANNER_CHECKPOINT_EVENT_KEYS[event] ?? "Not reported"
}

export const SCANNER_ATTEMPT_RESULT_KEYS: Record<string, string> = {
  success: "success",
  partial: "Partial scan",
  superseded: "Superseded",
  deferred: "Deferred",
  error: "Error",
  lock_lost: "Scanner lock lost",
  cancelled: "Canceled",
}

export function scannerAttemptResultKey(result: string | undefined): string {
  const key = result ? SCANNER_ATTEMPT_RESULT_KEYS[result] : undefined
  return key ?? "Not reported"
}

export const SCANNER_ATTEMPT_REASON_KEYS: Record<string, string> = {
  runtime: "Time limit reached",
  objects: "Object limit reached",
  directories: "Directory limit reached",
  entries: "Directory limit reached",
  cache_cycle_ahead: "Cache cycle ahead",
  activity_unverified: "Activity unverified",
  incomplete_coverage: "Incomplete coverage",
  cancelled: "Canceled",
  unknown: "Unknown",
}

export function scannerAttemptReasonKey(reason: string | undefined): string {
  const key = reason ? SCANNER_ATTEMPT_REASON_KEYS[reason] : undefined
  return key ?? "Unknown"
}

export const SCANNER_ERROR_MESSAGES = {
  requestTimeout: "Scanner request timed out.",
  invalidResponse: "Invalid scanner response.",
  incompleteCoverage: "Incomplete coverage",
  progressFallback: "Unable to load scanner progress",
  configFallback: "Unable to load scanner speed controls",
  saveTimeout: "Scanner settings save timed out. Refresh to verify the saved values.",
  saveInProgress: "A scanner configuration update is already in progress.",
} as const

const TRANSLATED_SCANNER_ERRORS = new Set<string>([
  ...Object.values(SCANNER_ERROR_MESSAGES),
  "The scanner is disabled by RUSTFS_SCANNER_ENABLED in the deployment environment.",
])

export function scannerErrorMessage(message: string | null | undefined, t: (key: string) => string): string {
  if (!message) return ""
  return TRANSLATED_SCANNER_ERRORS.has(message) ? t(message) : message
}

export function scannerDisabledReasonText(reason: string | null | undefined, t: (key: string) => string): string {
  if (reason?.includes("RUSTFS_SCANNER_ENABLED")) {
    return t("The scanner is disabled by RUSTFS_SCANNER_ENABLED in the deployment environment.")
  }
  return reason || t("The scanner is disabled.")
}
