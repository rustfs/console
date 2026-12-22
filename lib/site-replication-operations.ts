import type { SiteReplicationResyncResponse, SiteReplicationRemoveResponse } from "../types/site-replication"

export const siteActions = {
  read: "admin:SiteReplicationInfo",
  configure: "admin:SiteReplicationAdd",
  remove: "admin:SiteReplicationRemove",
  resync: "admin:SiteReplicationResync",
} as const

export function sitePermissions(allows: (action: string) => boolean) {
  const canReadSites = allows(siteActions.read)
  return {
    canReadSites,
    canManageSites: allows(siteActions.configure),
    canRemoveSites: canReadSites && allows(siteActions.remove),
    canResyncSites: canReadSites && allows(siteActions.resync),
  }
}

// The response status reports bucket failures independently of the state.
// Failed buckets do not imply that the remaining work has stopped.
export function resyncActivity(result: SiteReplicationResyncResponse) {
  const running = ["pending", "running", "canceling"].includes(result.state)
  const failures = result.buckets.filter((bucket) => ["failed", "conflict"].includes(bucket.status))
  const hasFailures = Boolean(
    result.errorDetail ||
    result.status === "failed" ||
    result.state === "failed" ||
    result.failedBuckets > 0 ||
    result.failedObjects > 0 ||
    failures.length,
  )
  const percent =
    Number.isSafeInteger(result.totalBuckets) &&
    Number.isSafeInteger(result.completedBuckets) &&
    result.totalBuckets > 0 &&
    result.completedBuckets >= 0 &&
    result.completedBuckets <= result.totalBuckets
      ? Math.floor((100 * result.completedBuckets) / result.totalBuckets)
      : null
  return { running, hasFailures, failures, percent }
}

export function removalProblem(result: SiteReplicationRemoveResponse): string | null {
  if (result.errorDetail) return result.errorDetail
  const status = result.status.trim()
  if (
    status === "Requested site(s) were removed from cluster replication successfully." ||
    status.toLowerCase() === "success"
  )
    return null
  return status
}
