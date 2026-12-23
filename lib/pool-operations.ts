export type PoolSupportState = "supported" | "unsupported"
export type RebalanceDisplayState =
  | "unsupported"
  | "idle"
  | "starting"
  | "running"
  | "stopping"
  | "completed"
  | "failed"
  | "stopped"
  | "unknown"
export type DecommissionDisplayState =
  | "unsupported"
  | "blocked-by-rebalance"
  | "ready"
  | "confirming"
  | "running"
  | "canceling"
  | "completed"
  | "failed"
  | "canceled"
  | "unknown"

export interface PoolUsageProgress {
  bytes: number
  objects: number
  versions: number
  eta: number
  elapsed: number
}

export interface RebalanceCleanupWarnings {
  count: number
  lastMessage?: string
  lastBucket?: string
  lastObject?: string
  lastAt?: string
  present?: boolean
}

export interface PoolDecommissionSummary {
  startTime?: string
  startSize: number
  totalSize: number
  currentSize: number
  complete: boolean
  failed: boolean
  canceled: boolean
  queued: boolean
  queuedBuckets: string[]
  decommissionedBuckets: string[]
  bucket: string
  prefix: string
  object: string
  stage: string
  objects: number
  objectsFailed: number
  bytes: number
  bytesFailed: number
  waitingReason?: string
}

export interface PoolSummary {
  id: string
  name: string
  total: number
  used: number
  available: number
  currentSize: number
  usagePercent: number
  lastUpdate?: string
  status: string
  decommissionStatus: string
  rebalanceStatus: string
  progress: PoolUsageProgress
  cleanupWarnings: RebalanceCleanupWarnings
  decommission: PoolDecommissionSummary
}

export interface PoolsOverview {
  pools: PoolSummary[]
  totalCapacity: number
  totalUsedCapacity: number
  totalAvailableCapacity: number
  poolCount: number
  supportState: PoolSupportState
}

export interface RebalanceStatus {
  id: string
  status: string
  startedAt?: string
  updatedAt?: string
  stoppedAt?: string
  finishedAt?: string
  message?: string
  progressPercent: number
  pools: PoolSummary[]
  totals: PoolUsageProgress
}

export interface DecommissionInfo {
  status: string
  poolStatus: string
  poolId: string
  complete: boolean
  failed: boolean
  canceled: boolean
  queued: boolean
  progressPercent: number
  objects: number
  objectsFailed: number
  versions: number
  bytes: number
  bytesFailed: number
  startSize: number
  totalSize: number
  currentSize: number
  bucket: string
  prefix: string
  object: string
  stage: string
  waitingReason?: string
  message?: string
  startedAt?: string
  updatedAt?: string
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" ? (value as JsonRecord) : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asStringArray(value: unknown): string[] {
  return asArray(value).map(String)
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function asIdString(value: unknown): string {
  return value === undefined || value === null ? "" : String(value)
}

function asNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

function pickFiniteNumber(...values: unknown[]): number | null {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) return value
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return null
}

function asBoolean(value: unknown): boolean {
  return typeof value === "boolean" ? value : false
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

function normalizeProgress(value: unknown): PoolUsageProgress {
  const record = asRecord(value)
  return {
    bytes: asNumber(record.bytes),
    objects: asNumber(record.objects),
    versions: asNumber(record.versions),
    eta: asNumber(record.eta),
    elapsed: asNumber(record.elapsed),
  }
}

function normalizeCleanupWarnings(value: unknown): RebalanceCleanupWarnings {
  const present = value !== undefined && value !== null && typeof value === "object"
  const record = asRecord(value)
  const entries = asArray(record.entries || record.Entries)
  const rawCount = record.count ?? record.Count
  return {
    count: rawCount === undefined || rawCount === null ? entries.length : asNumber(rawCount),
    lastMessage: asString(record.lastMsg || record.LastMsg || record.lastMessage || record.LastMessage) || undefined,
    lastBucket: asString(record.lastBucket || record.LastBucket) || undefined,
    lastObject: asString(record.lastObject || record.LastObject) || undefined,
    lastAt: asString(record.lastAt || record.LastAt) || undefined,
    present,
  }
}

function normalizeDecommissionSummary(value: unknown): PoolDecommissionSummary {
  const record = asRecord(value)
  return {
    startTime: asString(record.startTime || record.StartTime) || undefined,
    startSize: asNumber(record.startSize || record.StartSize),
    totalSize: asNumber(record.totalSize || record.TotalSize),
    currentSize: asNumber(record.currentSize || record.CurrentSize),
    complete: asBoolean(record.complete || record.Complete),
    failed: asBoolean(record.failed || record.Failed),
    canceled: asBoolean(record.canceled || record.Canceled),
    queued: asBoolean(record.queued || record.Queued),
    queuedBuckets: asStringArray(record.queuedBuckets || record.QueuedBuckets),
    decommissionedBuckets: asStringArray(record.decommissionedBuckets || record.DecommissionedBuckets),
    bucket: asString(record.bucket || record.Bucket),
    prefix: asString(record.prefix || record.Prefix),
    object: asString(record.object || record.Object),
    stage: asString(record.stage || record.Stage),
    objects: asNumber(record.objectsDecommissioned || record.ObjectsDecommissioned || record.objects || record.Objects),
    objectsFailed: asNumber(
      record.objectsDecommissionedFailed || record.ObjectsDecommissionedFailed || record.objectsFailed,
    ),
    bytes: asNumber(record.bytesDecommissioned || record.BytesDecommissioned || record.bytes || record.Bytes),
    bytesFailed: asNumber(record.bytesDecommissionedFailed || record.BytesDecommissionedFailed || record.bytesFailed),
    waitingReason: asString(record.waitingReason || record.WaitingReason) || undefined,
  }
}

function hasProgress(progress: PoolUsageProgress): boolean {
  return Boolean(progress.bytes || progress.objects || progress.versions || progress.eta || progress.elapsed)
}

function aggregatePoolProgress(pools: PoolSummary[]): PoolUsageProgress {
  return pools.reduce(
    (totals, pool) => ({
      bytes: totals.bytes + pool.progress.bytes,
      objects: totals.objects + pool.progress.objects,
      versions: totals.versions + pool.progress.versions,
      eta: Math.max(totals.eta, pool.progress.eta),
      elapsed: Math.max(totals.elapsed, pool.progress.elapsed),
    }),
    { bytes: 0, objects: 0, versions: 0, eta: 0, elapsed: 0 },
  )
}

function hasExplicitProgressPercent(record: JsonRecord): boolean {
  return (
    record.progressPercent !== undefined ||
    record.ProgressPercent !== undefined ||
    record.percent !== undefined ||
    record.Percent !== undefined
  )
}

function deriveRebalanceProgressPercent(status: string, pools: PoolSummary[]): number {
  const state = normalizeState(status)
  const rebalancePools = participatingRebalancePools(pools)
  if (
    ["completed", "complete", "success", "finished"].includes(state) &&
    rebalancePools.length > 0 &&
    rebalancePools.every(isCompletedRebalancePool)
  ) {
    return 100
  }
  if (rebalancePools.length === 0) return 0

  const finishedPools = rebalancePools.filter(isCompletedRebalancePool).length
  return Math.round((finishedPools / rebalancePools.length) * 100)
}

function pickStatus(record: JsonRecord): string {
  return (
    asString(record.status) ||
    asString(record.State) ||
    asString(record.state) ||
    asString(record.phase) ||
    asString(record.result)
  )
}

function pickFieldStatus(record: JsonRecord, camelKey: string, pascalKey: string): string {
  return asString(record[camelKey]) || asString(record[pascalKey])
}

function derivePoolLifecycleStatus(decommissionStatus: string): string {
  const state = normalizeState(decommissionStatus)
  if (["complete", "completed", "success", "finished"].includes(state)) return "decommissioned"
  if (["failed", "canceled", "cancelled"].includes(state)) return "blocked"
  if (["queued", "running", "starting", "started", "in_progress", "in-progress", "stopping"].includes(state)) {
    return "decommissioning"
  }
  return "active"
}

function normalizePool(value: unknown, index: number): PoolSummary {
  const record = asRecord(value)
  const decommissionInfo = asRecord(record.decommissionInfo || record.DecommissionInfo)
  const decommission = normalizeDecommissionSummary(decommissionInfo)
  const total =
    pickFiniteNumber(
      record.total,
      record.capacity,
      record.totalSize,
      record.Total,
      record.TotalSize,
      decommission.totalSize || undefined,
    ) ?? 0
  const explicitUsed = pickFiniteNumber(record.usedSize, record.UsedSize, record.usedCapacity, record.UsedCapacity)
  const rawUsed = pickFiniteNumber(record.used, record.Used)
  const used =
    explicitUsed !== null
      ? Math.max(explicitUsed, 0)
      : rawUsed !== null
        ? Math.max(rawUsed > 0 && rawUsed <= 1 && total > 0 ? total * rawUsed : rawUsed, 0)
        : Math.max(decommission.currentSize, 0)
  const currentSize = pickFiniteNumber(record.currentSize, record.CurrentSize) ?? decommission.currentSize
  const available =
    pickFiniteNumber(record.available, record.availableCapacity, record.Available, record.AvailableCapacity) ??
    Math.max(total - used, 0)
  const explicitPercent = pickFiniteNumber(record.usagePercent, record.UsagePercent)
  const rawUsagePercent =
    explicitPercent ?? (explicitUsed === null && rawUsed !== null && rawUsed <= 1 ? rawUsed : null)
  const usagePercent =
    rawUsagePercent !== null
      ? clampPercent(rawUsagePercent > 0 && rawUsagePercent <= 1 ? rawUsagePercent * 100 : rawUsagePercent)
      : total > 0
        ? clampPercent((used / total) * 100)
        : 0
  const progress = normalizeProgress(record.progress || record.Progress)
  const cleanupWarnings = normalizeCleanupWarnings(record.cleanupWarnings || record.CleanupWarnings)
  const rawId =
    record.id ?? record.poolId ?? record.pool ?? record.index ?? record.ID ?? record.PoolID ?? record.poolIndex
  const decommissionStatus =
    pickFieldStatus(record, "decommissionStatus", "DecommissionStatus") || deriveDecommissionStatus(decommissionInfo)
  const poolStopping = asBoolean(record.stopping ?? record.Stopping)
  const rebalanceStatus = poolStopping ? "stopping" : pickFieldStatus(record, "rebalanceStatus", "RebalanceStatus")
  const lifecycleStatus = pickStatus(record) || derivePoolLifecycleStatus(decommissionStatus)

  return {
    id: String(rawId ?? index),
    name: asString(record.name) || asString(record.cmdline) || `Pool ${String(rawId ?? index)}`,
    total,
    used,
    available,
    currentSize,
    usagePercent,
    lastUpdate: asString(record.lastUpdate || record.LastUpdate || record.updatedAt || record.UpdatedAt) || undefined,
    status: lifecycleStatus,
    decommissionStatus,
    rebalanceStatus,
    progress,
    cleanupWarnings,
    decommission,
  }
}

function computeOverview(pools: PoolSummary[]): PoolsOverview {
  const totalCapacity = pools.reduce((sum, pool) => sum + pool.total, 0)
  const totalUsedCapacity = pools.reduce((sum, pool) => sum + pool.used, 0)
  const totalAvailableCapacity = pools.reduce((sum, pool) => sum + pool.available, 0)
  return {
    pools,
    totalCapacity,
    totalUsedCapacity,
    totalAvailableCapacity,
    poolCount: pools.length,
    supportState: pools.length > 1 ? "supported" : "unsupported",
  }
}

export function normalizePoolsOverview(value: unknown): PoolsOverview {
  const record = asRecord(value)
  const poolsSource = asArray(record.pools).length
    ? asArray(record.pools)
    : asArray(record.Pools).length
      ? asArray(record.Pools)
      : asArray(value)
  const pools = poolsSource.map((pool, index) => normalizePool(pool, index))
  return computeOverview(pools)
}

const INTERNAL_REBALANCE_NOTE_PREFIXES = [
  "deferred transient rebalance entry failure:",
  "deferred rebalance source cleanup conflict:",
  "rebalance stop propagation incomplete:",
]

function isInternalRebalancePoolNote(message: string): boolean {
  const normalized = message.trim().toLowerCase()
  return INTERNAL_REBALANCE_NOTE_PREFIXES.some((prefix) => normalized.startsWith(prefix))
}

export function normalizeRebalanceStatus(value: unknown): RebalanceStatus {
  const record = asRecord(value)
  const poolsSource = asArray(record.pools).length
    ? asArray(record.pools)
    : asArray(record.Pools).length
      ? asArray(record.Pools)
      : []
  const failedPoolErrors: string[] = []
  const pools = poolsSource.map((pool, index) => {
    const normalized = normalizePool(pool, index)
    const poolRecord = asRecord(pool)
    const poolStopping = asBoolean(poolRecord.stopping ?? poolRecord.Stopping)
    const poolError = asString(poolRecord.lastError || poolRecord.LastError).trim()
    const actionableError = Boolean(poolError) && !isInternalRebalancePoolNote(poolError)
    const rawPoolStatus = normalized.rebalanceStatus || pickStatus(poolRecord)
    const rebalanceStatus = poolStopping ? "stopping" : rawPoolStatus || (actionableError ? "failed" : "")
    if (actionableError && (poolStopping || ["failed", "error"].includes(normalizeState(rebalanceStatus)))) {
      failedPoolErrors.push(poolError)
    }
    return {
      ...normalized,
      rebalanceStatus,
    }
  })
  const explicitTotals = normalizeProgress(record.progress || record.Progress || record.totals || record.Totals)
  const totalsAreExplicit = hasProgress(explicitTotals)
  const totals = totalsAreExplicit ? explicitTotals : aggregatePoolProgress(pools)
  const rawStatus = pickStatus(record) || deriveStatusFromPools(pools)
  const topStopping =
    asBoolean(record.stopping ?? record.Stopping) ||
    Boolean(asRecord(record.stopPropagation || record.StopPropagation).pendingTerminalReload)
  const status =
    topStopping &&
    !["stopped", "completed", "complete", "finished", "failed", "error"].includes(normalizeState(rawStatus))
      ? "stopping"
      : rawStatus
  const rawProgress = hasExplicitProgressPercent(record)
    ? asNumber(record.progressPercent || record.ProgressPercent || record.percent || record.Percent)
    : totalsAreExplicit && totals.bytes > 0 && pools.length > 0
      ? (pools.reduce((sum, pool) => sum + pool.progress.bytes, 0) / totals.bytes) * 100
      : deriveRebalanceProgressPercent(status, pools)

  return {
    id: asString(record.id) || asString(record.ID),
    status,
    startedAt: asString(record.startedAt || record.StartedAt) || undefined,
    updatedAt: asString(record.updatedAt || record.UpdatedAt) || undefined,
    stoppedAt: asString(record.stoppedAt || record.StoppedAt) || undefined,
    finishedAt: asString(record.finishedAt || record.FinishedAt) || undefined,
    message: asString(record.message || record.Message) || failedPoolErrors[0] || undefined,
    progressPercent: clampPercent(rawProgress),
    pools,
    totals,
  }
}

export function normalizeDecommissionInfo(value: unknown, fallbackPoolId = ""): DecommissionInfo {
  const record = asRecord(value)
  const info = asRecord(record.decommissionInfo || record.DecommissionInfo || value)
  const status = pickStatus(record) || pickStatus(info) || deriveDecommissionStatus(info)
  const poolStatus = pickFieldStatus(record, "poolStatus", "PoolStatus")
  const startSize = asNumber(info.startSize || info.StartSize)
  const totalSize =
    asNumber(info.totalSize || info.TotalSize) || asNumber(record.totalSize || record.TotalSize || record.capacity)
  const bytes = asNumber(info.bytesDecommissioned || info.BytesDecommissioned || info.bytes || info.Bytes)
  const progressBase = Math.max(totalSize - startSize, 0)
  const rawProgress =
    asNumber(info.progressPercent || info.ProgressPercent || info.percent || info.Percent) ||
    (asBoolean(info.complete || info.Complete) ? 100 : progressBase > 0 ? (bytes / progressBase) * 100 : 0)

  return {
    status,
    poolStatus,
    poolId:
      asIdString(
        record.id ??
          record.poolId ??
          record.pool ??
          record.ID ??
          record.PoolID ??
          info.poolId ??
          info.pool ??
          info.PoolID,
      ) || fallbackPoolId,
    complete: asBoolean(info.complete || info.Complete),
    failed: asBoolean(info.failed || info.Failed),
    canceled: asBoolean(info.canceled || info.Canceled),
    queued: asBoolean(info.queued || info.Queued),
    progressPercent: clampPercent(rawProgress),
    objects: asNumber(
      info.objectsDecommissioned || info.ObjectsDecommissioned || info.objects || info.Objects || info.objectCount,
    ),
    objectsFailed: asNumber(info.objectsDecommissionedFailed || info.ObjectsDecommissionedFailed || info.objectsFailed),
    versions: asNumber(info.versions || info.Versions || info.versionCount),
    bytes,
    bytesFailed: asNumber(info.bytesDecommissionedFailed || info.BytesDecommissionedFailed || info.bytesFailed),
    startSize,
    totalSize,
    currentSize: asNumber(info.currentSize || info.CurrentSize || info.size || info.Size),
    bucket: asString(info.bucket || info.Bucket),
    prefix: asString(info.prefix || info.Prefix),
    object: asString(info.object || info.Object),
    stage: asString(info.stage || info.Stage),
    waitingReason: asString(info.waitingReason || info.WaitingReason) || undefined,
    message: asString(info.message || info.Message) || undefined,
    startedAt: asString(info.startedAt || info.StartedAt || info.startTime || info.StartTime) || undefined,
    updatedAt: asString(info.updatedAt || info.UpdatedAt) || undefined,
  }
}

export function normalizeDecommissionStatus(value: unknown): DecommissionInfo[] {
  const record = asRecord(value)
  const source = asArray(record.pools).length
    ? asArray(record.pools)
    : asArray(record.Pools).length
      ? asArray(record.Pools)
      : []
  if (source.length === 0 && Object.keys(record).length > 0) {
    const poolId = asIdString(record.id ?? record.poolId ?? record.pool ?? record.ID ?? record.PoolID)
    return [normalizeDecommissionInfo(record, poolId)]
  }
  return source.map((item) => {
    const itemRecord = asRecord(item)
    const poolId = asIdString(
      itemRecord.id ?? itemRecord.poolId ?? itemRecord.pool ?? itemRecord.ID ?? itemRecord.PoolID,
    )
    return normalizeDecommissionInfo(item, poolId)
  })
}

function normalizeState(value: string): string {
  return value.trim().toLowerCase()
}

export function isRebalanceNotStartedError(error: unknown): boolean {
  return error instanceof Error && normalizeState(error.message) === "pool rebalance is not started"
}

function deriveDecommissionStatus(info: JsonRecord): string {
  if (asBoolean(info.complete || info.Complete)) return "complete"
  if (asBoolean(info.failed || info.Failed)) return "failed"
  if (asBoolean(info.canceled || info.Canceled)) return "canceled"
  if (asBoolean(info.queued || info.Queued)) return "queued"
  if (asString(info.startTime || info.StartTime)) return "running"
  return ""
}

function isIdleRebalancePool(pool: PoolSummary): boolean {
  return ["", "none", "not_started", "not-started", "idle"].includes(normalizeState(pool.rebalanceStatus))
}

function isCompletedRebalancePool(pool: PoolSummary): boolean {
  return ["completed", "complete", "success", "finished"].includes(normalizeState(pool.rebalanceStatus))
}

function participatingRebalancePools(pools: PoolSummary[]): PoolSummary[] {
  return pools.filter((pool) => !isIdleRebalancePool(pool) || hasProgress(pool.progress))
}

function deriveStatusFromPools(pools: PoolSummary[]): string {
  if (pools.length === 0) return ""

  const states = pools.map((pool) => normalizeState(pool.rebalanceStatus))
  if (states.some((state) => ["failed", "error"].includes(state))) return "failed"
  if (states.some((state) => ["stopping", "stop_requested", "stop-requested"].includes(state))) return "stopping"
  if (
    states.some((state) =>
      ["running", "in_progress", "in-progress", "progressing", "starting", "started"].includes(state),
    )
  ) {
    return "running"
  }
  if (states.some((state) => ["stopped", "stopped_by_user", "cancelled", "canceled"].includes(state))) return "stopped"
  const rebalancePools = participatingRebalancePools(pools)
  if (rebalancePools.length > 0 && rebalancePools.every(isCompletedRebalancePool)) {
    return "completed"
  }
  if (pools.some(isCompletedRebalancePool) && pools.some(isIdleRebalancePool)) return "running"
  if (pools.every(isIdleRebalancePool)) return ""
  return ""
}

export function deriveRebalanceDisplayState(
  status: RebalanceStatus | null,
  supportState: PoolSupportState,
): RebalanceDisplayState {
  if (supportState === "unsupported") return "unsupported"
  if (!status) return "idle"

  const state = normalizeState(status.status)
  if (!state) return status.id ? "starting" : "idle"
  if (["running", "in_progress", "in-progress", "progressing"].includes(state)) return "running"
  if (["starting", "started"].includes(state)) return "starting"
  if (["stopping", "stop_requested", "stop-requested"].includes(state)) return "stopping"
  if (["completed", "complete", "success", "finished"].includes(state)) return "completed"
  if (["failed", "error"].includes(state)) return "failed"
  if (["stopped", "stopped_by_user", "cancelled", "canceled"].includes(state)) return "stopped"
  if (["idle", "none", "not_started", "not-started"].includes(state)) return "idle"
  return "unknown"
}

export type PoolReloadMode = "expand" | "decommission"
export type PoolMaintenanceMode = PoolReloadMode
export type TopologyTransitionKind = "expand" | "decommission" | "noop" | "invalid"
export type CheckSeverity = "pass" | "warn" | "fail"

export interface PoolGeometrySummary {
  poolIndex: number
  cmdLine: string
  setCount: number
  drivesPerSet: number
  parityDrives: number
  dataDrives: number
  endpointCount: number
  localEndpointCount: number
  hosts: string[]
  decommissioned: boolean
  decommissionComplete: boolean
  unresolvedEntries: number
  hostFailureRisk: boolean
}

export interface TopologyDiffSummary {
  kind: TopologyTransitionKind
  currentPools: PoolGeometrySummary[]
  targetPools: PoolGeometrySummary[]
  addedPools: PoolGeometrySummary[]
  removedPools: PoolGeometrySummary[]
  retainedPools: PoolGeometrySummary[]
  errors: string[]
  warnings: string[]
}

export interface ValidationCheckItem {
  id: string
  category: string
  title: string
  status: CheckSeverity
  summary: string
  remediation?: string
  details: string[]
}

export interface PeerMaintenanceStatus {
  endpoint: string
  isLocal: boolean
  reachable: boolean
  maintenanceActive: boolean
  configFilePath?: string
  configSha256?: string
  topologyGeneration: number
  error?: string
}

export interface PendingPoolCommit {
  targetGeneration?: number
  targetVolumes?: string[]
  mode?: PoolMaintenanceMode
  unacknowledgedPeers?: string[]
  startedAt?: string
}

export interface PoolMaintenanceStatus {
  epoch?: number
  active: boolean
  mode?: PoolReloadMode
  enteredAt?: string
  enteredBy?: string
  reason?: string
  configLocked: boolean
  configFilePath?: string
  configFileExists: boolean
  configFileLocked: boolean
  baselineConfigSha256?: string
  currentConfigSha256?: string
  configFileChanged: boolean
  lockedVolumes: string[]
  activeVolumes: string[]
  activePools: PoolGeometrySummary[]
  activePoolCount: number
  topologyGeneration: number
  deploymentId: string
  processPid: number
  lastCheckAt?: string
  lastCheckPassed?: boolean
  lastPreflightAt?: string
  lastPreflightReady?: boolean
  lastReloadAt?: string
  lastReloadGeneration?: number
  lastError?: string
  canExitMaintenance: boolean
  readyForHotReload: boolean
  pendingCommit?: PendingPoolCommit
  peers: PeerMaintenanceStatus[]
}

export interface PoolConfigCheckReport {
  valid: boolean
  canExitMaintenance: boolean
  checkedAt: string
  source: string
  configFilePath?: string
  configSha256?: string
  mode?: PoolReloadMode
  transitionKind: TopologyTransitionKind
  candidateVolumes: string[]
  diff?: TopologyDiffSummary
  checks: ValidationCheckItem[]
  errors: string[]
  warnings: string[]
  summary: string
}

export interface CandidateDiskProbe {
  poolIndex: number
  endpoint: string
  host: string
  isLocal: boolean
  reachable: boolean
  formatState: string
  deploymentId?: string
  totalBytes: number
  freeBytes: number
  freeInodes: number
  fsType: string
  error?: string
}

export interface CandidateDiskProbeReport {
  ok: boolean
  disks: CandidateDiskProbe[]
  errors: string[]
  warnings: string[]
}

export interface NodePreflightStatus {
  endpoint: string
  isLocal: boolean
  reachable: boolean
  formatsReady?: boolean
  version?: string
  configFilePath?: string
  configSha256?: string
  configMatches?: boolean
  maintenanceActive?: boolean
  topologyGeneration?: number
  rlimitNofileSoft?: number
  rlimitNofileHard?: number
  clockSkewMs?: number
  error?: string
}

export interface PoolPreflightReport {
  ready: boolean
  canExitMaintenance: boolean
  readyForHotReload: boolean
  checkedAt: string
  maintenanceActive: boolean
  configCheck: PoolConfigCheckReport
  diskProbe?: CandidateDiskProbeReport
  nodes: NodePreflightStatus[]
  checks: ValidationCheckItem[]
  errors: string[]
  warnings: string[]
  summary: string
}

export interface PeerReloadResult {
  endpoint: string
  isLocal: boolean
  success: boolean
  generation?: number
  error?: string
}

export interface PoolHotReloadOutcome {
  configPersistedVerified?: boolean
  reloaded: boolean
  aborted: boolean
  maintenanceExited: boolean
  zeroDowntime: boolean
  processPid: number
  previousGeneration: number
  newGeneration: number
  previousPoolCount: number
  newPoolCount: number
  transitionKind: TopologyTransitionKind
  activeVolumes: string[]
  activePools: PoolGeometrySummary[]
  peerResults: PeerReloadResult[]
  preflight?: PoolPreflightReport
  message: string
  completedAt: string
}

export interface EnterMaintenancePayload {
  mode: PoolReloadMode
  reason?: string
  configFilePath?: string
}

export interface ExitMaintenancePayload {
  apply: boolean
  mode?: PoolReloadMode
  volumes?: string[]
  volumesSpec?: string
  configFilePath?: string
}

export interface PoolConfigCheckPayload {
  mode?: PoolReloadMode
  volumes?: string[]
  volumesSpec?: string
  configFilePath?: string
}

export interface PoolPreflightPayload {
  mode?: PoolReloadMode
  volumes?: string[]
  volumesSpec?: string
  configFilePath?: string
}

export interface PoolReloadPayload {
  mode?: PoolReloadMode
  volumes?: string[]
  volumesSpec?: string
  configFilePath?: string
  requireMaintenance?: boolean
}

function asOptionalBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function asOptionalNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  return undefined
}

function normalizeReloadMode(value: unknown): PoolReloadMode | undefined {
  const normalized = asString(value).trim().toLowerCase()
  if (normalized === "expand") return "expand"
  if (normalized === "decommission") return "decommission"
  return undefined
}

function normalizeTransitionKind(value: unknown): TopologyTransitionKind {
  const normalized = asString(value).trim().toLowerCase()
  if (normalized === "expand" || normalized === "decommission" || normalized === "noop") return normalized
  return "invalid"
}

function normalizeSeverity(value: unknown): CheckSeverity {
  const normalized = asString(value).trim().toLowerCase()
  if (normalized === "pass" || normalized === "warn") return normalized
  return "fail"
}

function normalizePoolGeometry(value: unknown, fallbackIndex = 0): PoolGeometrySummary {
  const record = asRecord(value)
  return {
    poolIndex: asNumber(record.poolIndex ?? record.pool_index ?? fallbackIndex),
    cmdLine: asString(record.cmdLine ?? record.cmd_line),
    setCount: asNumber(record.setCount ?? record.set_count),
    drivesPerSet: asNumber(record.drivesPerSet ?? record.drives_per_set),
    parityDrives: asNumber(record.parityDrives ?? record.parity_drives),
    dataDrives: asNumber(record.dataDrives ?? record.data_drives),
    endpointCount: asNumber(record.endpointCount ?? record.endpoint_count),
    localEndpointCount: asNumber(record.localEndpointCount ?? record.local_endpoint_count),
    hosts: asStringArray(record.hosts),
    decommissioned: asBoolean(record.decommissioned),
    decommissionComplete: asBoolean(record.decommissionComplete ?? record.decommission_complete),
    unresolvedEntries: asNumber(record.unresolvedEntries ?? record.unresolved_entries),
    hostFailureRisk: asBoolean(record.hostFailureRisk ?? record.host_failure_risk),
  }
}

function normalizeTopologyDiff(value: unknown): TopologyDiffSummary | undefined {
  if (!value || typeof value !== "object") return undefined
  const record = asRecord(value)
  return {
    kind: normalizeTransitionKind(record.kind),
    currentPools: asArray(record.currentPools ?? record.current_pools).map((item, idx) =>
      normalizePoolGeometry(item, idx),
    ),
    targetPools: asArray(record.targetPools ?? record.target_pools).map((item, idx) =>
      normalizePoolGeometry(item, idx),
    ),
    addedPools: asArray(record.addedPools ?? record.added_pools).map((item, idx) => normalizePoolGeometry(item, idx)),
    removedPools: asArray(record.removedPools ?? record.removed_pools).map((item, idx) =>
      normalizePoolGeometry(item, idx),
    ),
    retainedPools: asArray(record.retainedPools ?? record.retained_pools).map((item, idx) =>
      normalizePoolGeometry(item, idx),
    ),
    errors: asStringArray(record.errors),
    warnings: asStringArray(record.warnings),
  }
}

function normalizeValidationCheckItem(value: unknown, fallbackIndex = 0): ValidationCheckItem {
  const record = asRecord(value)
  return {
    id: asString(record.id) || `check-${fallbackIndex}`,
    category: asString(record.category) || "config",
    title: asString(record.title),
    status: normalizeSeverity(record.status),
    summary: asString(record.summary),
    remediation: asString(record.remediation) || undefined,
    details: asStringArray(record.details),
  }
}

function normalizePendingPoolCommit(record: JsonRecord): PendingPoolCommit | undefined {
  const rawPendingCommit = record.pendingCommit ?? record.pending_commit
  if (rawPendingCommit && typeof rawPendingCommit === "object" && !Array.isArray(rawPendingCommit)) {
    const pending = asRecord(rawPendingCommit)
    const rawVolumes = pending.targetVolumes ?? pending.target_volumes
    const rawPeers = pending.unacknowledgedPeers ?? pending.unacknowledged_peers
    return {
      targetGeneration: asOptionalNumber(
        pending.targetGeneration ??
          pending.target_generation ??
          pending.pendingGeneration ??
          pending.pending_generation,
      ),
      targetVolumes: rawVolumes !== undefined ? asStringArray(rawVolumes) : undefined,
      mode: normalizeReloadMode(pending.mode),
      unacknowledgedPeers: rawPeers !== undefined ? asStringArray(rawPeers) : undefined,
      startedAt: asString(pending.startedAt ?? pending.started_at) || undefined,
    }
  }

  const topLevelGeneration = asOptionalNumber(record.pendingGeneration ?? record.pending_generation)
  const topLevelPeers = record.unacknowledgedPeers ?? record.unacknowledged_peers
  if (topLevelGeneration !== undefined || Array.isArray(topLevelPeers)) {
    return {
      targetGeneration: topLevelGeneration,
      unacknowledgedPeers: Array.isArray(topLevelPeers) ? asStringArray(topLevelPeers) : undefined,
    }
  }

  return undefined
}

export function normalizePoolMaintenanceStatus(value: unknown): PoolMaintenanceStatus {
  const record = asRecord(value)
  return {
    epoch: asOptionalNumber(record.epoch),
    active: asBoolean(record.active),
    mode: normalizeReloadMode(record.mode),
    enteredAt: asString(record.enteredAt ?? record.entered_at) || undefined,
    enteredBy: asString(record.enteredBy ?? record.entered_by) || undefined,
    reason: asString(record.reason) || undefined,
    configLocked: asBoolean(record.configLocked ?? record.config_locked),
    configFilePath: asString(record.configFilePath ?? record.config_file_path) || undefined,
    configFileExists: asBoolean(record.configFileExists ?? record.config_file_exists),
    configFileLocked: asBoolean(record.configFileLocked ?? record.config_file_locked),
    baselineConfigSha256: asString(record.baselineConfigSha256 ?? record.baseline_config_sha256) || undefined,
    currentConfigSha256: asString(record.currentConfigSha256 ?? record.current_config_sha256) || undefined,
    configFileChanged: asBoolean(record.configFileChanged ?? record.config_file_changed),
    lockedVolumes: asStringArray(record.lockedVolumes ?? record.locked_volumes),
    activeVolumes: asStringArray(record.activeVolumes ?? record.active_volumes),
    activePools: asArray(record.activePools ?? record.active_pools).map((item, idx) =>
      normalizePoolGeometry(item, idx),
    ),
    activePoolCount: asNumber(record.activePoolCount ?? record.active_pool_count),
    topologyGeneration: asNumber(record.topologyGeneration ?? record.topology_generation),
    deploymentId: asString(record.deploymentId ?? record.deployment_id),
    processPid: asNumber(record.processPid ?? record.process_pid),
    lastCheckAt: asString(record.lastCheckAt ?? record.last_check_at) || undefined,
    lastCheckPassed: asOptionalBoolean(record.lastCheckPassed ?? record.last_check_passed),
    lastPreflightAt: asString(record.lastPreflightAt ?? record.last_preflight_at) || undefined,
    lastPreflightReady: asOptionalBoolean(record.lastPreflightReady ?? record.last_preflight_ready),
    lastReloadAt: asString(record.lastReloadAt ?? record.last_reload_at) || undefined,
    lastReloadGeneration: asOptionalNumber(record.lastReloadGeneration ?? record.last_reload_generation),
    lastError: asString(record.lastError ?? record.last_error) || undefined,
    canExitMaintenance: asBoolean(record.canExitMaintenance ?? record.can_exit_maintenance),
    readyForHotReload: asBoolean(record.readyForHotReload ?? record.ready_for_hot_reload),
    pendingCommit: normalizePendingPoolCommit(record),
    peers: asArray(record.peers).map((item) => {
      const peer = asRecord(item)
      return {
        endpoint: asString(peer.endpoint),
        isLocal: asBoolean(peer.isLocal ?? peer.is_local),
        reachable: asBoolean(peer.reachable),
        maintenanceActive: asBoolean(peer.maintenanceActive ?? peer.maintenance_active),
        configFilePath: asString(peer.configFilePath ?? peer.config_file_path) || undefined,
        configSha256: asString(peer.configSha256 ?? peer.config_sha256) || undefined,
        topologyGeneration: asNumber(peer.topologyGeneration ?? peer.topology_generation),
        error: asString(peer.error) || undefined,
      }
    }),
  }
}

export function normalizePoolConfigCheckReport(value: unknown): PoolConfigCheckReport {
  const record = asRecord(value)
  return {
    valid: asBoolean(record.valid),
    canExitMaintenance: asBoolean(record.canExitMaintenance ?? record.can_exit_maintenance),
    checkedAt: asString(record.checkedAt ?? record.checked_at),
    source: asString(record.source),
    configFilePath: asString(record.configFilePath ?? record.config_file_path) || undefined,
    configSha256: asString(record.configSha256 ?? record.config_sha256) || undefined,
    mode: normalizeReloadMode(record.mode),
    transitionKind: normalizeTransitionKind(record.transitionKind ?? record.transition_kind),
    candidateVolumes: asStringArray(record.candidateVolumes ?? record.candidate_volumes),
    diff: normalizeTopologyDiff(record.diff),
    checks: asArray(record.checks).map((item, idx) => normalizeValidationCheckItem(item, idx)),
    errors: asStringArray(record.errors),
    warnings: asStringArray(record.warnings),
    summary: asString(record.summary),
  }
}

export function normalizePoolPreflightReport(value: unknown): PoolPreflightReport {
  const record = asRecord(value)
  const rawProbe = record.diskProbe ?? record.disk_probe
  const diskProbe: CandidateDiskProbeReport | undefined =
    rawProbe && typeof rawProbe === "object"
      ? {
          ok: asBoolean(asRecord(rawProbe).ok),
          disks: asArray(asRecord(rawProbe).disks).map((item) => {
            const disk = asRecord(item)
            return {
              poolIndex: asNumber(disk.poolIndex ?? disk.pool_index),
              endpoint: asString(disk.endpoint),
              host: asString(disk.host),
              isLocal: asBoolean(disk.isLocal ?? disk.is_local),
              reachable: asBoolean(disk.reachable),
              formatState: asString(disk.formatState ?? disk.format_state),
              deploymentId: asString(disk.deploymentId ?? disk.deployment_id) || undefined,
              totalBytes: asNumber(disk.totalBytes ?? disk.total_bytes),
              freeBytes: asNumber(disk.freeBytes ?? disk.free_bytes),
              freeInodes: asNumber(disk.freeInodes ?? disk.free_inodes),
              fsType: asString(disk.fsType ?? disk.fs_type),
              error: asString(disk.error) || undefined,
            }
          }),
          errors: asStringArray(asRecord(rawProbe).errors),
          warnings: asStringArray(asRecord(rawProbe).warnings),
        }
      : undefined

  return {
    ready: asBoolean(record.ready),
    canExitMaintenance: asBoolean(record.canExitMaintenance ?? record.can_exit_maintenance),
    readyForHotReload: asBoolean(record.readyForHotReload ?? record.ready_for_hot_reload),
    checkedAt: asString(record.checkedAt ?? record.checked_at),
    maintenanceActive: asBoolean(record.maintenanceActive ?? record.maintenance_active),
    configCheck: normalizePoolConfigCheckReport(record.configCheck ?? record.config_check),
    diskProbe,
    nodes: asArray(record.nodes).map((item) => {
      const node = asRecord(item)
      return {
        endpoint: asString(node.endpoint),
        isLocal: asBoolean(node.isLocal ?? node.is_local),
        reachable: asBoolean(node.reachable),
        formatsReady: asOptionalBoolean(node.formatsReady ?? node.formats_ready),
        version: asString(node.version) || undefined,
        configFilePath: asString(node.configFilePath ?? node.config_file_path) || undefined,
        configSha256: asString(node.configSha256 ?? node.config_sha256) || undefined,
        configMatches: asOptionalBoolean(node.configMatches ?? node.config_matches),
        maintenanceActive: asOptionalBoolean(node.maintenanceActive ?? node.maintenance_active),
        topologyGeneration: asOptionalNumber(node.topologyGeneration ?? node.topology_generation),
        rlimitNofileSoft: asOptionalNumber(node.rlimitNofileSoft ?? node.rlimit_nofile_soft),
        rlimitNofileHard: asOptionalNumber(node.rlimitNofileHard ?? node.rlimit_nofile_hard),
        clockSkewMs: asOptionalNumber(node.clockSkewMs ?? node.clock_skew_ms),
        error: asString(node.error) || undefined,
      }
    }),
    checks: asArray(record.checks).map((item, idx) => normalizeValidationCheckItem(item, idx)),
    errors: asStringArray(record.errors),
    warnings: asStringArray(record.warnings),
    summary: asString(record.summary),
  }
}

export function normalizePoolHotReloadOutcome(value: unknown): PoolHotReloadOutcome {
  const record = asRecord(value)
  const rawPreflight = record.preflight
  return {
    configPersistedVerified: asOptionalBoolean(record.configPersistedVerified ?? record.config_persisted_verified),
    reloaded: asBoolean(record.reloaded),
    aborted: asBoolean(record.aborted),
    maintenanceExited: asBoolean(record.maintenanceExited ?? record.maintenance_exited),
    zeroDowntime: asBoolean(record.zeroDowntime ?? record.zero_downtime),
    processPid: asNumber(record.processPid ?? record.process_pid),
    previousGeneration: asNumber(record.previousGeneration ?? record.previous_generation),
    newGeneration: asNumber(record.newGeneration ?? record.new_generation),
    previousPoolCount: asNumber(record.previousPoolCount ?? record.previous_pool_count),
    newPoolCount: asNumber(record.newPoolCount ?? record.new_pool_count),
    transitionKind: normalizeTransitionKind(record.transitionKind ?? record.transition_kind),
    activeVolumes: asStringArray(record.activeVolumes ?? record.active_volumes),
    activePools: asArray(record.activePools ?? record.active_pools).map((item, idx) =>
      normalizePoolGeometry(item, idx),
    ),
    peerResults: asArray(record.peerResults ?? record.peer_results).map((item) => {
      const peer = asRecord(item)
      return {
        endpoint: asString(peer.endpoint),
        isLocal: asBoolean(peer.isLocal ?? peer.is_local),
        success: asBoolean(peer.success),
        generation: asOptionalNumber(peer.generation),
        error: asString(peer.error) || undefined,
      }
    }),
    preflight:
      rawPreflight && typeof rawPreflight === "object" ? normalizePoolPreflightReport(rawPreflight) : undefined,
    message: asString(record.message),
    completedAt: asString(record.completedAt ?? record.completed_at),
  }
}

export function formatVolumesSpec(volumes: string[]): string {
  return volumes
    .map((entry) => entry.trim())
    .filter(Boolean)
    .join(" ")
}

export function formatPoolStripeGeometry(
  geometry?: Pick<PoolGeometrySummary, "setCount" | "drivesPerSet" | "dataDrives" | "parityDrives"> | null,
): string {
  if (!geometry || geometry.setCount <= 0 || geometry.drivesPerSet <= 0) return "--"
  return `${geometry.setCount} x ${geometry.drivesPerSet} (EC:${geometry.dataDrives}+${geometry.parityDrives})`
}

export function findPoolGeometry(
  pool: Pick<PoolSummary, "id" | "name">,
  activePools: PoolGeometrySummary[],
): PoolGeometrySummary | undefined {
  if (activePools.length === 0) return undefined
  const normalizedName = pool.name.trim()
  if (normalizedName) {
    const byCmdLine = activePools.find((item) => item.cmdLine.trim() === normalizedName)
    if (byCmdLine) return byCmdLine
  }
  const normalizedId = pool.id.trim()
  if (normalizedId !== "") {
    const numericId = Number(normalizedId)
    if (Number.isInteger(numericId)) {
      return activePools.find((item) => item.poolIndex === numericId)
    }
  }
  return undefined
}

export function buildSuggestedDecommissionVolumes(activeVolumes: string[], completedPoolCmdLines: string[]): string {
  const removed = new Set(completedPoolCmdLines.map((item) => item.trim()).filter(Boolean))
  return formatVolumesSpec(activeVolumes.filter((volume) => !removed.has(volume.trim())))
}

export function deriveSuggestedDecommissionVolumes(
  status: Pick<PoolMaintenanceStatus, "activePools" | "activeVolumes">,
  completedPoolNames: string[] = [],
): string {
  const completedSet = new Set(completedPoolNames.map((item) => item.trim()).filter(Boolean))

  if (status.activePools.length > 0) {
    const survivingPools = status.activePools.filter(
      (pool) =>
        !pool.decommissionComplete &&
        !completedSet.has(pool.cmdLine.trim()) &&
        !completedSet.has(`Pool ${pool.poolIndex}`),
    )
    if (survivingPools.length > 0 && survivingPools.length < status.activePools.length) {
      return formatVolumesSpec(survivingPools.map((pool) => pool.cmdLine))
    }
  }

  if (completedSet.size > 0 && status.activeVolumes.length > 0) {
    const currentSpec = formatVolumesSpec(status.activeVolumes)
    const suggested = buildSuggestedDecommissionVolumes(status.activeVolumes, completedPoolNames)
    if (suggested && suggested !== currentSpec) {
      return suggested
    }
  }

  return ""
}

export function deriveDecommissionDisplayState(
  info: DecommissionInfo | null,
  supportState: PoolSupportState,
  rebalanceState: RebalanceDisplayState,
  isConfirming = false,
): DecommissionDisplayState {
  if (supportState === "unsupported") return "unsupported"
  if (["starting", "running", "stopping"].includes(rebalanceState)) {
    return "blocked-by-rebalance"
  }
  if (isConfirming) return "confirming"
  if (!info) return "ready"

  const state = normalizeState(info.status)
  if (info.complete || ["complete", "completed", "success", "finished"].includes(state)) return "completed"
  if (info.failed || ["failed", "error"].includes(state)) return "failed"
  if (info.canceled || ["canceled", "cancelled", "stopped"].includes(state)) return "canceled"
  if (info.queued || ["queued", "waiting"].includes(state)) return "running"
  if (["canceling", "cancelling", "stopping"].includes(state)) return "canceling"
  if (["running", "in_progress", "in-progress", "started", "starting"].includes(state)) return "running"
  return "ready"
}
