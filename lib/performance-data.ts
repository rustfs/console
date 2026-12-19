export type ServerHealthState = "online" | "offline" | "degraded" | "initializing" | "unknown"
export type OperationalStatus = "healthy" | "degraded" | "stale" | "not_reported" | "unknown"

export interface StatusDiagnostic {
  state: OperationalStatus
  reason?: string
  source?: string
  lastSuccessfulUpdate?: string
  lastError?: string
  historicalStallTimeouts?: number
  hint?: string
  scope?: {
    bucket?: string
    prefix?: string
    set?: string
    timeout?: string
  }
}

export interface PeerHealthDiagnostic extends StatusDiagnostic {
  nodeId: string
  isLocal?: boolean
}

export interface ClusterDiagnostics {
  peerHealth: StatusDiagnostic
  storageReadiness: StatusDiagnostic
  usageFreshness: StatusDiagnostic
  listingHealth: StatusDiagnostic
  workloadAdmission: StatusDiagnostic
  peers: PeerHealthDiagnostic[]
  membership: Array<{ nodeId: string; gridHost?: string; serverInfoEndpoint?: string; isLocal?: boolean }>
  topologyDrives: Array<{
    nodeId: string
    poolIndex?: number
    setIndex?: number
    diskIndex?: number
  }>
  pools: Array<{
    poolIndex?: number
    drivesPerSet?: number
    endpointCount?: number
  }>
}

export interface ServerInfo {
  endpoint?: string
  state?: ServerHealthState
  version?: string
  uptime?: number
  drives?: Array<{
    uuid?: string
    endpoint?: string
    rootDisk?: boolean
    capacityObservationSource?: string
    drive_path?: string
    path?: string
    usedspace?: number
    totalspace?: number
    availspace?: number
    healing?: boolean
    state?: string
  }>
  network?: Record<string, string>
}

export type ReplacementRecoveryState =
  | "waiting_for_replacement"
  | "running"
  | "incomplete"
  | "unrecoverable"
  | "transferred"
  | "cleanup_pending"
  | "completed"
  | "unknown"

export interface ReplacementRecoveryRecord {
  taskId: string
  state: ReplacementRecoveryState
  setDiskId?: string
  targetSlots: string[]
  reason?: string
}

export interface ReplacementRecoveryBlock {
  taskId: string
  setDiskId?: string
  reason?: string
  reservesTargets: boolean
}

export interface ReplacementRecoveryStatus {
  definitive: boolean
  reason?: string
  localDefinitive?: boolean
  localReason?: string
  records: ReplacementRecoveryRecord[]
  localBlocked: ReplacementRecoveryBlock[]
}

export interface Inventory {
  currentBuckets?: number
  measuredBuckets?: number
  measuredObjects?: number
  measuredBytes?: number
  snapshotAt?: string
  converged?: boolean
}

export interface SystemInfo {
  inventory?: Inventory
  buckets?: { count?: number }
  objects?: { count?: number }
  servers?: ServerInfo[]
  backend?: {
    backendType?: string
    onlineDisks?: number
    offlineDisks?: number
    unknownDisks?: number
    totalDrivesPerSet?: number[]
    totalSets?: number[]
  }
  adminDiscovery?: {
    clusterSnapshot: string
  }
}

export interface RunningStatusTopology {
  source: "v4" | "v3" | "reported"
  expectedServers?: number
  reportedServers?: number
  expectedDrives?: number
  reportedDrives?: number
  unreportedServers?: number
  unreportedDrives?: number
  incomplete: boolean
}

export interface RunningStatusView {
  servers?: ServerInfo[]
  serverSummary?: Record<ServerHealthState, number>
  topology: RunningStatusTopology
}

export type CapacityObservationStatus = "live" | "cached" | "partial" | "unknown"

export interface DataUsageInfo {
  total_capacity?: number
  total_free_capacity?: number
  total_used_capacity?: number
  total_capacity_status?: CapacityObservationStatus
  used_free_capacity_status?: CapacityObservationStatus
}

export interface StorageInfo {
  backend?: {
    BackendType?: string
    StandardSCParity?: string | number
    RRSCParity?: string | number
  }
}

export interface ClusterScanner {
  state: "scanning" | "idle" | "unknown"
  nodesTotal?: number
  nodesResponded?: number
  sampledAt?: string
  current?: { cycle?: number; startedAt?: string; objectsScanned?: number; leader?: string }
  lastAttempt?: { cycle?: number; result: string; partialReason?: string; durationSeconds?: number }
  lastSuccessAt?: string
}

export interface MetricsInfo {
  clusterScanner?: ClusterScanner
  aggregated?: {
    scanner?: {
      current_cycle?: number
      current_cycle_active?: boolean
      current_started?: string
      cycle_complete_times?: string[]
    }
  }
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {}
}

function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : []
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function asNonNegativeNumber(value: unknown): number | undefined {
  const number = asNumber(value)
  return number !== undefined && number >= 0 ? number : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined
}

function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined
}

function asStringOrNumber(value: unknown): string | number | undefined {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) ? value : undefined
}

function asTimestamp(value: unknown): string | undefined {
  const timestamp = asString(value)
  return timestamp && !Number.isNaN(Date.parse(timestamp)) ? timestamp : undefined
}

function asUnixTimestamp(value: unknown): string | undefined {
  const seconds = asNonNegativeNumber(value)
  if (seconds === undefined || seconds === 0) return undefined
  const timestamp = new Date(seconds * 1000)
  return Number.isNaN(timestamp.getTime()) ? undefined : timestamp.toISOString()
}

function asSafeText(value: unknown): string | undefined {
  const text = asString(value)?.trim()
  return text ? text.slice(0, 500) : undefined
}

function asSafeAdminPath(value: unknown): string | undefined {
  const path = asString(value)
  return path?.startsWith("/") && !path.startsWith("//") && !path.includes("\\") ? path : undefined
}

export function normalizeServerHealthState(value: unknown): ServerHealthState {
  const state = asString(value)?.toLowerCase()
  if (state === "online" || state === "offline" || state === "degraded" || state === "initializing") {
    return state
  }
  return "unknown"
}

function normalizeDrive(value: unknown): NonNullable<ServerInfo["drives"]>[number] | undefined {
  const source = asRecord(value)
  if (!Object.keys(source).length) return undefined

  return {
    uuid: asString(source.uuid ?? source.UUID),
    endpoint: asSafeText(source.endpoint ?? source.Endpoint),
    rootDisk: asBoolean(source.rootDisk ?? source.root_disk),
    capacityObservationSource: asString(source.capacityObservationSource ?? source.capacity_observation_source),
    drive_path: asString(source.drive_path ?? source.drivePath ?? source.DrivePath),
    path: asString(source.path ?? source.Path),
    usedspace: asNonNegativeNumber(source.usedspace ?? source.usedSpace ?? source.UsedSpace),
    totalspace: asNonNegativeNumber(source.totalspace ?? source.totalSpace ?? source.TotalSpace),
    availspace: asNonNegativeNumber(source.availspace ?? source.availableSpace ?? source.AvailableSpace),
    healing: asBoolean(source.healing ?? source.Healing),
    state: asString(source.state ?? source.State)?.toLowerCase(),
  }
}

function normalizeServer(value: unknown): ServerInfo | undefined {
  const source = asRecord(value)
  if (!Object.keys(source).length) return undefined

  const network = Object.fromEntries(
    Object.entries(asRecord(source.network ?? source.Network)).flatMap(([key, state]) => {
      const normalizedState = asString(state)?.toLowerCase()
      return normalizedState ? [[key, normalizedState]] : []
    }),
  )

  const state = normalizeServerHealthState(source.state ?? source.State)
  const version = asString(source.version ?? source.Version)
  const uptime = asNonNegativeNumber(source.uptime ?? source.Uptime)
  // Offline/degraded placeholders may contain the reporting peer's version and clock.
  const placeholder =
    !Object.keys(network).length &&
    (state === "offline" || state === "degraded" || (state === "unknown" && !version && uptime === 0))
  return {
    endpoint: asString(source.endpoint ?? source.Endpoint),
    state,
    version: placeholder ? undefined : version,
    uptime: placeholder ? undefined : uptime,
    drives: asArray<unknown>(source.drives ?? source.Drives).flatMap((drive) => {
      const normalized = normalizeDrive(drive)
      return normalized ? [normalized] : []
    }),
    network,
  }
}

function unwrapInfoRecord(value: unknown): JsonRecord {
  const record = asRecord(value)
  const wrapped = record.info ?? record.Info
  return wrapped && typeof wrapped === "object" && !Array.isArray(wrapped) ? (wrapped as JsonRecord) : record
}

function normalizeCountInfo(value: unknown): { count?: number } | undefined {
  const record = asRecord(value)
  if (record.error ?? record.Error) return undefined
  const count = asCount(asNumber(record.count ?? record.Count))
  return count === undefined ? undefined : { count }
}

function asCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function normalizeInventory(value: unknown): Inventory | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined
  const inventory = asRecord(value)
  return {
    currentBuckets: asCount(inventory.current_buckets),
    measuredBuckets: asCount(inventory.measured_buckets),
    measuredObjects: asCount(inventory.measured_objects),
    measuredBytes: asNonNegativeNumber(inventory.measured_bytes),
    snapshotAt: asTimestamp(inventory.snapshot_at),
    converged: asBoolean(inventory.converged),
  }
}

export function normalizeSystemInfo(value: unknown): SystemInfo {
  const response = asRecord(value)
  const source = unwrapInfoRecord(value)
  const backend = asRecord(source.backend ?? source.Backend)
  const discovery = asRecord(
    response.admin_discovery ?? response.adminDiscovery ?? source.admin_discovery ?? source.adminDiscovery,
  )
  const inventory = normalizeInventory(response.inventory)
  const clusterSnapshotPath = asSafeAdminPath(discovery.clusterSnapshot ?? discovery.cluster_snapshot)
  const buckets = normalizeCountInfo(source.buckets ?? source.Buckets)
  const objects = normalizeCountInfo(source.objects ?? source.Objects)
  const rawServers = source.servers ?? source.Servers
  const servers = Array.isArray(rawServers)
    ? rawServers.flatMap((server) => {
        const normalized = normalizeServer(server)
        return normalized ? [normalized] : []
      })
    : undefined
  // RustFS counts healthy root mounts as offline only when a non-root drive is online.
  const drives = servers?.flatMap((server) => server.drives ?? []) ?? []
  if (drives.some((drive) => drive.rootDisk === false && driveHealth(drive.state) === "online")) {
    for (const drive of drives) {
      if (drive.rootDisk && driveHealth(drive.state) === "online") drive.state = "root-mount"
    }
  }
  const totalDrivesPerSet = asArray<unknown>(backend.totalDrivesPerSet ?? backend.TotalDrivesPerSet).map((value) =>
    asCount(asNumber(value)),
  )
  const rawSets = backend.totalSets ?? backend.TotalSets
  const totalSets = asArray<unknown>(rawSets).map((value) => asCount(asNumber(value)))
  const validCount = (n: number | undefined): n is number => n !== undefined && n > 0
  const validWidths = totalDrivesPerSet.length > 0 && totalDrivesPerSet.every(validCount)
  const validSets = totalSets.length === totalDrivesPerSet.length && totalSets.every(validCount)

  return {
    ...(inventory ? { inventory } : {}),
    ...(buckets ? { buckets } : {}),
    ...(objects ? { objects } : {}),
    ...(servers ? { servers } : {}),
    ...(Object.keys(backend).length
      ? {
          backend: {
            backendType: asString(backend.backendType ?? backend.BackendType),
            onlineDisks: asNonNegativeNumber(backend.onlineDisks ?? backend.OnlineDisks),
            offlineDisks: asNonNegativeNumber(backend.offlineDisks ?? backend.OfflineDisks),
            unknownDisks: asNonNegativeNumber(backend.unknownDisks ?? backend.UnknownDisks),
            ...(validWidths && (rawSets == null || validSets) ? { totalDrivesPerSet } : {}),
            ...(validWidths && validSets ? { totalSets } : {}),
          },
        }
      : {}),
    ...(clusterSnapshotPath ? { adminDiscovery: { clusterSnapshot: clusterSnapshotPath } } : {}),
  }
}

function normalizeOperationalStatus(value: unknown): OperationalStatus {
  const state = asString(value)?.trim().toLowerCase().replaceAll("-", "_").replaceAll(" ", "_")
  if (["healthy", "ready", "online", "ok", "supported", "fresh", "available"].includes(state ?? "")) {
    return "healthy"
  }
  if (["stale", "outdated", "expired"].includes(state ?? "")) return "stale"
  if (["not_reported", "notreported", "unsupported", "disabled", "unavailable"].includes(state ?? "")) {
    return "not_reported"
  }
  if (
    ["degraded", "unhealthy", "failed", "failure", "offline", "unreachable", "unresolved", "error", "timeout"].includes(
      state ?? "",
    )
  ) {
    return "degraded"
  }
  return "unknown"
}

function normalizeScope(value: unknown): StatusDiagnostic["scope"] {
  const scope = asRecord(value)
  const bucket = asSafeText(scope.bucket ?? scope.bucket_name ?? scope.bucketName)
  const prefix = asSafeText(scope.prefix ?? scope.path)
  const setValue = asStringOrNumber(scope.set ?? scope.set_index ?? scope.setIndex)
  const timeoutValue = asStringOrNumber(scope.timeout ?? scope.timeout_ms ?? scope.timeoutMs)
  const normalized = {
    ...(bucket ? { bucket } : {}),
    ...(prefix ? { prefix } : {}),
    ...(setValue !== undefined ? { set: String(setValue) } : {}),
    ...(timeoutValue !== undefined
      ? { timeout: typeof timeoutValue === "number" ? `${timeoutValue} ms` : String(timeoutValue) }
      : {}),
  }
  return Object.keys(normalized).length ? normalized : undefined
}

function normalizeDiagnostic(value: unknown): StatusDiagnostic {
  if (typeof value === "string") return { state: normalizeOperationalStatus(value) }

  const record = asRecord(value)
  const nestedStatus = asRecord(record.status ?? record.Status)
  const state = normalizeOperationalStatus(
    record.condition ??
      record.Condition ??
      record.state ??
      record.State ??
      (typeof record.status === "string" ? record.status : undefined) ??
      nestedStatus.state ??
      nestedStatus.State,
  )
  const reason = asSafeText(record.reason ?? record.Reason ?? nestedStatus.reason ?? nestedStatus.Reason)
  const source = asSafeText(record.source ?? record.Source ?? nestedStatus.source ?? nestedStatus.Source)
  const lastSuccessfulUpdate =
    asTimestamp(
      record.last_successful_update ??
        record.lastSuccessfulUpdate ??
        record.last_success ??
        record.lastSuccess ??
        nestedStatus.last_successful_update ??
        nestedStatus.lastSuccessfulUpdate,
    ) ?? asUnixTimestamp(record.last_success_unix_secs ?? record.lastSuccessUnixSecs)
  const lastError = asSafeText(
    record.last_error ?? record.lastError ?? record.error ?? nestedStatus.last_error ?? nestedStatus.lastError,
  )
  const scope = normalizeScope(record.scope ?? record.context ?? nestedStatus.scope ?? nestedStatus.context)
  const historicalStallTimeouts = asNonNegativeNumber(
    record.internode_stall_timeouts_total ?? record.internodeStallTimeoutsTotal,
  )
  const hint = asSafeText(record.hint ?? record.Hint)

  return {
    state,
    ...(reason ? { reason } : {}),
    ...(source ? { source } : {}),
    ...(lastSuccessfulUpdate ? { lastSuccessfulUpdate } : {}),
    ...(lastError ? { lastError } : {}),
    ...(historicalStallTimeouts !== undefined ? { historicalStallTimeouts } : {}),
    ...(hint ? { hint } : {}),
    ...(scope ? { scope } : {}),
  }
}

function aggregateDiagnostics(diagnostics: StatusDiagnostic[], fallback?: StatusDiagnostic): StatusDiagnostic {
  if (!diagnostics.length) return fallback ?? { state: "unknown" }
  const priority: Record<OperationalStatus, number> = {
    degraded: 0,
    stale: 1,
    unknown: 2,
    not_reported: 3,
    healthy: 4,
  }
  return diagnostics.reduce((worst, current) => (priority[current.state] < priority[worst.state] ? current : worst))
}

function firstDiagnosticRecord(...values: unknown[]) {
  return values.find((value) => typeof value === "string" || Object.keys(asRecord(value)).length > 0)
}

export function normalizeClusterDiagnostics(value: unknown): ClusterDiagnostics | undefined {
  const response = asRecord(value)
  const wrappedSnapshot = response.snapshot ?? response.Snapshot
  const snapshot = wrappedSnapshot === undefined ? response : asRecord(wrappedSnapshot)
  if (!Object.keys(snapshot).length) return undefined

  const summary = asRecord(snapshot.summary ?? snapshot.Summary)
  const components = asRecord(
    snapshot.components ?? snapshot.Components ?? snapshot.component_status ?? snapshot.componentStatus,
  )
  const membershipRecord = asRecord(snapshot.membership ?? snapshot.Membership)
  const membership = asArray<unknown>(membershipRecord.nodes ?? membershipRecord.Nodes).flatMap((value) => {
    const node = asRecord(value)
    const nodeId = asSafeText(node.node_id ?? node.nodeId ?? node.NodeId)
    if (!nodeId) return []
    const gridHost = asSafeText(node.grid_host ?? node.gridHost ?? node.GridHost)
    const serverInfoEndpoint = asSafeText(
      node.server_info_endpoint ?? node.serverInfoEndpoint ?? node.ServerInfoEndpoint,
    )
    const isLocal = asBoolean(node.is_local ?? node.isLocal ?? node.IsLocal)
    return [
      {
        nodeId,
        ...(gridHost ? { gridHost } : {}),
        ...(serverInfoEndpoint ? { serverInfoEndpoint } : {}),
        ...(isLocal !== undefined ? { isLocal } : {}),
      },
    ]
  })
  const topologyDrives = asArray<unknown>(membershipRecord.drives ?? membershipRecord.Drives).flatMap((value) => {
    const drive = asRecord(value)
    const nodeId = asSafeText(drive.node_id ?? drive.nodeId ?? drive.NodeId)
    if (!nodeId) return []
    const poolIndex = asNonNegativeNumber(drive.pool_index ?? drive.poolIndex ?? drive.PoolIndex)
    const setIndex = asNonNegativeNumber(drive.set_index ?? drive.setIndex ?? drive.SetIndex)
    const diskIndex = asNonNegativeNumber(drive.disk_index ?? drive.diskIndex ?? drive.DiskIndex)
    return [
      {
        nodeId,
        ...(poolIndex !== undefined ? { poolIndex } : {}),
        ...(setIndex !== undefined ? { setIndex } : {}),
        ...(diskIndex !== undefined ? { diskIndex } : {}),
      },
    ]
  })
  const poolState = asRecord(snapshot.pool_state ?? snapshot.poolState ?? snapshot.PoolState)
  const pools = asArray<unknown>(poolState.pools ?? poolState.Pools).flatMap((value) => {
    const pool = asRecord(value)
    if (!Object.keys(pool).length) return []
    const poolIndex = asNonNegativeNumber(pool.pool_index ?? pool.poolIndex ?? pool.PoolIndex)
    const drivesPerSet = asNonNegativeNumber(pool.drives_per_set ?? pool.drivesPerSet ?? pool.DrivesPerSet)
    const endpointCount = asNonNegativeNumber(pool.endpoint_count ?? pool.endpointCount ?? pool.EndpointCount)
    return [
      {
        ...(poolIndex !== undefined ? { poolIndex } : {}),
        ...(drivesPerSet !== undefined ? { drivesPerSet } : {}),
        ...(endpointCount !== undefined ? { endpointCount } : {}),
      },
    ]
  })

  const peerRecord = asRecord(snapshot.peer_health ?? snapshot.peerHealth ?? snapshot.PeerHealth)
  const peers = asArray<unknown>(peerRecord.peers ?? peerRecord.Peers).flatMap((value) => {
    const peer = asRecord(value)
    const nodeId = asSafeText(peer.node_id ?? peer.nodeId ?? peer.NodeId)
    if (!nodeId) return []
    const diagnostic = normalizeDiagnostic(peer.status ?? peer.Status ?? peer)
    const isLocal = asBoolean(peer.is_local ?? peer.isLocal ?? peer.IsLocal)
    return [{ ...diagnostic, nodeId, ...(isLocal !== undefined ? { isLocal } : {}) }]
  })
  const explicitPeerHealth = firstDiagnosticRecord(
    components.peer_health,
    components.peerHealth,
    summary.peer_health,
    summary.peerHealth,
  )
  const peerHealth = explicitPeerHealth
    ? normalizeDiagnostic(explicitPeerHealth)
    : aggregateDiagnostics(peers, { state: "not_reported" })

  const runtime = asRecord(snapshot.runtime_status ?? snapshot.runtimeStatus ?? snapshot.RuntimeStatus)
  const explicitStorage = firstDiagnosticRecord(
    snapshot.storage_readiness,
    snapshot.storageReadiness,
    components.storage_readiness,
    components.storageReadiness,
    components.storage,
  )
  const storageReady = asBoolean(runtime.storage_ready ?? runtime.storageReady)
  const degradedReasons = asArray<unknown>(runtime.degraded_reasons ?? runtime.degradedReasons)
    .flatMap((reason) => asSafeText(reason) ?? [])
    .join(", ")
  const storageReadiness = explicitStorage
    ? normalizeDiagnostic(explicitStorage)
    : storageReady === undefined
      ? { state: "not_reported" as const }
      : {
          state: storageReady ? ("healthy" as const) : ("degraded" as const),
          ...(!storageReady && degradedReasons ? { reason: degradedReasons } : {}),
        }

  const explicitUsage = firstDiagnosticRecord(
    snapshot.usage_freshness,
    snapshot.usageFreshness,
    snapshot.usage_cache,
    snapshot.usageCache,
    components.usage_freshness,
    components.usageFreshness,
    components.usage_cache,
    components.usageCache,
    components.usage,
  )
  const usageFreshness = explicitUsage ? normalizeDiagnostic(explicitUsage) : { state: "not_reported" as const }
  const explicitListing = firstDiagnosticRecord(
    snapshot.listing,
    snapshot.metacache,
    snapshot.listing_metacache,
    snapshot.listingMetacache,
    components.listing,
    components.metacache,
    components.listing_metacache,
    components.listingMetacache,
  )
  const listingHealth = explicitListing ? normalizeDiagnostic(explicitListing) : { state: "not_reported" as const }
  const explicitWorkloadAdmission = firstDiagnosticRecord(
    snapshot.workload_admission_status,
    snapshot.workloadAdmissionStatus,
    components.workload_admission,
    components.workloadAdmission,
  )
  const workloadAdmission = explicitWorkloadAdmission
    ? normalizeDiagnostic(explicitWorkloadAdmission)
    : { state: "not_reported" as const }

  return {
    peerHealth,
    storageReadiness,
    usageFreshness,
    listingHealth,
    workloadAdmission,
    peers,
    membership,
    topologyDrives,
    pools,
  }
}

const replacementRecoveryStates: ReplacementRecoveryState[] = [
  "waiting_for_replacement",
  "running",
  "incomplete",
  "unrecoverable",
  "transferred",
  "cleanup_pending",
  "completed",
  "unknown",
]

function normalizeReplacementRecoveryState(value: unknown): ReplacementRecoveryState {
  const state = asString(value)?.toLowerCase()
  return replacementRecoveryStates.includes(state as ReplacementRecoveryState)
    ? (state as ReplacementRecoveryState)
    : "unknown"
}

function normalizeReplacementRecoveryRecord(value: unknown): ReplacementRecoveryRecord | undefined {
  const record = asRecord(value)
  const taskId = asSafeText(record.taskId ?? record.task_id ?? record.TaskId)
  if (!taskId) return undefined
  const setDiskId = asSafeText(record.setDiskId ?? record.set_disk_id ?? record.SetDiskId)
  const reason = asSafeText(record.reason ?? record.Reason)
  const targetSlots = asArray<unknown>(record.targetSlots ?? record.target_slots ?? record.TargetSlots).flatMap(
    (slot) => {
      const normalized = asSafeText(slot)
      return normalized ? [normalized] : []
    },
  )
  return {
    taskId,
    state: normalizeReplacementRecoveryState(record.state ?? record.State),
    targetSlots,
    ...(setDiskId ? { setDiskId } : {}),
    ...(reason ? { reason } : {}),
  }
}

function normalizeReplacementRecoveryBlock(value: unknown): ReplacementRecoveryBlock | undefined {
  const block = asRecord(value)
  const taskId = asSafeText(block.taskId ?? block.task_id ?? block.TaskId)
  if (!taskId) return undefined
  const setDiskId = asSafeText(block.setDiskId ?? block.set_disk_id ?? block.SetDiskId)
  const reason = asSafeText(block.reason ?? block.Reason)
  const reservesTargets = asBoolean(block.reservesTargets ?? block.reserves_targets ?? block.ReservesTargets)
  if (reservesTargets === undefined) return undefined
  return {
    taskId,
    reservesTargets,
    ...(setDiskId ? { setDiskId } : {}),
    ...(reason ? { reason } : {}),
  }
}

export function normalizeReplacementRecovery(value: unknown): ReplacementRecoveryStatus | undefined {
  const response = asRecord(value)
  const cluster = asRecord(response.cluster ?? response.Cluster)
  if (!Object.keys(cluster).length) return undefined
  const rawRecords = cluster.records ?? cluster.Records
  if (!Array.isArray(rawRecords)) return undefined
  const records: ReplacementRecoveryRecord[] = []
  for (const item of rawRecords) {
    const record = normalizeReplacementRecoveryRecord(item)
    if (!record) return undefined
    records.push(record)
  }
  const local = asRecord(response.local ?? response.Local)
  const localDefinitive = asBoolean(local.definitive ?? local.Definitive ?? response.localDefinitive)
  const localReason = asSafeText(local.reason ?? local.Reason ?? response.localReason)
  const reason = asSafeText(cluster.reason ?? cluster.Reason)
  const rawLocalBlocked = response.localBlocked !== undefined ? response.localBlocked : response.local_blocked
  if (!Array.isArray(rawLocalBlocked)) return undefined
  const localBlocked: ReplacementRecoveryBlock[] = []
  for (const value of rawLocalBlocked) {
    const block = normalizeReplacementRecoveryBlock(value)
    if (!block) return undefined
    localBlocked.push(block)
  }
  return {
    definitive: asBoolean(cluster.definitive ?? cluster.Definitive) ?? false,
    ...(reason ? { reason } : {}),
    ...(localDefinitive !== undefined ? { localDefinitive } : {}),
    ...(localReason ? { localReason } : {}),
    records,
    localBlocked,
  }
}

const unsupportedReplacementRecoveryStatuses = new Set([403, 404, 405, 426, 501])

export function isReplacementRecoveryUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const status = (error as { status?: unknown }).status
  return typeof status === "number" && unsupportedReplacementRecoveryStatuses.has(status)
}

function getEndpointIdentity(value: string | undefined) {
  if (!value) return undefined
  const trimmed = value.trim().toLowerCase().replace(/\/$/, "")
  try {
    const url = new URL(trimmed.includes("://") ? trimmed : `http://${trimmed}`)
    return { host: url.host, hostname: url.hostname }
  } catch {
    const host = trimmed.replace(/^https?:\/\//, "")
    return { host, hostname: host.split(":")[0] }
  }
}

function getMemberIdentities(member: ClusterDiagnostics["membership"][number]) {
  return [
    getEndpointIdentity(member.serverInfoEndpoint),
    getEndpointIdentity(member.nodeId),
    getEndpointIdentity(member.gridHost),
  ].filter((identity): identity is NonNullable<ReturnType<typeof getEndpointIdentity>> => Boolean(identity))
}

function findMatchingMember(server: ServerInfo, diagnostics: ClusterDiagnostics) {
  const serverIdentity = getEndpointIdentity(server.endpoint)
  if (!serverIdentity) return undefined
  const exactMatches = diagnostics.membership.filter((member) =>
    getMemberIdentities(member).some((identity) => identity.host === serverIdentity.host),
  )
  if (exactMatches.length === 1) return exactMatches[0]

  const hostnameMatches = diagnostics.membership.filter((member) =>
    getMemberIdentities(member).some((identity) => identity.hostname === serverIdentity.hostname),
  )
  return hostnameMatches.length === 1 ? hostnameMatches[0] : undefined
}

function findPeerDiagnostic(server: ServerInfo, diagnostics: ClusterDiagnostics) {
  const member = findMatchingMember(server, diagnostics)
  return member ? diagnostics.peers.find((peer) => peer.nodeId === member.nodeId) : undefined
}

export function driveHealth(state?: string) {
  const label = state?.trim().toLowerCase()
  if (!label || label === "unknown") return "unknown"
  return ["online", "ok", "unformatted"].includes(label) ? "online" : "offline"
}

function hasOnlyHealthyDrives(server: ServerInfo) {
  return Boolean(server.drives?.length && server.drives.every((drive) => driveHealth(drive.state) === "online"))
}

export function resolveServerHealth(
  server: ServerInfo,
  diagnostics?: ClusterDiagnostics,
): { state: ServerHealthState; reason?: string; source: "legacy" | "peer" } {
  const legacyState = normalizeServerHealthState(server.state)
  if (!diagnostics) return { state: legacyState, source: "legacy" }

  const peer = findPeerDiagnostic(server, diagnostics)
  if (!peer) return { state: legacyState, source: "legacy" }
  if (peer.state === "degraded") {
    return { state: "degraded", ...(peer.reason ? { reason: peer.reason } : {}), source: "peer" }
  }
  if (
    (peer.state === "unknown" || peer.state === "stale" || peer.state === "not_reported") &&
    (legacyState === "unknown" || (legacyState === "degraded" && hasOnlyHealthyDrives(server)))
  ) {
    return { state: "unknown", ...(peer.reason ? { reason: peer.reason } : {}), source: "peer" }
  }
  return { state: legacyState, source: "legacy" }
}

export function resolveUsageFreshness(
  diagnostic: StatusDiagnostic | undefined,
  context: { hasData: boolean; error?: string; lastUpdatedAt?: Date | null },
): StatusDiagnostic {
  if (diagnostic && diagnostic.state !== "unknown") return diagnostic
  if (context.error && context.hasData) {
    return {
      state: "stale",
      reason: context.error,
      ...(context.lastUpdatedAt ? { lastSuccessfulUpdate: context.lastUpdatedAt.toISOString() } : {}),
    }
  }
  if (context.error) return { state: "unknown", reason: context.error }
  return diagnostic ?? { state: "unknown" }
}

export function normalizeStorageInfo(value: unknown): StorageInfo {
  const source = unwrapInfoRecord(value)
  const backend = asRecord(source.backend ?? source.Backend)
  if (!Object.keys(backend).length) return {}

  return {
    backend: {
      BackendType: asString(backend.BackendType ?? backend.backendType),
      StandardSCParity: asStringOrNumber(backend.StandardSCParity ?? backend.standardSCParity),
      RRSCParity: asStringOrNumber(backend.RRSCParity ?? backend.rrSCParity),
    },
  }
}

function normalizeCapacityStatus(value: unknown): CapacityObservationStatus | undefined {
  if (value === undefined || value === null) return undefined
  return value === "live" || value === "cached" || value === "partial" ? value : "unknown"
}

export function normalizeDataUsageInfo(value: unknown): DataUsageInfo {
  const source = unwrapInfoRecord(value)
  const totalCapacity = asNonNegativeNumber(source.total_capacity ?? source.totalCapacity ?? source.TotalCapacity)
  const totalFreeCapacity = asNonNegativeNumber(
    source.total_free_capacity ?? source.totalFreeCapacity ?? source.TotalFreeCapacity,
  )
  const totalUsedCapacity = asNonNegativeNumber(
    source.total_used_capacity ?? source.totalUsedCapacity ?? source.TotalUsedCapacity,
  )
  const totalCapacityStatus = normalizeCapacityStatus(source.total_capacity_status)
  const usageCapacityStatus = normalizeCapacityStatus(source.used_free_capacity_status)

  return {
    ...(totalCapacity !== undefined ? { total_capacity: totalCapacity } : {}),
    ...(totalFreeCapacity !== undefined ? { total_free_capacity: totalFreeCapacity } : {}),
    ...(totalUsedCapacity !== undefined ? { total_used_capacity: totalUsedCapacity } : {}),
    ...(totalCapacityStatus !== undefined ? { total_capacity_status: totalCapacityStatus } : {}),
    ...(usageCapacityStatus !== undefined ? { used_free_capacity_status: usageCapacityStatus } : {}),
  }
}

export function hasUsageSnapshot(value: DataUsageInfo): boolean {
  return (
    value.total_capacity !== undefined ||
    value.total_free_capacity !== undefined ||
    value.total_used_capacity !== undefined ||
    value.total_capacity_status !== undefined ||
    value.used_free_capacity_status !== undefined
  )
}

export function capacityUsedPercent(usage: DataUsageInfo): number | undefined {
  const { total_capacity: total, total_used_capacity: used } = usage
  if (
    total === undefined ||
    used === undefined ||
    !Number.isFinite(total) ||
    !Number.isFinite(used) ||
    total < 0 ||
    used < 0
  )
    return undefined
  if (
    usage.total_capacity_status === "partial" ||
    usage.total_capacity_status === "unknown" ||
    usage.used_free_capacity_status === "partial" ||
    usage.used_free_capacity_status === "unknown"
  ) {
    return undefined
  }
  if (total === 0) return used === 0 ? 0 : undefined
  return Math.min(100, (used / total) * 100)
}

function normalizeClusterScanner(value: unknown): ClusterScanner | undefined {
  const scanner = asRecord(value)
  const state = scanner.state
  if (state !== "scanning" && state !== "idle" && state !== "unknown") return undefined
  const nodesTotal = asCount(scanner.nodes_total)
  const nodesResponded = asCount(scanner.nodes_responded)
  const sampledAt = asTimestamp(scanner.sampled_at)
  const validSample =
    sampledAt &&
    nodesTotal !== undefined &&
    nodesTotal > 0 &&
    nodesResponded !== undefined &&
    nodesResponded > 0 &&
    nodesResponded <= nodesTotal
  const observedState = validSample && (state !== "idle" || nodesResponded === nodesTotal) ? state : "unknown"
  const current = asRecord(scanner.current)
  const attempt = asRecord(scanner.last_attempt)
  const result = asSafeText(attempt.result)
  return {
    state: observedState,
    nodesTotal,
    nodesResponded,
    sampledAt,
    ...(observedState === "scanning" && Object.keys(current).length
      ? {
          current: {
            cycle: asCount(current.cycle),
            startedAt: asTimestamp(current.started_at),
            objectsScanned: asCount(current.objects_scanned),
            leader: asSafeText(current.leader),
          },
        }
      : {}),
    ...(result
      ? {
          lastAttempt: {
            cycle: asCount(attempt.cycle),
            result,
            partialReason: asSafeText(attempt.partial_reason),
            durationSeconds: asNonNegativeNumber(attempt.duration_seconds),
          },
        }
      : {}),
    lastSuccessAt: asTimestamp(scanner.last_success_at),
  }
}

export function normalizeMetricsInfo(value: unknown): MetricsInfo {
  const clusterScanner = normalizeClusterScanner(asRecord(value).cluster_scanner)
  if (clusterScanner) return { clusterScanner }
  const source = unwrapInfoRecord(value)
  const aggregated = asRecord(source.aggregated ?? source.Aggregated)
  const scanner = asRecord(aggregated.scanner ?? aggregated.Scanner)
  const currentCycle = asCount(asNumber(scanner.current_cycle ?? scanner.currentCycle))
  const currentCycleActive = asBoolean(scanner.current_cycle_active ?? scanner.currentCycleActive)
  const currentStarted = asTimestamp(scanner.current_started ?? scanner.currentStarted)
  const cycleCompleteTimes = asArray<unknown>(scanner.cycle_complete_times ?? scanner.cycleCompleteTimes).flatMap(
    (item) => {
      const timestamp = asTimestamp(item)
      return timestamp ? [timestamp] : []
    },
  )

  if (currentCycle === undefined && currentCycleActive === undefined && !currentStarted && !cycleCompleteTimes.length) {
    return {}
  }

  return {
    aggregated: {
      scanner: {
        ...(currentCycle !== undefined ? { current_cycle: currentCycle } : {}),
        ...(currentCycleActive !== undefined ? { current_cycle_active: currentCycleActive } : {}),
        ...(currentStarted ? { current_started: currentStarted } : {}),
        ...(cycleCompleteTimes.length ? { cycle_complete_times: cycleCompleteTimes } : {}),
      },
    },
  }
}

/** Legacy samples describe only the responding node. A cycle number is not an activity flag. */
export function localScannerView(metricsInfo: MetricsInfo) {
  const node = metricsInfo.aggregated?.scanner
  if (!node || metricsInfo.clusterScanner) return undefined
  const completedAt = node.cycle_complete_times?.reduce<string | undefined>(
    (last, at) => (!last || Date.parse(at) > Date.parse(last) ? at : last),
    undefined,
  )
  return {
    state: node.current_cycle_active === undefined ? "unknown" : node.current_cycle_active ? "scanning" : "idle",
    cycle: node.current_cycle_active || (node.current_cycle ?? 0) > 0 ? node.current_cycle : undefined,
    completedAt,
  } as const
}

const scannerResultLabels = new Map([
  ["success", "Completed Status"],
  ["error", "Failed Status"],
  ["partial", "Partial scan"],
  ["deferred", "Deferred"],
  ["superseded", "Superseded"],
  ["lock_lost", "Scanner lock lost"],
  ["cancelled", "Canceled"],
])
const scannerReasonLabels = new Map([
  ["runtime", "Time limit reached"],
  ["objects", "Object limit reached"],
  ["directories", "Directory limit reached"],
])

export function scannerAttemptLabels(result: string, reason?: string) {
  return [
    scannerResultLabels.get(result) ?? "Unknown",
    ...(reason ? [scannerReasonLabels.get(reason) ?? "Unknown"] : []),
  ]
}

export function summarizeServerStates(
  servers: ServerInfo[] | undefined,
  diagnostics?: ClusterDiagnostics,
): Record<ServerHealthState, number> {
  const summary: Record<ServerHealthState, number> = {
    online: 0,
    offline: 0,
    degraded: 0,
    initializing: 0,
    unknown: 0,
  }

  for (const server of servers ?? []) {
    summary[resolveServerHealth(server, diagnostics).state] += 1
  }

  return summary
}

function getUniqueMembership(diagnostics: ClusterDiagnostics | undefined) {
  const members = diagnostics?.membership ?? []
  return Array.from(new Map(members.map((member) => [member.nodeId, member])).values())
}

function findServerIndexForMember(
  member: ClusterDiagnostics["membership"][number],
  members: ClusterDiagnostics["membership"],
  servers: ServerInfo[],
  usedIndexes: Set<number>,
) {
  const memberIdentities = getMemberIdentities(member)
  const available = servers.flatMap((server, index) => {
    if (usedIndexes.has(index)) return []
    const identity = getEndpointIdentity(server.endpoint)
    return identity ? [{ identity, index }] : []
  })
  const exactMatches = available.filter(({ identity }) =>
    memberIdentities.some((memberIdentity) => memberIdentity.host === identity.host),
  )
  if (exactMatches.length) return exactMatches[0].index

  const memberHostnames = new Set(memberIdentities.map((identity) => identity.hostname))
  const hostnameMatches = available.filter(({ identity }) => memberHostnames.has(identity.hostname))
  if (hostnameMatches.length !== 1) return undefined

  const sharedMemberHostname = members.some(
    (candidate) =>
      candidate !== member && getMemberIdentities(candidate).some((identity) => memberHostnames.has(identity.hostname)),
  )
  const sharedServerHostname = servers.some((server, index) => {
    if (index === hostnameMatches[0].index) return false
    const identity = getEndpointIdentity(server.endpoint)
    return identity ? memberHostnames.has(identity.hostname) : false
  })
  return sharedMemberHostname || sharedServerHostname ? undefined : hostnameMatches[0].index
}

function reconcileTopologyServers(system: SystemInfo, diagnostics: ClusterDiagnostics | undefined) {
  const reportedServers = system.servers ?? []
  const membership = getUniqueMembership(diagnostics)
  if (!membership.length) {
    return {
      servers: system.servers,
      reportedServers: system.servers?.length,
      expectedServers: undefined,
    }
  }

  if (membership.length === 1 && membership[0].isLocal && reportedServers.length === 1) {
    return {
      servers: reportedServers,
      reportedServers: 1,
      expectedServers: 1,
    }
  }

  const usedIndexes = new Set<number>()
  let matchedServers = 0
  const servers = membership.map((member): ServerInfo => {
    const serverIndex = findServerIndexForMember(member, membership, reportedServers, usedIndexes)
    if (serverIndex !== undefined) {
      usedIndexes.add(serverIndex)
      matchedServers += 1
      return reportedServers[serverIndex]
    }
    return {
      endpoint: member.gridHost ?? member.nodeId,
      state: "unknown",
      drives: [],
      network: {},
    }
  })

  reportedServers.forEach((server, index) => {
    if (!usedIndexes.has(index)) servers.push(server)
  })

  return {
    servers,
    reportedServers: matchedServers,
    expectedServers: membership.length,
  }
}

function sumDefined(values: Array<number | undefined>) {
  return values.some((value) => value !== undefined)
    ? values.reduce<number>((total, value) => total + (value ?? 0), 0)
    : undefined
}

export function buildRunningStatusView(system: SystemInfo, diagnostics?: ClusterDiagnostics): RunningStatusView {
  const reconciled = reconcileTopologyServers(system, diagnostics)
  const v4ExpectedDrives = diagnostics?.topologyDrives.length
    ? new Set(
        diagnostics.topologyDrives.map(
          (drive) => `${drive.poolIndex ?? ""}:${drive.setIndex ?? ""}:${drive.diskIndex ?? ""}:${drive.nodeId}`,
        ),
      ).size
    : sumDefined(diagnostics?.pools.map((pool) => pool.endpointCount) ?? [])
  const v3ExpectedDrives = asCount(
    system.backend?.totalDrivesPerSet?.reduce(
      (total, width, index) => total + width * (system.backend?.totalSets?.[index] ?? 1),
      0,
    ),
  )
  const reportedDrives = sumDefined([
    system.backend?.onlineDisks,
    system.backend?.offlineDisks,
    system.backend?.unknownDisks,
  ])
  const hasV4Topology = reconciled.expectedServers !== undefined || v4ExpectedDrives !== undefined
  const expectedDrives = v4ExpectedDrives ?? v3ExpectedDrives
  const source = hasV4Topology ? "v4" : v3ExpectedDrives !== undefined ? "v3" : "reported"
  const unreportedServers =
    reconciled.expectedServers !== undefined && reconciled.reportedServers !== undefined
      ? Math.max(0, reconciled.expectedServers - reconciled.reportedServers)
      : undefined
  const unreportedDrives =
    expectedDrives !== undefined && reportedDrives !== undefined
      ? Math.max(0, expectedDrives - reportedDrives)
      : undefined
  const incomplete = Boolean(
    (reconciled.expectedServers !== undefined && reconciled.reportedServers !== reconciled.expectedServers) ||
    (expectedDrives !== undefined && reportedDrives !== expectedDrives),
  )

  return {
    servers: reconciled.servers,
    serverSummary: reconciled.servers ? summarizeServerStates(reconciled.servers, diagnostics) : undefined,
    topology: {
      source,
      ...(reconciled.expectedServers !== undefined ? { expectedServers: reconciled.expectedServers } : {}),
      ...(reconciled.reportedServers !== undefined ? { reportedServers: reconciled.reportedServers } : {}),
      ...(expectedDrives !== undefined ? { expectedDrives } : {}),
      ...(reportedDrives !== undefined ? { reportedDrives } : {}),
      ...(unreportedServers !== undefined ? { unreportedServers } : {}),
      ...(unreportedDrives !== undefined ? { unreportedDrives } : {}),
      incomplete,
    },
  }
}

export function formatStatusDuration(seconds: number | undefined, locale?: string) {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return undefined
  const parts: [Intl.NumberFormatOptions["unit"], number][] = [
    ["day", Math.floor(seconds / 86400)],
    ["hour", Math.floor(seconds / 3600) % 24],
    ["minute", Math.floor(seconds / 60) % 60],
    ["second", Math.floor(seconds) % 60],
  ]
  return parts
    .filter(([unit, n]) => n > 0 || (unit === "second" && seconds < 1))
    .slice(0, 2)
    .map(([unit, n]) => new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short" }).format(n))
    .join(" ")
}

export function formatRelativeTime(timestamp: string | Date, locale: string | undefined, now = Date.now()) {
  const time = timestamp instanceof Date ? timestamp.getTime() : Date.parse(timestamp)
  if (!Number.isFinite(time)) return undefined

  const difference = time - now
  const units: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ["year", 31_536_000_000],
    ["month", 2_592_000_000],
    ["day", 86_400_000],
    ["hour", 3_600_000],
    ["minute", 60_000],
    ["second", 1_000],
  ]
  const [unit, size] = units.find(([, unitSize]) => Math.abs(difference) >= unitSize) ?? units.at(-1)!
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(Math.round(difference / size), unit)
}

export type ResourceHealth = {
  online?: number
  offline?: number
  unknown?: number
  degraded?: number
  initializing?: number
  expected?: number
  unreported?: number
  reported?: number
}

export interface DriveIdentityWarning {
  server?: string
  drive?: string
  healing?: boolean
}

export interface ReplacementRecoveryHealth {
  state: "healthy" | "attention" | "unknown"
  identityState: "healthy" | "attention" | "partial" | "unknown"
  verified: boolean
  checkedDrives: number
  missingIdentity: DriveIdentityWarning[]
  records: ReplacementRecoveryRecord[]
  blocked: ReplacementRecoveryBlock[]
  reason?: string
}

export type InfrastructureHealthState = "healthy" | "warning" | "attention" | "unknown"

export interface InfrastructureHealth {
  nodes: ResourceHealth
  disks: ResourceHealth
  recovery: ReplacementRecoveryHealth
  state: InfrastructureHealthState
}

function assessReplacementRecovery(
  view: RunningStatusView,
  disks: ResourceHealth,
  recovery?: ReplacementRecoveryStatus,
): ReplacementRecoveryHealth {
  let checkedDrives = 0
  const missingIdentity: DriveIdentityWarning[] = []
  for (const server of view.servers ?? []) {
    for (const drive of server.drives ?? []) {
      if (driveHealth(drive.state) !== "online") continue
      checkedDrives += 1
      if (drive.uuid) continue
      const drivePath = drive.drive_path ?? drive.path ?? drive.endpoint
      missingIdentity.push({
        ...(server.endpoint ? { server: server.endpoint } : {}),
        ...(drivePath ? { drive: drivePath } : {}),
        ...(drive.healing !== undefined ? { healing: drive.healing } : {}),
      })
    }
  }
  const expectedDrives = disks.expected
  const identityState: ReplacementRecoveryHealth["identityState"] =
    missingIdentity.length > 0
      ? "attention"
      : checkedDrives === 0
        ? "unknown"
        : expectedDrives !== undefined &&
            expectedDrives > 0 &&
            disks.online === expectedDrives &&
            checkedDrives === expectedDrives
          ? "healthy"
          : "partial"
  const records =
    recovery?.records.filter((record) => record.state !== "completed" && record.state !== "transferred") ?? []
  const blocked = recovery?.localBlocked ?? []
  const unverified =
    !recovery ||
    !recovery.definitive ||
    recovery.localDefinitive === false ||
    records.some((record) => record.state === "unknown") ||
    blocked.length > 0
  const attention =
    missingIdentity.length > 0 || blocked.length > 0 || records.some((record) => record.state !== "unknown")
  const state = attention ? "attention" : unverified ? "unknown" : "healthy"
  const reason = !recovery
    ? undefined
    : !recovery.definitive
      ? (recovery.reason ?? recovery.localReason)
      : recovery.localDefinitive === false
        ? (recovery.localReason ?? recovery.reason)
        : undefined
  return {
    state,
    identityState,
    verified: !unverified,
    checkedDrives,
    missingIdentity,
    records,
    blocked,
    ...(reason ? { reason } : {}),
  }
}

export function infrastructureHealth(
  view: RunningStatusView,
  backend?: SystemInfo["backend"],
  diagnostics?: ClusterDiagnostics,
  replacementRecovery?: ReplacementRecoveryStatus,
): InfrastructureHealth {
  const { topology, serverSummary } = view
  const nodes: ResourceHealth = {
    ...serverSummary,
    expected: topology.expectedServers,
    reported: topology.reportedServers,
    unreported: topology.unreportedServers,
  }
  const disks: ResourceHealth = {
    online: backend?.onlineDisks,
    offline: backend?.offlineDisks,
    unknown: backend?.unknownDisks,
    expected: topology.expectedDrives,
    reported: topology.reportedDrives,
    unreported: topology.unreportedDrives,
  }
  const components = [diagnostics?.peerHealth, diagnostics?.storageReadiness]
  const attention = Boolean(
    nodes.offline || nodes.degraded || disks.offline || components.some((item) => item?.state === "degraded"),
  )
  const incomplete =
    topology.incomplete ||
    nodes.initializing ||
    [nodes, disks].some(
      (group) => !group.online || group.offline === undefined || group.unknown !== 0 || !group.expected,
    ) ||
    components.some((item) => item?.state !== "healthy")
  const recovery = assessReplacementRecovery(view, disks, replacementRecovery)
  const identityIncomplete = recovery.identityState === "partial" || recovery.identityState === "unknown"
  const state: InfrastructureHealthState = attention
    ? "attention"
    : recovery.state === "attention"
      ? incomplete
        ? "unknown"
        : "warning"
      : incomplete || identityIncomplete || recovery.state === "unknown"
        ? "unknown"
        : "healthy"
  return { nodes, disks, recovery, state }
}

// The inventory is a separate point-in-time measurement, not a scan target.
export function scannerActivity(metrics: MetricsInfo, failed: boolean) {
  const cluster = metrics.clusterScanner
  const local = localScannerView(metrics)
  const state = failed ? "unknown" : (cluster?.state ?? local?.state ?? "unknown")
  const current = !failed && cluster?.state === "scanning" ? cluster.current : undefined
  const sinceStart =
    current?.startedAt && cluster?.sampledAt ? Date.parse(cluster.sampledAt) - Date.parse(current.startedAt) : undefined
  return {
    state,
    current,
    elapsed: sinceStart !== undefined && sinceStart >= 0 ? Math.floor(sinceStart / 1000) : undefined,
    local,
    cluster,
    incomplete:
      cluster?.nodesResponded !== undefined &&
      cluster.nodesTotal !== undefined &&
      cluster.nodesResponded < cluster.nodesTotal,
  }
}
