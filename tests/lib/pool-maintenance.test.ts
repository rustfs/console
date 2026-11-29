import test from "node:test"
import assert from "node:assert/strict"
import {
  buildSuggestedDecommissionVolumes,
  formatVolumesSpec,
  normalizePoolConfigCheckReport,
  normalizePoolHotReloadOutcome,
  normalizePoolMaintenanceStatus,
  normalizePoolPreflightReport,
} from "../../lib/pool-operations"

test("normalizePoolMaintenanceStatus normalizes active expansion maintenance payload", () => {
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
    canExitMaintenance: true,
    readyForHotReload: true,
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
  assert.equal(status.configLocked, true)
  assert.equal(status.configFileChanged, true)
  assert.equal(status.processPid, 4242)
  assert.equal(status.activePools.length, 1)
  assert.equal(status.activePools[0].drivesPerSet, 16)
  assert.equal(status.peers.length, 1)
  assert.equal(status.readyForHotReload, true)
})

test("normalizePoolConfigCheckReport and normalizePoolPreflightReport preserve checks and diff", () => {
  const preflight = normalizePoolPreflightReport({
    ready: true,
    canExitMaintenance: true,
    readyForHotReload: true,
    checkedAt: "2026-11-28T10:05:00Z",
    maintenanceActive: true,
    configCheck: {
      valid: true,
      canExitMaintenance: true,
      checkedAt: "2026-11-28T10:05:00Z",
      source: "inline_volumes_spec",
      mode: "expand",
      transitionKind: "expand",
      candidateVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
      diff: {
        kind: "expand",
        currentPools: [],
        targetPools: [
          {
            poolIndex: 0,
            cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}",
            setCount: 1,
            drivesPerSet: 16,
            parityDrives: 4,
            dataDrives: 12,
            endpointCount: 16,
            localEndpointCount: 4,
            hosts: [],
          },
          {
            poolIndex: 1,
            cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}",
            setCount: 2,
            drivesPerSet: 16,
            parityDrives: 4,
            dataDrives: 12,
            endpointCount: 32,
            localEndpointCount: 0,
            hosts: [],
          },
        ],
        addedPools: [{ poolIndex: 1, cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}" }],
        removedPools: [],
        retainedPools: [{ poolIndex: 0, cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}" }],
        errors: [],
        warnings: [],
      },
      checks: [
        {
          id: "erasure_stripes",
          category: "stripe",
          title: "Erasure Stripes",
          status: "pass",
          summary: "Stripes verified",
        },
      ],
      errors: [],
      warnings: [],
      summary: "Config check passed",
    },
    nodes: [
      {
        endpoint: "node1:9000",
        isLocal: true,
        reachable: true,
        configMatches: true,
        clockSkewMs: 2,
        rlimitNofileSoft: 1048576,
      },
    ],
    checks: [
      {
        id: "disk_format_probe",
        category: "disks",
        title: "Disk Health",
        status: "pass",
        summary: "All drives healthy",
      },
    ],
    errors: [],
    warnings: [],
    summary: "Preflight passed",
  })

  assert.equal(preflight.readyForHotReload, true)
  assert.equal(preflight.configCheck.transitionKind, "expand")
  assert.equal(preflight.configCheck.diff?.addedPools.length, 1)
  assert.equal(preflight.nodes[0].rlimitNofileSoft, 1048576)

  const checkOnly = normalizePoolConfigCheckReport({ valid: false, transitionKind: "invalid", errors: ["bad spec"] })
  assert.equal(checkOnly.valid, false)
  assert.equal(checkOnly.transitionKind, "invalid")
  assert.deepEqual(checkOnly.errors, ["bad spec"])
})

test("normalizePoolHotReloadOutcome and buildSuggestedDecommissionVolumes work end-to-end", () => {
  const outcome = normalizePoolHotReloadOutcome({
    reloaded: true,
    aborted: false,
    maintenanceExited: true,
    zeroDowntime: true,
    processPid: 4242,
    previousGeneration: 1,
    newGeneration: 2,
    previousPoolCount: 1,
    newPoolCount: 2,
    transitionKind: "expand",
    activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
    activePools: [],
    peerResults: [{ endpoint: "node1:9000", isLocal: true, success: true, generation: 2 }],
    message: "Hot reload succeeded",
    completedAt: "2026-11-28T10:10:00Z",
  })

  assert.equal(outcome.reloaded, true)
  assert.equal(outcome.zeroDowntime, true)
  assert.equal(outcome.newPoolCount, 2)
  assert.equal(outcome.newGeneration, 2)

  const remaining = buildSuggestedDecommissionVolumes(outcome.activeVolumes, [
    "https://node{1...4}:9000/data/rustfs{1...4}",
  ])
  assert.equal(remaining, "https://node{5...8}:9000/data/rustfs{1...8}")
  assert.equal(formatVolumesSpec([" a ", "", "b"]), "a b")
})
