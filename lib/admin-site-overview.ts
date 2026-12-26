import type { SiteActions } from "./admin-site-actions"
import type { SiteReplicationPeerInfo, SiteReplicationRetryStats } from "@/types/site-replication"
import type { GetSiteReplicationResponse, GetSiteReplicationStatusResponse } from "./admin-v5-contract"
import { listingTimestamp, parseUint64, sectionState, validEtag } from "./admin-values"
import { checkPage, pageQuery } from "./admin-listings"
import { replicationAdminOrigin } from "./admin-replication"
import type { SiteReplicationDriftItem, SiteReplicationHealth } from "./site-replication-health"

function invalid(): never {
  throw new Error("Invalid site replication response")
}

function deploymentId(name: string) {
  const id = typeof name === "string" && name.startsWith("replicationSites/") && name.slice("replicationSites/".length)
  if (!id || id !== id.trim() || id === "." || id === ".." || /[/\\\p{Cc}]/u.test(id)) invalid()
  return id
}

function origin(value: string) {
  if (typeof value !== "string" || !replicationAdminOrigin(value)) invalid()
  return value
}

const syncStates = new Map<string, SiteReplicationPeerInfo["syncState"]>([
  ["ENABLED", "enable"],
  ["DISABLED", "disable"],
  ["UNKNOWN", "unknown"],
])

export function readSitePeer(row: GetSiteReplicationResponse["sites"][number]) {
  const { options } = row
  const syncState = syncStates.get(row.state)
  if (
    !validEtag(row.etag) ||
    typeof row.displayName !== "string" ||
    !syncState ||
    options?.sync !== row.state ||
    typeof options.replicateIlmExpiry !== "boolean" ||
    typeof options.bandwidthSet !== "boolean"
  )
    invalid()
  return {
    deploymentId: deploymentId(row.name),
    name: row.displayName,
    endpoint: origin(row.s3Endpoint),
    adminEndpoint: row.adminEndpoint === undefined ? undefined : origin(row.adminEndpoint),
    etag: row.etag,
    pendingS3Endpoint: options.pendingS3Endpoint === undefined ? undefined : origin(String(options.pendingS3Endpoint)),
    syncState,
    replicateIlmExpiry: options.replicateIlmExpiry,
    defaultBandwidth: { set: options.bandwidthSet, limit: parseUint64(options.bandwidthLimitPerBucket) },
  }
}

type ProjectedSite = ReturnType<typeof readSitePeer>
export type SiteListPeer = SiteReplicationPeerInfo | ProjectedSite
export type SiteOverview = {
  actions?: SiteActions
  needsRefresh?: boolean
  enabled: boolean
  sites: ProjectedSite[]
  etag: string
  name: string
  localDeploymentId: string
  health?: SiteReplicationHealth
  retryStats?: SiteReplicationRetryStats
  moreDrift?: boolean
  details?: (filter: SiteStatusFilter) => Promise<SiteStatusPage>
}

const selectors = {
  site: "replicationSites",
  bucket: "buckets",
  policy: "policies",
  user: "users",
  group: "groups",
} as const
export type SiteStatusFilter = Partial<Record<keyof typeof selectors, string>>
export type SiteStatusPage = {
  health: SiteReplicationHealth
  retryStats?: SiteReplicationRetryStats
  next?: () => Promise<SiteStatusPage>
}

const mismatchTypes = new Map<string, SiteReplicationDriftItem["entity"]>([
  ["BUCKET_MISMATCH", "bucket"],
  ["POLICY_MISMATCH", "policy"],
  ["USER_MISMATCH", "user"],
  ["GROUP_MISMATCH", "group"],
])

function driftItem(item: { field: string; reason: string }): SiteReplicationDriftItem {
  const entity = mismatchTypes.get(item.reason)
  if (!entity) invalid()
  const prefix = entity === "policy" ? "policies/" : entity + "s/"
  if (typeof item.field !== "string" || !item.field.startsWith(prefix) || item.field.length === prefix.length) invalid()
  return { entity, name: item.field.slice(prefix.length), missingOn: [], mismatches: [] }
}

export function withSiteStatus(overview: SiteOverview, status: GetSiteReplicationStatusResponse): SiteOverview {
  const { peers, unreachable = [], drift = [], nextPageToken } = status
  if (
    status.name !== "siteReplication/status" ||
    !overview.enabled ||
    !Array.isArray(peers) ||
    !Array.isArray(unreachable) ||
    !Array.isArray(drift) ||
    (nextPageToken !== undefined && (typeof nextPageToken !== "string" || !nextPageToken || !drift.length)) ||
    status.state !== (unreachable.length ? "DEGRADED" : drift.length ? "DRIFT" : "HEALTHY")
  )
    invalid()
  listingTimestamp(status.sampleTime)
  const missing = new Set(overview.sites.map((site) => site.deploymentId))
  const offline = new Set(unreachable.map(deploymentId))
  if (offline.size !== unreachable.length) invalid()
  const health: SiteReplicationHealth = {
    level: unreachable.length ? "critical" : drift.length ? "degraded" : "healthy",
    connections: Object.create(null),
    issues: [],
    drift: unreachable.length && !drift.length ? null : drift.map(driftItem),
  }
  let pending = 0n,
    failed = 0n
  let complete = true
  for (const peer of peers) {
    const id = deploymentId(peer.site)
    const down = offline.delete(id)
    if (!missing.delete(id) || peer.state !== (down ? "UNREACHABLE" : "REACHABLE")) invalid()
    health.connections[id] = { state: down ? "offline" : "online", downtimeNs: 0 }
    if (down) health.issues.push({ kind: "peer-offline", deploymentId: id })
    if (peer.queue) {
      pending += parseUint64(peer.queue.pendingCount)
      if (peer.queue.failedCount !== undefined) failed += parseUint64(peer.queue.failedCount)
      else complete = false
    } else complete = false
  }
  if (missing.size || offline.size || pending > Number.MAX_SAFE_INTEGER || failed > Number.MAX_SAFE_INTEGER) invalid()
  const retryStats = complete ? { pending: Number(pending), failed: Number(failed), lastError: "" } : undefined
  if (retryStats && (pending || failed)) {
    if (health.level === "healthy") health.level = "degraded"
    health.issues.push({ kind: "retry-backlog", retryStats })
  }
  if (drift.length) health.issues.push({ kind: "drift", count: drift.length })
  return { ...overview, health, retryStats, moreDrift: !!nextPageToken }
}

export function readSiteOverview(response: GetSiteReplicationResponse, health: boolean): SiteOverview {
  if (
    response.name !== "siteReplication" ||
    !validEtag(response.etag) ||
    typeof response.enabled !== "boolean" ||
    !Array.isArray(response.sites)
  )
    invalid()
  const sites = response.sites.map(readSitePeer)
  if (new Set(sites.map((site) => site.deploymentId)).size !== sites.length || (response.enabled && !sites.length))
    invalid()
  const overview: SiteOverview = {
    enabled: response.enabled,
    sites,
    etag: response.etag,
    localDeploymentId: "",
    name: "",
  }
  if (!health) return overview
  if (
    response.identityStatus &&
    !response.identityStatus.stale &&
    sectionState(response.identityStatus) === "AVAILABLE"
  ) {
    const localId = deploymentId(response.localSite ?? "")
    const local = sites.find((site) => site.deploymentId === localId)
    if (!local) invalid()
    overview.localDeploymentId = localId
    overview.name = local.name
  }
  if (!response.healthStatus || response.healthStatus.stale || sectionState(response.healthStatus) !== "AVAILABLE")
    return overview
  if (!response.health) invalid()
  return withSiteStatus(overview, response.health)
}

// Each expansion starts a new scan. A continuation can only reuse its original
// selectors and authenticated transport, never the preview cursor.
export function siteStatusReader(
  overview: SiteOverview,
  get: (query: URLSearchParams) => Promise<GetSiteReplicationStatusResponse>,
): NonNullable<SiteOverview["details"]> {
  return async (filter) => {
    const scope = { ...filter }
    const selectorsForPage = new URLSearchParams()
    for (const [key, value] of Object.entries(scope)) {
      if (
        !Object.hasOwn(selectors, key) ||
        typeof value !== "string" ||
        !value ||
        value !== value.trim() ||
        value === "." ||
        value === ".." ||
        /[/\\\p{Cc}]/u.test(value) ||
        new TextEncoder().encode(value).length > 255
      )
        invalid()
      selectorsForPage.set(key, selectors[key as keyof typeof selectors] + "/" + value)
    }
    const sites = overview.sites.filter((site) => !scope.site || site.deploymentId === scope.site)
    if (!sites.length || scope.site === overview.localDeploymentId) invalid()
    const filtered = Object.keys(scope).some((key) => key !== "site")
    async function page(tokens: string[]): Promise<SiteStatusPage> {
      const request = { pageSize: 10, pageToken: tokens.at(-1) }
      const query = pageQuery(request)
      selectorsForPage.forEach((value, key) => query.set(key, value))
      const wire = await get(query)
      const { health, retryStats } = withSiteStatus({ ...overview, sites }, wire)
      if (!health) invalid()
      const rows = health.drift ?? []
      if (filtered && rows.some((row) => row.entity === "ilmExpiryRule" || scope[row.entity] !== row.name)) invalid()
      const token = wire.nextPageToken
      checkPage(request, rows.length, token)
      if (token && tokens.includes(token)) invalid()
      return { health, retryStats, next: token ? () => page([...tokens, token]) : undefined }
    }
    return page([])
  }
}
