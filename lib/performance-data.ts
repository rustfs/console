type Measurement = number | bigint

export type ServerHealthState = "online" | "offline" | "degraded" | "initializing" | "unknown"

export interface ServerInfo {
  endpoint?: string
  state?: ServerHealthState
  version?: string
  uptime?: number
  drives?: Array<{
    uuid?: string
    displayId?: string
    endpoint?: string
    rootDisk?: boolean
    capacityObservationSource?: string
    drive_path?: string
    path?: string
    usedspace?: Measurement
    totalspace?: Measurement
    availspace?: Measurement
    healing?: boolean
    state?: string
  }>
}

export interface Inventory {
  currentBuckets?: Measurement
  measuredBuckets?: Measurement
  measuredObjects?: Measurement
  measuredBytes?: Measurement
  snapshotAt?: string
  converged?: boolean
}

export interface SystemInfo {
  incomplete?: boolean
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
}

export type CapacityObservationStatus = "live" | "cached" | "partial" | "unknown"

export interface DataUsageInfo {
  total_capacity?: Measurement
  total_free_capacity?: Measurement
  total_used_capacity?: Measurement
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

function asSafeText(value: unknown): string | undefined {
  const text = asString(value)?.trim()
  return text ? text.slice(0, 500) : undefined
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

  const network = asRecord(source.network ?? source.Network)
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
  const inventory = normalizeInventory(response.inventory ?? source.inventory)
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
            onlineDisks: asCount(asNumber(backend.onlineDisks ?? backend.OnlineDisks)),
            offlineDisks: asCount(asNumber(backend.offlineDisks ?? backend.OfflineDisks)),
            unknownDisks: asCount(asNumber(backend.unknownDisks ?? backend.UnknownDisks)),
            ...(validWidths && (rawSets == null || validSets) ? { totalDrivesPerSet } : {}),
            ...(validWidths && validSets ? { totalSets } : {}),
          },
        }
      : {}),
  }
}

export function driveHealth(state?: string) {
  const label = state?.trim().toLowerCase()
  if (!label || label === "unknown") return "unknown"
  return ["online", "ok", "unformatted"].includes(label) ? "online" : "offline"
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

export function summarizeServerStates(servers: ServerInfo[] | undefined): Record<ServerHealthState, number> {
  const summary: Record<ServerHealthState, number> = {
    online: 0,
    offline: 0,
    degraded: 0,
    initializing: 0,
    unknown: 0,
  }

  for (const server of servers ?? []) {
    summary[normalizeServerHealthState(server.state)] += 1
  }

  return summary
}

function sumDefined(values: Array<number | undefined>) {
  return values.some((value) => value !== undefined)
    ? values.reduce<number>((total, value) => total + (value ?? 0), 0)
    : undefined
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

/** STANDARD capacity comes from the server, never the sum of physical drives. */
export function capacityUsedPercent(usage: DataUsageInfo) {
  const { total_capacity: total, total_used_capacity: used, total_free_capacity: free } = usage
  if (
    usage.total_capacity_status !== usage.used_free_capacity_status ||
    usage.total_capacity_status === "partial" ||
    usage.total_capacity_status === "unknown"
  )
    return undefined
  if (typeof total === "bigint" && typeof used === "bigint" && typeof free === "bigint") {
    if (total <= 0n || used < 0n || free < 0n || used + free !== total) return undefined
    return (Number(used) / Number(total)) * 100
  }
  if (
    typeof total !== "number" ||
    typeof used !== "number" ||
    typeof free !== "number" ||
    !Number.isFinite(total) ||
    !Number.isFinite(used) ||
    !Number.isFinite(free) ||
    total <= 0 ||
    used < 0 ||
    free < 0 ||
    used > total ||
    free > total ||
    Math.abs(total - (used + free)) > total * Number.EPSILON
  )
    return undefined
  return (used / total) * 100
}

type Drive = NonNullable<ServerInfo["drives"]>[number]

export function observedDriveCapacity(drive: Drive) {
  const { totalspace: total, usedspace: used, capacityObservationSource: source } = drive
  if (!total || used === undefined || used > total) return
  // A zero-filled topology slot isn't a capacity sample. Older peers omit the source.
  if (
    source !== "live_probe" &&
    source !== "snapshot" &&
    !(source === undefined && (drive.state === "online" || drive.state === "ok"))
  )
    return
  return { used, total, cached: source === "snapshot" }
}

export function nodeCapacity(server: ServerInfo) {
  if (!server.drives?.length || server.state !== "online") return
  const result: { used: Measurement; total: Measurement; cached: boolean } = { used: 0, total: 0, cached: false }
  const identities = new Set<string>()
  for (const drive of server.drives) {
    const sample = observedDriveCapacity(drive)
    const identity = drive.uuid || drive.endpoint || drive.drive_path || drive.path
    if (!sample || driveHealth(drive.state) !== "online" || !identity || identities.has(identity)) return
    identities.add(identity)
    if (typeof sample.used === "bigint" && typeof sample.total === "bigint") {
      result.used = BigInt(result.used) + sample.used
      result.total = BigInt(result.total) + sample.total
    } else if (
      typeof sample.used === "number" &&
      typeof sample.total === "number" &&
      typeof result.used === "number" &&
      typeof result.total === "number"
    ) {
      result.used += sample.used
      result.total += sample.total
    } else return
    result.cached ||= sample.cached
  }
  return result
}

export function buildRunningStatusView(system: SystemInfo) {
  const { servers, backend } = system
  const expectedDrives = asCount(
    backend?.totalDrivesPerSet?.reduce((sum, width, index) => sum + width * (backend.totalSets?.[index] ?? 1), 0),
  )
  const reportedDrives = sumDefined([backend?.onlineDisks, backend?.offlineDisks, backend?.unknownDisks])
  const incomplete = expectedDrives !== undefined && expectedDrives !== reportedDrives
  const unreportedDrives =
    expectedDrives !== undefined && reportedDrives !== undefined
      ? Math.max(0, expectedDrives - reportedDrives)
      : undefined
  const serverSummary = servers?.length ? summarizeServerStates(servers) : undefined
  const drives = servers?.flatMap((server) => server.drives ?? []) ?? []
  const unhealthy =
    serverSummary?.offline ||
    serverSummary?.degraded ||
    backend?.offlineDisks ||
    drives.some((drive) => driveHealth(drive.state) === "offline")
  // An incomplete response is not proof of either health or a failure.
  const confirmed =
    servers &&
    serverSummary &&
    serverSummary.online === servers.length &&
    servers.every((server) => server.endpoint && server.drives?.length) &&
    new Set(servers.map((server) => server.endpoint)).size === servers.length &&
    !incomplete &&
    !system.incomplete &&
    expectedDrives === drives.length &&
    backend?.onlineDisks === expectedDrives &&
    drives.every((drive) => driveHealth(drive.state) === "online" && drive.uuid && !drive.healing)
  const health = unhealthy ? "attention" : confirmed ? "online" : "unknown"

  return {
    health,
    servers,
    serverSummary,
    topology: {
      source: expectedDrives === undefined ? "reported" : "v3",
      reportedServers: servers?.length,
      expectedDrives,
      reportedDrives,
      unreportedDrives,
      incomplete,
    },
  }
}
