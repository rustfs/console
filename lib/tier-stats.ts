export interface TierStatsCounters {
  totalSize: number
  numObjects: number
  numVersions: number
}

export type TierInventoryState = "accounted" | "not-accounted" | "unavailable"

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
  inventory?: TierStatsCounters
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
