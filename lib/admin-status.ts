import type { ApiClient } from "./api-client"
import {
  adminV5,
  type GetApiCapabilitiesResponse,
  type GetClusterResponse,
  type GetClusterSnapshotResponse,
  type GetDataUsageResponse,
  type GetStorageResponse,
} from "./admin-v5-contract"
import { parseUint64, validEtag } from "./admin-values"
import {
  hasUsageSnapshot,
  normalizeDataUsageInfo,
  normalizeStorageInfo,
  normalizeSystemInfo,
  type DataUsageInfo,
  type Inventory,
  type StorageInfo,
  type SystemInfo,
} from "./performance-data"

export const statusMethods = { system: "GetCluster", usage: "GetDataUsage", storage: "GetStorage" } as const
export type StatusSection = keyof typeof statusMethods
type Observation<T> = { value?: T; updatedAt?: Date; error?: "denied" | "failed" }
export interface RunningStatus {
  system?: Observation<SystemInfo>
  inventory?: Observation<Inventory>
  capacity?: Observation<DataUsageInfo>
  storage?: Observation<StorageInfo & { topology?: SystemInfo["backend"]; capacity?: DataUsageInfo }>
}

type Reader = {
  advertised?: GetApiCapabilitiesResponse
  snapshotEnabled: boolean
  read: (route: (typeof adminV5)[keyof typeof adminV5], query?: URLSearchParams) => Promise<unknown>
  legacy: ApiClient["get"]
}

function failure(error: unknown): { error: "denied" | "failed" } {
  const status = (error as { status?: number } | null)?.status
  return { error: status === 401 || status === 403 ? "denied" : "failed" }
}

async function observe<T>(read: () => Promise<T | undefined>): Promise<Observation<T>> {
  try {
    const value = await read()
    return value === undefined ? { error: "failed" } : { value, updatedAt: new Date() }
  } catch (error) {
    return failure(error)
  }
}

// The legacy usage endpoint reports STANDARD capacity. Object measurements come from /info.
async function legacyStatus(sections: StatusSection[], read: Reader["legacy"]): Promise<RunningStatus> {
  const [system, capacity, storage] = await Promise.all([
    sections.includes("system")
      ? observe(async () => {
          const value = normalizeSystemInfo(await read("/info", { params: { include: "inventory" } }))
          return value.inventory || value.buckets || value.objects || value.servers || value.backend ? value : undefined
        })
      : undefined,
    sections.includes("usage")
      ? observe(async () => {
          const value = normalizeDataUsageInfo(await read("/datausageinfo"))
          return hasUsageSnapshot(value) ? value : undefined
        })
      : undefined,
    sections.includes("storage")
      ? observe(async () => {
          const value = normalizeStorageInfo(await read("/storageinfo"))
          return value.backend && Object.values(value.backend).some((item) => item !== undefined) ? value : undefined
        })
      : undefined,
  ])
  return { system, capacity, storage }
}

function timestamp(value: unknown) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error("Invalid sample time")
  return new Date(value)
}

function optionalCount(value: unknown) {
  return value === undefined ? undefined : parseUint64(value)
}

function readInventory(value: GetDataUsageResponse): Inventory {
  if (
    value?.name !== "dataUsage" ||
    typeof value.partial !== "boolean" ||
    (value.converged !== undefined && typeof value.converged !== "boolean")
  )
    throw new Error("Invalid usage")
  return {
    currentBuckets: optionalCount(value.currentBuckets),
    measuredBuckets: value.measuredBuckets === undefined ? undefined : parseUint64(value.measuredBuckets, true),
    measuredObjects: optionalCount(value.objects),
    measuredBytes: optionalCount(value.usedBytes),
    snapshotAt: value.sampleTime === undefined ? undefined : timestamp(value.sampleTime).toISOString(),
    converged: value.partial ? false : value.converged,
  }
}

function count(value: number) {
  return Number.isSafeInteger(value) && value >= 0
}

function readStorage(value: GetStorageResponse) {
  const validWidths = (values: number[]) => Array.isArray(values) && values.every((n) => count(n) && n > 0)
  if (
    value?.name !== "storage" ||
    !["ERASURE", "FS", "UNKNOWN"].includes(value.backendType) ||
    ![value.onlineDisks, value.offlineDisks, value.unknownDisks].every(count) ||
    ![value.standardSCParity, value.rrSCParity].every((n) => n === undefined || count(n)) ||
    !validWidths(value.totalDrivesPerSet) ||
    !validWidths(value.totalSets) ||
    value.totalDrivesPerSet.length !== value.totalSets.length
  )
    throw new Error("Invalid storage")
  const status = (source: GetStorageResponse["totalCapacityStatus"]) => {
    switch (source) {
      case "LIVE":
        return "live"
      case "CACHED":
        return "cached"
      case "PARTIAL":
        return "partial"
      default:
        return "unknown"
    }
  }
  return {
    backend: { BackendType: value.backendType, StandardSCParity: value.standardSCParity, RRSCParity: value.rrSCParity },
    topology: {
      onlineDisks: value.onlineDisks,
      offlineDisks: value.offlineDisks,
      unknownDisks: value.unknownDisks,
      ...(value.totalSets.length && { totalSets: value.totalSets, totalDrivesPerSet: value.totalDrivesPerSet }),
    },
    capacity: {
      total_capacity: optionalCount(value.totalBytes),
      total_used_capacity: optionalCount(value.usedBytes),
      total_free_capacity: optionalCount(value.freeBytes),
      total_capacity_status: status(value.totalCapacityStatus),
      used_free_capacity_status: status(value.usedFreeCapacityStatus),
    } satisfies DataUsageInfo,
  }
}

export function clusterIdentity(value: GetClusterResponse) {
  if (
    value?.name !== "cluster" ||
    typeof value.deploymentId !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.deploymentId) ||
    typeof value.version !== "string" ||
    !["ONLINE", "DEGRADED", "UNKNOWN"].includes(value.state) ||
    !validEtag(value.etag) ||
    !Array.isArray(value.nodes) ||
    !value.nodes.every((node) => typeof node?.name === "string" && /^nodes\/[^/]+$/.test(node.name))
  ) {
    throw new Error("Invalid cluster")
  }
  return { deploymentId: value.deploymentId }
}

function readSystem(value: GetClusterSnapshotResponse, includeCapacity: boolean): SystemInfo {
  const cluster = value.system!
  clusterIdentity(cluster)
  const refs = new Set(cluster.nodes.map(({ name }) => name))
  if (!Array.isArray(value.inventory) || refs.size !== cluster.nodes.length) throw new Error("Invalid node inventory")
  const servers = value.inventory.map((node) => {
    if (
      !refs.delete(node?.node) ||
      typeof node.endpoint !== "string" ||
      !node.endpoint ||
      !["ONLINE", "OFFLINE", "UNKNOWN"].includes(node.state) ||
      (node.version !== undefined && typeof node.version !== "string") ||
      (node.uptime !== undefined && (typeof node.uptime !== "string" || !/^[0-9]+s$/.test(node.uptime)))
    ) {
      throw new Error("Invalid node")
    }
    const uptime = node.uptime === undefined ? undefined : Number(node.uptime.slice(0, -1))
    return {
      endpoint: node.endpoint,
      version: node.version,
      uptime: uptime !== undefined && count(uptime) ? uptime : undefined,
      state: node.state.toLowerCase() as "online" | "offline" | "unknown",
      drives: node.drives?.map((drive) => {
        if (
          !["ONLINE", "OFFLINE", "UNKNOWN"].includes(drive?.state) ||
          (drive.id !== undefined && typeof drive.id !== "string") ||
          (drive.healing !== undefined && typeof drive.healing !== "boolean")
        )
          throw new Error("Invalid disk")
        return {
          uuid: drive.id,
          displayId: drive.id,
          state: drive.state.toLowerCase(),
          healing: drive.healing,
          ...(includeCapacity &&
            drive.capacityObservationSource && {
              capacityObservationSource: drive.capacityObservationSource,
              usedspace: optionalCount(drive.usedBytes),
              totalspace: optionalCount(drive.totalBytes),
              availspace: optionalCount(drive.freeBytes),
            }),
        }
      }),
    }
  })
  return { servers, incomplete: refs.size > 0 || cluster.state !== "ONLINE" || !!value.unreachable?.length }
}

function readSnapshot(sections: StatusSection[], body: GetClusterSnapshotResponse): RunningStatus {
  if (body?.name !== "clusterSnapshot" || typeof body.partial !== "boolean") throw new Error("Invalid status snapshot")
  const sampled = timestamp(body.sampleTime)
  function section<T>(status: GetClusterSnapshotResponse["systemStatus"], parse: () => T): Observation<T> {
    if (status?.state === "PERMISSION_DENIED") return { error: "denied" }
    if (status?.state !== "AVAILABLE" || (status.stale !== undefined && typeof status.stale !== "boolean"))
      return { error: "failed" }
    try {
      return {
        value: parse(),
        updatedAt: status.sampleTime === undefined ? sampled : timestamp(status.sampleTime),
        ...(status.stale && { error: "failed" as const }),
      }
    } catch {
      return { error: "failed" }
    }
  }
  const result: RunningStatus = {}
  if (sections.includes("usage")) result.inventory = section(body.usageStatus, () => readInventory(body.usage!))
  if (sections.includes("storage")) result.storage = section(body.storageStatus, () => readStorage(body.storage!))
  if (sections.includes("system"))
    result.system = section(body.systemStatus, () => readSystem(body, !!result.storage?.value))
  return result
}

export function failedStatus(sections: StatusSection[], error: unknown): RunningStatus {
  const observation = failure(error)
  return {
    ...(sections.includes("system") && { system: observation }),
    ...(sections.includes("usage") && { inventory: observation }),
    ...(sections.includes("storage") && { storage: observation }),
  }
}

export async function readRunningStatus(sections: StatusSection[], reader: Reader): Promise<RunningStatus> {
  const { advertised, snapshotEnabled, read, legacy } = reader
  const extended = advertised?.features?.includes("CLUSTER_SECTIONS")
  const systemOnly = sections.length === 1 && sections[0] === "system"
  if (advertised?.methods.includes("GetClusterSnapshot") && snapshotEnabled && (extended || systemOnly)) {
    const query = new URLSearchParams()
    if (extended) for (const section of sections) query.append("sections", section)
    const value = await read(adminV5.GetClusterSnapshot, query)
    return readSnapshot(sections, value as GetClusterSnapshotResponse)
  }
  if (advertised && sections.length === 1) {
    if (sections[0] === "usage")
      return {
        inventory: await observe(async () => readInventory((await read(adminV5.GetDataUsage)) as GetDataUsageResponse)),
      }
    if (sections[0] === "storage")
      return { storage: await observe(async () => readStorage((await read(adminV5.GetStorage)) as GetStorageResponse)) }
  }
  return legacyStatus(sections, legacy)
}

function keepLastGood<T>(next?: Observation<T>, previous?: Observation<T>) {
  return next?.error === "failed" && !next.value ? { ...previous, ...next } : next
}

export function mergeStatus(next: RunningStatus, previous?: RunningStatus): RunningStatus {
  // Earlier system responses can include disk measurements and legacy object counts.
  // Do not carry them over when the corresponding permission has just been denied.
  const canReuseSystem = next.storage?.error !== "denied" && next.inventory?.error !== "denied"
  return {
    system: keepLastGood(next.system, canReuseSystem ? previous?.system : undefined),
    inventory: keepLastGood(next.inventory, previous?.inventory),
    capacity: keepLastGood(next.capacity, previous?.capacity),
    storage: keepLastGood(next.storage, previous?.storage),
  }
}
