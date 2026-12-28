export const poolName = "pools/" + "a".repeat(64)
export const poolRow = {
  name: poolName,
  state: "CONFIGURED",
  etag: '"layout"',
  stripeWidth: 4,
  erasureSets: 1,
  standardParity: 2,
  rrsParity: 1,
}
export const windowStatus = {
  name: "poolMaintenance",
  pools: [poolName],
  active: true,
  mode: "EXPAND",
  owner: "a***",
  pendingCommit: true,
  etag: '"window"',
}
export const availablePoolSection = { state: "AVAILABLE" }
export const poolOverview = {
  snapshotEtag: '"topology"',
  pools: [poolRow],
  maintenanceStatus: { ...availablePoolSection, etag: windowStatus.etag },
  maintenance: windowStatus,
  decommissionStatus: availablePoolSection,
  rebalanceStatus: { state: "PERMISSION_DENIED" },
}
export const fileMethods = [
  "ListPools",
  "EnterPoolMaintenance",
  "ExitPoolMaintenance",
  "CheckPoolConfig",
  "PreflightPoolReload",
  "ReloadPools",
  "GetOperation",
]
export const fileOffer = {
  name: "apiCapabilities",
  apiVersion: "v5",
  methods: fileMethods,
  supportedViews: [{ method: "ListPools", views: ["BASIC", "OPERATIONS"] }],
}
export const idle = { name: "poolMaintenance", pools: [], active: false, pendingCommit: false, etag: '"before"' }
export const lock = { ...windowStatus, controlProtocol: "V5", pendingCommit: false, maintenanceId: "1".repeat(64) }
export const filePage = (maintenance: typeof idle | typeof lock | typeof windowStatus) => ({
  ...poolOverview,
  maintenance,
  maintenanceStatus: { state: "AVAILABLE", etag: maintenance.etag },
})
export const checkedFile = {
  valid: true,
  issues: [],
  etag: poolOverview.snapshotEtag,
  candidateVolumes: ["first", "new"],
  changes: [{ field: "config.pools[1]", reason: "ADD_POOL" }],
}
export const filePlan = { ...checkedFile, planId: "sealed", expireTime: "2099-01-01T00:00:00Z" }
export const reloadId = "78c31056-471b-4d34-ac7d-104d4c3fc3cd"
export const reloadName = "operations/reload-pools-" + reloadId
export const runningReload = { name: reloadName, done: false, metadata: { target: "storage", state: "RUNNING" } }
export const completedReload = {
  name: reloadName,
  done: true,
  metadata: { target: "storage", state: "SUCCEEDED" },
  response: { name: "storage", totalSets: [1, 1], totalDrivesPerSet: [4, 4] },
}
