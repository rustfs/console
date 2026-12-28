import assert from "node:assert/strict"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { failedStatus, mergeStatus, type StatusSection } from "@/lib/admin-status"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { AwsClient, AwsV4Signer } from "@/lib/aws4fetch"
import { buildRunningStatusView, capacityUsedPercent, nodeCapacity } from "@/lib/performance-data"

const management = "https://management.example:9043/prefix/rustfs/admin"
const baseUrl = management + "/v3"
const probe = management + "/v5/apiCapabilities"
const snapshot = management + "/v5/clusterSnapshot"
const requested: StatusSection[] = ["system", "usage", "storage"]
const allSections = snapshot + "?sections=system&sections=usage&sections=storage"
const capabilities = {
  name: "apiCapabilities",
  apiVersion: "v5",
  methods: ["GetCluster", "GetClusterSnapshot", "GetStorage", "GetDataUsage"],
  features: ["CLUSTER_SECTIONS"],
}
const sampleTime = "2026-01-02T03:04:05Z"
const available = { state: "AVAILABLE", sampleTime }
const system = {
  name: "cluster",
  deploymentId: "153d5989-2c06-4532-8829-7f1bc6440611",
  version: "1.0.6",
  state: "ONLINE",
  nodes: [{ name: "nodes/first" }],
  etag: '"cluster-1"',
}
const drive = {
  id: "disk-1",
  state: "ONLINE",
  healing: false,
  capacityObservationSource: "live_probe",
  usedBytes: "9007199254740993",
  freeBytes: "1",
  totalBytes: "9007199254740994",
}
const node = { node: "nodes/first", endpoint: "node.example:9000", state: "ONLINE", uptime: "500s", drives: [drive] }
const storage = {
  name: "storage",
  backendType: "ERASURE",
  standardSCParity: 2,
  rrSCParity: 1,
  onlineDisks: 1,
  offlineDisks: 0,
  unknownDisks: 0,
  totalDrivesPerSet: [1],
  totalSets: [1],
  usedBytes: "9007199254740993",
  freeBytes: "9007199254740993",
  totalBytes: "18014398509481986",
  totalCapacityStatus: "LIVE",
  usedFreeCapacityStatus: "LIVE",
}
const usage = {
  name: "dataUsage",
  currentBuckets: "2",
  measuredBuckets: "2",
  usedBytes: "0",
  objects: "18446744073709551615",
  partial: false,
  converged: true,
  sampleTime,
}
const full = {
  name: "clusterSnapshot",
  sampleTime,
  partial: false,
  systemStatus: available,
  system,
  inventory: [node],
  storageStatus: available,
  storage,
  usageStatus: available,
  usage,
}

function setup(responses: Array<unknown>, methods?: string) {
  const calls: string[] = []
  const redirects: number[] = []
  const session = new AbortController()
  const transport: ApiTransport = {
    async fetch(input) {
      calls.push(String(input))
      assert.ok(responses.length, "Unexpected extra request")
      const item = responses.shift()
      if (item instanceof Error) throw item
      return item instanceof Response ? item : Response.json(item)
    },
  }
  const errorHandler = new ApiErrorHandler({
    onUnauthorized: async () => {
      redirects.push(401)
    },
    onForbidden: async () => {
      redirects.push(403)
    },
  })
  const client = createAdminClient(new ApiClient(transport, { baseUrl, errorHandler }), transport, {
    mode: "auto",
    methods,
    signal: session.signal,
    errorHandler,
  })
  const read = (sections: StatusSection[] = requested) =>
    client.getRunningStatus(sections, new AbortController().signal)
  return { calls, read, client, redirects, session }
}

test("one signed request preserves all requested sections, independent logical and physical bytes and storage parity", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/prefix"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const calls: Request[] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    calls.push(request)
    return Response.json(calls.length === 1 ? capabilities : full)
  })
  const credentials = {
    accessKeyId: "test",
    secretAccessKey: "secret",
    sessionToken: "temporary",
    service: "s3",
    region: "us-east-1",
  }
  const signer = new AwsClient(credentials)
  const client = createAdminClient(new ApiClient(signer, { baseUrl }), signer, {
    mode: "auto",
    signal: new AbortController().signal,
    errorHandler: new ApiErrorHandler(),
  })
  const result = await client.getRunningStatus(requested, new AbortController().signal)
  assert.deepEqual(
    calls.map((request) => request.url),
    [probe, allSections],
  )
  const request = calls[1]
  const upstream = new AwsV4Signer({
    ...credentials,
    method: "GET",
    url: request.url.replace("/prefix/", "/"),
    datetime: request.headers.get("X-Amz-Date")!,
    headers: { Accept: "application/json" },
    signAllQueryValues: true,
  })
  assert.equal(request.redirect, "error")
  assert.equal(request.headers.get("X-Amz-Security-Token"), "temporary")
  assert.equal(request.headers.get("Authorization"), await upstream.authHeader())
  assert.equal(result.inventory?.value?.measuredBytes, 0n)
  assert.equal(result.inventory?.value?.measuredObjects, 18446744073709551615n)
  assert.equal(result.storage?.value?.backend?.StandardSCParity, 2)
  assert.equal(result.storage?.value?.backend?.RRSCParity, 1)
  assert.equal(result.storage?.value?.capacity?.total_used_capacity, 9007199254740993n)
  assert.equal(capacityUsedPercent(result.storage!.value!.capacity!), 50)
  const servers = result.system!.value!.servers!
  assert.equal(servers[0].uptime, 500)
  assert.deepEqual(nodeCapacity(servers[0]), { used: 9007199254740993n, total: 9007199254740994n, cached: false })
  assert.equal(buildRunningStatusView({ servers, backend: result.storage?.value?.topology }).health, "online")
})

test("an unrequested section never reaches the UI, including per-drive capacity and unrequested node inventory", async () => {
  const { read, calls } = setup([capabilities, full, full, full])
  const limited = await read(["usage"])
  assert.deepEqual(Object.keys(limited), ["inventory"])
  const nodes = await read(["system"])
  assert.deepEqual(Object.keys(nodes), ["system"])
  assert.equal(nodeCapacity(nodes.system!.value!.servers![0]), undefined)
  const disk = await read(["storage"])
  assert.deepEqual(Object.keys(disk), ["storage"])
  assert.deepEqual(calls, [
    probe,
    snapshot + "?sections=usage",
    snapshot + "?sections=system",
    snapshot + "?sections=storage",
  ])
})

test("denied sections erase cached values while unavailable and stale sections retain distinct observation times", async () => {
  const older = "2026-01-01T02:03:04Z"
  const { read, calls } = setup([
    capabilities,
    full,
    {
      ...full,
      partial: true,
      systemStatus: { state: "PERMISSION_DENIED" },
      storageStatus: { state: "UNAVAILABLE" },
      usageStatus: { state: "AVAILABLE", stale: true, sampleTime: older },
      usage: { ...usage, partial: true, objects: "7" },
    },
    { ...full, partial: true, systemStatus: { state: "UNAVAILABLE" }, storageStatus: { state: "PERMISSION_DENIED" } },
  ])
  const initial = await read()
  const partial = mergeStatus(await read(), initial)
  assert.deepEqual(partial.system, { error: "denied" })
  assert.equal(partial.inventory?.value?.measuredObjects, 7n)
  assert.equal(partial.inventory?.value?.converged, false)
  assert.equal(partial.inventory?.error, "failed")
  assert.equal(partial.inventory?.updatedAt?.getTime(), Date.parse(older))
  assert.deepEqual(partial.storage, { ...initial.storage, error: "failed" })
  const revoked = mergeStatus(await read(), initial)
  assert.deepEqual(revoked.storage, { error: "denied" })
  assert.equal(revoked.system?.value, undefined)
  assert.equal(revoked.inventory?.value?.measuredBytes, 0n)
  assert.deepEqual(calls, [probe, allSections, allSections, allSections])
})

test("invalid or absent samples stay unknown and do not discard independent cluster sections", async () => {
  const { read, calls } = setup([
    capabilities,
    {
      ...full,
      usage: { name: "dataUsage", partial: true },
      storage: { ...storage, usedFreeCapacityStatus: "UNKNOWN" },
    },
    { ...full, usage: { ...usage, objects: "18446744073709551616" }, storage: { ...storage, unknownDisks: -1 } },
    { ...full, storage: { ...storage, freeBytes: "9007199254740992" }, inventory: [{ ...node, node: "nodes/wrong" }] },
  ])
  const pending = await read()
  assert.equal(pending.inventory?.value?.measuredBytes, undefined)
  assert.equal(pending.inventory?.value?.measuredObjects, undefined)
  assert.equal(capacityUsedPercent(pending.storage!.value!.capacity!), undefined)
  const invalid = await read()
  assert.deepEqual(invalid.storage, { error: "failed" })
  assert.deepEqual(invalid.inventory, { error: "failed" })
  assert.equal(invalid.system?.value?.servers?.[0]?.endpoint, node.endpoint)
  const mismatch = await read()
  assert.equal(capacityUsedPercent(mismatch.storage!.value!.capacity!), undefined)
  assert.deepEqual(mismatch.system, { error: "failed" })
  assert.deepEqual(calls, [probe, allSections, allSections, allSections])
})

test("no snapshot, a disabled method, or a missing extension selects the full legacy group before dispatch", async () => {
  for (const [discovery, methods] of [
    [{ ...capabilities, features: [] }, undefined],
    [{ ...capabilities, methods: capabilities.methods.filter((name) => name !== "GetClusterSnapshot") }, undefined],
    [{ ...capabilities, methods: capabilities.methods.filter((name) => name !== "GetStorage") }, undefined],
    [capabilities, "GetCluster,GetClusterSnapshot,GetDataUsage"],
    [capabilities, "GetCluster,GetDataUsage,GetStorage"],
  ] as const) {
    const { read, calls } = setup(
      [discovery, { objects: { count: 0 } }, { total_capacity: 100 }, { backend: { standardSCParity: 2 } }],
      methods,
    )
    const result = await read()
    assert.equal(result.system?.value?.objects?.count, 0)
    assert.equal(result.capacity?.value?.total_capacity, 100)
    assert.equal(result.storage?.value?.backend?.StandardSCParity, 2)
    assert.deepEqual(calls, [
      probe,
      baseUrl + "/info?include=inventory",
      baseUrl + "/datausageinfo",
      baseUrl + "/storageinfo",
    ])
  }
})

test("a single permitted section can select its advertised direct method but never replays a failed read", async () => {
  const { read, calls, redirects } = setup([
    { ...capabilities, methods: ["GetStorage", "GetDataUsage"] },
    usage,
    storage,
    new Response(null, { status: 403 }),
    new DOMException("timeout", "TimeoutError"),
  ])
  assert.equal((await read(["usage"])).inventory?.value?.measuredBytes, 0n)
  assert.equal((await read(["storage"])).storage?.value?.backend?.StandardSCParity, 2)
  assert.deepEqual((await read(["usage"])).inventory, { error: "denied" })
  assert.deepEqual((await read(["storage"])).storage, { error: "failed" })
  assert.deepEqual(redirects, [])
  assert.deepEqual(calls, [
    probe,
    management + "/v5/dataUsage",
    management + "/v5/storage",
    management + "/v5/dataUsage",
    management + "/v5/storage",
  ])
})

test("absent single-section methods select only their matching legacy read", async () => {
  const { read, calls } = setup([
    { ...capabilities, methods: ["GetClusterSnapshot"] },
    { total_capacity: 0 },
    { backend: { standardSCParity: 0 } },
  ])
  assert.equal((await read(["usage"])).capacity?.value?.total_capacity, 0)
  assert.equal((await read(["storage"])).storage?.value?.backend?.StandardSCParity, 0)
  assert.deepEqual(calls, [probe, baseUrl + "/datausageinfo", baseUrl + "/storageinfo"])
})

test("a system-only snapshot without the extension sends no query; deployment identity stays a separate read", async () => {
  const { calls, client } = setup([{ ...capabilities, features: [] }, full, system])
  const summary = await client.getSystemInfo()
  assert.equal(summary.servers[0].endpoint, node.endpoint)
  assert.deepEqual(await client.getSystemInfo(undefined, { includeInventory: false }), {
    deploymentId: system.deploymentId,
  })
  assert.deepEqual(calls, [probe, snapshot, management + "/v5/cluster"])
  const legacy = setup([{ ...capabilities, methods: [] }, { servers: [node] }, { deploymentID: system.deploymentId }])
  await legacy.client.getSystemInfo()
  await legacy.client.getSystemInfo(undefined, { includeInventory: false })
  assert.deepEqual(legacy.calls, [probe, baseUrl + "/info", baseUrl + "/info"])
})

test("a refused, malformed or timed-out snapshot is never retried through a direct method or S3", async () => {
  for (const failure of [
    new Response(null, { status: 401 }),
    new Response(null, { status: 403 }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 503 }),
    new DOMException("timeout", "TimeoutError"),
    { ...full, sampleTime: "invalid" },
  ]) {
    const { read, calls, redirects } = setup([capabilities, failure])
    const next = await read().catch((error) => failedStatus(requested, error))
    const status = failure instanceof Response ? failure.status : undefined
    for (const observation of [next.inventory, next.storage, next.system]) {
      assert.deepEqual(observation, { error: status === 401 || status === 403 ? "denied" : "failed" })
    }
    assert.deepEqual(redirects, status === 401 ? [401] : [])
    assert.deepEqual(calls, [probe, allSections])
  }
})

test("an empty permission scope sends no business requests and an aborted session cannot start more", async () => {
  const { read, calls, session } = setup([capabilities])
  await read([])
  session.abort()
  await assert.rejects(read(), { name: "AbortError" })
  assert.deepEqual(calls, [probe])
})
