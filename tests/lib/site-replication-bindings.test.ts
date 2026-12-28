import assert from "node:assert/strict"
import { test } from "node:test"
import {
  localSiteDeployment,
  readSiteBinding,
  siteJoinPayload,
  registerSiteBindings,
  verifySiteBindings,
  verifySiteTopology,
  type RegisteredSite,
} from "../../lib/site-replication-bindings"

const local = "10000000-0000-4000-8000-000000000001"
const remote = "20000000-0000-4000-8000-000000000002"
const site = (deploymentId: string, name: string): RegisteredSite => ({
  deploymentId,
  name,
  endpoint: `https://${name}.data/`,
  adminEndpoint: `https://${name}.admin/`,
  accessKey: name,
  secretKey: "test-value",
  caCertPem: "data-ca",
  adminCaCertPem: "admin-ca",
  skipTlsVerify: false,
})
const sites = [site(local, "west"), site(remote, "east")]

test("the single-address join keeps the original remote peer wire shape and never includes management credentials", () => {
  const [legacy] = siteJoinPayload([sites[1]])
  assert.deepEqual(legacy, {
    name: "east",
    endpoints: "https://east.data/",
    accessKey: "east",
    secretKey: "test-value",
    skipTlsVerify: false,
    caCertPem: "data-ca",
  })
  const [self, peer] = siteJoinPayload(sites, true)
  assert.deepEqual(peer, legacy)
  assert.equal(self.secretKey, "")
  assert.equal(self.accessKey, "")
  assert.equal(self.endpoints, sites[0].endpoint)
})

test("registration rejects incomplete identities, unverified TLS and wrong-origin readbacks", async () => {
  const { api, writes, bindings } = fixture()
  for (const deploymentID of [undefined, "west", "00000000-0000-0000-0000-000000000000"]) {
    await assert.rejects(localSiteDeployment({ ...api, get: async () => ({ deploymentID }) }))
  }
  await assert.rejects(registerSiteBindings(api, [sites[0], { ...sites[1], skipTlsVerify: true }]))
  await assert.rejects(registerSiteBindings(api, [sites[0], { ...sites[1], endpoint: sites[0].endpoint }]))
  assert.equal(writes.length, 0)
  bindings.set(local, binding(sites[0]))
  bindings.set(remote, binding(sites[1]))
  await assert.rejects(verifySiteBindings(api, [sites[0], { ...sites[1], adminEndpoint: "https://stale.admin" }]))
})
const binding = (site: RegisteredSite, revision = 1) => ({
  deploymentId: site.deploymentId,
  revision,
  dataEndpoint: new URL(site.endpoint).origin,
  adminEndpoint: new URL(site.adminEndpoint).origin,
})
function fixture() {
  const bindings = new Map<string, ReturnType<typeof binding>>()
  const writes: Record<string, unknown>[] = []
  const api = {
    async get(path: string, options?: { redirect?: string }) {
      assert.equal(options?.redirect, "error")
      if (path === "/site-replication/metainfo?peer-state=true") return { deploymentID: local }
      assert.match(path, /^\/site-replication\/admin-endpoint\?deploymentId=/)
      const entry = bindings.get(path.split("=")[1])
      if (!entry) throw Object.assign(new Error("missing"), { status: 404, code: "NoSuchKey" })
      return entry
    },
    async put(path: string, body: unknown, options?: { redirect?: string; suppressBodyLogging?: boolean }) {
      assert.equal(path, "/site-replication/admin-endpoint")
      assert.equal(options?.suppressBodyLogging, true)
      assert.equal(options?.redirect, "error")
      const item = body as Record<string, string>
      writes.push(item)
      const deploymentId = item.expectedDeploymentId
      const revision = Number(item.expectedRevision) + 1
      bindings.set(deploymentId, {
        deploymentId,
        revision,
        dataEndpoint: item.dataEndpoint,
        adminEndpoint: item.adminEndpoint,
      })
      return { deploymentId, revision }
    },
  }
  return { api, bindings, writes }
}

test("registers each deployment only through this Console's API and verifies both origins on readback", async () => {
  const { api, writes } = fixture()
  assert.equal(await localSiteDeployment(api), local)
  await registerSiteBindings(api, sites)
  await registerSiteBindings(api, sites)
  await verifySiteBindings(api, sites)
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[1], {
    dataEndpoint: "https://east.data",
    adminEndpoint: "https://east.admin",
    dataCaCertPem: "data-ca",
    adminCaCertPem: "admin-ca",
    accessKey: "east",
    secretKey: "test-value",
    expectedDeploymentId: remote,
    expectedRevision: 0,
  })
})

test("a conflicting later site, a duplicate identity or a switched local deployment prevents every registration", async () => {
  const { api, bindings, writes } = fixture()
  bindings.set(remote, { ...binding(sites[1]), adminEndpoint: "https://other.admin" })
  await assert.rejects(registerSiteBindings(api, sites))
  await assert.rejects(registerSiteBindings(api, [sites[0], { ...sites[1], deploymentId: local }]))
  await assert.rejects(registerSiteBindings(api, [sites[1], sites[0]]))
  assert.equal(writes.length, 0)
})

test("an unsupported route, a denied read or an invalid binding never becomes an empty registration", async () => {
  const { api, writes } = fixture()
  for (const error of [{ status: 404 }, { status: 403, code: "AccessDenied" }, { status: 503 }]) {
    await assert.rejects(
      registerSiteBindings(
        {
          ...api,
          get: async (path: string) => {
            if (path.includes("metainfo")) return { deploymentID: local }
            throw error
          },
        },
        sites,
      ),
    )
  }
  for (const bad of [
    { deploymentId: remote },
    { revision: 0 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { adminEndpoint: "https://host/hidden" },
  ]) {
    await assert.rejects(readSiteBinding({ ...api, get: async () => ({ ...binding(sites[0]), ...bad }) }, local))
  }
  assert.equal(writes.length, 0)
})

test("only a reviewed revision can be replaced, with fresh credentials and verified TLS", async () => {
  const { api, bindings, writes } = fixture()
  const before = { ...binding(sites[1], 3), adminEndpoint: "https://old.admin" }
  bindings.set(remote, before)
  for (const invalid of [
    { secretKey: "" },
    { skipTlsVerify: true },
    { adminEndpoint: "https://user@peer" },
    { endpoint: "https://data?q=1" },
  ]) {
    await assert.rejects(registerSiteBindings(api, [{ ...sites[1], ...invalid }], before))
  }
  await assert.rejects(registerSiteBindings(api, [sites[1]], { ...before, revision: 2 }))
  assert.equal(writes.length, 0)
  const [current] = await registerSiteBindings(api, [sites[1]], before)
  assert.equal(writes[0].expectedRevision, 3)
  assert.deepEqual(current, binding(sites[1], 4))
})

test("a mismatched receipt or a failed registration readback does not authorize a join", async () => {
  const { api } = fixture()
  for (const receipt of [
    { deploymentId: remote, revision: 1 },
    { deploymentId: local, revision: 2 },
    { deploymentId: local, revision: 1 },
  ]) {
    await assert.rejects(registerSiteBindings({ ...api, put: async () => receipt }, sites))
  }
  await assert.rejects(verifySiteBindings(api, sites))
})

test("post-save verification uses deployment IDs and S3 origins, independent of order or duplicate names", () => {
  const reverse = sites.map((s) => ({ ...s, name: "same" })).reverse()
  assert.doesNotThrow(() => verifySiteTopology(sites, reverse))
  assert.throws(() => verifySiteTopology(sites, [reverse[1], reverse[1]]))
  assert.throws(() => verifySiteTopology(sites, [{ ...reverse[0], endpoint: reverse[0].adminEndpoint }, reverse[1]]))
})
