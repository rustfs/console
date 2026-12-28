import assert from "node:assert/strict"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"

const root = "https://admin.example.test/proxy/rustfs/admin/v5/"
const all = [
  "GetSiteReplication",
  "AddReplicationSites",
  "RemoveReplicationSites",
  "UpdateSiteReplication",
  "UpdateReplicationSite",
  "GetSiteResync",
  "CreateSiteResync",
  "CancelSiteResync",
]
const row = (id: string) => ({
  name: "replicationSites/" + id,
  displayName: id,
  s3Endpoint: "https://" + id,
  adminEndpoint: "https://admin-" + id,
  state: "ENABLED",
  etag: '"' + id + '"',
  options: {
    sync: "ENABLED",
    bandwidthSet: true,
    bandwidthLimitPerBucket: "9007199254740993",
    replicateIlmExpiry: false,
  },
})
const topology = {
  name: "siteReplication",
  enabled: true,
  etag: '"topology"',
  sites: [row("west"), row("east")],
  identityStatus: { state: "AVAILABLE" },
  localSite: "replicationSites/west",
}
function fixture(replies: ((body: Record<string, unknown>, url: URL) => unknown)[], methods = all) {
  const calls: { url: URL; method: string; body: Record<string, unknown> }[] = []
  const transport: ApiTransport = {
    async fetch(input, init) {
      const url = new URL(String(input))
      assert.ok(url.href.startsWith(root))
      if (url.href === root + "apiCapabilities")
        return Response.json({
          name: "apiCapabilities",
          apiVersion: "v5",
          methods,
          supportedViews: [{ method: "GetSiteReplication", views: ["HEALTH", "BASIC"] }],
        })
      const body = JSON.parse(String(init?.body ?? "{}"))
      calls.push({ url, method: init?.method ?? "GET", body })
      const reply = replies.shift()
      assert.ok(reply, "unexpected extra Admin request")
      const result = reply(body, url)
      return result instanceof Response ? result : Response.json(result)
    },
  }
  const errorHandler = new ApiErrorHandler({ onUnauthorized: async () => {}, onForbidden: async () => {} })
  const legacy = new ApiClient(transport, { baseUrl: root.replace(/v5\/$/, "v3"), errorHandler })
  const session = new AbortController()
  const client = createAdminClient(legacy, transport, {
    mode: "auto",
    methods: all.join(","),
    signal: session.signal,
    errorHandler,
    accessKeyId: "reader",
  })
  return { client, calls, session }
}

test("single peer PATCH carries exactly its displayed revision, mask and original deployment", async () => {
  const { client, calls } = fixture([
    () => topology,
    (body) => ({
      ...row("east"),
      displayName: body.displayName,
      etag: '"changed"',
      propagationStatus: { state: "AVAILABLE" },
    }),
  ])
  const overview = (await client.getSiteOverview())!
  const peer = overview.sites[1]
  const result = await overview.actions!.update!(peer, {
    name: "new east",
    endpoint: peer.endpoint,
    syncState: peer.syncState,
  })
  assert.equal(result.sites[1].name, "new east")
  assert.equal(result.sites[1].defaultBandwidth.limit, 9007199254740993n)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].method, "PATCH")
  assert.equal(calls[1].url.pathname, "/proxy/rustfs/admin/v5/replicationSites/east")
  assert.equal(calls[1].url.searchParams.get("updateMask"), "displayName")
  assert.match(calls[1].url.searchParams.get("requestId")!, /^[0-9a-f-]{36}$/)
  assert.deepEqual(calls[1].body, { name: "replicationSites/east", etag: '"east"', displayName: "new east" })
})

test("a staged S3 move pins both registered origins without combining unrelated changes", async () => {
  const east = row("east")
  const staged = { ...east, options: { ...east.options, pendingS3Endpoint: "https://new-east" } }
  const { client, calls } = fixture([
    () => ({ ...topology, sites: [row("west"), staged] }),
    () => ({ ...east, s3Endpoint: "https://new-east", etag: '"new"', propagationStatus: { state: "AVAILABLE" } }),
  ])
  const current = (await client.getSiteOverview())!
  const peer = current.sites[1]
  const update = current.actions!.update!
  const change = { ...peer, endpoint: "https://new-east" }
  await assert.rejects(update(peer, { ...change, name: "other" }))
  await assert.rejects(update(peer, { ...change, endpoint: "https://another" }))
  assert.equal(calls.length, 1)
  const result = await update(peer, change)
  assert.equal(result.sites[1].endpoint, change.endpoint)
  assert.equal(result.needsRefresh, true)
  assert.equal(result.actions, undefined)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url.searchParams.get("updateMask"), "s3Endpoint,adminEndpoint")
  assert.deepEqual(calls[1].body, {
    name: east.name,
    etag: east.etag,
    s3Endpoint: change.endpoint,
    adminEndpoint: east.adminEndpoint,
  })
})

test("stale edits and expired sessions cannot write through an old topology", async () => {
  const { client, calls, session } = fixture([
    () => topology,
    () => Response.json({ error: { code: 409, status: "ABORTED" } }, { status: 409 }),
  ])
  const current = (await client.getSiteOverview())!
  const peer = current.sites[1]
  const rename = () => current.actions!.update!(peer, { ...peer, name: "other" })
  await assert.rejects(rename(), { status: 409 })
  session.abort()
  await assert.rejects(rename())
  assert.equal(calls.length, 2)
})

test("site controls reject empty, escaped and action-like peer segments without posting", async () => {
  for (const id of ["", "east:cancel", "east%2Fwest", "east/other", ".."]) {
    const { client, calls } = fixture([
      () => ({ ...topology, sites: [row("west"), { ...row("east"), name: "replicationSites/" + id }] }),
    ])
    await assert.rejects(async () => {
      const overview = (await client.getSiteOverview())!
      await overview.actions!.update!(overview.sites[1], {
        name: "test",
        endpoint: "https://east",
        syncState: "enable",
      })
    })
    assert.equal(calls.length, 1)
  }
})

const registered = {
  name: "east",
  endpoint: "https://east",
  adminEndpoint: "https://admin-east",
  deploymentId: "east",
  accessKey: "join-user",
  secretKey: "join-secret",
  caCertPem: "",
  adminCaCertPem: "local-only",
  skipTlsVerify: false,
}
const empty = { name: "siteReplication", enabled: false, sites: [], etag: '"empty"' }
const progress = {
  remoteCount: 1,
  joinedCount: 1,
  synchronizedCount: 1,
  topologyCommitted: true,
  serviceAccountReady: true,
}
function receipt(prefix: string, body: Record<string, unknown>, response: unknown, state = "SUCCEEDED") {
  return {
    name: "operations/" + prefix + "-" + body.requestId,
    done: state !== "RUNNING",
    metadata: { state, target: "siteReplication", cancelable: false, resultsAvailable: false },
    response,
  }
}

test("add sends separate registered origins and join credentials once, then uses the committed topology", async () => {
  const { client, calls } = fixture([
    () => empty,
    (body) => receipt("add-replication-sites", body, { ...topology, addProgress: progress }),
  ])
  const current = (await client.getSiteOverview())!
  const result = await current.actions!.add!([registered])
  assert.equal(result.sites[1].deploymentId, "east")
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url.href, root + "siteReplication:addSites")
  assert.equal(calls[1].method, "POST")
  assert.deepEqual(calls[1].body, {
    requestId: calls[1].body.requestId,
    etag: empty.etag,
    sites: [
      {
        displayName: "east",
        s3Endpoint: "https://east",
        adminEndpoint: "https://admin-east",
        credentials: { accessKey: registered.accessKey, secretKey: registered.secretKey },
      },
    ],
  })
  assert.ok(calls[1].body.requestId)
})

test("adding a third site requires every existing remote and validates every joined deployment", async () => {
  const next = {
    ...registered,
    name: "north",
    deploymentId: "north",
    endpoint: "https://north",
    adminEndpoint: "https://admin-north",
  }
  const { client, calls } = fixture([
    () => topology,
    (body) =>
      receipt("add-replication-sites", body, {
        ...topology,
        sites: [...topology.sites, row("north")],
        addProgress: { ...progress, joinedCount: 2, synchronizedCount: 2, remoteCount: 2 },
      }),
  ])
  const add = (await client.getSiteOverview())!.actions!.add!
  await assert.rejects(add([next]))
  await assert.rejects(add([{ ...registered, name: "renamed" }, next]))
  assert.equal(calls.length, 1)
  assert.equal((await add([registered, next])).sites.length, 3)
  assert.equal(calls.length, 2)
})

test("partial joins, mismatched operation identities and lost responses never resend", async () => {
  for (const reply of [
    (body: Record<string, unknown>) => receipt("add-replication-sites", body, topology, "PARTIAL"),
    (body: Record<string, unknown>) =>
      receipt("add-replication-sites", body, { ...topology, addProgress: { ...progress, synchronizedCount: 0 } }),
    (body: Record<string, unknown>) => ({
      ...receipt("add-replication-sites", body, { ...topology, addProgress: progress }),
      metadata: { target: "siteReplication", state: "SUCCEEDED", resultsAvailable: true, cancelable: true },
    }),
    (body: Record<string, unknown>) =>
      receipt("add-replication-sites", body, {
        ...topology,
        sites: [row("west"), { ...row("east"), name: "replicationSites/different" }],
        addProgress: progress,
      }),
    (body: Record<string, unknown>) => receipt("unrelated", body, { ...topology, addProgress: progress }),
    () => {
      throw new Error("connection closed")
    },
    () => Response.json({ error: { code: 403, status: "PERMISSION_DENIED" } }, { status: 403 }),
  ]) {
    const { client, calls } = fixture([() => empty, reply])
    const current = (await client.getSiteOverview())!
    await assert.rejects(current.actions!.add!([registered]))
    assert.equal(calls.length, 2)
  }
})

test("expiry is one topology PATCH; a pending propagation never becomes a successful save", async () => {
  const updated = {
    ...topology,
    etag: '"changed"',
    replicateIlmExpiry: true,
    sites: topology.sites.map((site) => ({ ...site, options: { ...site.options, replicateIlmExpiry: true } })),
  }
  for (const state of ["AVAILABLE", "UNAVAILABLE"]) {
    const { client, calls } = fixture([() => topology, () => ({ ...updated, propagationStatus: { state } })])
    const save = (await client.getSiteOverview())!.actions!.setExpiry!
    if (state === "AVAILABLE") assert.equal((await save(true)).sites[1].replicateIlmExpiry, true)
    else await assert.rejects(save(true))
    assert.equal(calls.length, 2)
    assert.equal(calls[1].url.searchParams.get("updateMask"), "replicateIlmExpiry")
    assert.deepEqual(calls[1].body, { name: "siteReplication", etag: topology.etag, replicateIlmExpiry: true })
  }
})

const planId = "X".repeat(43)
const removalProtocol = "DURABLE_ALL_PEERS_V2"
const preview = (body: Record<string, unknown>) =>
  receipt("validate-remove-replication-sites", body, { ...topology, planId, removalProtocol })
test("only the separate confirmed removal consumes this plan, deployment selection, request ID and etag once", async () => {
  const { client, calls } = fixture([
    () => topology,
    preview,
    (body) => receipt("remove-replication-sites", body, { ...empty, removalProtocol }),
  ])
  const current = (await client.getSiteOverview())!
  const confirm = await current.actions!.previewRemoval!([current.sites[1]])
  assert.equal(calls.length, 2)
  const first = calls[1]
  assert.equal(first.url.href, root + "siteReplication:removeSites")
  assert.deepEqual(first.body, {
    etag: topology.etag,
    sites: ["replicationSites/east"],
    validateOnly: true,
    requestId: first.body.requestId,
  })
  const [one, two] = await Promise.all([confirm(), confirm()])
  assert.equal(one, two)
  assert.equal(one.enabled, false)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls[2].body, { ...first.body, validateOnly: false, planId })
})

test("after the last remote leaves the disabled topology may retain only its actual local site", async () => {
  for (const sites of [[row("west")], [row("east")], [row("unexpected")], topology.sites]) {
    const { client, calls } = fixture([
      () => topology,
      preview,
      (body) => receipt("remove-replication-sites", body, { ...empty, sites, removalProtocol }),
    ])
    const current = (await client.getSiteOverview())!
    const confirm = await current.actions!.previewRemoval!([current.sites[1]])
    if (sites.length === 1 && sites[0].name === topology.localSite) {
      const result = await confirm()
      assert.equal(result.enabled, false)
      assert.equal(result.localDeploymentId, "west")
      assert.equal(result.etag, empty.etag)
      assert.deepEqual(
        result.sites.map((site) => site.deploymentId),
        ["west"],
      )
    } else await assert.rejects(confirm())
    assert.equal(calls.length, 3)
  }
})

test("remove rejects local peers, stale previews, invalid plans and old protocols before execution", async () => {
  for (const mismatch of [
    { planId: "" },
    { removalProtocol: "V1" },
    { etag: '"stale"' },
    { sites: [row("east")] },
    { sites: [row("west"), row("other")] },
  ]) {
    const { client, calls } = fixture([
      () => topology,
      (body) =>
        receipt("validate-remove-replication-sites", body, { ...topology, planId, removalProtocol, ...mismatch }),
    ])
    const current = (await client.getSiteOverview())!
    const remove = current.actions!.previewRemoval!
    await assert.rejects(remove([current.sites[0]]))
    await assert.rejects(remove([]))
    await assert.rejects(remove([current.sites[1], current.sites[1]]))
    assert.equal(calls.length, 1)
    await assert.rejects(remove([current.sites[1]]))
    assert.equal(calls.length, 2)
  }
})

test("a rejected or interrupted confirmation can never fall back or commit again", async () => {
  for (const failure of [
    () => Response.json({ error: { code: 409, status: "ABORTED" } }, { status: 409 }),
    (body: Record<string, unknown>) => receipt("remove-replication-sites", body, undefined, "RUNNING"),
    () => {
      throw new Error("response lost")
    },
  ]) {
    const { client, calls } = fixture([() => topology, preview, failure])
    const current = (await client.getSiteOverview())!
    const execute = await current.actions!.previewRemoval!([current.sites[1]])
    await assert.rejects(execute())
    await assert.rejects(execute())
    assert.equal(calls.length, 3)
  }
})

const counters = { replicatedObjects: "0", replicatedBytes: "0", failedObjects: "0", failedBytes: "0" }
const job = (state: string) => ({
  name: "siteResyncs/job.1",
  site: "replicationSites/east",
  etag: '"job-revision"',
  ...counters,
  progress: { state, completed: "0", total: "1" },
  pendingBuckets: "0",
  runningBuckets: state === "RUNNING" ? "1" : "0",
  failedBuckets: "0",
  canceledBuckets: state === "CANCELLED" ? "1" : "0",
  buckets: [{ bucket: "one", state, ...counters }],
})

test("resync targets one peer and cancels the exact returned job revision without a legacy lookup", async () => {
  const { client, calls } = fixture([() => job("RUNNING"), () => job("CANCELLED")])
  const running = (await client.createSiteResync("east"))!
  assert.equal(running.state, "running")
  assert.equal(running.resyncId, "job.1")
  await assert.rejects(client.cancelSiteResync("west", running))
  await assert.rejects(client.cancelSiteResync("east", { ...running }))
  assert.equal(calls.length, 1)
  const done = await client.cancelSiteResync("east", running)
  assert.equal(done?.state, "canceled")
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url.pathname, "/proxy/rustfs/admin/v5/siteResyncs")
  assert.ok(calls[0].url.searchParams.get("requestId"))
  assert.deepEqual(calls[0].body, { site: "replicationSites/east" })
  assert.equal(calls[1].url.href, root + "siteResyncs/job.1:cancel")
  assert.deepEqual(calls[1].body, { etag: '"job-revision"', requestId: calls[1].body.requestId })
  assert.ok(calls[1].body.requestId)
})

test("absent capabilities retain legacy choices, advertised failures never select legacy", async () => {
  const unavailable = fixture([() => topology], ["GetSiteReplication"])
  assert.equal((await unavailable.client.getSiteOverview())!.actions, undefined)
  assert.equal(await unavailable.client.createSiteResync("east"), undefined)
  assert.equal(unavailable.calls.length, 1)
  const denied = fixture([() => Response.json({ error: { code: 403, status: "PERMISSION_DENIED" } }, { status: 403 })])
  await assert.rejects(denied.client.createSiteResync("east"), { status: 403 })
  assert.equal(denied.calls.length, 1)
  const stale = fixture([
    () => job("RUNNING"),
    () => Response.json({ error: { code: 409, status: "ABORTED" } }, { status: 409 }),
  ])
  const running = await stale.client.createSiteResync("east")
  await assert.rejects(stale.client.cancelSiteResync("east", running!), { status: 409 })
  assert.equal(stale.calls.length, 2)
})
