import { expansionResult } from "./pool-expansion"
import {
  formatPoolStripeGeometry,
  type CandidateDiskProbe,
  type PoolConfigCheckReport,
  type PoolGeometrySummary,
  type PoolHotReloadOutcome,
  type PoolMaintenanceStatus,
  type PoolPreflightReport,
} from "./pool-operations"

export interface ExpansionTopologyProps {
  status: PoolMaintenanceStatus | null
  report: PoolConfigCheckReport | null
  preflight: PoolPreflightReport | null
  outcome: PoolHotReloadOutcome | null
}

type NodeIssue = "pending" | "failed"
type Change = "current" | "retained" | "added" | "removed" | "target"

export interface TopologyRow {
  pool: PoolGeometrySummary
  change: Change
  hosts: string[]
  stripe: string | null
}

// Geometry uses host:port, while probes can carry the full disk URL.
function address(endpoint: string) {
  return endpoint
    .trim()
    .replace(/^https?:\/\//i, "")
    .split("/", 1)[0]
    .toLowerCase()
}

export function isFailedDiskProbe(disk: CandidateDiskProbe): boolean {
  return !disk.reachable || Boolean(disk.error) || !["matching_cluster", "unformatted"].includes(disk.formatState)
}

export function hasJoiningNodes(report: PoolConfigCheckReport, status: PoolMaintenanceStatus) {
  const diff = report.diff
  if (!diff) return false
  const current = diff.currentPools.length ? diff.currentPools : status.activePools
  // A retained local pool can acquire a host address when it switches to URL notation.
  const hosts = new Set([...current, ...diff.retainedPools].flatMap((pool) => pool.hosts.map(address)))
  const target = diff.targetPools.length ? diff.targetPools : diff.addedPools
  return target.some((pool) => pool.hosts.map(address).some((host) => host && !hosts.has(host)))
}

function nodeIssues({ status, outcome, preflight }: ExpansionTopologyProps) {
  const issues = new Map<string, NodeIssue>()
  if (status?.pendingCommit || outcome) {
    const outstanding =
      status?.pendingCommit?.unacknowledgedPeers ??
      outcome?.peerResults.filter((peer) => !peer.success).map((peer) => peer.endpoint)
    for (const endpoint of outstanding ?? []) issues.set(address(endpoint), "pending")
  } else if (preflight) {
    for (const node of preflight.nodes) {
      if (!node.reachable || node.configMatches === false || node.formatsReady === false || node.error) {
        issues.set(address(node.endpoint), "failed")
      }
    }
    for (const disk of preflight.diskProbe?.disks ?? []) {
      if (isFailedDiskProbe(disk)) issues.set(address(disk.host || disk.endpoint), "failed")
    }
  }
  issues.delete("")
  return issues
}

function totals(pools: PoolGeometrySummary[], reportedCount?: number) {
  const count = reportedCount || pools.length || null
  const hosts = new Set<string>()
  let disks = 0
  let hostsKnown = count === pools.length
  let disksKnown = count === pools.length
  for (const pool of pools) {
    const addresses = pool.hosts.map(address).filter(Boolean)
    if (!addresses.length) hostsKnown = false
    for (const host of addresses) hosts.add(host)
    if (!pool.endpointCount) disksKnown = false
    disks += pool.endpointCount
  }
  return { pools: count, nodes: hostsKnown ? hosts.size : null, disks: disksKnown ? disks : null }
}

function topologyRow(pool: PoolGeometrySummary, change: Change, issues: Map<string, NodeIssue>): TopologyRow {
  const hosts = Array.from(new Set(pool.hosts.map(address).filter(Boolean)))
  const stripe =
    pool.setCount > 0 && pool.dataDrives > 0 && pool.dataDrives + pool.parityDrives === pool.drivesPerSet
      ? formatPoolStripeGeometry(pool)
      : null
  return {
    pool,
    change,
    stripe,
    hosts:
      issues.size && hosts.length > 4
        ? hosts.filter((host) => issues.has(host)).concat(hosts.filter((host) => !issues.has(host)))
        : hosts,
  }
}

export function buildExpansionTopology(input: ExpansionTopologyProps) {
  const { status, report, preflight, outcome } = input
  const issues = nodeIssues(input)
  const result = outcome && expansionResult(outcome)
  const pending = !!status?.pendingCommit || result === "pending"
  const applied = !pending && result === "complete"
  const committed = applied || pending
  const active = status?.activePools ?? []
  // After a commit the status already reflects the local cutover. Only the diff
  // can supply pre-change geometry, including after a page reload during recovery.
  const comparison =
    outcome && !committed ? undefined : ((outcome?.preflight ?? preflight)?.configCheck.diff ?? report?.diff)
  let current = comparison?.currentPools ?? []
  let target = comparison?.targetPools ?? []
  if (committed) {
    if (outcome?.activePools.length) target = outcome.activePools
    else if (!target.length && status?.pendingCommit) target = active
  } else if (!current.length) {
    current = outcome?.activePools.length ? outcome.activePools : active
  }
  const before = totals(
    current,
    committed
      ? outcome?.previousPoolCount
      : comparison?.currentPools.length || outcome?.activePools.length || status?.activePoolCount,
  )
  const after = totals(target, committed ? outcome?.newPoolCount : undefined)
  // A promoted local pool may retain its index while its command changes.
  // Use the server's diff classification instead of comparing command prefixes.
  const changes = new Map<string, Change>()
  for (const pool of comparison?.addedPools ?? []) changes.set(pool.cmdLine, "added")
  for (const pool of comparison?.retainedPools ?? []) changes.set(pool.cmdLine, "retained")
  changes.delete("")
  const rows = target.length
    ? target.map((pool) => topologyRow(pool, changes.get(pool.cmdLine) ?? "target", issues))
    : current.map((pool) => topologyRow(pool, "current", issues))
  for (const pool of comparison?.removedPools ?? []) rows.push(topologyRow(pool, "removed", issues))

  // Bound SVG work even for a large cluster. Prefer affected and changed pools,
  // then restore their original order; the dialog exposes the complete list.
  const selected = new Set<TopologyRow>()
  for (const row of rows) {
    if (row.hosts.some((host) => issues.has(host))) selected.add(row)
    if (selected.size === 2) break
  }
  for (const change of ["removed", "added", "retained"]) {
    if (selected.size === 2) break
    const match = rows.find((row) => row.change === change)
    if (match) selected.add(match)
  }
  for (const row of rows) {
    if (selected.size === 2) break
    selected.add(row)
  }
  const preview = rows.filter((row) => selected.has(row))
  return { before, after, rows, preview, issues, pending, applied }
}
