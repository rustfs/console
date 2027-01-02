"use client"

import { usePermissions } from "@/hooks/use-permissions"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAlertLine, RiPauseCircleLine, RiPlayCircleLine, RiRefreshLine } from "@remixicon/react"
import { PoolReadBoundary } from "@/components/pools/operation-snapshot"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { PoolsOverviewCard } from "@/components/pools/overview"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { usePoolOperations } from "@/hooks/use-pool-operations"
import {
  findPoolGeometry,
  formatPoolStripeGeometry,
  type PoolMaintenanceStatus,
  type PoolSummary,
  type PoolsOverview,
  type RebalanceDisplayState,
  type RebalanceStatus,
} from "@/lib/pool-operations"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatInteger } from "@/lib/functions"
import { cn } from "@/lib/utils"

const POLL_MS = 5000

function formatDuration(seconds?: number) {
  if (seconds === undefined) return "--"
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainSeconds = seconds % 60
  if (minutes < 60) return `${minutes}m ${remainSeconds}s`
  const hours = Math.floor(minutes / 60)
  return `${hours}h ${minutes % 60}m`
}

function shouldPoll(state: RebalanceDisplayState) {
  return ["starting", "running", "stopping"].includes(state)
}

function formatNumberValue(value?: number) {
  return formatInteger(value)
}

function isFailedRebalancePool(pool: PoolSummary) {
  return ["failed", "error"].includes(pool.rebalanceStatus.trim().toLowerCase())
}

function formatCleanupWarnings(pool: PoolSummary) {
  const warnings = pool.cleanupWarnings
  if (!warnings.present && !warnings.count) return "--"

  const context = [warnings.lastBucket, warnings.lastObject].filter(Boolean).join("/")
  return context ? `${warnings.count} (${context})` : String(warnings.count)
}

export default function RebalancePage() {
  return (
    <PoolReadBoundary mode="rebalance">
      <NativeRebalancePage />
    </PoolReadBoundary>
  )
}

function NativeRebalancePage() {
  const { t } = useTranslation()
  const { canAccessPath, checkAction } = usePermissions()
  const readPools = canAccessPath("/pool-expand")
  const formatBytes = useFormatBytes()
  const dialog = useDialog()
  const message = useMessage()
  const { getRebalanceViewModel, getMaintenanceStatus, startRebalance, stopRebalance } = usePoolOperations()
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [dataReady, setDataReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [maintenanceStatus, setMaintenanceStatus] = useState<PoolMaintenanceStatus | null>(null)
  const [maintenanceError, setMaintenanceError] = useState<string | null>(null)
  const [poolData, setOverview] = useState<PoolsOverview | null>(null)
  const overview = useMemo<PoolsOverview>(
    () =>
      (readPools && poolData) || {
        pools: [] as PoolSummary[],
        totalCapacity: 0,
        totalUsedCapacity: 0,
        totalAvailableCapacity: 0,
        poolCount: 0,
        supportState: "unsupported" as const,
      },
    [readPools, poolData],
  )
  const [status, setStatus] = useState<RebalanceStatus | null>(null)
  const [displayState, setDisplayState] = useState<RebalanceDisplayState>("idle")
  const pollRef = useRef<number | null>(null)
  const requestVersionRef = useRef(0)
  const mutationRef = useRef(false)
  const mountedRef = useRef(true)
  const displayStateRef = useRef<RebalanceDisplayState>("idle")
  const interactionLockedRef = useRef(true)
  const maintenanceConfirmedInactiveRef = useRef(false)

  const clearPoll = () => {
    if (pollRef.current) {
      window.clearTimeout(pollRef.current)
      pollRef.current = null
    }
  }

  const loadData = useCallback(
    async (showSpinner = true) => {
      const requestId = ++requestVersionRef.current
      if (showSpinner) setLoading(true)
      else setRefreshing(true)
      setError(null)
      try {
        const [viewResult, maintenanceResult] = await Promise.allSettled([
          getRebalanceViewModel(readPools),
          readPools ? getMaintenanceStatus() : Promise.reject(new Error(t("Access Denied"))),
        ])
        if (!mountedRef.current || requestId !== requestVersionRef.current) return false
        if (viewResult.status === "rejected") {
          throw viewResult.reason
        }
        const view = viewResult.value
        setOverview(view.overview)
        setStatus(view.status)
        setDisplayState(view.displayState)
        displayStateRef.current = view.displayState
        if (maintenanceResult.status === "fulfilled") {
          setMaintenanceStatus(maintenanceResult.value)
          setMaintenanceError(null)
          maintenanceConfirmedInactiveRef.current = !maintenanceResult.value.active
        } else {
          if (!readPools) setMaintenanceStatus(null)
          setMaintenanceError(
            maintenanceResult.reason instanceof Error
              ? maintenanceResult.reason.message
              : t("Failed to load maintenance status"),
          )
          maintenanceConfirmedInactiveRef.current = false
        }
        setDataReady(true)
        return true
      } catch (loadError) {
        if (!mountedRef.current || requestId !== requestVersionRef.current) return false
        setError((loadError as Error).message || t("Load Failed"))
        setDataReady(false)
        maintenanceConfirmedInactiveRef.current = false
        return false
      } finally {
        if (mountedRef.current && requestId === requestVersionRef.current) {
          if (showSpinner) setLoading(false)
          else setRefreshing(false)
        }
      }
    },
    [getMaintenanceStatus, getRebalanceViewModel, readPools, t],
  )

  useEffect(() => {
    mountedRef.current = true
    void loadData()
    return () => {
      mountedRef.current = false
      requestVersionRef.current += 1
      clearPoll()
    }
  }, [loadData])

  useEffect(() => {
    displayStateRef.current = displayState
  }, [displayState])

  useEffect(() => {
    clearPoll()
    if (!dataReady || !shouldPoll(displayState)) return
    let cancelled = false

    const scheduleNextPoll = async () => {
      const succeeded = await loadData(false)
      if (!cancelled && succeeded && shouldPoll(displayStateRef.current)) {
        pollRef.current = window.setTimeout(() => void scheduleNextPoll(), POLL_MS)
      }
    }

    pollRef.current = window.setTimeout(() => void scheduleNextPoll(), POLL_MS)
    return () => {
      cancelled = true
      clearPoll()
    }
  }, [dataReady, displayState, loadData])

  const interactionLocked = loading || refreshing || submitting || Boolean(error) || !dataReady
  const maintenanceActive = Boolean(maintenanceStatus?.active)
  const maintenanceConfirmedInactive = Boolean(maintenanceStatus && !maintenanceStatus.active && !maintenanceError)
  const activePoolGeometries = maintenanceStatus?.activePools ?? []
  const decommissionBlockingRebalance = overview.pools.some(
    (pool) =>
      pool.status.trim().toLowerCase() === "decommissioning" ||
      ["decommissioning", "queued", "running"].includes(pool.decommissionStatus.trim().toLowerCase()),
  )
  const canStart =
    !interactionLocked &&
    readPools &&
    !!poolData &&
    maintenanceConfirmedInactive &&
    overview.supportState === "supported" &&
    overview.pools.filter((pool) => pool.status.trim().toLowerCase() === "active").length > 1 &&
    !decommissionBlockingRebalance &&
    ["idle", "completed", "failed", "stopped"].includes(displayState)
  const canStop = !interactionLocked && ["starting", "running"].includes(displayState)
  const showStop = ["starting", "running", "stopping"].includes(displayState)

  useEffect(() => {
    interactionLockedRef.current = interactionLocked
  }, [interactionLocked])

  useEffect(() => {
    maintenanceConfirmedInactiveRef.current = maintenanceConfirmedInactive
  }, [maintenanceConfirmedInactive])

  const handleStart = async () => {
    if (mutationRef.current) return
    if (interactionLockedRef.current || !maintenanceConfirmedInactiveRef.current) return
    mutationRef.current = true
    requestVersionRef.current += 1
    setSubmitting(true)
    setError(null)
    setActionError(null)
    try {
      if (!(await checkAction("admin:Rebalance"))) throw new Error(t("Access Denied"))
      if (!mountedRef.current) return
      const nextStatus = await startRebalance()
      if (!mountedRef.current) return
      setStatus(nextStatus)
      setDisplayState("starting")
      displayStateRef.current = "starting"
      message.success(t("Rebalance started"))
      await loadData(false)
    } catch (startError) {
      const errorMessage = (startError as Error).message || t("Failed to start rebalance")
      if (mountedRef.current) setActionError(errorMessage)
      message.error(errorMessage)
    } finally {
      mutationRef.current = false
      if (mountedRef.current) setSubmitting(false)
    }
  }

  const handleStop = () => {
    dialog.warning({
      title: t("Stop rebalance"),
      content: t("Are you sure you want to stop the current rebalance operation?"),
      positiveText: t("Stop rebalance"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        if (mutationRef.current) return
        if (interactionLockedRef.current || !["starting", "running"].includes(displayStateRef.current)) return
        mutationRef.current = true
        requestVersionRef.current += 1
        setSubmitting(true)
        setError(null)
        setActionError(null)
        try {
          if (!(await checkAction("admin:Rebalance"))) throw new Error(t("Access Denied"))
          if (!mountedRef.current) return
          const nextStatus = await stopRebalance()
          if (!mountedRef.current) return
          if (nextStatus) setStatus(nextStatus)
          setDisplayState("stopping")
          displayStateRef.current = "stopping"
          message.success(t("Rebalance stop requested"))
          await loadData(false)
        } catch (stopError) {
          const errorMessage = (stopError as Error).message || t("Failed to stop rebalance")
          if (mountedRef.current) setActionError(errorMessage)
          message.error(errorMessage)
        } finally {
          mutationRef.current = false
          if (mountedRef.current) setSubmitting(false)
        }
      },
    })
  }

  const statusLabel = useMemo(() => {
    if (!dataReady || error) return t("Unknown")
    switch (displayState) {
      case "unsupported":
        return t("Unsupported")
      case "idle":
        return t("Idle")
      case "starting":
        return t("Starting")
      case "running":
        return t("Running")
      case "stopping":
        return t("Stopping")
      case "completed":
        return t("Completed Status")
      case "failed":
        return t("Failed Status")
      case "stopped":
        return t("Stopped")
      default:
        return t("Unknown")
    }
  }, [dataReady, displayState, error, t])

  const pools = useMemo(() => {
    if (!readPools || !poolData) return status?.pools ?? []
    const statusPools = new Map((status?.pools ?? []).map((pool) => [pool.id, pool]))
    return overview.pools.map((pool) => {
      const statusPool = statusPools.get(pool.id)
      if (!statusPool) return pool
      return {
        ...pool,
        rebalanceStatus: statusPool.rebalanceStatus || statusPool.status || pool.rebalanceStatus,
        progress: statusPool.progress,
        cleanupWarnings: statusPool.cleanupWarnings,
      }
    })
  }, [overview.pools, status?.pools, readPools, poolData])
  const actions = showStop ? (
    <Button variant="outline" onClick={handleStop} disabled={!canStop}>
      {submitting ? <Spinner className="me-2 size-4" /> : <RiPauseCircleLine className="me-2 size-4" aria-hidden />}
      {t("Stop rebalance")}
    </Button>
  ) : (
    <Button onClick={handleStart} disabled={!canStart}>
      {submitting ? <Spinner className="me-2 size-4" /> : <RiPlayCircleLine className="me-2 size-4" aria-hidden />}
      {t("Start Rebalance")}
    </Button>
  )
  const initialLoading = loading && !dataReady && !error

  return (
    <Page>
      <PageHeader
        actions={
          <>
            <Button variant="outline" onClick={() => void loadData()} disabled={loading || refreshing || submitting}>
              {loading || refreshing ? (
                <Spinner className="me-2 size-4" />
              ) : (
                <RiRefreshLine className="me-2 size-4" aria-hidden />
              )}
              {t("Sync")}
            </Button>
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Rebalance")}</h1>
      </PageHeader>

      <div className="space-y-6">
        {error ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Load Failed")}</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span className="break-words">{error}</span>
              <Button type="button" variant="outline" size="sm" onClick={() => void loadData()}>
                <RiRefreshLine className="size-4" aria-hidden />
                {t("Refresh")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {actionError ? (
          <Alert variant="destructive">
            <RiAlertLine className="size-4" aria-hidden />
            <AlertTitle>{t("Operation Failed")}</AlertTitle>
            <AlertDescription className="break-words">{actionError}</AlertDescription>
          </Alert>
        ) : null}

        {initialLoading ? (
          <div className="flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground" role="status">
            <Spinner className="size-5" aria-hidden />
            {t("Loading…")}
          </div>
        ) : dataReady || overview.pools.length ? (
          <>
            {readPools && poolData ? (
              <PoolsOverviewCard overview={overview} operationLabel={t("Rebalance")} actions={actions} />
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-3 border bg-card p-4">
                <p className="text-sm text-muted-foreground">
                  {t("Pool overview unavailable. Starting a rebalance requires a verified pool and maintenance state.")}
                </p>
                {actions}
              </div>
            )}

            {dataReady && readPools && poolData && overview.supportState === "unsupported" ? (
              <Alert>
                <AlertTitle>{t("Single pool rebalance is not supported")}</AlertTitle>
                <AlertDescription>{t("Rebalance requires more than one pool in the cluster.")}</AlertDescription>
              </Alert>
            ) : null}

            {dataReady && maintenanceActive ? (
              <Alert variant="destructive">
                <RiAlertLine className="size-4" aria-hidden />
                <AlertTitle>{t("Cluster maintenance mode is active")}</AlertTitle>
                <AlertDescription>
                  {t("Complete or abort cluster maintenance mode before starting rebalance.")}
                </AlertDescription>
              </Alert>
            ) : null}

            {dataReady && readPools && maintenanceError ? (
              <Alert variant="destructive">
                <RiAlertLine className="size-4" aria-hidden />
                <AlertTitle>{t("Maintenance Status Unavailable")}</AlertTitle>
                <AlertDescription className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <span className="break-words">{maintenanceError}</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void loadData(false)}
                    disabled={loading || refreshing || submitting}
                  >
                    <RiRefreshLine className="size-4" aria-hidden />
                    {t("Refresh")}
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            {dataReady && decommissionBlockingRebalance ? (
              <Alert>
                <RiAlertLine className="size-4" aria-hidden />
                <AlertTitle>{t("Pool decommission is in progress")}</AlertTitle>
                <AlertDescription>
                  {t("Wait for pool decommission to finish before starting rebalance.")}
                </AlertDescription>
              </Alert>
            ) : null}

            {dataReady && displayState === "failed" && status?.message ? (
              <Alert variant="destructive">
                <RiAlertLine className="size-4" aria-hidden />
                <AlertTitle>{t("Failed Status")}</AlertTitle>
                <AlertDescription className="break-words">{status.message}</AlertDescription>
              </Alert>
            ) : null}

            <Card className="configuration-panel" aria-busy={refreshing || submitting}>
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="space-y-1">
                  <CardTitle>{t("Current Rebalance Status")}</CardTitle>
                  <p className="text-sm text-muted-foreground">
                    {t("Track overall rebalance progress and pool-by-pool movement.")}
                  </p>
                </div>
                <Badge
                  variant={
                    displayState === "failed" ? "destructive" : displayState === "completed" ? "default" : "secondary"
                  }
                >
                  {statusLabel}
                </Badge>
              </CardHeader>
              <CardContent className="space-y-6">
                {loading && !overview.pools.length ? (
                  <div className="flex items-center justify-center py-10">
                    <Spinner className="size-8 text-muted-foreground" />
                  </div>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                      <div>
                        <p className="text-xs text-muted-foreground">{t("Progress")}</p>
                        <p className="font-heading text-5xl font-semibold tabular-nums">
                          {Math.round(status?.progressPercent ?? 0)}%
                        </p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">{t("Bytes Moved")}</p>
                        <p className="text-sm font-medium">{formatBytes(status?.totals?.bytes)}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">{t("Elapsed")}</p>
                        <p className="text-sm font-medium">{formatDuration(status?.totals?.elapsed)}</p>
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground">{t("ETA")}</p>
                        <p className="text-sm font-medium">{formatDuration(status?.totals?.eta)}</p>
                      </div>
                    </div>

                    <Progress
                      value={status?.progressPercent ?? 0}
                      className="h-3"
                      aria-label={`${t("Rebalance")} ${t("Progress")}`}
                    />

                    <div className="space-y-3 md:hidden">
                      {pools.map((pool) => {
                        const geometry = findPoolGeometry(pool, activePoolGeometries)
                        return (
                          <div
                            key={pool.id}
                            className={cn(
                              "space-y-3 border p-3",
                              isFailedRebalancePool(pool) && "border-destructive/40",
                            )}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <p className="min-w-0 break-all text-sm font-medium">{pool.name}</p>
                              <Badge variant={isFailedRebalancePool(pool) ? "destructive" : "secondary"}>
                                {pool.rebalanceStatus || "--"}
                              </Badge>
                            </div>
                            <div className="text-xs tabular-nums text-muted-foreground">
                              {t("Erasure Stripe Geometry")}: {formatPoolStripeGeometry(geometry)}
                            </div>
                            <div className="grid grid-cols-2 gap-3 text-sm">
                              <div>
                                <p className="text-xs text-muted-foreground">{t("Used Capacity")}</p>
                                <p className="tabular-nums">{formatBytes(pool.used)}</p>
                              </div>
                              <div>
                                <p className="text-xs text-muted-foreground">{t("Bytes Moved")}</p>
                                <p className="tabular-nums">{formatBytes(pool.progress.bytes)}</p>
                              </div>
                              <div>
                                <p className="text-xs text-muted-foreground">{t("Objects")}</p>
                                <p className="tabular-nums">{formatNumberValue(pool.progress.objects)}</p>
                              </div>
                              <div>
                                <p className="text-xs text-muted-foreground">{t("Versions")}</p>
                                <p className="tabular-nums">{formatNumberValue(pool.progress.versions)}</p>
                              </div>
                            </div>
                            {pool.cleanupWarnings.count > 0 ? (
                              <p className="text-xs text-amber-700 dark:text-amber-300">
                                {t("Cleanup Warnings")}: {pool.cleanupWarnings.count}
                              </p>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>

                    <div className="hidden md:block">
                      <Table>
                        <TableCaption className="sr-only">{t("Current Rebalance Status")}</TableCaption>
                        <TableHeader>
                          <TableRow>
                            <TableHead scope="col">{t("Pool")}</TableHead>
                            <TableHead scope="col">{t("Status")}</TableHead>
                            <TableHead scope="col">{t("Erasure Stripe Geometry")}</TableHead>
                            <TableHead scope="col">{t("Used Capacity")}</TableHead>
                            <TableHead scope="col">{t("Bytes Moved")}</TableHead>
                            <TableHead scope="col">{t("Objects")}</TableHead>
                            <TableHead scope="col">{t("Cleanup Warnings")}</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {pools.length === 0 ? (
                            <TableRow>
                              <TableCell colSpan={7} className="text-center text-muted-foreground">
                                {t("No Data")}
                              </TableCell>
                            </TableRow>
                          ) : (
                            pools.map((pool) => {
                              const geometry = findPoolGeometry(pool, activePoolGeometries)
                              return (
                                <TableRow
                                  key={pool.id}
                                  className={cn(
                                    isFailedRebalancePool(pool) && "bg-destructive/15 hover:bg-destructive/20",
                                  )}
                                >
                                  <TableHead scope="row" className="max-w-[28rem] whitespace-normal">
                                    <span className="break-all font-medium">{pool.name}</span>
                                  </TableHead>
                                  <TableCell>
                                    <Badge variant={isFailedRebalancePool(pool) ? "destructive" : "secondary"}>
                                      {pool.rebalanceStatus || "--"}
                                    </Badge>
                                  </TableCell>
                                  <TableCell className="tabular-nums text-xs">
                                    {formatPoolStripeGeometry(geometry)}
                                  </TableCell>
                                  <TableCell>{formatBytes(pool.used)}</TableCell>
                                  <TableCell>{formatBytes(pool.progress.bytes)}</TableCell>
                                  <TableCell>
                                    {formatNumberValue(pool.progress.objects)} /{" "}
                                    {formatNumberValue(pool.progress.versions)}
                                  </TableCell>
                                  <TableCell>
                                    {pool.cleanupWarnings.count > 0 ? (
                                      <Badge
                                        variant="secondary"
                                        className="bg-amber-100 text-amber-900 hover:bg-amber-100"
                                        title={formatCleanupWarnings(pool)}
                                      >
                                        {pool.cleanupWarnings.count}
                                      </Badge>
                                    ) : (
                                      formatCleanupWarnings(pool)
                                    )}
                                  </TableCell>
                                </TableRow>
                              )
                            })
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          </>
        ) : null}
      </div>
    </Page>
  )
}
