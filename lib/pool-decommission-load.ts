import type { DecommissionInfo, PoolMaintenanceStatus, PoolsOverview, RebalanceStatus } from "@/lib/pool-operations"

interface PoolDecommissionLoaders {
  getPoolsOverview: () => Promise<PoolsOverview>
  getRebalanceStatus: () => Promise<RebalanceStatus | null>
  getDecommissionStatuses: () => Promise<DecommissionInfo[]>
  getMaintenanceStatus?: () => Promise<PoolMaintenanceStatus>
}

export async function loadPoolDecommissionData({
  getPoolsOverview,
  getRebalanceStatus,
  getDecommissionStatuses,
  getMaintenanceStatus,
}: PoolDecommissionLoaders) {
  const overview = await getPoolsOverview()
  const [rebalanceResult, decommissionResult, maintenanceResult] = await Promise.allSettled([
    getRebalanceStatus(),
    overview.supportState === "supported" ? getDecommissionStatuses() : Promise.resolve([]),
    getMaintenanceStatus ? getMaintenanceStatus() : Promise.resolve(null),
  ])

  if (decommissionResult.status === "rejected") throw decommissionResult.reason

  return {
    overview,
    rebalanceResult,
    decommissionStatuses: decommissionResult.value,
    maintenanceStatus: maintenanceResult.status === "fulfilled" ? maintenanceResult.value : null,
  }
}
