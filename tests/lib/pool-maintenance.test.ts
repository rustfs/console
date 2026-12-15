import test from "node:test"
import assert from "node:assert/strict"
import {
  buildSuggestedDecommissionVolumes,
  deriveSuggestedDecommissionVolumes,
  findPoolGeometry,
  formatPoolStripeGeometry,
  formatVolumesSpec,
  normalizePoolConfigCheckReport,
  normalizePoolHotReloadOutcome,
  normalizePoolMaintenanceStatus,
  normalizePoolPreflightReport,
} from "../../lib/pool-operations"

test("normalizePoolMaintenanceStatus normalizes active expansion maintenance payload and pendingCommit", () => {
  const status = normalizePoolMaintenanceStatus({
    active: true,
    mode: "expand",
    enteredAt: "2026-11-28T10:00:00Z",
    enteredBy: "rus***min",
    reason: "Add pool 2",
    configLocked: true,
    configFilePath: "/etc/default/rustfs",
    configFileExists: true,
    configFileLocked: true,
    baselineConfigSha256: "aaa",
    currentConfigSha256: "bbb",
    configFileChanged: true,
    lockedVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}"],
    activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}"],
    activePools: [
      {
        poolIndex: 0,
        cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}",
        setCount: 1,
        drivesPerSet: 16,
        parityDrives: 4,
        dataDrives: 12,
        endpointCount: 16,
        localEndpointCount: 4,
        hosts: ["node1:9000", "node2:9000", "node3:9000", "node4:9000"],
        decommissioned: false,
        decommissionComplete: false,
        unresolvedEntries: 0,
        hostFailureRisk: false,
      },
    ],
    activePoolCount: 1,
    topologyGeneration: 1,
    deploymentId: "11111111-1111-1111-1111-111111111111",
    processPid: 4242,
    lastError: "peer node3 timed out",
    canExitMaintenance: true,
    readyForHotReload: true,
    pending_commit: {
      target_generation: 2,
      target_volumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
      mode: "expand",
      unacknowledged_peers: ["node3:9000"],
      started_at: "2026-11-28T10:02:00Z",
    },
    peers: [
      {
        endpoint: "node1:9000",
        isLocal: true,
        reachable: true,
        maintenanceActive: true,
        topologyGeneration: 1,
      },
    ],
  })

  assert.equal(status.active, true)
  assert.equal(status.mode, "expand")
  assert.equal(status.enteredBy, "rus***min")
  assert.equal(status.reason, "Add pool 2")
  assert.equal(status.lastError, "peer node3 timed out")
  assert.equal(status.configLocked, true)
  assert.equal(status.configFileChanged, true)
  assert.equal(status.processPid, 4242)
  assert.equal(status.activePools.length, 1)
  assert.equal(status.activePools[0].drivesPerSet, 16)
  assert.equal(status.peers.length, 1)
  assert.equal(status.readyForHotReload, true)
  assert.deepEqual(status.pendingCommit, {
    targetGeneration: 2,
    targetVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
    mode: "expand",
    unacknowledgedPeers: ["node3:9000"],
    startedAt: "2026-11-28T10:02:00Z",
  })
})

test("normalizePoolConfigCheckReport and normalizePoolPreflightReport preserve formatsReady, diskProbe, and diagnostics", () => {
  const preflight = normalizePoolPreflightReport({
    ready: false,
    canExitMaintenance: false,
    readyForHotReload: false,
    checkedAt: "2026-11-28T10:05:00Z",
    maintenanceActive: true,
    configCheck: {
      valid: true,
      canExitMaintenance: true,
      checkedAt: "2026-11-28T10:05:00Z",
      source: "inline_volumes_spec",
      mode: "decommission",
      transitionKind: "decommission",
      candidateVolumes: ["https://node{5...8}:9000/data/rustfs{1...8}"],
      diff: {
        kind: "decommission",
        currentPools: [],
        targetPools: [
          {
            poolIndex: 0,
            cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}",
            setCount: 2,
            drivesPerSet: 16,
            parityDrives: 4,
            dataDrives: 12,
            endpointCount: 32,
            localEndpointCount: 0,
            hosts: ["node5:9000"],
          },
        ],
        addedPools: [],
        removedPools: [
          {
            poolIndex: 0,
            cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}",
            setCount: 1,
            drivesPerSet: 16,
            parityDrives: 4,
            dataDrives: 12,
            endpointCount: 16,
            localEndpointCount: 4,
            hosts: ["node1:9000"],
          },
        ],
        retainedPools: [{ poolIndex: 1, cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}" }],
        errors: [],
        warnings: ["surviving pool re-indexed"],
      },
      checks: [
        {
          id: "erasure_stripes",
          category: "stripe",
          title: "Erasure Stripes",
          status: "warn",
          summary: "Stripes verified with warning",
          remediation: "Review parity",
          details: ["pool 0 -> EC:12+4"],
        },
      ],
      errors: [],
      warnings: [],
      summary: "Config check passed",
    },
    disk_probe: {
      ok: false,
      disks: [
        {
          pool_index: 1,
          endpoint: "https://node5:9000/data/rustfs1",
          host: "node5:9000",
          is_local: false,
          reachable: false,
          format_state: "unformatted",
          total_bytes: 0,
          free_bytes: 0,
          free_inodes: 0,
          fs_type: "xfs",
          error: "mount missing",
        },
      ],
      errors: ["disk probe failed on node5"],
      warnings: [],
    },
    nodes: [
      {
        endpoint: "node1:9000",
        isLocal: true,
        reachable: true,
        formats_ready: true,
        configMatches: true,
        clockSkewMs: 2,
        rlimitNofileSoft: 1048576,
      },
      {
        endpoint: "node5:9000",
        isLocal: false,
        reachable: false,
        formats_ready: false,
        error: "connection refused",
      },
    ],
    checks: [
      {
        id: "disk_format_probe",
        category: "disks",
        title: "Disk Health",
        status: "fail",
        summary: "Drive unreachable",
        details: ["https://node5:9000/data/rustfs1: mount missing"],
      },
    ],
    errors: ["node5 unreachable"],
    warnings: [],
    summary: "Preflight blocked",
  })

  assert.equal(preflight.readyForHotReload, false)
  assert.equal(preflight.configCheck.transitionKind, "decommission")
  assert.equal(preflight.configCheck.diff?.removedPools.length, 1)
  assert.equal(preflight.nodes[0].formatsReady, true)
  assert.equal(preflight.nodes[1].formatsReady, false)
  assert.equal(preflight.nodes[1].configMatches, undefined)
  assert.equal(preflight.nodes[1].error, "connection refused")
  assert.equal(preflight.diskProbe?.ok, false)
  assert.equal(preflight.diskProbe?.disks[0].error, "mount missing")
  assert.deepEqual(preflight.checks[0].details, ["https://node5:9000/data/rustfs1: mount missing"])

  const checkOnly = normalizePoolConfigCheckReport({ valid: false, transitionKind: "invalid", errors: ["bad spec"] })
  assert.equal(checkOnly.valid, false)
  assert.equal(checkOnly.transitionKind, "invalid")
  assert.deepEqual(checkOnly.errors, ["bad spec"])
})

test("normalizePoolHotReloadOutcome and deriveSuggestedDecommissionVolumes handle partial failure and multi-arg pools", () => {
  const outcome = normalizePoolHotReloadOutcome({
    reloaded: true,
    aborted: false,
    maintenanceExited: false,
    zeroDowntime: true,
    processPid: 4242,
    previousGeneration: 1,
    newGeneration: 2,
    previousPoolCount: 1,
    newPoolCount: 2,
    transitionKind: "expand",
    activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
    activePools: [],
    peerResults: [
      { endpoint: "node1:9000", isLocal: true, success: true, generation: 2 },
      { endpoint: "node2:9000", isLocal: false, success: false, error: "RPC deadline exceeded" },
    ],
    message: "Partial commit: 1 peer unacknowledged",
    completedAt: "2026-11-28T10:10:00Z",
  })

  assert.equal(outcome.reloaded, true)
  assert.equal(outcome.maintenanceExited, false)
  assert.equal(outcome.peerResults.filter((p) => !p.success).length, 1)
  assert.equal(outcome.peerResults[1].error, "RPC deadline exceeded")

  const statusWithPools = normalizePoolMaintenanceStatus({
    active: true,
    activeVolumes: ["https://node1:9000/d1", "https://node2:9000/d1", "https://node{5...8}:9000/data/rustfs{1...8}"],
    activePools: [
      {
        poolIndex: 0,
        cmdLine: "https://node1:9000/d1 https://node2:9000/d1",
        decommissionComplete: true,
      },
      {
        poolIndex: 1,
        cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}",
        decommissionComplete: false,
      },
    ],
  })

  assert.equal(deriveSuggestedDecommissionVolumes(statusWithPools, []), "https://node{5...8}:9000/data/rustfs{1...8}")

  const remaining = buildSuggestedDecommissionVolumes(outcome.activeVolumes, [
    "https://node{1...4}:9000/data/rustfs{1...4}",
  ])
  assert.equal(remaining, "https://node{5...8}:9000/data/rustfs{1...8}")
  assert.equal(formatVolumesSpec([" a ", "", "b"]), "a b")
})

test("formatPoolStripeGeometry and findPoolGeometry format actual multi-set and single-set pool stripes", () => {
  const activePools = [
    {
      poolIndex: 0,
      cmdLine: "http://n{1...4}:9000/data/rustfs{1...4}",
      setCount: 1,
      drivesPerSet: 16,
      dataDrives: 12,
      parityDrives: 4,
      endpointCount: 16,
      localEndpointCount: 4,
      hosts: ["n1:9000", "n2:9000", "n3:9000", "n4:9000"],
      decommissioned: false,
      decommissionComplete: false,
      unresolvedEntries: 0,
      hostFailureRisk: false,
    },
    {
      poolIndex: 1,
      cmdLine: "http://n{5...8}:9000/data/rustfs{1...8}",
      setCount: 2,
      drivesPerSet: 16,
      dataDrives: 12,
      parityDrives: 4,
      endpointCount: 32,
      localEndpointCount: 0,
      hosts: ["n5:9000", "n6:9000", "n7:9000", "n8:9000"],
      decommissioned: false,
      decommissionComplete: false,
      unresolvedEntries: 0,
      hostFailureRisk: false,
    },
  ]

  const byCmd = findPoolGeometry({ id: "99", name: "http://n{5...8}:9000/data/rustfs{1...8}" }, activePools)
  assert.equal(formatPoolStripeGeometry(byCmd), "2 x 16 (EC:12+4)")

  const byIndex = findPoolGeometry({ id: "0", name: "Pool 0" }, activePools)
  assert.equal(formatPoolStripeGeometry(byIndex), "1 x 16 (EC:12+4)")

  assert.equal(formatPoolStripeGeometry(undefined), "--")
  assert.equal(formatPoolStripeGeometry({ setCount: 0, drivesPerSet: 0, dataDrives: 0, parityDrives: 0 }), "--")
})
