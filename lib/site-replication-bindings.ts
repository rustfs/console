import type { SiteReplicationAddSiteInput } from "../types/site-replication"
import { replicationAdminOrigin } from "./admin-replication"
import type { ApiClient } from "./api-client"
import type { AdminClient } from "./admin-client"

export interface RegisteredSite extends SiteReplicationAddSiteInput {
  deploymentId: string
  adminEndpoint: string
  adminCaCertPem: string
}

export interface SiteBinding {
  deploymentId: string
  dataEndpoint: string
  adminEndpoint: string
  revision: number
}

const endpointPath = "/site-replication/admin-endpoint"
const options = { redirect: "error", suppress403Redirect: true, suppressBodyLogging: true, dedupe: false } as const
type SiteApi =
  | Pick<ApiClient, "get" | "put">
  | Exclude<Awaited<ReturnType<AdminClient["selectSiteBindings"]>>, ApiClient>

export function siteDeploymentId(id: unknown) {
  if (
    typeof id !== "string" ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ||
    id === "00000000-0000-0000-0000-000000000000"
  )
    return ""
  return id.toLowerCase()
}

export async function localSiteDeployment(api: SiteApi) {
  const info =
    "localDeployment" in api
      ? { deploymentID: await api.localDeployment() }
      : await api.get("/site-replication/metainfo?peer-state=true", options)
  const id = siteDeploymentId(info?.deploymentID ?? info?.DeploymentID)
  if (!id) throw new Error("Invalid site identity")
  return id
}

export async function readSiteBinding(api: SiteApi, id: string): Promise<SiteBinding | null> {
  const deploymentId = siteDeploymentId(id)
  if (!deploymentId) throw new Error("Invalid site identity")
  let result
  try {
    result =
      "readBinding" in api
        ? await api.readBinding(deploymentId)
        : await api.get(`${endpointPath}?deploymentId=${deploymentId}`, options)
  } catch (error) {
    const failure = error as { status?: number; code?: string; reason?: string }
    if (
      failure?.status === 404 &&
      ("readBinding" in api
        ? failure.code === "NOT_FOUND" && failure.reason === "SITE_ADMIN_ENDPOINT_NOT_FOUND"
        : failure.code === "NoSuchKey")
    )
      return null
    throw error
  }
  const dataEndpoint = typeof result?.dataEndpoint === "string" && replicationAdminOrigin(result.dataEndpoint)
  const adminEndpoint = typeof result?.adminEndpoint === "string" && replicationAdminOrigin(result.adminEndpoint)
  if (
    !dataEndpoint ||
    !adminEndpoint ||
    siteDeploymentId(result.deploymentId) !== deploymentId ||
    !Number.isSafeInteger(result.revision) ||
    result.revision < 1
  )
    throw new Error("Invalid site registration")
  return { deploymentId, dataEndpoint, adminEndpoint, revision: result.revision }
}

export function matchesSiteBinding(
  site: Pick<RegisteredSite, "deploymentId" | "endpoint" | "adminEndpoint">,
  binding: SiteBinding | null,
) {
  return (
    !!binding &&
    binding.deploymentId === siteDeploymentId(site.deploymentId) &&
    binding.dataEndpoint === replicationAdminOrigin(site.endpoint) &&
    binding.adminEndpoint === replicationAdminOrigin(site.adminEndpoint)
  )
}

// The join protocol accepts S3 peers only. The local site's credentials belong to the probe, never the join.
export function siteJoinPayload(sites: SiteReplicationAddSiteInput[], separateEndpoints = false) {
  return sites.map((site, index) => ({
    name: site.name,
    endpoints: site.endpoint,
    accessKey: separateEndpoints && index === 0 ? "" : site.accessKey,
    secretKey: separateEndpoints && index === 0 ? "" : site.secretKey,
    skipTlsVerify: site.skipTlsVerify,
    caCertPem: site.caCertPem,
  }))
}

async function inspectSites(api: SiteApi, sites: RegisteredSite[], adding: boolean) {
  const plans = sites.map((site) => {
    const id = siteDeploymentId(site.deploymentId)
    const data = replicationAdminOrigin(site.endpoint)
    const admin = replicationAdminOrigin(site.adminEndpoint)
    if (!id || !data || !admin || site.skipTlsVerify || !site.accessKey.trim() || !site.secretKey.trim())
      throw new Error("Invalid site registration")
    return { site, id, data, admin }
  })
  if (
    !plans.length ||
    new Set(plans.map((plan) => plan.id)).size !== plans.length ||
    new Set(plans.map((plan) => plan.data)).size !== plans.length ||
    (adding && (plans.length < 2 || plans[0].id !== (await localSiteDeployment(api))))
  )
    throw new Error("Invalid site identity")
  return Promise.all(plans.map(async (plan) => ({ ...plan, current: await readSiteBinding(api, plan.id) })))
}

// Registrations are local to the serving instance. Only RustFS contacts the supplied origins.
export async function registerSiteBindings(api: SiteApi, sites: RegisteredSite[], previous?: SiteBinding | null) {
  const adding = previous === undefined
  const plans = await inspectSites(api, sites, adding)
  // Preflight the entire set before writing. Initial setup must never replace a mapping.
  for (const { site, current } of plans) {
    if (
      adding
        ? current && !matchesSiteBinding(site, current)
        : plans.length !== 1 ||
          (current?.revision ?? 0) !== (previous?.revision ?? 0) ||
          current?.deploymentId !== previous?.deploymentId ||
          current?.dataEndpoint !== previous?.dataEndpoint ||
          current?.adminEndpoint !== previous?.adminEndpoint
    )
      throw new Error("Site registration changed")
  }
  const confirmed: SiteBinding[] = []
  for (const { site, id, data, admin, current } of plans) {
    if (adding && current) {
      confirmed.push(current)
      continue
    }
    const expectedRevision = current?.revision ?? 0
    if (!Number.isSafeInteger(expectedRevision + 1)) throw new Error("Invalid site revision")
    const input = {
      dataEndpoint: data,
      adminEndpoint: admin,
      dataCaCertPem: data.startsWith("https:") ? site.caCertPem.trim() : "",
      adminCaCertPem: admin.startsWith("https:") ? site.adminCaCertPem.trim() : "",
      accessKey: site.accessKey,
      secretKey: site.secretKey,
      expectedDeploymentId: id,
      expectedRevision,
    }
    const receipt =
      "registerBinding" in api ? await api.registerBinding(input) : await api.put(endpointPath, input, options)
    if (siteDeploymentId(receipt?.deploymentId) !== id || receipt.revision !== expectedRevision + 1)
      throw new Error("Invalid site registration receipt")
    const saved = await readSiteBinding(api, id)
    if (!saved || saved.revision !== receipt.revision || !matchesSiteBinding(site, saved))
      throw new Error("Site registration not confirmed")
    confirmed.push(saved)
  }
  return confirmed
}

export async function verifySiteBindings(api: SiteApi, sites: RegisteredSite[]) {
  const plans = await inspectSites(api, sites, true)
  if (plans.some(({ site, current }) => !matchesSiteBinding(site, current)))
    throw new Error("Site registration not confirmed")
}

type SiteIdentity = Pick<RegisteredSite, "deploymentId" | "endpoint">
export function verifySiteTopology(expected: SiteIdentity[], actual: SiteIdentity[]) {
  for (const site of expected) {
    const id = siteDeploymentId(site.deploymentId)
    const found = actual.filter((entry) => siteDeploymentId(entry.deploymentId) === id)
    const data = replicationAdminOrigin(site.endpoint)
    if (!id || !data || found.length !== 1 || data !== replicationAdminOrigin(found[0].endpoint))
      throw new Error("Site topology not confirmed")
  }
}
