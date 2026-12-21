import test from "node:test"
import assert from "node:assert/strict"
import { buildExpansionTopology, hasJoiningNodes, type ExpansionTopologyProps } from "../../lib/expansion-topology"
import {
  normalizePoolConfigCheckReport,
  normalizePoolHotReloadOutcome,
  normalizePoolMaintenanceStatus,
  normalizePoolPreflightReport,
} from "../../lib/pool-operations"

function pool(poolIndex: number, hosts: string[]) {
  return {
    poolIndex,
    cmdLine: `pool-${poolIndex}`,
    hosts,
    endpointCount: 16,
    setCount: 1,
    drivesPerSet: 16,
    dataDrives: 12,
    parityDrives: 4,
  }
}

const first = pool(0, ["node1:9000", "node2:9000", "NODE1:9000"])
const second = pool(1, ["node1:9000", "node2:9001", "[::1]:9000"])
const status = normalizePoolMaintenanceStatus({ activePools: [first], activePoolCount: 1 })
const diff = { currentPools: [first], targetPools: [first, second], retainedPools: [first], addedPools: [second] }
const report = normalizePoolConfigCheckReport({ valid: true, diff })

function preview(input: Partial<ExpansionTopologyProps> = {}) {
  return buildExpansionTopology({ status, report, preflight: null, outcome: null, ...input })
}

test("counts endpoints separately from unique server addresses across pools, including multiple ports and IPv6", () => {
  const result = preview()
  assert.deepEqual(result.before, { pools: 1, nodes: 2, disks: 16 })
  assert.deepEqual(result.after, { pools: 2, nodes: 4, disks: 32 })
  assert.deepEqual(
    result.rows.map((row) => row.change),
    ["retained", "added"],
  )
  assert.equal(result.rows[0].stripe, "1 x 16 (EC:12+4)")
})

test("unverified input and unknown geometry never imply zero nodes, zero disks, or a known target", () => {
  const local = { ...first, hosts: [], endpointCount: 0, dataDrives: 0, parityDrives: 0 }
  const result = preview({ report: null, status: normalizePoolMaintenanceStatus({ activePools: [local] }) })
  assert.deepEqual(result.before, { pools: 1, nodes: null, disks: null })
  assert.deepEqual(result.after, { pools: null, nodes: null, disks: null })
  assert.equal(result.rows[0].stripe, null)
  assert.equal(preview({ status: null, report: null }).rows.length, 0)
})

test("uses authoritative change groups for local-to-distributed promotion and surfaces removals separately", () => {
  const promoted = { ...first, cmdLine: "https://node{1...2}:9000/data{1...8}" }
  const changed = { ...diff, targetPools: [promoted, second], retainedPools: [promoted], removedPools: [pool(2, [])] }
  const result = preview({ report: normalizePoolConfigCheckReport({ diff: changed }) })
  assert.deepEqual(
    result.rows.map((row) => row.change),
    ["retained", "added", "removed"],
  )
  assert.equal(result.after.pools, 2)
})

test("standby guidance uses the promoted pool address and only appears for a new host or port", () => {
  const local = pool(0, [])
  const retained = pool(0, ["NODE1:9000"])
  function joining(hosts: string[]) {
    const added = pool(1, hosts)
    const checked = normalizePoolConfigCheckReport({
      diff: { currentPools: [local], targetPools: [retained, added], retainedPools: [retained], addedPools: [added] },
    })
    return hasJoiningNodes(checked, normalizePoolMaintenanceStatus({ activePools: [local] }))
  }
  assert.equal(joining(["node1:9000"]), false)
  assert.equal(joining(["node1:9000", "node1:9001"]), true)
  assert.equal(joining(["node2:9000"]), true)
})

test("large previews prioritize affected nodes and the added pool while details retain every address", () => {
  const hosts = Array.from({ length: 16 }, (_, i) => `node${i}:9000`)
  const pools = Array.from({ length: 100 }, (_, i) => pool(i, i === 71 ? hosts : [`host${i}:9000`]))
  const preflight = normalizePoolPreflightReport({
    configCheck: { diff: { currentPools: pools.slice(0, 99), targetPools: pools, addedPools: [pools[99]] } },
    nodes: [{ endpoint: "https://node15:9000", reachable: true, configMatches: false }],
    diskProbe: { disks: [{ endpoint: "https://node14:9000/disk1", reachable: false }] },
  })
  const result = preview({ preflight })
  assert.equal(result.rows.length, 100)
  assert.deepEqual(
    result.preview.map((row) => row.pool.poolIndex),
    [71, 99],
  )
  assert.equal(result.preview[0].hosts.length, 16)
  assert.ok(result.preview[0].hosts.slice(0, 4).includes("node15:9000"))
  assert.ok(result.preview[0].hosts.slice(0, 4).includes("node14:9000"))
  assert.equal(result.issues.get("node15:9000"), "failed")
})

test("a pending commit after reconnect only reports observed local topology and outstanding peers", () => {
  const pending = normalizePoolMaintenanceStatus({
    activePools: [first, second],
    pendingCommit: { targetVolumes: ["one", "two"], unacknowledgedPeers: ["node2:9001"] },
  })
  const result = preview({ status: pending, report: null })
  assert.equal(result.issues.get("node2:9001"), "pending")
  assert.equal(result.issues.has("node2:9000"), false)
  assert.equal(result.before.pools, null)
  assert.equal(result.after.pools, 2)
  assert.equal(result.applied, false)
})

test("partial reload keeps the verified before/after diff and failed peers even before status refresh", () => {
  const outcome = normalizePoolHotReloadOutcome({
    reloaded: true,
    maintenanceExited: false,
    previousPoolCount: 1,
    newPoolCount: 2,
    activePools: [first, second],
    peerResults: [{ endpoint: "https://node2:9001", success: false }],
    preflight: { configCheck: { diff } },
  })
  const result = preview({ outcome, report: null })
  assert.equal(result.before.nodes, 2)
  assert.equal(result.after.nodes, 4)
  assert.equal(result.issues.get("node2:9001"), "pending")
  assert.equal(result.applied, false)
})

test("completed reload uses reported active pools and never mistakes refreshed state for the old geometry", () => {
  const outcome = normalizePoolHotReloadOutcome({
    reloaded: true,
    maintenanceExited: true,
    transitionKind: "expand",
    previousPoolCount: 1,
    newPoolCount: 2,
    activePools: [first, second],
  })
  const refreshed = normalizePoolMaintenanceStatus({ activePools: [first, second] })
  const result = preview({ status: refreshed, outcome, report: null })
  assert.deepEqual(result.before, { pools: 1, nodes: null, disks: null })
  assert.equal(result.after.nodes, 4)
  assert.equal(result.applied, true)
})

test("abort and no-op responses discard any old candidate topology", () => {
  for (const aborted of [true, false]) {
    const outcome = normalizePoolHotReloadOutcome({
      aborted,
      reloaded: false,
      maintenanceExited: true,
      activePools: [first],
    })
    const result = preview({ outcome })
    assert.equal(result.rows.length, 1)
    assert.equal(result.applied, false)
    assert.equal(result.after.pools, null)
  }
})

test("new disks can be unformatted, but a reachable disk belonging to another cluster highlights its host", () => {
  const preflight = normalizePoolPreflightReport({
    configCheck: { diff },
    diskProbe: {
      disks: [
        { host: "node1:9000", reachable: true, formatState: "matching_cluster" },
        { host: "node2:9000", reachable: true, formatState: "unformatted" },
        { host: "node2:9001", reachable: true, formatState: "foreign_cluster" },
      ],
    },
  })
  assert.deepEqual(Array.from(preview({ preflight }).issues), [["node2:9001", "failed"]])
})

test("missing pool geometry preserves the reported count without a partial disk total", () => {
  const result = preview({
    report: null,
    status: normalizePoolMaintenanceStatus({ activePoolCount: 2, activePools: [first] }),
  })
  assert.deepEqual(result.before, { pools: 2, nodes: null, disks: null })
})

test("a reload that failed the startup configuration check cannot be labeled as applied", () => {
  const outcome = normalizePoolHotReloadOutcome({
    reloaded: true,
    maintenanceExited: true,
    transitionKind: "expand",
    configPersistedVerified: false,
    activePools: [first, second],
  })
  assert.equal(preview({ outcome }).applied, false)
})

test("summarizing multiple additions keeps both a retained pool and a new pool visible", () => {
  const extra = pool(2, ["node3:9000"])
  const expanded = { ...diff, targetPools: [first, second, extra], addedPools: [second, extra] }
  const result = preview({ report: normalizePoolConfigCheckReport({ diff: expanded }) })
  assert.deepEqual(
    result.preview.map((row) => row.change),
    ["retained", "added"],
  )
})
