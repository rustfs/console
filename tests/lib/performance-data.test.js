import test from "node:test"
import assert from "node:assert/strict"

import {
  buildRunningStatusView,
  capacityUsedPercent,
  driveHealth,
  nodeCapacity,
  observedDriveCapacity,
  formatStatusDuration,
  hasUsageSnapshot,
  normalizeDataUsageInfo,
  normalizeStorageInfo,
  normalizeSystemInfo,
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
  assert.equal(info.adminDiscovery, undefined)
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
  assert.equal(capacityUsedPercent({ ...usage, used_free_capacity_status: "cached" }), undefined)
  assert.equal(capacityUsedPercent({ ...usage, used_free_capacity_status: "cached", total_free_capacity: 80 }), 20)
  assert.equal(capacityUsedPercent({ total_capacity: 100, total_used_capacity: 20 }), undefined)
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
  assert.equal(capacityUsedPercent({ total_capacity: 0, total_used_capacity: 0 }), undefined)
})

test("nullable capacity statuses preserve legacy values", () => {
  const usage = normalizeDataUsageInfo({
    total_capacity: 100,
    total_used_capacity: 20,
    total_capacity_status: null,
    used_free_capacity_status: null,
  })
  assert.deepEqual(usage, { total_capacity: 100, total_used_capacity: 20 })
  assert.equal(capacityUsedPercent(usage), undefined)
  assert.equal(capacityUsedPercent({ ...usage, total_free_capacity: 80 }), 20)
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

test("a node reports raw capacity only from complete, distinct drive observations", () => {
  const live = { state: "ok", uuid: "a", usedspace: 5, totalspace: 20, capacityObservationSource: "live_probe" }
  const cached = { ...live, uuid: "b", capacityObservationSource: "snapshot" }
  const capacity = (...drives) => nodeCapacity({ state: "online", drives })
  assert.deepEqual(capacity(live, cached), { total: 40, used: 10, cached: true })
  assert.equal(capacity(live, live), undefined)
  assert.equal(capacity(live, { ...cached, state: "offline" }), undefined)
  assert.equal(capacity(live, { ...cached, totalspace: 0 }), undefined)
  assert.equal(capacity(live, { ...cached, usedspace: 30 }), undefined)
  assert.equal(capacity(live, { ...cached, capacityObservationSource: "future" }), undefined)
  assert.equal(nodeCapacity({ state: "offline", drives: [live] }), undefined)
  assert.deepEqual(observedDriveCapacity({ state: "ok", totalspace: 100, usedspace: 0 }), {
    total: 100,
    used: 0,
    cached: false,
  })
})

test("STANDARD utilization requires complete, coherent values from the same coverage class", () => {
  const data = {
    total_capacity: 192,
    total_used_capacity: 120,
    total_free_capacity: 72,
    total_capacity_status: "live",
    used_free_capacity_status: "live",
  }
  assert.equal(capacityUsedPercent(data), 62.5)
  assert.equal(capacityUsedPercent({ ...data, total_capacity_status: "cached" }), undefined)
  assert.equal(capacityUsedPercent({ ...data, total_free_capacity: undefined }), undefined)
  assert.equal(capacityUsedPercent({ ...data, total_free_capacity: 50 }), undefined)
  assert.equal(capacityUsedPercent({ ...data, total_used_capacity: 200 }), undefined)
  assert.equal(capacityUsedPercent({ ...data, total_used_capacity: 0, total_free_capacity: 192 }), 0)
})
