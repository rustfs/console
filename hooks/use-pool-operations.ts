"use client"

import { useCallback } from "react"
import { useApi } from "@/contexts/api-context"
import {
  deriveDecommissionDisplayState,
  deriveRebalanceDisplayState,
  isRebalanceNotStartedError,
  normalizeDecommissionInfo,
  normalizeDecommissionStatus,
  normalizePoolConfigCheckReport,
  normalizePoolHotReloadOutcome,
  normalizePoolMaintenanceStatus,
  normalizePoolPreflightReport,
  normalizePoolsOverview,
  normalizeRebalanceStatus,
  type DecommissionDisplayState,
  type DecommissionInfo,
  type EnterMaintenancePayload,
  type ExitMaintenancePayload,
  type PoolConfigCheckPayload,
  type PoolConfigCheckReport,
  type PoolHotReloadOutcome,
  type PoolMaintenanceStatus,
  type PoolPreflightPayload,
  type PoolPreflightReport,
  type PoolReloadPayload,
  type PoolsOverview,
  type RebalanceDisplayState,
  type RebalanceStatus,
} from "@/lib/pool-operations"

export interface RebalanceViewModel {
  overview: PoolsOverview | null
  status: RebalanceStatus | null
  displayState: RebalanceDisplayState
}

export interface DecommissionViewModel {
  overview: PoolsOverview
  status: DecommissionInfo | null
  rebalanceState: RebalanceDisplayState
  displayState: DecommissionDisplayState
}

export function hasStatusBody(value: unknown): boolean {
  return Boolean(
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value as Record<string, unknown>).length > 0,
  )
}

export function usePoolOperations() {
  const api = useApi()

  const getPoolsOverview = useCallback(async () => {
    const response = await api.get("/pools/list", { suppress403Redirect: true })
    return normalizePoolsOverview(response)
  }, [api])

  const getRebalanceStatus = useCallback(async () => {
    try {
      const response = await api.get("/rebalance/status", { suppress403Redirect: true })
      return normalizeRebalanceStatus(response)
    } catch (error) {
      if (isRebalanceNotStartedError(error)) {
        return normalizeRebalanceStatus({ status: "idle" })
      }
      throw error
    }
  }, [api])

  const startRebalance = useCallback(async () => {
    const response = await api.post("/rebalance/start", {}, { suppress403Redirect: true })
    return normalizeRebalanceStatus(response)
  }, [api])

  const stopRebalance = useCallback(async () => {
    const response = await api.post("/rebalance/stop", {}, { suppress403Redirect: true })
    return hasStatusBody(response) ? normalizeRebalanceStatus(response) : null
  }, [api])

  const getDecommissionStatus = useCallback(
    async (poolId: string) => {
      const response = await api.get("/decommission/status", {
        suppress403Redirect: true,
        params: {
          pool: poolId,
          "by-id": "true",
        },
      })
      return normalizeDecommissionInfo(response, poolId)
    },
    [api],
  )

  const getDecommissionStatuses = useCallback(async () => {
    const response = await api.get("/decommission/status", { suppress403Redirect: true })
    return normalizeDecommissionStatus(response)
  }, [api])

  const startDecommission = useCallback(
    async (poolId: string) => {
      const response = await api.post(
        `/pools/decommission?pool=${encodeURIComponent(poolId)}&by-id=true`,
        {},
        { suppress403Redirect: true },
      )
      return hasStatusBody(response) ? normalizeDecommissionInfo(response, poolId) : null
    },
    [api],
  )

  const cancelDecommission = useCallback(
    async (poolId: string) => {
      const response = await api.post(
        `/pools/cancel?pool=${encodeURIComponent(poolId)}&by-id=true`,
        {},
        { suppress403Redirect: true },
      )
      return hasStatusBody(response) ? normalizeDecommissionInfo(response, poolId) : null
    },
    [api],
  )

  const clearDecommission = useCallback(
    async (poolId: string) => {
      const response = await api.post(
        `/pools/clear?pool=${encodeURIComponent(poolId)}&by-id=true`,
        {},
        { suppress403Redirect: true },
      )
      return hasStatusBody(response) ? normalizeDecommissionInfo(response, poolId) : null
    },
    [api],
  )

  const getRebalanceViewModel = useCallback(
    async (readPools: boolean): Promise<RebalanceViewModel> => {
      // Reading the task and stopping it do not require topology access.
      const [overview, status] = await Promise.all([
        readPools ? getPoolsOverview().catch(() => null) : null,
        getRebalanceStatus(),
      ])
      return {
        overview,
        status,
        displayState: deriveRebalanceDisplayState(status, overview?.supportState ?? "supported"),
      }
    },
    [getPoolsOverview, getRebalanceStatus],
  )

  const getDecommissionViewModel = useCallback(
    async (poolId?: string, isConfirming = false): Promise<DecommissionViewModel> => {
      const [overview, rebalanceStatus] = await Promise.all([getPoolsOverview(), getRebalanceStatus()])
      const rebalanceState = deriveRebalanceDisplayState(rebalanceStatus, overview.supportState)
      const decommissionStatus = poolId ? await getDecommissionStatus(poolId) : null

      return {
        overview,
        status: decommissionStatus,
        rebalanceState,
        displayState: deriveDecommissionDisplayState(
          decommissionStatus,
          overview.supportState,
          rebalanceState,
          isConfirming,
        ),
      }
    },
    [getDecommissionStatus, getPoolsOverview, getRebalanceStatus],
  )

  const getMaintenanceStatus = useCallback(async (): Promise<PoolMaintenanceStatus> => {
    const response = await api.get("/pools/maintenance/status", { suppress403Redirect: true })
    return normalizePoolMaintenanceStatus(response)
  }, [api])

  const enterMaintenanceMode = useCallback(
    async (payload: EnterMaintenancePayload): Promise<PoolMaintenanceStatus> => {
      const response = await api.post("/pools/maintenance/enter", payload, { suppress403Redirect: true })
      return normalizePoolMaintenanceStatus(response)
    },
    [api],
  )

  const exitMaintenanceMode = useCallback(
    async (payload: ExitMaintenancePayload): Promise<PoolHotReloadOutcome> => {
      const response = await api.post("/pools/maintenance/exit", payload, { suppress403Redirect: true })
      return normalizePoolHotReloadOutcome(response)
    },
    [api],
  )

  const checkPoolConfig = useCallback(
    async (payload: PoolConfigCheckPayload = {}): Promise<PoolConfigCheckReport> => {
      const response = await api.post("/pools/config/check", payload, { suppress403Redirect: true })
      return normalizePoolConfigCheckReport(response)
    },
    [api],
  )

  const preflightPoolReload = useCallback(
    async (payload: PoolPreflightPayload = {}): Promise<PoolPreflightReport> => {
      const response = await api.post("/pools/preflight", payload, { suppress403Redirect: true })
      return normalizePoolPreflightReport(response)
    },
    [api],
  )

  const reloadPools = useCallback(
    async (payload: PoolReloadPayload = {}): Promise<PoolHotReloadOutcome> => {
      const response = await api.post("/pools/reload", payload, { suppress403Redirect: true })
      return normalizePoolHotReloadOutcome(response)
    },
    [api],
  )

  return {
    getPoolsOverview,
    getRebalanceStatus,
    startRebalance,
    stopRebalance,
    getDecommissionStatus,
    getDecommissionStatuses,
    startDecommission,
    cancelDecommission,
    clearDecommission,
    getMaintenanceStatus,
    enterMaintenanceMode,
    exitMaintenanceMode,
    checkPoolConfig,
    preflightPoolReload,
    reloadPools,
    getRebalanceViewModel,
    getDecommissionViewModel,
  }
}
