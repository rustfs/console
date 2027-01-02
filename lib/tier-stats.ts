import type { GetTierStatsResponse, ListTiersResponse } from "./admin-v5-contract"
import { directoryId, type DirectoryQuery } from "./admin-directory"
import { checkPage } from "./admin-listings"
import { listingTimestamp, parseUint64 } from "./admin-values"

export interface TierStatsCounters {
  totalSize: number | bigint
  numObjects: number | bigint
  numVersions: number | bigint
}

export type TierInventoryState = "accounted" | "not-accounted" | "unavailable" | "unknown"

export interface TierInventoryStatus {
  status: TierInventoryState
  updatedAt?: string
  detail?: string
}

export type TierActivityState = "complete" | "partial"

export interface TierActivityStatus {
  status: TierActivityState
  nodesReporting: number
  nodesExpected: number
  unavailableNodes: string[]
}

export interface TierStatsEntry {
  name: string
  type?: string
  inventory?: Partial<TierStatsCounters>
  transitionsLast24h?: TierStatsCounters
  transitionsUpdatedAt?: string
}

export interface TierStatsSnapshot {
  contractVersion: number
  inventory: TierInventoryStatus
  activity?: TierActivityStatus
  tiersByName: Record<string, TierStatsEntry>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readFiniteNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

function parseCounters(raw: unknown): TierStatsCounters | undefined {
  if (!isRecord(raw)) return undefined
  const totalSize = readFiniteNonNegativeNumber(raw.totalSize ?? raw.total_size)
  const numObjects = readFiniteNonNegativeNumber(raw.numObjects ?? raw.num_objects)
  const numVersions = readFiniteNonNegativeNumber(raw.numVersions ?? raw.num_versions)
  if (totalSize === undefined || numObjects === undefined || numVersions === undefined) {
    return undefined
  }
  return { totalSize, numObjects, numVersions }
}

function parseInventoryStatus(raw: unknown): TierInventoryStatus | undefined {
  if (!isRecord(raw) || typeof raw.status !== "string") return undefined
  if (raw.status !== "accounted" && raw.status !== "not-accounted" && raw.status !== "unavailable") {
    return undefined
  }
  return {
    status: raw.status,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : undefined,
    detail: typeof raw.detail === "string" ? raw.detail : undefined,
  }
}

function parseActivityStatus(raw: unknown): TierActivityStatus | undefined {
  if (!isRecord(raw) || typeof raw.status !== "string") return undefined
  if (raw.status !== "complete" && raw.status !== "partial") return undefined
  const nodesReporting = readFiniteNonNegativeNumber(raw.nodesReporting)
  const nodesExpected = readFiniteNonNegativeNumber(raw.nodesExpected)
  if (nodesReporting === undefined || nodesExpected === undefined) return undefined
  const unavailableNodes = Array.isArray(raw.unavailableNodes)
    ? raw.unavailableNodes.filter((item): item is string => typeof item === "string")
    : []
  return {
    status: raw.status,
    nodesReporting,
    nodesExpected,
    unavailableNodes,
  }
}

function normalizeTierKey(name: string): string {
  return name.trim().toUpperCase()
}

type TierListEntry = ListTiersResponse["tiers"][number]

function readV5Counters(value: TierListEntry["inventory"]) {
  if (value === undefined) return undefined
  return {
    totalSize: parseUint64(value?.totalSize),
    numObjects: parseUint64(value?.numObjects),
    numVersions: parseUint64(value?.numVersions),
  }
}

export function tierStatsPage(query: DirectoryQuery, value: ListTiersResponse) {
  const status = value?.statsStatus
  if (
    !Array.isArray(value?.tiers) ||
    !status ||
    !["accounted", "not-accounted", "unavailable"].includes(status.status) ||
    !Number.isSafeInteger(status.nodesReporting) ||
    status.nodesReporting < 0 ||
    !Number.isSafeInteger(status.nodesExpected) ||
    status.nodesExpected < status.nodesReporting ||
    typeof status.activityComplete !== "boolean"
  )
    throw new Error("Invalid tier statistics page")

  checkPage(query, value.tiers.length, value.nextPageToken)
  const tiersByName: Record<string, TierStatsEntry> = Object.create(null)
  const rows = value.tiers.map(({ name, provider, endpoint, bucket, prefix, region, etag, ...stats }) => {
    const key = normalizeTierKey(directoryId(name))
    if (
      tiersByName[key] ||
      typeof provider !== "string" ||
      !provider ||
      [endpoint, bucket, prefix, region].some((field) => field !== undefined && typeof field !== "string") ||
      (status.status !== "accounted" && stats.inventory !== undefined)
    )
      throw new Error("Invalid tier summary")
    const type = provider.toLowerCase()
    tiersByName[key] = {
      name,
      type,
      inventory: readV5Counters(stats.inventory),
      transitionsLast24h: readV5Counters(stats.transitionsLast24h),
      transitionsUpdatedAt: listingTimestamp(stats.transitionsUpdatedAt) || undefined,
    }
    return { type, summary: { name, endpoint, bucket, prefix, region }, etag }
  })
  const metadata: TierStatsSnapshot = {
    contractVersion: 2,
    inventory: { status: status.status, updatedAt: listingTimestamp(status.sampleTime) || undefined },
    activity: {
      status: status.activityComplete ? "complete" : "partial",
      nodesReporting: status.nodesReporting,
      nodesExpected: status.nodesExpected,
      unavailableNodes: [],
    },
    tiersByName,
  }
  return { server: true, rows, metadata, nextPageToken: value.nextPageToken }
}

export function tierInventory(value: GetTierStatsResponse): TierStatsSnapshot {
  if (value?.name !== "tierStats" || !Array.isArray(value.entries)) throw new Error("Invalid tier inventory")
  const tiersByName: Record<string, TierStatsEntry> = Object.create(null)
  for (const { prefix, sizeBytes, objects } of value.entries) {
    const key = normalizeTierKey(directoryId(prefix))
    if (tiersByName[key]) throw new Error("Duplicate tier inventory")
    tiersByName[key] = {
      name: prefix,
      inventory: {
        totalSize: sizeBytes === undefined ? undefined : parseUint64(sizeBytes),
        numObjects: objects === undefined ? undefined : parseUint64(objects),
      },
    }
  }
  // The standalone snapshot has no accounting status, version count or 24-hour activity.
  return {
    contractVersion: 2,
    inventory: { status: "unknown", updatedAt: listingTimestamp(value.sampleTime) || undefined },
    tiersByName,
  }
}

export function parseTierStatsResponse(raw: unknown): TierStatsSnapshot | null {
  if (!isRecord(raw)) return null

  if ("contractVersion" in raw || "tiers" in raw) {
    const contractVersion = readFiniteNonNegativeNumber(raw.contractVersion)
    const inventory = parseInventoryStatus(raw.inventory)
    const activity = parseActivityStatus(raw.activity)
    if (contractVersion === undefined || !inventory || !activity || !Array.isArray(raw.tiers)) {
      return null
    }

    const tiersByName: Record<string, TierStatsEntry> = {}
    for (const item of raw.tiers) {
      if (!isRecord(item) || typeof item.name !== "string" || !item.name.trim()) continue
      const parsedInventory = inventory.status === "accounted" ? parseCounters(item.inventory) : undefined
      const transitionsLast24h = parseCounters(item.transitionsLast24h)
      tiersByName[normalizeTierKey(item.name)] = {
        name: item.name,
        type: typeof item.type === "string" ? item.type : undefined,
        inventory: parsedInventory,
        transitionsLast24h,
        transitionsUpdatedAt: typeof item.transitionsUpdatedAt === "string" ? item.transitionsUpdatedAt : undefined,
      }
    }

    return {
      contractVersion,
      inventory,
      activity,
      tiersByName,
    }
  }

  // Legacy V1 fallback: top-level map of tier name -> rolling 24h counters.
  const tiersByName: Record<string, TierStatsEntry> = {}
  let matchedAny = false
  for (const [name, value] of Object.entries(raw)) {
    const counters = parseCounters(value)
    if (!counters) continue
    matchedAny = true
    tiersByName[normalizeTierKey(name)] = {
      name,
      transitionsLast24h: counters,
    }
  }

  if (!matchedAny && Object.keys(raw).length > 0) {
    return null
  }

  return {
    contractVersion: 1,
    inventory: { status: "not-accounted" },
    tiersByName,
  }
}

export function findTierStatsEntry(
  snapshot: TierStatsSnapshot | null,
  tierName: string | undefined,
): TierStatsEntry | undefined {
  if (!snapshot || !tierName) return undefined
  return snapshot.tiersByName[normalizeTierKey(tierName)]
}
