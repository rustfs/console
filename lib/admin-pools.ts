import type {
  GetPoolResponse,
  GetPoolMaintenanceResponse,
  GetRebalanceResponse,
  ListDecommissionsResponse,
  ListPoolsResponse,
} from "./admin-v5-contract"
import { checkPage, pageQuery, type PageRequest } from "./admin-listings"
import { listingTimestamp, parseUint64, sectionState, validEtag } from "./admin-values"
import type { poolMovement } from "./admin-pool-movement"
import type { FileExpansion } from "./admin-pool-expansion"

export type PoolView = "BASIC" | "OPERATIONS"
export interface PoolPage extends PageRequest {
  snapshotEtag?: string
}
export interface PoolReads extends Partial<ReturnType<typeof poolMovement>> {
  supportsPoolReload?: boolean
  fileExpansion?: FileExpansion
  listPools?: (page: PoolPage, signal: AbortSignal) => Promise<ListPoolsResponse>
  getPool?: (name: string, signal: AbortSignal) => Promise<GetPoolResponse>
  listDecommissions?: (page: PageRequest & { pool?: string }, signal: AbortSignal) => Promise<ListDecommissionsResponse>
  getRebalance?: (signal: AbortSignal) => Promise<GetRebalanceResponse>
}

type RecordEntry = ListDecommissionsResponse["decommissions"][number]
type Progress = GetRebalanceResponse["pools"][number]
type Summary = NonNullable<ListPoolsResponse["rebalance"]>

function expect(value: unknown): asserts value {
  if (!value) throw new Error("Invalid pool operation data")
}

function count(value: number, minimum = 0) {
  expect(Number.isSafeInteger(value) && value >= minimum)
}

function unique(names: string[]) {
  expect(Array.isArray(names) && new Set(names).size === names.length)
}

export function poolId(name: string) {
  expect(typeof name === "string" && /^pools\/[0-9a-f]{64}$/.test(name))
  return name.slice("pools/".length)
}

export function poolQuery(view: PoolView, page: PoolPage) {
  const params = pageQuery(page)
  if (view === "OPERATIONS" && page.pageToken) expect(validEtag(page.snapshotEtag))
  params.set("view", view)
  if (page.search) params.set("filter", "name : " + JSON.stringify(page.search))
  return params
}

export function readMaintenance(value: GetPoolMaintenanceResponse) {
  expect(value?.name === "poolMaintenance" && validEtag(value.etag))
  expect(typeof value.active === "boolean" && typeof value.pendingCommit === "boolean")
  expect(value.controlProtocol === undefined || (value.active && ["V3", "V5"].includes(value.controlProtocol)))
  expect(value.mode === undefined || value.mode === "EXPAND" || value.mode === "DECOMMISSION")
  expect(value.owner === undefined || (typeof value.owner === "string" && value.owner.length > 0))
  if (value.activeVolumes !== undefined) {
    unique(value.activeVolumes)
    expect(value.activeVolumes.every((volume) => typeof volume === "string" && volume.trim() && !/\s/.test(volume)))
  }
  unique(value.pools)
  value.pools.forEach(poolId)
  return value
}

function finding(value: Progress["lastError"]) {
  if (value !== undefined) expect(typeof value?.field === "string" && typeof value.reason === "string")
}

function decommission(record: RecordEntry, pool?: string) {
  expect(
    typeof record?.name === "string" && /^decommissions\/[0-9a-f]{64}$/.test(record.name) && validEtag(record.etag),
  )
  unique(record.pools)
  expect(record.pools.length && (!pool || record.pools.includes(pool)))
  record.pools.forEach(poolId)
  const data = record.progress
  expect(["QUEUED", "RUNNING", "COMPLETE", "FAILED", "CANCELLED"].includes(data?.state))
  if (data.completed !== undefined) parseUint64(data.completed)
  if (data.total !== undefined) parseUint64(data.total)
  listingTimestamp(data.updateTime)
  finding(data.lastError)
}

export function readDecommissions(page: PageRequest & { pool?: string }, value: ListDecommissionsResponse) {
  expect(Array.isArray(value?.decommissions))
  checkPage(page, value.decommissions.length, value.nextPageToken)
  unique(value.decommissions.map((entry) => entry?.name))
  for (const entry of value.decommissions) decommission(entry, page.pool)
  return value
}

function summary(value: Summary) {
  expect(["NOT_STARTED", "RUNNING", "STOPPING", "STOPPED", "COMPLETED", "FAILED", "UNKNOWN"].includes(value?.state))
  expect(typeof value.pendingTerminalReload === "boolean")
}

function progress(entry: Progress) {
  expect(
    ["NOT_PARTICIPATING", "RUNNING", "STOPPING", "STOPPED", "COMPLETED", "FAILED", "UNKNOWN"].includes(entry?.state),
  )
  if (entry.movedBytes !== undefined) parseUint64(entry.movedBytes)
  finding(entry.lastError)
}

export function readRebalance(value: GetRebalanceResponse) {
  expect(value?.name === "rebalance" && Array.isArray(value.pools))
  summary(value)
  expect(value.poolBinding === undefined || value.poolBinding === "CURRENT" || value.poolBinding === "HISTORICAL")
  unique(value.pools.map((entry) => entry?.pool))
  for (const entry of value.pools) {
    progress(entry)
    expect(typeof entry.pool === "string" && /^pools\/(history-)?[0-9a-f]{64}$/.test(entry.pool))
    if (value.poolBinding === "CURRENT") poolId(entry.pool)
  }
  const stop = value.stopPropagation
  if (stop !== undefined) {
    count(stop?.stopFailureCount)
    count(stop.terminalReloadFailureCount)
    listingTimestamp(stop.stopAttemptTime)
    listingTimestamp(stop.terminalReloadAttemptTime)
  }
  return value
}

export function readPool(row: GetPoolResponse, name: string, page?: ListPoolsResponse) {
  poolId(name)
  expect(row?.name === name && validEtag(row.etag))
  expect(["CONFIGURED", "DECOMMISSIONING", "DECOMMISSIONED", "BLOCKED", "UNKNOWN"].includes(row.state))
  count(row.erasureSets, 1)
  count(row.stripeWidth, 1)
  count(row.standardParity)
  count(row.rrsParity)
  if (row.totalBytes !== undefined) parseUint64(row.totalBytes)
  if (row.usedBytes !== undefined) parseUint64(row.usedBytes)
  if (row.decommission !== undefined) {
    expect(page?.decommissionStatus?.state === "AVAILABLE")
    decommission(row.decommission, name)
  }
  if (row.rebalanceProgress !== undefined) {
    expect(page?.rebalanceStatus?.state === "AVAILABLE" && row.rebalanceProgress?.pool === name)
    progress(row.rebalanceProgress)
  }
  return row
}

export function readPoolPage(view: PoolView, page: PoolPage, value: ListPoolsResponse) {
  expect(Array.isArray(value?.pools))
  checkPage(page, value.pools.length, value.nextPageToken)
  unique(value.pools.map((row) => row?.name))
  const { maintenanceStatus, rebalanceStatus, decommissionStatus, snapshotEtag } = value
  if (view === "OPERATIONS") {
    expect(validEtag(snapshotEtag) && (page.snapshotEtag === undefined || snapshotEtag === page.snapshotEtag))
    for (const status of [maintenanceStatus, rebalanceStatus, decommissionStatus])
      if (status !== undefined) sectionState(status)
  } else
    expect([maintenanceStatus, rebalanceStatus, decommissionStatus, snapshotEtag].every((item) => item === undefined))
  if (maintenanceStatus?.state === "AVAILABLE") {
    expect(value.maintenance)
    readMaintenance(value.maintenance)
    if (maintenanceStatus.etag !== undefined) expect(maintenanceStatus.etag === value.maintenance.etag)
  } else expect(value.maintenance === undefined)
  if (rebalanceStatus?.state === "AVAILABLE") {
    expect(value.rebalance)
    summary(value.rebalance)
  } else expect(value.rebalance === undefined)
  for (const row of value.pools) readPool(row, row?.name, value)
  return value
}
