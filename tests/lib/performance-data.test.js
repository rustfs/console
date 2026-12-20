import test from "node:test"
import assert from "node:assert/strict"

import {
  buildRunningStatusView,
  capacityUsedPercent,
  driveHealth,
  formatRelativeTime,
  formatStatusDuration,
  hasUsageSnapshot,
  localScannerView,
  scannerAttemptLabels,
  normalizeClusterDiagnostics,
  normalizeDataUsageInfo,
  normalizeMetricsInfo,
  isReplacementRecoveryUnavailableError,
  normalizeReplacementRecovery,
  normalizeStorageInfo,
  normalizeSystemInfo,
  resolveServerHealth,
  resolveUsageFreshness,
  summarizeServerStates,
} from "../../lib/performance-data.ts"

const reporterV3Payload = {
  info: {
    backend: {
      backendType: "Erasure",
      onlineDisks: 3,
      offlineDisks: 0,
      unknownDisks: 0,
      totalDrivesPerSet: [4],
    },
    servers: [1, 2, 3].map((index) => ({
      endpoint: `rustfs-${index}.storage.swarm.private`,
      state: "online",
      drives: [{ state: "ok" }],
    })),
  },
  admin_discovery: {
    clusterSnapshot: "/rustfs/admin/v4/cluster/snapshot",
  },
}

const reporterV4Payload = {
  snapshot: {
    membership: {
      nodes: [1, 2, 3, 4].map((index) => ({
        node_id: `rustfs-${index}.storage.swarm.private:9000`,
        grid_host: `http://rustfs-${index}.storage.swarm.private:9000`,
      })),
      drives: [1, 2, 3, 4].map((index) => ({
        pool_index: 0,
        set_index: 0,
        disk_index: index - 1,
        node_id: `rustfs-${index}.storage.swarm.private:9000`,
      })),
    },
    pool_state: {
      pools: [{ pool_index: 0, set_count: 1, drives_per_set: 4, endpoint_count: 4 }],
    },
    peer_health: {
      peers: [1, 2, 3, 4].map((index) => ({
        node_id: `rustfs-${index}.storage.swarm.private:9000`,
        status: { state: "unknown", reason: "peer health not reported by endpoints" },
      })),
    },
  },
}

test("normalizeSystemInfo preserves legacy unwrapped info responses", () => {
  const info = normalizeSystemInfo({
    buckets: { count: 2 },
    objects: { count: 40 },
    backend: {
      backendType: "Erasure",
      onlineDisks: 8,
      offlineDisks: 1,
    },
    servers: [{ endpoint: "node-a", state: "online" }],
  })

  assert.equal(info.buckets?.count, 2)
  assert.equal(info.objects?.count, 40)
  assert.equal(info.backend?.backendType, "Erasure")
  assert.equal(info.backend?.onlineDisks, 8)
  assert.equal(info.backend?.offlineDisks, 1)
  assert.equal(info.servers?.[0]?.endpoint, "node-a")
})

test("normalizeSystemInfo unwraps RustFS admin discovery info responses", () => {
  const info = normalizeSystemInfo({
    info: {
      buckets: { count: 1, error: null },
      objects: { count: 2560, error: null },
      backend: {
        backendType: "Erasure",
        onlineDisks: 12,
        offlineDisks: 0,
      },
      servers: [
        { endpoint: "rustfs-node7", state: "online", drives: [{ state: "ok" }] },
        { endpoint: "10.0.0.9:19000", state: "offline", drives: [] },
      ],
    },
    admin_discovery: {
      runtimeCapabilities: "/rustfs/admin/v4/runtime/capabilities",
      clusterSnapshot: "/rustfs/admin/v4/cluster/snapshot",
      extensionsCatalog: "/rustfs/admin/v4/extensions/catalog",
    },
  })

  assert.equal(info.buckets?.count, 1)
  assert.equal(info.objects?.count, 2560)
  assert.equal(info.backend?.onlineDisks, 12)
  assert.equal(info.backend?.offlineDisks, 0)
  assert.equal(info.servers?.length, 2)
  assert.equal(info.adminDiscovery?.clusterSnapshot, "/rustfs/admin/v4/cluster/snapshot")
})

test("normalizeSystemInfo rejects unsafe cluster snapshot discovery paths", () => {
  assert.equal(
    normalizeSystemInfo({ info: { servers: [] }, admin_discovery: { clusterSnapshot: "https://example.com/snapshot" } })
      .adminDiscovery,
    undefined,
  )
  assert.equal(
    normalizeSystemInfo({ info: { servers: [] }, admin_discovery: { clusterSnapshot: "//example.com/snapshot" } })
      .adminDiscovery,
    undefined,
  )
  assert.equal(
    normalizeSystemInfo({ info: { servers: [] }, admin_discovery: { clusterSnapshot: "/\\evil.example/snapshot" } })
      .adminDiscovery,
    undefined,
  )
})

test("normalizeStorageInfo unwraps RustFS admin discovery storage responses", () => {
  const storage = normalizeStorageInfo({
    info: {
      backend: {
        BackendType: "Erasure",
        StandardSCParity: 4,
        RRSCParity: 1,
      },
    },
    admin_discovery: {
      runtimeCapabilities: "/rustfs/admin/v4/runtime/capabilities",
      clusterSnapshot: "/rustfs/admin/v4/cluster/snapshot",
      extensionsCatalog: "/rustfs/admin/v4/extensions/catalog",
    },
  })

  assert.equal(storage.backend?.BackendType, "Erasure")
  assert.equal(storage.backend?.StandardSCParity, 4)
  assert.equal(storage.backend?.RRSCParity, 1)
})

test("normalizeSystemInfo preserves unknown disks and all server health states", () => {
  const info = normalizeSystemInfo({
    info: {
      backend: { onlineDisks: 8, offlineDisks: 1, unknownDisks: 2 },
      servers: [
        { endpoint: "online", state: "ONLINE", uptime: "42" },
        { endpoint: "offline", state: "offline" },
        { endpoint: "degraded", state: "degraded" },
        { endpoint: "initializing", state: "initializing" },
        { endpoint: "unknown", state: "unexpected" },
      ],
    },
  })

  assert.equal(info.backend?.unknownDisks, 2)
  assert.equal(info.servers?.[0]?.state, "online")
  assert.equal(info.servers?.[0]?.uptime, 42)
  assert.deepEqual(summarizeServerStates(info.servers), {
    online: 1,
    offline: 1,
    degraded: 1,
    initializing: 1,
    unknown: 1,
  })
})

test("normalizeSystemInfo does not present failed inventory counts as real zeroes", () => {
  const info = normalizeSystemInfo({
    buckets: { count: 0, error: "permission denied" },
    objects: { count: 0 },
  })

  assert.equal(info.buckets, undefined)
  assert.equal(info.objects?.count, 0)
})

test("normalizeSystemInfo preserves an unavailable server list instead of inventing an empty cluster", () => {
  assert.deepEqual(normalizeSystemInfo({}), {})
  assert.deepEqual(normalizeStorageInfo({}), {})
})

test("normalizeDataUsageInfo keeps real zero values distinct from unavailable data", () => {
  assert.deepEqual(normalizeDataUsageInfo({ total_capacity: "0", total_free_capacity: 0, total_used_capacity: 0 }), {
    total_capacity: 0,
    total_free_capacity: 0,
    total_used_capacity: 0,
  })
  assert.deepEqual(normalizeDataUsageInfo(undefined), {})
  assert.deepEqual(normalizeDataUsageInfo({ total_capacity: "invalid" }), {})
  assert.deepEqual(normalizeDataUsageInfo({ total_capacity: -1, total_used_capacity: -2 }), {})
})

test("capacity usage keeps known provisioning and avoids a percentage from partial usage", () => {
  const usage = normalizeDataUsageInfo({
    total_capacity: 100,
    total_used_capacity: 20,
    total_free_capacity: 30,
    total_capacity_status: "cached",
    used_free_capacity_status: "partial",
  })
  assert.deepEqual(usage, {
    total_capacity: 100,
    total_used_capacity: 20,
    total_free_capacity: 30,
    total_capacity_status: "cached",
    used_free_capacity_status: "partial",
  })
  assert.equal(capacityUsedPercent(usage), undefined)
  assert.equal(
    capacityUsedPercent({ ...usage, total_capacity_status: "partial", used_free_capacity_status: "live" }),
    undefined,
  )
  assert.equal(capacityUsedPercent({ ...usage, used_free_capacity_status: "cached" }), 20)
  assert.equal(capacityUsedPercent({ total_capacity: 100, total_used_capacity: 20 }), 20)
})

test("capacity usage preserves explicit unknown and treats future status values conservatively", () => {
  const usage = normalizeDataUsageInfo({
    total_capacity: 0,
    total_used_capacity: 0,
    total_capacity_status: "unknown",
    used_free_capacity_status: "future-status",
  })
  assert.equal(usage.total_capacity_status, "unknown")
  assert.equal(usage.used_free_capacity_status, "unknown")
  assert.equal(capacityUsedPercent(usage), undefined)
  assert.equal(capacityUsedPercent({ total_capacity: 0, total_used_capacity: 0 }), 0)
})

test("nullable capacity statuses preserve legacy values", () => {
  const usage = normalizeDataUsageInfo({
    total_capacity: 100,
    total_used_capacity: 20,
    total_capacity_status: null,
    used_free_capacity_status: null,
  })
  assert.deepEqual(usage, { total_capacity: 100, total_used_capacity: 20 })
  assert.equal(capacityUsedPercent(usage), 20)
})

test("a capacity observation can be present without quantities", () => {
  assert.equal(hasUsageSnapshot({}), false)
  for (const field of ["total_capacity_status", "used_free_capacity_status"]) {
    assert.equal(hasUsageSnapshot(normalizeDataUsageInfo({ [field]: "unknown" })), true)
    assert.equal(hasUsageSnapshot(normalizeDataUsageInfo({ [field]: null })), false)
  }
})

test("invalid direct capacity inputs have no utilization", () => {
  for (const invalid of [NaN, Infinity, -Infinity, -1]) {
    assert.equal(capacityUsedPercent({ total_capacity: invalid, total_used_capacity: 1 }), undefined)
    assert.equal(capacityUsedPercent({ total_capacity: 10, total_used_capacity: invalid }), undefined)
  }
})

test("normalizeDataUsageInfo preserves backend usable capacity fields without deriving free capacity", () => {
  assert.deepEqual(
    normalizeDataUsageInfo({
      info: {
        TotalCapacity: 100,
        totalFreeCapacity: 30,
        TotalUsedCapacity: 60,
      },
    }),
    {
      total_capacity: 100,
      total_free_capacity: 30,
      total_used_capacity: 60,
    },
  )

  assert.deepEqual(normalizeDataUsageInfo({ total_capacity: 100, total_used_capacity: 60 }), {
    total_capacity: 100,
    total_used_capacity: 60,
  })
})

test("normalizeMetricsInfo rejects missing and invalid scanner timestamps", () => {
  assert.deepEqual(normalizeMetricsInfo({}), {})
  assert.deepEqual(
    normalizeMetricsInfo({
      aggregated: {
        scanner: {
          current_cycle: 0,
          current_started: "not-a-date",
          cycle_complete_times: ["not-a-date", "2026-07-10T08:00:00Z"],
        },
      },
    }),
    {
      aggregated: {
        scanner: {
          current_cycle: 0,
          cycle_complete_times: ["2026-07-10T08:00:00Z"],
        },
      },
    },
  )
})

test("legacy activity is local and requires an explicit activity bit", () => {
  const activeFirstCycle = normalizeMetricsInfo({
    aggregated: { scanner: { current_cycle: 0, current_cycle_active: true } },
  })
  assert.equal(activeFirstCycle.aggregated?.scanner?.current_cycle, 0)
  assert.equal(activeFirstCycle.aggregated?.scanner?.current_cycle_active, true)
  assert.equal(localScannerView(activeFirstCycle).state, "scanning")

  const explicitIdle = normalizeMetricsInfo({
    aggregated: { scanner: { current_cycle: 3, current_cycle_active: false } },
  })
  assert.equal(explicitIdle.aggregated?.scanner?.current_cycle_active, false)
  assert.equal(localScannerView(explicitIdle).state, "idle")

  const activityOnly = normalizeMetricsInfo({ aggregated: { scanner: { current_cycle_active: false } } })
  assert.equal(activityOnly.aggregated?.scanner?.current_cycle_active, false)

  const camelCaseActivity = normalizeMetricsInfo({
    aggregated: { scanner: { currentCycle: 0, currentCycleActive: true } },
  })
  assert.equal(camelCaseActivity.aggregated?.scanner?.current_cycle_active, true)
  assert.equal(localScannerView(camelCaseActivity).state, "scanning")

  assert.equal(
    localScannerView(normalizeMetricsInfo({ aggregated: { scanner: { current_cycle: 3 } } })).state,
    "unknown",
  )
  assert.equal(
    localScannerView(normalizeMetricsInfo({ aggregated: { scanner: { current_cycle: 0 } } })).state,
    "unknown",
  )
})

test("formatRelativeTime follows the active locale and advances with the clock", () => {
  const timestamp = "2026-07-10T08:00:00Z"
  assert.equal(formatRelativeTime(timestamp, "en-US", Date.parse("2026-07-10T10:00:00Z")), "2 hours ago")
  assert.equal(formatRelativeTime(timestamp, "en-US", Date.parse("2026-07-10T11:00:00Z")), "3 hours ago")
  assert.equal(formatRelativeTime("invalid", "en-US"), undefined)
})

test("normalizeClusterDiagnostics separates peer, storage, usage, and listing status", () => {
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: {
      membership: {
        nodes: [
          { node_id: "node-a", grid_host: "10.0.0.1:9000" },
          { node_id: "node-b", grid_host: "10.0.0.2:9000" },
        ],
      },
      peer_health: {
        peers: [
          { node_id: "node-a", status: { state: "supported" } },
          { node_id: "node-b", status: { state: "unknown", reason: "peer health not reported" } },
        ],
      },
      runtime_status: {
        state: "degraded",
        storage_ready: true,
        degraded_reasons: ["peer_health_unavailable"],
      },
      usage_freshness: {
        state: "stale",
        reason: "refresh timed out",
        last_successful_update: "2026-07-21T08:00:00Z",
      },
      listing: {
        state: "degraded",
        reason: "metacache quorum timeout",
        last_error: "timeout",
        scope: { bucket: "archive", prefix: "2026/", set: 2, timeout_ms: 5000 },
      },
    },
  })

  assert.equal(diagnostics?.peerHealth.state, "unknown")
  assert.equal(diagnostics?.storageReadiness.state, "healthy")
  assert.equal(diagnostics?.usageFreshness.state, "stale")
  assert.equal(diagnostics?.usageFreshness.lastSuccessfulUpdate, "2026-07-21T08:00:00Z")
  assert.equal(diagnostics?.listingHealth.state, "degraded")
  assert.deepEqual(diagnostics?.listingHealth.scope, {
    bucket: "archive",
    prefix: "2026/",
    set: "2",
    timeout: "5000 ms",
  })
})

test("normalizeClusterDiagnostics follows the backend component condition contract", () => {
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: {
      components: {
        storage: {
          source: "runtime",
          condition: "degraded",
          status: { state: "unknown", reason: "one storage set is unavailable" },
        },
        peer_health: {
          source: "peer-health",
          condition: "not_reported",
          status: { state: "disabled", reason: "peer telemetry is disabled" },
        },
        listing: {
          source: "metacache",
          condition: "healthy",
          status: { state: "supported", reason: "foreground read admission is open" },
          internode_stall_timeouts_total: 2,
          hint: "inspect operation-labelled walk_dir metrics",
        },
        usage: {
          source: "usage-cache",
          condition: "stale",
          status: { state: "unknown", reason: "usage refresh is overdue" },
          last_success_unix_secs: 1_700_000_000,
          last_error: "refresh timed out",
        },
        workload_admission: {
          source: "admission",
          condition: "unknown",
          status: { state: "unknown", reason: "admission telemetry unavailable" },
        },
      },
    },
  })

  assert.equal(diagnostics?.storageReadiness.state, "degraded")
  assert.equal(diagnostics?.peerHealth.state, "not_reported")
  assert.equal(diagnostics?.listingHealth.state, "healthy")
  assert.equal(diagnostics?.listingHealth.historicalStallTimeouts, 2)
  assert.equal(diagnostics?.listingHealth.hint, "inspect operation-labelled walk_dir metrics")
  assert.equal(diagnostics?.usageFreshness.state, "stale")
  assert.equal(diagnostics?.usageFreshness.lastSuccessfulUpdate, "2023-11-14T22:13:20.000Z")
  assert.equal(diagnostics?.usageFreshness.lastError, "refresh timed out")
  assert.equal(diagnostics?.workloadAdmission.state, "unknown")
})

test("old snapshots report omitted diagnostic components as not reported", () => {
  const diagnostics = normalizeClusterDiagnostics({ snapshot: { runtime_status: {} } })

  assert.equal(diagnostics?.peerHealth.state, "not_reported")
  assert.equal(diagnostics?.storageReadiness.state, "not_reported")
  assert.equal(diagnostics?.usageFreshness.state, "not_reported")
  assert.equal(diagnostics?.listingHealth.state, "not_reported")
  assert.equal(diagnostics?.workloadAdmission.state, "not_reported")
})

test("normalizeClusterDiagnostics preserves a fully healthy component combination", () => {
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: {
      peer_health: { peers: [{ node_id: "node-a", status: { state: "online" } }] },
      runtime_status: { storage_ready: true },
      usage_cache: { state: "fresh" },
      metacache: { state: "healthy" },
    },
  })

  assert.equal(diagnostics?.peerHealth.state, "healthy")
  assert.equal(diagnostics?.storageReadiness.state, "healthy")
  assert.equal(diagnostics?.usageFreshness.state, "healthy")
  assert.equal(diagnostics?.listingHealth.state, "healthy")
})

test("peer health unknown replaces only a false legacy degraded node", () => {
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: {
      membership: {
        nodes: [
          { node_id: "node-a", grid_host: "10.0.0.1:9000" },
          { node_id: "node-b", grid_host: "10.0.0.2:9000" },
        ],
      },
      peer_health: {
        peers: [
          { node_id: "node-a", status: { state: "unknown", reason: "not reported" } },
          { node_id: "node-b", status: { state: "unknown", reason: "not reported" } },
        ],
      },
      runtime_status: { storage_ready: true },
    },
  })

  const healthyLegacyNode = {
    endpoint: "10.0.0.1:9000",
    state: "online",
    drives: [{ state: "ok" }],
  }
  const falseDegradedNode = {
    endpoint: "http://10.0.0.2:9000",
    state: "degraded",
    drives: [{ state: "ok" }],
  }

  assert.equal(resolveServerHealth(healthyLegacyNode, diagnostics).state, "online")
  assert.equal(resolveServerHealth(falseDegradedNode, diagnostics).state, "unknown")
  assert.equal(resolveServerHealth(falseDegradedNode, diagnostics).reason, "not reported")
  assert.deepEqual(summarizeServerStates([healthyLegacyNode, falseDegradedNode], diagnostics), {
    online: 1,
    offline: 0,
    degraded: 0,
    initializing: 0,
    unknown: 1,
  })
})

test("a real peer failure remains an exact degraded node while usage timeout stays separate", () => {
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: {
      membership: { nodes: [{ node_id: "node-b", grid_host: "10.0.0.2:9000" }] },
      peer_health: {
        peers: [{ node_id: "node-b", status: { state: "failed", reason: "peer unreachable" } }],
      },
      runtime_status: { storage_ready: true },
      usage_cache: { state: "stale", reason: "refresh timeout" },
    },
  })

  const node = { endpoint: "10.0.0.2:9000", state: "online", drives: [{ state: "ok" }] }
  assert.deepEqual(resolveServerHealth(node, diagnostics), {
    state: "degraded",
    reason: "peer unreachable",
    source: "peer",
  })
  assert.equal(diagnostics?.usageFreshness.state, "stale")
})

test("usage refresh failures mark retained data stale without changing cluster diagnostics", () => {
  const lastUpdatedAt = new Date("2026-07-21T08:00:00Z")
  assert.deepEqual(
    resolveUsageFreshness(undefined, {
      hasData: true,
      error: "request timeout",
      lastUpdatedAt,
    }),
    {
      state: "stale",
      reason: "request timeout",
      lastSuccessfulUpdate: "2026-07-21T08:00:00.000Z",
    },
  )
  assert.equal(resolveUsageFreshness(undefined, { hasData: true }).state, "unknown")
})

test("the #5070 compatibility shape preserves 3 online servers and 48 online disks without a false degraded node", () => {
  const system = normalizeSystemInfo({
    info: {
      backend: { onlineDisks: 48, offlineDisks: 0 },
      servers: [
        { endpoint: "node-1:9000", state: "online", drives: [{ state: "ok" }] },
        { endpoint: "node-2:9000", state: "online", drives: [{ state: "ok" }] },
        { endpoint: "node-3:9000", state: "online", drives: [{ state: "ok" }] },
        { endpoint: "node-4:9000", state: "degraded", drives: [{ state: "ok" }] },
      ],
    },
  })
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: {
      membership: { nodes: [{ node_id: "node-4", grid_host: "node-4:9000" }] },
      peer_health: {
        peers: [{ node_id: "node-4", status: { state: "unknown", reason: "peer health not reported" } }],
      },
      runtime_status: { storage_ready: true },
    },
  })

  assert.equal(system.backend?.onlineDisks, 48)
  assert.equal(system.backend?.offlineDisks, 0)
  assert.deepEqual(summarizeServerStates(system.servers, diagnostics), {
    online: 3,
    offline: 0,
    degraded: 0,
    initializing: 0,
    unknown: 1,
  })
  assert.equal(
    resolveUsageFreshness(diagnostics?.usageFreshness, { hasData: false, error: "usage unavailable" }).state,
    "not_reported",
  )
})

test("the #1429 reporter payload uses v4 membership without duplicating v3 rows", () => {
  const system = normalizeSystemInfo(reporterV3Payload)
  const diagnostics = normalizeClusterDiagnostics(reporterV4Payload)
  const view = buildRunningStatusView(system, diagnostics)

  assert.equal(system.backend?.totalDrivesPerSet?.[0], 4)
  assert.equal(diagnostics?.topologyDrives.length, 4)
  assert.equal(view.servers?.length, 4)
  assert.deepEqual(
    view.servers?.map((server) => server.endpoint),
    [
      "rustfs-1.storage.swarm.private",
      "rustfs-2.storage.swarm.private",
      "rustfs-3.storage.swarm.private",
      "http://rustfs-4.storage.swarm.private:9000",
    ],
  )
  assert.deepEqual(view.serverSummary, {
    online: 3,
    offline: 0,
    degraded: 0,
    initializing: 0,
    unknown: 1,
  })
  assert.deepEqual(view.topology, {
    source: "v4",
    expectedServers: 4,
    reportedServers: 3,
    expectedDrives: 4,
    reportedDrives: 3,
    unreportedServers: 1,
    unreportedDrives: 1,
    incomplete: true,
  })
})

test("a single local path member reuses the only reported SNSD server", () => {
  const system = normalizeSystemInfo({
    info: {
      backend: { onlineDisks: 1, offlineDisks: 0, unknownDisks: 0, totalDrivesPerSet: [1] },
      servers: [
        {
          endpoint: ":::9000",
          state: "online",
          uptime: 42,
          drives: [{ state: "ok" }],
          network: { "::": "online" },
        },
      ],
    },
  })
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: {
      membership: {
        nodes: [{ node_id: "local", grid_host: "", is_local: true }],
        drives: [{ pool_index: 0, set_index: 0, disk_index: 0, node_id: "local" }],
      },
      pool_state: { pools: [{ pool_index: 0, set_count: 1, drives_per_set: 1, endpoint_count: 1 }] },
    },
  })

  const view = buildRunningStatusView(system, diagnostics)

  assert.deepEqual(
    view.servers?.map((server) => server.endpoint),
    [":::9000"],
  )
  assert.deepEqual(view.serverSummary, {
    online: 1,
    offline: 0,
    degraded: 0,
    initializing: 0,
    unknown: 0,
  })
  assert.equal(view.topology.reportedServers, 1)
  assert.equal(view.topology.expectedServers, 1)
  assert.equal(view.topology.incomplete, false)
})

test("a local server-info identity matches without guessing among multiple members", () => {
  const system = normalizeSystemInfo({
    info: {
      backend: { onlineDisks: 2, offlineDisks: 0, unknownDisks: 0 },
      servers: [
        { endpoint: ":::9000", state: "online", drives: [{ state: "ok" }] },
        { endpoint: "node-b:9000", state: "online", drives: [{ state: "ok" }] },
      ],
    },
  })
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: {
      membership: {
        nodes: [
          { node_id: "local", is_local: true, server_info_endpoint: ":::9000" },
          { node_id: "node-b:9000", grid_host: "http://node-b:9000", is_local: false },
        ],
      },
    },
  })

  const view = buildRunningStatusView(system, diagnostics)

  assert.deepEqual(
    view.servers?.map((server) => server.endpoint),
    [":::9000", "node-b:9000"],
  )
  assert.equal(view.topology.reportedServers, 2)
  assert.equal(view.topology.expectedServers, 2)
  assert.equal(view.topology.incomplete, false)
})

test("a local member stays unresolved when multiple reported servers are ambiguous", () => {
  const system = normalizeSystemInfo({
    info: {
      servers: [
        { endpoint: "node-a:9000", state: "online" },
        { endpoint: "node-b:9000", state: "online" },
      ],
    },
  })
  const diagnostics = normalizeClusterDiagnostics({
    snapshot: { membership: { nodes: [{ node_id: "local", is_local: true }] } },
  })

  const view = buildRunningStatusView(system, diagnostics)

  assert.deepEqual(
    view.servers?.map((server) => server.endpoint),
    ["local", "node-a:9000", "node-b:9000"],
  )
  assert.equal(view.topology.reportedServers, 0)
  assert.equal(view.topology.expectedServers, 1)
  assert.equal(view.topology.incomplete, true)
})

test("a v3-only incomplete drive denominator is unknown without inventing a server denominator", () => {
  const view = buildRunningStatusView(normalizeSystemInfo(reporterV3Payload))

  assert.equal(view.servers?.length, 3)
  assert.equal(view.topology.source, "v3")
  assert.equal(view.topology.expectedServers, undefined)
  assert.equal(view.topology.reportedServers, 3)
  assert.equal(view.topology.expectedDrives, 4)
  assert.equal(view.topology.reportedDrives, 3)
  assert.equal(view.topology.unreportedDrives, 1)
  assert.equal(view.topology.incomplete, true)
})

test("a fixed v3 unknown row remains visible without uptime, version, drives, or network", () => {
  const payload = structuredClone(reporterV3Payload)
  payload.info.servers.push({ endpoint: "rustfs-4.storage.swarm.private", state: "unknown" })
  payload.info.backend.unknownDisks = 1

  const view = buildRunningStatusView(normalizeSystemInfo(payload))

  assert.equal(view.servers?.length, 4)
  assert.deepEqual(view.serverSummary, {
    online: 3,
    offline: 0,
    degraded: 0,
    initializing: 0,
    unknown: 1,
  })
  assert.equal(view.topology.reportedDrives, 4)
  assert.equal(view.topology.unreportedDrives, 0)
  assert.equal(view.topology.incomplete, false)
})

test("older v3 responses without topology or unknown disks keep an indeterminate denominator", () => {
  const view = buildRunningStatusView(
    normalizeSystemInfo({
      backend: { onlineDisks: 2, offlineDisks: 0 },
      servers: [{ endpoint: "node-a", state: "online" }],
    }),
  )

  assert.equal(view.topology.source, "reported")
  assert.equal(view.topology.expectedDrives, undefined)
  assert.equal(view.topology.reportedDrives, 2)
  assert.equal(view.topology.incomplete, false)
})

test("optional inventory keeps current namespace and measured usage distinct, including zero", () => {
  const inventory = normalizeSystemInfo({
    info: { buckets: { count: 1 } },
    inventory: {
      current_buckets: 2,
      measured_buckets: 1,
      measured_objects: 300000,
      measured_bytes: 0,
      snapshot_at: "2026-11-20T01:02:03Z",
      converged: false,
    },
  }).inventory
  assert.deepEqual(inventory, {
    currentBuckets: 2,
    measuredBuckets: 1,
    measuredObjects: 300000,
    measuredBytes: 0,
    snapshotAt: "2026-11-20T01:02:03Z",
    converged: false,
  })
  assert.equal(normalizeSystemInfo({ info: { buckets: { count: 1 } } }).inventory, undefined)
  assert.equal(
    normalizeSystemInfo({ inventory: { current_buckets: null, measured_objects: -1 } }).inventory.currentBuckets,
    undefined,
  )
})

test("a remote active scanner remains visible when only some peers respond", () => {
  const scanner = {
    state: "scanning",
    nodes_total: 4,
    nodes_responded: 2,
    sampled_at: "2026-11-20T08:20:55Z",
    current: { cycle: 40, started_at: "2026-11-20T08:00:00Z", leader: "node-3", objects_scanned: 301363 },
    last_attempt: { cycle: 39, result: "partial", partial_reason: "runtime", duration_seconds: 1801.22 },
  }
  const actual = normalizeMetricsInfo({
    cluster_scanner: scanner,
    aggregated: { scanner: { current_cycle_active: false } },
  }).clusterScanner
  assert.equal(actual.state, "scanning")
  assert.equal(actual.current.leader, "node-3")
  assert.equal(actual.current.objectsScanned, 301363)
  assert.equal(actual.lastAttempt.partialReason, "runtime")
  assert.equal(actual.lastSuccessAt, undefined)
})

test("idle requires a full cluster sample and local metrics cannot supply it", () => {
  const sample = { state: "idle", nodes_total: 4, nodes_responded: 4, sampled_at: "2026-11-20T08:20:55Z" }
  assert.equal(normalizeMetricsInfo({ cluster_scanner: sample }).clusterScanner.state, "idle")
  for (const invalid of [{ nodes_responded: 3 }, { nodes_responded: 0 }, { sampled_at: "invalid" }]) {
    assert.equal(normalizeMetricsInfo({ cluster_scanner: { ...sample, ...invalid } }).clusterScanner.state, "unknown")
  }
  assert.equal(
    normalizeMetricsInfo({ aggregated: { scanner: { current_cycle: 40, current_cycle_active: false } } })
      .clusterScanner,
    undefined,
  )
})

test("legacy history is scoped to the node and cannot establish cluster activity", () => {
  const sample = normalizeMetricsInfo({
    aggregated: {
      scanner: { current_cycle: 4, cycle_complete_times: ["2026-11-20T09:00:00Z", "2026-11-20T07:00:00Z"] },
    },
  })
  assert.equal(sample.clusterScanner, undefined)
  assert.deepEqual(localScannerView(sample), { state: "unknown", cycle: 4, completedAt: "2026-11-20T09:00:00Z" })
  assert.equal(localScannerView(normalizeMetricsInfo({})), undefined)
})
test("known attempt outcomes and budget reasons use localized keys, unknown protocol extensions remain unknown", () => {
  for (const [result, key] of Object.entries({
    success: "Completed Status",
    error: "Failed Status",
    partial: "Partial scan",
    deferred: "Deferred",
    superseded: "Superseded",
    lock_lost: "Scanner lock lost",
    cancelled: "Canceled",
    future: "Unknown",
  })) {
    assert.deepEqual(scannerAttemptLabels(result), [key])
  }
  for (const [reason, key] of Object.entries({
    runtime: "Time limit reached",
    objects: "Object limit reached",
    directories: "Directory limit reached",
    future: "Unknown",
  })) {
    assert.deepEqual(scannerAttemptLabels("partial", reason), ["Partial scan", key])
  }
})

test("legacy inventory preserves exact counts and withholds fractional or unsafe counts", () => {
  const info = (count) => normalizeSystemInfo({ info: { objects: { count } } }).objects?.count
  assert.equal(info("3"), 3)
  assert.equal(info(1.25), undefined)
  assert.equal(info(Number.MAX_SAFE_INTEGER + 1), undefined)
})

test("drive diagnostics preserve endpoint and distinguish cached capacity from live and legacy samples", () => {
  const info = normalizeSystemInfo({
    servers: [
      {
        drives: [
          { endpoint: "http://node/data1", capacityObservationSource: "snapshot", totalspace: 512 },
          { capacity_observation_source: "live_probe" },
          { path: "/data3", healing: true },
          { path: "/data4", healing: "yes" },
        ],
      },
    ],
  })
  const [cached, live, legacy, invalidHealing] = info.servers[0].drives
  assert.equal(cached.endpoint, "http://node/data1")
  assert.equal(cached.capacityObservationSource, "snapshot")
  assert.equal(live.capacityObservationSource, "live_probe")
  assert.equal(legacy.capacityObservationSource, undefined)
  assert.equal(legacy.healing, true)
  assert.equal(invalidHealing.healing, undefined)
})

test("replacement recovery normalization preserves cluster proof, records and local blockers", () => {
  const recovery = normalizeReplacementRecovery({
    contractVersion: 2,
    local: { definitive: true, reason: null, records: [] },
    localBlocked: [
      {
        taskId: "task-blocked",
        setDiskId: "pool_0_set_1",
        reason: "Replacement generation conflict",
        reservesTargets: true,
        blockedSince: 100,
        lastObserved: 200,
      },
    ],
    cluster: {
      definitive: true,
      reason: null,
      records: [
        {
          taskId: "task-1",
          state: "incomplete",
          setDiskId: "pool_0_set_0",
          targetSlots: ["http://node-b:9000/data2"],
          reason: "31 objects failed; retry scheduled",
        },
        {
          taskId: "task-2",
          state: "future_state",
          targetSlots: [],
        },
      ],
    },
  })
  assert.equal(recovery?.definitive, true)
  assert.equal(recovery?.records.length, 2)
  assert.deepEqual(recovery?.records[0], {
    taskId: "task-1",
    state: "incomplete",
    setDiskId: "pool_0_set_0",
    targetSlots: ["http://node-b:9000/data2"],
    reason: "31 objects failed; retry scheduled",
  })
  assert.equal(recovery?.records[1].state, "unknown")
  assert.deepEqual(recovery?.localBlocked, [
    {
      taskId: "task-blocked",
      setDiskId: "pool_0_set_1",
      reason: "Replacement generation conflict",
      reservesTargets: true,
    },
  ])
})

test("replacement recovery normalization fails closed on incomplete payloads", () => {
  assert.equal(normalizeReplacementRecovery(undefined), undefined)
  assert.equal(normalizeReplacementRecovery({}), undefined)
  assert.equal(normalizeReplacementRecovery({ cluster: { definitive: true } }), undefined)
  assert.equal(
    normalizeReplacementRecovery({ cluster: { definitive: true, records: [{ state: "completed" }] } }),
    undefined,
  )
  assert.equal(
    normalizeReplacementRecovery({ cluster: { definitive: true, records: [] } }),
    undefined,
    "missing localBlocked must fail closed",
  )
  assert.deepEqual(
    normalizeReplacementRecovery({
      local: { definitive: false, reason: "local inventory unavailable" },
      cluster: { definitive: false, reason: "peer unavailable", records: [] },
      localBlocked: [],
    }),
    {
      definitive: false,
      reason: "peer unavailable",
      localDefinitive: false,
      localReason: "local inventory unavailable",
      records: [],
      localBlocked: [],
    },
  )
})

test("replacement recovery normalization fails closed on malformed local blockers", () => {
  const cluster = { definitive: true, records: [] }
  for (const localBlocked of [
    null,
    "unavailable",
    {},
    [null],
    [{ setDiskId: "pool_0_set_1", reservesTargets: true }],
    [{ taskId: "", reservesTargets: true }],
    [{ taskId: "task-blocked" }],
    [{ taskId: "task-blocked", reservesTargets: "yes" }],
  ]) {
    assert.equal(
      normalizeReplacementRecovery({ cluster, localBlocked }),
      undefined,
      `localBlocked ${JSON.stringify(localBlocked)} must fail closed`,
    )
  }
  assert.equal(
    normalizeReplacementRecovery({
      cluster,
      local_blocked: [{ task_id: "task-blocked", reserves_targets: true }],
    })?.localBlocked.length,
    1,
  )
})

test("replacement recovery treats forbidden and unsupported responses as unavailable", () => {
  for (const status of [403, 404, 405, 426, 501]) {
    assert.equal(isReplacementRecoveryUnavailableError({ status }), true)
  }
  for (const error of [undefined, null, new Error("network"), { status: 400 }, { status: 500 }, { status: 401 }]) {
    assert.equal(isReplacementRecoveryUnavailableError(error), false)
  }
})

test("a missing peer's zeroed clock is not a fresh restart", () => {
  const [absent, justBooted] = normalizeSystemInfo({
    servers: [
      { state: "unknown", uptime: 0, version: "", network: {} },
      { state: "online", uptime: 0 },
    ],
  }).servers
  assert.equal(absent.uptime, undefined)
  assert.equal(justBooted.uptime, 0)
})

test("the v3 drive denominator pairs each pool width with its set count", () => {
  const topology = (backend) => buildRunningStatusView(normalizeSystemInfo({ backend })).topology
  assert.equal(topology({ totalDrivesPerSet: [8, 8], totalSets: [2, 1] }).expectedDrives, 24)
  assert.equal(topology({ totalDrivesPerSet: [8], totalSets: [2], onlineDisks: 16 }).incomplete, false)
  assert.equal(topology({ totalDrivesPerSet: [8], totalSets: [2, 1] }).expectedDrives, undefined)
  assert.equal(topology({ totalDrivesPerSet: [8, null], totalSets: [2, 1] }).expectedDrives, undefined)
  assert.equal(topology({ totalDrivesPerSet: [8] }).expectedDrives, 8)
})

test("unreachable server placeholders do not advertise the observer's version or uptime", () => {
  for (const state of ["offline", "degraded"]) {
    const props = { state, uptime: 123, version: "observer" }
    const [missing, observed] = normalizeSystemInfo({
      servers: [props, { ...props, network: { host: "online" } }],
    }).servers
    assert.equal(missing.version, undefined)
    assert.equal(missing.uptime, undefined)
    assert.equal(observed.uptime, 123)
  }
})

test("drive health accounts for root mounts only when another live data disk exists", () => {
  const root = { rootDisk: true, state: "ok" }
  const states = (drives) =>
    normalizeSystemInfo({ servers: [{ drives }] }).servers[0].drives.map((d) => driveHealth(d.state))
  assert.deepEqual(states([root, { rootDisk: false, state: "disk not found" }, { state: "unknown" }]), [
    "online",
    "offline",
    "unknown",
  ])
  assert.deepEqual(states([root, { rootDisk: false, state: "unformatted" }]), ["offline", "online"])
  assert.deepEqual(states([root, { path: "/data" }, { state: "online" }]), ["online", "unknown", "online"])
  assert.deepEqual(states([root, {}, null]), ["online"])
})

test("running status uses compact local units without rounding short uptimes to zero minutes", () => {
  assert.equal(formatStatusDuration(0, "en-US"), "0 sec")
  assert.equal(formatStatusDuration(25, "en-US"), "25 sec")
  assert.equal(formatStatusDuration(5100, "en-US"), "1 hr 25 min")
  assert.equal(formatStatusDuration(-1, "en-US"), undefined)
  assert.equal(formatStatusDuration(undefined, "en-US"), undefined)
})
