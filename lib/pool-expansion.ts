import type {
  PoolConfigCheckReport,
  PoolHotReloadOutcome,
  PoolMaintenanceStatus,
  PoolPreflightReport,
} from "./pool-operations"

export function isExpansion(report: PoolConfigCheckReport | null) {
  return (
    !!report?.valid &&
    report.transitionKind === "expand" &&
    (!report.mode || report.mode === "expand") &&
    !report.errors.length
  )
}

export function readyToApply(preflight: PoolPreflightReport) {
  return (
    preflight.maintenanceActive &&
    preflight.readyForHotReload &&
    preflight.ready &&
    !preflight.errors.length &&
    isExpansion(preflight.configCheck)
  )
}

export function sameVolumes(a: string[], b: string[]) {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

export function sameTopology(a: PoolMaintenanceStatus, b: PoolMaintenanceStatus) {
  return (
    a.deploymentId === b.deploymentId &&
    a.topologyGeneration === b.topologyGeneration &&
    sameVolumes(a.activeVolumes, b.activeVolumes)
  )
}

// A delayed confirmation must never apply to a different maintenance session.
export function sameMaintenance(a: PoolMaintenanceStatus, b: PoolMaintenanceStatus) {
  return (
    sameTopology(a, b) &&
    a.epoch === b.epoch &&
    a.enteredAt === b.enteredAt &&
    a.active === b.active &&
    a.mode === b.mode &&
    b.mode === "expand" &&
    b.active &&
    a.pendingCommit?.targetGeneration === b.pendingCommit?.targetGeneration &&
    a.pendingCommit?.mode === b.pendingCommit?.mode &&
    sameVolumes(a.pendingCommit?.targetVolumes ?? [], b.pendingCommit?.targetVolumes ?? []) &&
    !!a.pendingCommit === !!b.pendingCommit
  )
}

export function expansionResult(outcome: PoolHotReloadOutcome) {
  if (outcome.peerResults.some((peer) => !peer.success) || (outcome.reloaded && !outcome.maintenanceExited))
    return "pending"
  if (!outcome.maintenanceExited) return "unknown"
  if (outcome.aborted) return "aborted"
  if (outcome.transitionKind === "noop") return "unchanged"
  if (!outcome.reloaded || outcome.transitionKind !== "expand" || outcome.configPersistedVerified === false)
    return "unknown"
  return "complete"
}

// Export only the checked topology, never a draft or a node's entire environment.
export function expansionConfig(report: PoolConfigCheckReport | null, active: string[]) {
  if (!report || !isExpansion(report) || !active.length) return null
  const target = report.candidateVolumes
  if (target.length <= active.length || !sameVolumes(active, target.slice(0, active.length))) return null
  // Keep the assignment literal in both shell and environment files.
  if (target.some((value) => !value || /[\s"'$`\\@]/u.test(value))) return null
  return `RUSTFS_VOLUMES="${target.join(" ")}"`
}

export function showOfflineHint(preflight: PoolPreflightReport) {
  return (
    preflight.maintenanceActive &&
    !preflight.readyForHotReload &&
    isExpansion(preflight.configCheck) &&
    preflight.diskProbe?.ok === true &&
    !preflight.diskProbe.errors.length &&
    preflight.nodes.every((node) => node.reachable && node.formatsReady !== false) &&
    preflight.nodes.some((node) => node.configMatches === false)
  )
}
