import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import {
  buildRunningStatusView,
  infrastructureHealth,
  normalizeMetricsInfo,
  scannerActivity,
} from "../../lib/performance-data.ts"

const healthy = { state: "healthy" }
const diagnostics = {
  storageReadiness: healthy,
  peerHealth: healthy,
  usageFreshness: { state: "unknown" },
  peers: [],
  membership: [{ nodeId: "one", isLocal: true }],
  topologyDrives: [],
  pools: [{ endpointCount: 2 }],
}
const backend = { onlineDisks: 2, offlineDisks: 0, unknownDisks: 0 }
function status(state = "online", storage = backend, checks = diagnostics) {
  const view = buildRunningStatusView({ servers: [{ endpoint: "one", state }], backend: storage }, checks)
  return infrastructureHealth(view, storage, checks)
}

test("storage health does not depend on usage cache publication and never infers completeness", () => {
  assert.equal(status().state, "healthy")
  for (const state of ["degraded", "offline"]) {
    const result = status(state)
    assert.equal(result.state, "attention")
    assert.equal(result.nodes[state], 1)
  }
  for (const state of ["unknown", "initializing"]) {
    assert.equal(status(state).state, "unknown")
  }
  assert.equal(status("online", { ...backend, unknownDisks: undefined }).state, "unknown")
  assert.equal(status("online", { ...backend, offlineDisks: 1, onlineDisks: 1 }).state, "attention")
  for (const key of ["storageReadiness", "peerHealth"]) {
    assert.equal(status("online", backend, { ...diagnostics, [key]: { state: "degraded" } }).state, "attention")
    for (const state of ["unknown", "stale", "not_reported"]) {
      assert.equal(status("online", backend, { ...diagnostics, [key]: { state } }).state, "unknown")
    }
  }
  assert.equal(
    infrastructureHealth(buildRunningStatusView({ servers: [{ state: "online" }], backend }), backend).state,
    "unknown",
  )
})

test("missing nodes and disks remain unreported rather than offline", () => {
  const result = status("online", backend, {
    ...diagnostics,
    membership: [...diagnostics.membership, { nodeId: "two" }],
    pools: [{ endpointCount: 4 }],
  })
  assert.equal(result.state, "unknown")
  assert.equal(result.nodes.unreported, 1)
  assert.equal(result.nodes.offline, 0)
  assert.equal(result.disks.unreported, 2)
  assert.equal(result.disks.offline, 0)
  assert.equal(result.disks.expected, 4)
})

const sample = {
  state: "scanning",
  nodes_responded: 7,
  nodes_total: 8,
  sampled_at: "2026-12-17T01:58:21Z",
  current: { cycle: 39, started_at: "2026-12-17T01:56:36Z", objects_scanned: 4196 },
  last_attempt: { cycle: 38, result: "partial", partial_reason: "runtime" },
  last_success_at: "2026-12-17T01:42:07Z",
}
test("scanner shows the sampled attempt independently of an earlier success and hides stale activity", () => {
  const metrics = normalizeMetricsInfo({ cluster_scanner: sample })
  const active = scannerActivity(metrics, false)
  assert.equal(active.incomplete, true)
  assert.equal(active.state, "scanning")
  assert.equal(active.elapsed, 105)
  assert.equal(active.current.objectsScanned, 4196)
  assert.equal(active.cluster.lastAttempt.result, "partial")
  assert.equal(active.cluster.lastSuccessAt, sample.last_success_at)
  const failed = scannerActivity(metrics, true)
  assert.equal(failed.state, "unknown")
  assert.equal(failed.current, undefined)
  assert.equal(failed.elapsed, undefined)
  assert.equal(failed.cluster.lastSuccessAt, sample.last_success_at)
  assert.equal(
    scannerActivity(normalizeMetricsInfo({ cluster_scanner: { ...sample, sampled_at: "2026-12-17T01:55:21Z" } }), false)
      .elapsed,
    undefined,
  )
})
test("partial idle samples and node-local cycles cannot establish cluster idleness", () => {
  assert.equal(
    scannerActivity(normalizeMetricsInfo({ cluster_scanner: { ...sample, state: "idle" } }), false).state,
    "unknown",
  )
  const local = scannerActivity(normalizeMetricsInfo({ aggregated: { scanner: { current_cycle: 42 } } }), false)
  assert.equal(local.cluster, undefined)
  assert.equal(local.local.cycle, 42)
  assert.equal(local.state, "unknown")
})

test("all normalized observations, independent diagnostics and node filters reach the status page", () => {
  const source = fs.readFileSync("app/(dashboard)/status/page.tsx", "utf8")
  assert.match(source, /buildRunningStatusView\(systemInfo, diagnosticsInfo\)/)
  assert.match(source, /infrastructureHealth\(runningStatus, systemInfo\.backend, diagnosticsInfo\)/)
  assert.match(source, /usageFreshness=\{diagnosticsInfo \? usageFreshness : undefined\}/)
  assert.match(source, /topology=\{runningStatus\.topology\}/)
  const servers = fs.readFileSync("app/(dashboard)/_components/performance-server-list.tsx", "utf8")
  assert.match(
    servers,
    /priority: ServerHealthState\[\] = \["offline", "degraded", "unknown", "initializing", "online"\]/,
  )
  assert.match(servers, /resolveServerHealth\(server, diagnostics\)/)
  assert.match(servers, /health\.state === filterBy/)
  assert.match(servers, /priority\.indexOf\(left\.health\.state\)/)
  assert.match(servers, /health\.reason/)
  assert.doesNotMatch(servers, /!isOnlineServer\(server\)/)
})
