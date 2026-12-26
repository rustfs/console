import { adminV5 } from "./admin-v5-contract"
import type {
  AddReplicationSitesRequest,
  GetOperationResponse,
  RemoveReplicationSitesRequest,
  UpdateReplicationSiteRequest,
  UpdateReplicationSiteResponse,
  UpdateSiteReplicationResponse,
} from "./admin-v5-contract"
import { readSiteOverview, readSitePeer, type SiteOverview } from "./admin-site-overview"
import { validEtag } from "./admin-values"
import { replicationAdminOrigin } from "./admin-replication"
import { randomUUID } from "./functions"
import type { RegisteredSite } from "./site-replication-bindings"

type Peer = SiteOverview["sites"][number]
type Edit = Pick<Peer, "name" | "endpoint" | "syncState">
export type SiteActions = {
  add?: (sites: RegisteredSite[]) => Promise<SiteOverview>
  update?: (peer: Peer, edit: Edit) => Promise<SiteOverview>
  setExpiry?: (enabled: boolean) => Promise<SiteOverview>
  previewRemoval?: (peers: Peer[]) => Promise<() => Promise<SiteOverview>>
}
export type SiteWriteMethod =
  | "AddReplicationSites"
  | "RemoveReplicationSites"
  | "UpdateReplicationSite"
  | "UpdateSiteReplication"
type Send = (
  route: (typeof adminV5)[SiteWriteMethod],
  input: { id?: string; query?: URLSearchParams; body: string },
) => Promise<unknown>
type SiteResult = Extract<NonNullable<GetOperationResponse["response"]>, { name: "siteReplication" }>

function expect(value: unknown): asserts value {
  if (!value) throw new Error("Invalid site replication change")
}

export function siteId(id: string) {
  expect(typeof id === "string" && /^[-A-Za-z0-9_.]{1,255}$/.test(id) && id !== "." && id !== "..")
  return id
}

export class SiteChangeUnconfirmed extends Error {
  readonly operation?: string
  constructor(operation?: string) {
    super("Site replication change not confirmed")
    this.operation = operation
  }
}

function receipt(operation: GetOperationResponse, name: string): SiteResult {
  expect(operation?.name === name && operation.metadata?.target === "siteReplication")
  if (operation.done !== true || operation.metadata.state !== "SUCCEEDED" || operation.error)
    throw new SiteChangeUnconfirmed(name)
  expect(operation.metadata.cancelable === false && operation.metadata.resultsAvailable === false)
  const result = operation.response
  expect(result && "sites" in result && "name" in result && result.name === "siteReplication" && validEtag(result.etag))
  expect(!result.sitesStatus || (result.sitesStatus.state === "AVAILABLE" && !result.sitesStatus.stale))
  return result
}

function delivered(result: UpdateReplicationSiteResponse | UpdateSiteReplicationResponse) {
  if (result?.propagationStatus?.state !== "AVAILABLE" || result.propagationStatus.stale)
    throw new SiteChangeUnconfirmed()
}

function memberInput(peer: Peer, edit: Edit) {
  const id = siteId(peer.deploymentId)
  const body: UpdateReplicationSiteRequest = { name: "replicationSites/" + id, etag: peer.etag }
  const mask = []
  if (edit.name !== peer.name) {
    expect(edit.name && edit.name.trim() === edit.name)
    body.displayName = edit.name
    mask.push("displayName")
  }
  if (edit.syncState !== peer.syncState) {
    expect(edit.syncState === "enable" || edit.syncState === "disable")
    body.options = { sync: edit.syncState === "enable" ? "ENABLED" : "DISABLED" }
    mask.push("options")
  }
  const endpoint = replicationAdminOrigin(edit.endpoint)
  expect(endpoint)
  if (endpoint !== peer.endpoint) {
    // A verified address move cannot be combined with a rename or option change.
    expect(!mask.length && endpoint === peer.pendingS3Endpoint && peer.adminEndpoint)
    body.s3Endpoint = endpoint
    body.adminEndpoint = peer.adminEndpoint
    mask.push("s3Endpoint", "adminEndpoint")
  }
  expect(mask.length)
  return { id, body, query: new URLSearchParams({ updateMask: mask.join(","), requestId: randomUUID() }) }
}

// Bind the decision and preconditions to the displayed snapshot, not a later refresh.
export function withSiteActions(
  overview: SiteOverview,
  offered: (method: SiteWriteMethod) => boolean,
  send: Send,
): SiteOverview {
  const { sites, etag, localDeploymentId } = overview
  const actions: SiteActions = {}
  function next(result: UpdateSiteReplicationResponse) {
    const updated = readSiteOverview(result, false)
    const local = updated.sites.find((peer) => peer.deploymentId === localDeploymentId)
    if (local) {
      updated.localDeploymentId = local.deploymentId
      updated.name = local.name
    }
    return withSiteActions(updated, offered, send)
  }

  if (offered("AddReplicationSites"))
    actions.add = async (entries) => {
      expect(entries.length)
      const requestId = randomUUID()
      const input: AddReplicationSitesRequest = {
        etag,
        requestId,
        sites: entries.map((site) => {
          const s3Endpoint = replicationAdminOrigin(site.endpoint)
          const adminEndpoint = replicationAdminOrigin(site.adminEndpoint)
          expect(s3Endpoint && adminEndpoint && s3Endpoint !== adminEndpoint && !site.skipTlsVerify)
          expect(site.accessKey.trim() && site.secretKey.trim())
          return {
            displayName: site.name.trim() || new URL(s3Endpoint).host,
            s3Endpoint,
            adminEndpoint,
            credentials: {
              accessKey: site.accessKey,
              secretKey: site.secretKey,
              ...(site.caCertPem && { dataCaCertPem: site.caCertPem }),
            },
          }
        }),
      }
      const incumbents = sites.filter((peer) => peer.deploymentId !== localDeploymentId)
      if (localDeploymentId)
        expect(
          entries.length > incumbents.length &&
            incumbents.every((peer) =>
              input.sites.some(
                (site) =>
                  site.displayName === peer.name &&
                  site.s3Endpoint === peer.endpoint &&
                  site.adminEndpoint === peer.adminEndpoint,
              ),
            ),
        )
      const name = "operations/add-replication-sites-" + requestId
      const result = receipt(
        (await send(adminV5.AddReplicationSites, { body: JSON.stringify(input) })) as GetOperationResponse,
        name,
      )
      const progress = result.addProgress
      expect(
        progress?.serviceAccountReady === true &&
          progress.topologyCommitted === true &&
          progress.remoteCount === entries.length &&
          progress.joinedCount === progress.remoteCount &&
          progress.synchronizedCount === progress.remoteCount,
      )
      const updated = next(result)
      expect(
        updated.enabled &&
          updated.sites.length === entries.length + 1 &&
          sites.every((old) => updated.sites.some((peer) => peer.deploymentId === old.deploymentId)) &&
          input.sites.every((site, index) =>
            updated.sites.some(
              (peer) =>
                (!entries[index].deploymentId || entries[index].deploymentId.toLowerCase() === peer.deploymentId) &&
                peer.name === site.displayName &&
                peer.endpoint === site.s3Endpoint &&
                peer.adminEndpoint === site.adminEndpoint,
            ),
          ),
      )
      return updated
    }

  if (offered("UpdateReplicationSite"))
    actions.update = async (peer, edit) => {
      expect(sites.includes(peer))
      const { id, body, query } = memberInput(peer, edit)
      const result = (await send(adminV5.UpdateReplicationSite, {
        id,
        query,
        body: JSON.stringify(body),
      })) as UpdateReplicationSiteResponse
      delivered(result)
      expect(result.name === body.name && result.displayName !== undefined && result.state && result.s3Endpoint)
      const updated = readSitePeer({
        ...result,
        displayName: result.displayName,
        state: result.state,
        s3Endpoint: result.s3Endpoint,
      })
      expect(
        updated.name === edit.name &&
          updated.endpoint === replicationAdminOrigin(edit.endpoint) &&
          updated.syncState === edit.syncState &&
          updated.adminEndpoint === peer.adminEndpoint,
      )
      // A member response does not carry the new topology revision. Never issue another
      // topology write from this projection until the user refreshes it.
      return {
        ...overview,
        sites: sites.map((entry) => (entry === peer ? updated : entry)),
        name: id === localDeploymentId ? updated.name : overview.name,
        needsRefresh: true,
      }
    }

  if (offered("UpdateSiteReplication"))
    actions.setExpiry = async (enabled) => {
      const query = new URLSearchParams({ updateMask: "replicateIlmExpiry", requestId: randomUUID() })
      const body = JSON.stringify({ name: "siteReplication", etag, replicateIlmExpiry: enabled })
      const result = (await send(adminV5.UpdateSiteReplication, { query, body })) as UpdateSiteReplicationResponse
      delivered(result)
      const updated = next(result)
      expect(
        updated.enabled &&
          result.replicateIlmExpiry === enabled &&
          updated.sites.length === sites.length &&
          updated.sites.every(
            (site) =>
              site.replicateIlmExpiry === enabled && sites.some((old) => old.deploymentId === site.deploymentId),
          ),
      )
      return updated
    }

  if (offered("RemoveReplicationSites"))
    actions.previewRemoval = async (selected) => {
      expect(localDeploymentId && selected.length && new Set(selected).size === selected.length)
      const requestId = randomUUID()
      const input: RemoveReplicationSitesRequest = {
        sites: selected.map((peer) => {
          expect(sites.includes(peer) && peer.deploymentId !== localDeploymentId)
          return "replicationSites/" + siteId(peer.deploymentId)
        }),
        etag,
        validateOnly: true,
        requestId,
      }
      const name = "remove-replication-sites-" + requestId
      const post = (body: RemoveReplicationSitesRequest) =>
        send(adminV5.RemoveReplicationSites, { body: JSON.stringify(body) }) as Promise<GetOperationResponse>
      const plan = receipt(await post(input), "operations/validate-" + name)
      const { planId } = plan
      expect(
        plan.removalProtocol === "DURABLE_ALL_PEERS_V2" &&
          plan.etag === etag &&
          planId &&
          /^[A-Za-z0-9_-]{43}$/.test(planId),
      )
      const preview = readSiteOverview(plan, false)
      expect(
        preview.sites.length === sites.length &&
          sites.every((old) =>
            preview.sites.some((peer) => peer.deploymentId === old.deploymentId && peer.etag === old.etag),
          ),
      )
      let execution: Promise<SiteOverview> | undefined
      async function commit() {
        const result = receipt(await post({ ...input, validateOnly: false, planId }), "operations/" + name)
        expect(result.removalProtocol === plan.removalProtocol)
        const updated = next(result)
        const remaining = sites.filter((site) => !selected.includes(site))
        // The coordinator can retain its own registration after the last
        // remote leaves. Its identity and revision remain valid for a new join.
        if (remaining.length === 1)
          expect(
            !updated.enabled &&
              (updated.sites.length === 0 ||
                (updated.sites.length === 1 && updated.sites[0].deploymentId === localDeploymentId)),
          )
        else
          expect(
            updated.enabled &&
              remaining.length === updated.sites.length &&
              remaining.every((old) => updated.sites.some((peer) => peer.deploymentId === old.deploymentId)),
          )
        return updated
      }
      return () => (execution ??= commit())
    }
  return Object.keys(actions).length ? { ...overview, actions } : overview
}
