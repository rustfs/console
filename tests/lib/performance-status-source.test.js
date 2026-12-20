import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import {
  buildRunningStatusView,
  infrastructureHealth,
  normalizeMetricsInfo,
  normalizeSystemInfo,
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
const healthyRecovery = { definitive: true, records: [], localBlocked: [] }
function status(state = "online", storage = backend, checks = diagnostics, recovery = healthyRecovery) {
  const view = buildRunningStatusView(
    {
      servers: [
        {
          endpoint: "one",
          state,
          drives: [
            { uuid: "uuid-1", state: "ok", path: "/data1" },
            { uuid: "uuid-2", state: "ok", path: "/data2" },
          ],
        },
      ],
      backend: storage,
    },
    checks,
  )
  return infrastructureHealth(view, storage, checks, recovery)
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

test("missing drive identity warns separately from online disk connectivity", () => {
  const info = normalizeSystemInfo({
    backend,
    servers: [
      {
        endpoint: "one",
        state: "online",
        drives: [
          { uuid: "uuid-1", state: "ok", path: "/data1" },
          { uuid: "", state: "ok", path: "/data2", healing: false },
          { uuid: "", state: "offline", path: "/data3" },
        ],
      },
    ],
  })
  const view = buildRunningStatusView(info, diagnostics)
  const result = infrastructureHealth(view, info.backend, diagnostics, healthyRecovery)
  assert.equal(result.disks.online, 2)
  assert.equal(result.disks.expected, 2)
  assert.equal(result.state, "warning")
  assert.equal(result.recovery.state, "attention")
  assert.equal(result.recovery.identityState, "attention")
  assert.equal(result.recovery.verified, true)
  assert.equal(result.recovery.records.length, 0)
  assert.equal(result.recovery.checkedDrives, 2)
  assert.deepEqual(result.recovery.missingIdentity, [{ server: "one", drive: "/data2", healing: false }])
})

test("drive identity stays partial when not every expected online drive is observed", () => {
  const info = normalizeSystemInfo({
    backend,
    servers: [
      {
        endpoint: "one",
        state: "online",
        drives: [{ uuid: "uuid-1", state: "ok", path: "/data1" }],
      },
    ],
  })
  const view = buildRunningStatusView(info, diagnostics)
  const result = infrastructureHealth(view, info.backend, diagnostics, healthyRecovery)
  assert.equal(result.disks.online, 2)
  assert.equal(result.disks.expected, 2)
  assert.equal(result.recovery.checkedDrives, 1)
  assert.equal(result.recovery.missingIdentity.length, 0)
  assert.equal(result.recovery.identityState, "partial")
  assert.equal(result.recovery.verified, true)
  assert.equal(result.recovery.state, "healthy")
  assert.equal(result.state, "unknown")
})

test("partial drive identity does not mask an incomplete replacement recovery", () => {
  const info = normalizeSystemInfo({
    backend,
    servers: [
      {
        endpoint: "one",
        state: "online",
        drives: [{ uuid: "uuid-1", state: "ok", path: "/data1" }],
      },
    ],
  })
  const view = buildRunningStatusView(info, diagnostics)
  const result = infrastructureHealth(view, info.backend, diagnostics, {
    definitive: true,
    records: [{ taskId: "task-partial", state: "incomplete", targetSlots: [] }],
    localBlocked: [],
  })
  assert.equal(result.recovery.identityState, "partial")
  assert.equal(result.recovery.verified, true)
  assert.equal(result.recovery.state, "attention")
  assert.equal(result.state, "warning")
})

test("unobserved drive identities do not report storage ready", () => {
  const info = normalizeSystemInfo({
    backend,
    servers: [{ endpoint: "one", state: "online" }],
  })
  const view = buildRunningStatusView(info, diagnostics)
  const result = infrastructureHealth(view, info.backend, diagnostics, healthyRecovery)
  assert.equal(result.disks.online, 2)
  assert.equal(result.recovery.checkedDrives, 0)
  assert.equal(result.recovery.identityState, "unknown")
  assert.equal(result.recovery.verified, true)
  assert.equal(result.recovery.state, "healthy")
  assert.equal(result.state, "unknown")
})

test("incomplete replacement recovery warns without changing connectivity counts", () => {
  const record = {
    taskId: "task-1",
    state: "incomplete",
    setDiskId: "pool_0_set_0",
    targetSlots: ["http://node-b:9000/data2"],
    reason: "31 objects failed; retry scheduled",
  }
  const result = status("online", backend, diagnostics, {
    definitive: true,
    records: [record],
    localBlocked: [],
  })
  assert.equal(result.disks.online, 2)
  assert.equal(result.disks.expected, 2)
  assert.equal(result.state, "warning")
  assert.equal(result.recovery.state, "attention")
  assert.equal(result.recovery.verified, true)
  assert.deepEqual(result.recovery.records, [record])
})

test("completed and transferred replacement generations do not keep storage unhealthy", () => {
  const result = status("online", backend, diagnostics, {
    definitive: true,
    records: [
      { taskId: "task-1", state: "completed", targetSlots: ["http://node-a:9000/data1"] },
      { taskId: "task-2", state: "transferred", targetSlots: ["http://node-b:9000/data2"] },
    ],
    localBlocked: [],
  })
  assert.equal(result.state, "healthy")
  assert.equal(result.recovery.state, "healthy")
  assert.equal(result.recovery.verified, true)
  assert.deepEqual(result.recovery.records, [])
})

test("unverified replacement recovery is unknown rather than ready", () => {
  const unsupported = status("online", backend, diagnostics, {
    definitive: false,
    reason: "peer_replacement_recovery_status_unsupported",
    records: [],
    localBlocked: [],
  })
  assert.equal(unsupported.state, "unknown")
  assert.equal(unsupported.recovery.state, "unknown")
  assert.equal(unsupported.recovery.verified, false)
  assert.equal(unsupported.recovery.reason, "peer_replacement_recovery_status_unsupported")

  const unavailable = status("online", backend, diagnostics, null)
  assert.equal(unavailable.state, "unknown")
  assert.equal(unavailable.recovery.state, "unknown")
  assert.equal(unavailable.recovery.verified, false)

  const unknownRecord = status("online", backend, diagnostics, {
    definitive: true,
    records: [{ taskId: "task-3", state: "unknown", targetSlots: [] }],
    localBlocked: [],
  })
  assert.equal(unknownRecord.state, "unknown")
  assert.equal(unknownRecord.recovery.state, "unknown")
  assert.equal(unknownRecord.recovery.verified, false)

  const localUnverified = status("online", backend, diagnostics, {
    definitive: true,
    localDefinitive: false,
    localReason: "local_recovery_inventory_unavailable",
    records: [],
    localBlocked: [],
  })
  assert.equal(localUnverified.state, "unknown")
  assert.equal(localUnverified.recovery.verified, false)
  assert.equal(localUnverified.recovery.reason, "local_recovery_inventory_unavailable")

  const blocked = status("online", backend, diagnostics, {
    definitive: true,
    records: [],
    localBlocked: [
      {
        taskId: "task-4",
        setDiskId: "pool_0_set_1",
        reason: "Replacement generation conflict",
        reservesTargets: true,
      },
    ],
  })
  assert.equal(blocked.state, "warning")
  assert.equal(blocked.recovery.state, "attention")
  assert.equal(blocked.recovery.verified, false)
  assert.equal(blocked.recovery.blocked.length, 1)

  const incompleteTopology = status(
    "online",
    backend,
    { ...diagnostics, membership: [...diagnostics.membership, { nodeId: "two" }], pools: [{ endpointCount: 4 }] },
    {
      definitive: true,
      records: [{ taskId: "task-5", state: "incomplete", targetSlots: [] }],
      localBlocked: [],
    },
  )
  assert.equal(incompleteTopology.state, "unknown")
  assert.equal(incompleteTopology.recovery.state, "attention")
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
  assert.match(
    source,
    /infrastructureHealth\(runningStatus, systemInfo\.backend, diagnosticsInfo, replacementRecovery\)/,
  )
  assert.match(source, /sourceErrors\.replacementRecovery \? undefined : lastReplacementRecovery/)
  assert.match(source, /PerformanceRecoveryWarnings/)
  assert.match(source, /pending=\{replacementRecoveryPending\}/)
  assert.match(source, /recoveryPending=\{replacementRecoveryPending\}/)
  assert.match(source, /replacementRecovery: t\("Replacement recovery"\)/)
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
  assert.match(servers, /Missing drive identity/)
  assert.match(servers, /drive\.healing/)
  const warnings = fs.readFileSync("app/(dashboard)/_components/performance-recovery-warnings.tsx", "utf8")
  assert.match(warnings, /Recovery needs attention/)
  assert.match(warnings, /Missing drive identity/)
  assert.match(warnings, /Incomplete replacement recovery/)
  assert.match(warnings, /records\.length \|\| blocked\.length \? \(\s*<h3/)
  assert.match(warnings, /Target slots/)
  assert.match(warnings, /Replacement recovery could not be verified\./)
  assert.match(warnings, /Blocked recovery records/)
  assert.match(warnings, /recovery\.state === "attention"/)
  assert.match(warnings, /border-border bg-muted\/30/)
  assert.match(warnings, /!pending && \(records\.length > 0 \|\| blocked\.length > 0 \|\| !verified\)/)
  assert.match(warnings, /if \(!showIdentity && \(pending \|\| recovery\.state === "healthy"\)\) return null/)
  assert.doesNotMatch(warnings, /if \(pending \|\| recovery\.state === "healthy"\) return null/)
  const card = fs.readFileSync("app/(dashboard)/_components/performance-infrastructure-card.tsx", "utf8")
  assert.match(card, /Drive identity/)
  assert.match(card, /Replacement recovery/)
  assert.match(card, /Could not verify/)
  assert.match(card, /Partial/)
  assert.match(card, /identityState/)
})
