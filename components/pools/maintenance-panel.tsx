"use client"

import * as React from "react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  RiAlertLine,
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiErrorWarningLine,
  RiLockLine,
  RiLockUnlockLine,
  RiPlayCircleLine,
  RiRefreshLine,
  RiServerLine,
  RiShieldCheckLine,
} from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { usePoolOperations } from "@/hooks/use-pool-operations"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"
import {
  deriveSuggestedDecommissionVolumes,
  formatPoolStripeGeometry,
  formatVolumesSpec,
  type CheckSeverity,
  type PoolConfigCheckReport,
  type PoolGeometrySummary,
  type PoolHotReloadOutcome,
  type PoolMaintenanceStatus,
  type PoolPreflightReport,
  type PoolReloadMode,
  type TopologyTransitionKind,
  type ValidationCheckItem,
} from "@/lib/pool-operations"

const EMPTY_POOL_NAMES: string[] = []

interface PoolMaintenancePanelProps {
  mode: PoolReloadMode
  completedPoolNames?: string[]
  onReloadCompleted?: () => void
}

type DiffPoolChange = "added" | "retained" | "removed"

interface DiffPoolRow {
  key: string
  pool: PoolGeometrySummary
  change: DiffPoolChange
}

function severityBadgeVariant(severity: CheckSeverity): "default" | "secondary" | "destructive" | "outline" {
  if (severity === "fail") return "destructive"
  if (severity === "warn") return "outline"
  return "default"
}

function severityIcon(severity: CheckSeverity) {
  if (severity === "fail") return <RiCloseCircleLine className="size-4 shrink-0 text-destructive" aria-hidden="true" />
  if (severity === "warn") {
    return <RiErrorWarningLine className="size-4 shrink-0 text-amber-500 dark:text-amber-400" aria-hidden="true" />
  }
  return <RiCheckboxCircleLine className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
}

function formatSeverityLabel(severity: CheckSeverity, t: (key: string) => string) {
  if (severity === "fail") return t("Fail")
  if (severity === "warn") return t("Warning")
  return t("Pass")
}

function formatTransitionKind(kind: TopologyTransitionKind, t: (key: string) => string) {
  switch (kind) {
    case "expand":
      return t("Expansion")
    case "decommission":
      return t("Decommission")
    case "noop":
      return t("No Topology Change")
    default:
      return t("Invalid")
  }
}

function diffChangeBadgeVariant(change: DiffPoolChange): "default" | "secondary" | "destructive" {
  if (change === "added") return "default"
  if (change === "removed") return "destructive"
  return "secondary"
}

function formatDiffChangeLabel(change: DiffPoolChange, t: (key: string) => string) {
  if (change === "added") return t("Added")
  if (change === "removed") return t("Removed")
  return t("Retained")
}

function formatGeometryLabel(pool: PoolGeometrySummary) {
  return formatPoolStripeGeometry(pool)
}

export function PoolMaintenancePanel({
  mode,
  completedPoolNames = EMPTY_POOL_NAMES,
  onReloadCompleted,
}: PoolMaintenancePanelProps) {
  const { t } = useTranslation()
  const dialog = useDialog()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:Decommission" }])
  const canManagePools = canAction("admin:Decommission")

  const { getMaintenanceStatus, enterMaintenanceMode, exitMaintenanceMode, checkPoolConfig, preflightPoolReload } =
    usePoolOperations()

  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<{ title: string; message: string } | null>(null)
  const [status, setStatus] = useState<PoolMaintenanceStatus | null>(null)
  const [reason, setReason] = useState("")
  const [volumesSpec, setVolumesSpec] = useState("")
  const [configReport, setConfigReport] = useState<PoolConfigCheckReport | null>(null)
  const [preflightReport, setPreflightReport] = useState<PoolPreflightReport | null>(null)
  const [reloadOutcome, setReloadOutcome] = useState<PoolHotReloadOutcome | null>(null)

  const initializedSpecRef = useRef(false)
  const userEditedSpecRef = useRef(false)
  const completedPoolNamesRef = useRef(completedPoolNames)
  const tRef = useRef(t)
  const requestVersionRef = useRef(0)
  const mutationRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    completedPoolNamesRef.current = completedPoolNames
  }, [completedPoolNames])

  useEffect(() => {
    tRef.current = t
  }, [t])

  const loadStatus = useCallback(
    async (showSpinner = true) => {
      const requestId = ++requestVersionRef.current
      if (showSpinner) setLoading(true)
      else setRefreshing(true)
      setLoadError(null)
      try {
        const nextStatus = await getMaintenanceStatus()
        if (!mountedRef.current || requestId !== requestVersionRef.current) return
        setStatus(nextStatus)
        if (!initializedSpecRef.current && (nextStatus.activePools.length > 0 || nextStatus.activeVolumes.length > 0)) {
          initializedSpecRef.current = true
          const suggested =
            mode === "decommission" ? deriveSuggestedDecommissionVolumes(nextStatus, completedPoolNamesRef.current) : ""
          setVolumesSpec(suggested || formatVolumesSpec(nextStatus.activeVolumes))
        }
      } catch (err) {
        if (!mountedRef.current || requestId !== requestVersionRef.current) return
        setLoadError(err instanceof Error ? err.message : tRef.current("Failed to load maintenance status"))
      } finally {
        if (mountedRef.current && requestId === requestVersionRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [getMaintenanceStatus, mode],
  )

  useEffect(() => {
    mountedRef.current = true
    void loadStatus()
    return () => {
      mountedRef.current = false
      requestVersionRef.current += 1
    }
  }, [loadStatus])

  const suggestedDecommissionSpec = useMemo(() => {
    if (!status || mode !== "decommission") return ""
    return deriveSuggestedDecommissionVolumes(status, completedPoolNames)
  }, [completedPoolNames, mode, status])

  useEffect(() => {
    if (mode === "decommission" && suggestedDecommissionSpec && !userEditedSpecRef.current) {
      setVolumesSpec((prev) => (prev === suggestedDecommissionSpec ? prev : suggestedDecommissionSpec))
    }
  }, [mode, suggestedDecommissionSpec])

  const statusReady = Boolean(status) && !loadError
  const modeMatches = Boolean(statusReady && status?.active && status.mode === mode)
  const otherModeActive = Boolean(status?.active && status.mode && status.mode !== mode)
  const isBusy = loading || refreshing || Boolean(busyAction)
  const controlsDisabled = isBusy || !statusReady || !canManagePools

  const activeChecks: ValidationCheckItem[] = useMemo(() => {
    if (preflightReport) return preflightReport.checks
    if (configReport) return configReport.checks
    return []
  }, [configReport, preflightReport])

  const activeDiff = preflightReport?.configCheck.diff ?? configReport?.diff

  const diffPoolRows: DiffPoolRow[] = useMemo(() => {
    if (!activeDiff) return []
    const targetRows: DiffPoolRow[] = activeDiff.targetPools.map((pool) => {
      const isAdded = activeDiff.addedPools.some(
        (item) => (item.poolIndex === pool.poolIndex && item.cmdLine === pool.cmdLine) || item.cmdLine === pool.cmdLine,
      )
      return {
        key: `target-${pool.poolIndex}-${pool.cmdLine}`,
        pool,
        change: isAdded ? "added" : "retained",
      }
    })
    const removedRows: DiffPoolRow[] = activeDiff.removedPools.map((pool) => ({
      key: `removed-${pool.poolIndex}-${pool.cmdLine}`,
      pool,
      change: "removed",
    }))
    return [...targetRows, ...removedRows]
  }, [activeDiff])

  const failingDiskProbes = useMemo(
    () => preflightReport?.diskProbe?.disks.filter((disk) => !disk.reachable || Boolean(disk.error)) ?? [],
    [preflightReport],
  )
  const hasDiskProbeIssues = Boolean(
    preflightReport?.diskProbe &&
    (!preflightReport.diskProbe.ok ||
      preflightReport.diskProbe.errors.length > 0 ||
      preflightReport.diskProbe.warnings.length > 0 ||
      failingDiskProbes.length > 0),
  )

  const failedPeers = useMemo(
    () => (reloadOutcome ? reloadOutcome.peerResults.filter((peer) => !peer.success) : []),
    [reloadOutcome],
  )
  const pendingUnackedPeers = status?.pendingCommit?.unacknowledgedPeers ?? []
  const hasPartialReloadFailure = Boolean(
    reloadOutcome && !reloadOutcome.aborted && (failedPeers.length > 0 || !reloadOutcome.maintenanceExited),
  )
  const isNoopReloadExit = Boolean(
    reloadOutcome &&
    !reloadOutcome.reloaded &&
    !reloadOutcome.aborted &&
    reloadOutcome.maintenanceExited &&
    failedPeers.length === 0,
  )

  const buildPayload = useCallback(() => {
    const trimmedSpec = volumesSpec.trim()
    return {
      mode,
      ...(trimmedSpec ? { volumesSpec: trimmedSpec } : {}),
    }
  }, [mode, volumesSpec])

  const applyReloadOutcome = useCallback(
    async (outcome: PoolHotReloadOutcome) => {
      const outcomeFailedPeers = outcome.peerResults.filter((peer) => !peer.success)
      const outcomePartial = !outcome.aborted && (outcomeFailedPeers.length > 0 || !outcome.maintenanceExited)
      const outcomeNoop =
        !outcome.reloaded && !outcome.aborted && outcome.maintenanceExited && outcomeFailedPeers.length === 0

      setReloadOutcome(outcome)
      if (outcome.activeVolumes.length > 0) {
        userEditedSpecRef.current = false
        setVolumesSpec(formatVolumesSpec(outcome.activeVolumes))
      }
      setPreflightReport(null)
      setConfigReport(null)

      if (outcomePartial) {
        message.warning(outcome.message || t("Hot-reload did not converge on all peers; retry unacknowledged peers"))
      } else if (outcomeNoop) {
        message.info(outcome.message || t("Maintenance Mode Exited (No Topology Changes)"))
      } else if (outcome.aborted) {
        message.success(t("Exited maintenance mode without changing active topology"))
      } else {
        message.success(outcome.message || t("Zero-downtime pool hot-reload completed"))
      }

      await loadStatus(false)
      if (outcome.reloaded || outcome.maintenanceExited) {
        onReloadCompleted?.()
      }
    },
    [loadStatus, message, onReloadCompleted, t],
  )

  const handleEnterMaintenance = () => {
    if (mutationRef.current || controlsDisabled || otherModeActive) return
    dialog.warning({
      title: t("Enter Maintenance Mode"),
      content:
        mode === "expand"
          ? t(
              "Entering expansion maintenance mode locks the active pool topology in memory and pins the server configuration file while existing traffic continues uninterrupted. After staging the expanded configuration and passing preflight checks, exit maintenance mode to hot-reload without restarting.",
            )
          : t(
              "Entering decommission maintenance mode locks the active pool topology in memory and pins the server configuration file while traffic continues uninterrupted. After draining the target pool, updating the configuration, and passing preflight checks, exit maintenance mode to remove the pool without restarting.",
            ),
      positiveText: t("Enter Maintenance Mode"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        if (mutationRef.current) return
        mutationRef.current = true
        requestVersionRef.current += 1
        setRefreshing(false)
        setBusyAction("enter")
        setActionError(null)
        setReloadOutcome(null)
        try {
          if (!(await checkAction("admin:Decommission"))) {
            throw new Error(t("Access Denied"))
          }
          const next = await enterMaintenanceMode({
            mode,
            reason: reason.trim() || undefined,
          })
          if (!mountedRef.current) return
          setStatus(next)
          setLoadError(null)
          setConfigReport(null)
          setPreflightReport(null)
          message.success(t("Entered pool maintenance mode; active configuration is locked in memory"))
        } catch (err) {
          if (!mountedRef.current) return
          const errorMessage = err instanceof Error ? err.message : t("Failed to enter maintenance mode")
          setActionError({ title: t("Failed to enter maintenance mode"), message: errorMessage })
          message.error(errorMessage)
        } finally {
          mutationRef.current = false
          if (mountedRef.current) setBusyAction(null)
        }
      },
    })
  }

  const handleAbortMaintenance = () => {
    if (mutationRef.current || controlsDisabled || !status?.active) return
    dialog.warning({
      title: t("Abort Maintenance Mode"),
      content: t(
        "Aborting maintenance mode unlocks the cluster without applying any topology changes. The original in-memory pool configuration remains active.",
      ),
      positiveText: t("Abort & Unlock"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        if (mutationRef.current) return
        mutationRef.current = true
        requestVersionRef.current += 1
        setRefreshing(false)
        setBusyAction("abort")
        setActionError(null)
        try {
          if (!(await checkAction("admin:Decommission"))) {
            throw new Error(t("Access Denied"))
          }
          const outcome = await exitMaintenanceMode({ apply: false })
          if (!mountedRef.current) return
          await applyReloadOutcome(outcome)
        } catch (err) {
          if (!mountedRef.current) return
          const errorMessage = err instanceof Error ? err.message : t("Failed to abort maintenance mode")
          setActionError({ title: t("Failed to abort maintenance mode"), message: errorMessage })
          message.error(errorMessage)
          await loadStatus(false)
        } finally {
          mutationRef.current = false
          if (mountedRef.current) setBusyAction(null)
        }
      },
    })
  }

  const handleCheckConfig = async () => {
    if (mutationRef.current || controlsDisabled) return
    mutationRef.current = true
    requestVersionRef.current += 1
    setRefreshing(false)
    setBusyAction("check")
    setActionError(null)
    setConfigReport(null)
    setPreflightReport(null)
    setReloadOutcome(null)
    try {
      if (!(await checkAction("admin:Decommission"))) {
        throw new Error(t("Access Denied"))
      }
      const report = await checkPoolConfig(buildPayload())
      if (!mountedRef.current) return
      setConfigReport(report)
      setPreflightReport(null)
      if (report.valid) {
        message.success(t("Configuration check passed"))
      } else {
        message.error(report.summary || t("Configuration check failed"))
      }
      await loadStatus(false)
    } catch (err) {
      if (!mountedRef.current) return
      const errorMessage = err instanceof Error ? err.message : t("Configuration check failed")
      setConfigReport(null)
      setPreflightReport(null)
      setActionError({ title: t("Configuration Check Failed"), message: errorMessage })
      message.error(errorMessage)
    } finally {
      mutationRef.current = false
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handlePreflight = async () => {
    if (mutationRef.current || controlsDisabled) return
    mutationRef.current = true
    requestVersionRef.current += 1
    setRefreshing(false)
    setBusyAction("preflight")
    setActionError(null)
    setConfigReport(null)
    setPreflightReport(null)
    setReloadOutcome(null)
    try {
      if (!(await checkAction("admin:Decommission"))) {
        throw new Error(t("Access Denied"))
      }
      const report = await preflightPoolReload(buildPayload())
      if (!mountedRef.current) return
      setPreflightReport(report)
      setConfigReport(report.configCheck)
      if (report.readyForHotReload) {
        message.success(t("Preflight check passed; ready to exit maintenance mode and hot-reload"))
      } else {
        message.error(report.summary || t("Preflight check failed"))
      }
      await loadStatus(false)
    } catch (err) {
      if (!mountedRef.current) return
      const errorMessage = err instanceof Error ? err.message : t("Preflight check failed")
      setConfigReport(null)
      setPreflightReport(null)
      setActionError({ title: t("Preflight Verification Blocked Hot-Reload"), message: errorMessage })
      message.error(errorMessage)
    } finally {
      mutationRef.current = false
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handleExitAndReload = () => {
    if (mutationRef.current || controlsDisabled || !modeMatches || !preflightReport?.readyForHotReload) return
    const targetCount = activeDiff?.targetPools.length ?? status?.activePoolCount ?? 0
    const currentCount = status?.activePoolCount ?? 0
    dialog.warning({
      title: t("Exit Maintenance & Hot-Reload"),
      content: t(
        "Apply the validated pool topology live without restarting the cluster (pools: {from} -> {to}, process PID {pid} preserved)?",
        {
          from: currentCount,
          to: targetCount,
          pid: status?.processPid ?? "--",
        },
      ),
      positiveText: t("Hot-Reload Now"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        if (mutationRef.current) return
        mutationRef.current = true
        requestVersionRef.current += 1
        setRefreshing(false)
        setBusyAction("reload")
        setActionError(null)
        try {
          if (!(await checkAction("admin:Decommission"))) {
            throw new Error(t("Access Denied"))
          }
          const outcome = await exitMaintenanceMode({
            apply: true,
            ...buildPayload(),
          })
          if (!mountedRef.current) return
          await applyReloadOutcome(outcome)
        } catch (err) {
          if (!mountedRef.current) return
          const errorMessage =
            err instanceof Error ? err.message : t("Hot-reload failed; original topology remains active")
          setActionError({ title: t("Hot-reload failed; original topology remains active"), message: errorMessage })
          message.error(errorMessage)
          await loadStatus(false)
        } finally {
          mutationRef.current = false
          if (mountedRef.current) setBusyAction(null)
        }
      },
    })
  }

  const handleRetryPendingPeers = async () => {
    if (mutationRef.current || controlsDisabled) return
    mutationRef.current = true
    requestVersionRef.current += 1
    setRefreshing(false)
    setBusyAction("retry")
    setActionError(null)
    try {
      if (!(await checkAction("admin:Decommission"))) {
        throw new Error(t("Access Denied"))
      }
      const outcome = await exitMaintenanceMode({ apply: true })
      if (!mountedRef.current) return
      await applyReloadOutcome(outcome)
    } catch (err) {
      if (!mountedRef.current) return
      const errorMessage = err instanceof Error ? err.message : t("Failed to retry unacknowledged peers")
      setActionError({ title: t("Failed to retry unacknowledged peers"), message: errorMessage })
      message.error(errorMessage)
      await loadStatus(false)
    } finally {
      mutationRef.current = false
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handleFillRemainingPools = () => {
    if (!suggestedDecommissionSpec || controlsDisabled) return
    userEditedSpecRef.current = true
    setVolumesSpec(suggestedDecommissionSpec)
    setActionError(null)
    setConfigReport(null)
    setPreflightReport(null)
    setReloadOutcome(null)
  }

  const modeLabel = mode === "expand" ? t("Expansion") : t("Decommission")
  const canHotReload = Boolean(
    canManagePools && statusReady && modeMatches && preflightReport?.readyForHotReload && !isBusy,
  )

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>{t("Zero-Downtime Maintenance & Hot-Reload")}</CardTitle>
            <Badge variant={status?.active ? "default" : "secondary"}>
              {status?.active
                ? t("Maintenance Active ({mode})", {
                    mode: status.mode === "expand" ? t("Expansion") : t("Decommission"),
                  })
                : t("Standby")}
            </Badge>
            {status?.configLocked ? (
              <Badge variant="outline" className="gap-1">
                <RiLockLine className="size-3.5" aria-hidden="true" />
                {t("Config Locked in Memory")}
              </Badge>
            ) : null}
          </div>
          <CardDescription>
            {mode === "expand"
              ? t(
                  "Lock the running configuration in memory, stage expanded pools, verify stripes and peers, then hot-reload without restarting.",
                )
              : t(
                  "Enter maintenance mode after draining a pool, verify the remaining pool configuration and quorum, then hot-reload without restarting.",
                )}
          </CardDescription>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setActionError(null)
            void loadStatus(false)
          }}
          disabled={isBusy}
        >
          <RiRefreshLine className={refreshing ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />
          <span>{t("Refresh")}</span>
        </Button>
      </CardHeader>

      <CardContent className="space-y-6">
        {!canManagePools ? (
          <Alert>
            <RiLockLine className="size-4" aria-hidden="true" />
            <AlertTitle>{t("Read-Only View")}</AlertTitle>
            <AlertDescription>
              {t(
                "admin:Decommission permission is required to enter maintenance mode, validate candidate configurations, or apply live pool hot-reloads.",
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        {loadError ? (
          <Alert variant="destructive">
            <RiAlertLine className="size-4" aria-hidden="true" />
            <AlertTitle>{t("Maintenance Status Unavailable")}</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : null}

        {actionError ? (
          <Alert variant="destructive">
            <RiAlertLine className="size-4" aria-hidden="true" />
            <AlertTitle>{actionError.title}</AlertTitle>
            <AlertDescription className="break-words">{actionError.message}</AlertDescription>
          </Alert>
        ) : null}

        {otherModeActive ? (
          <Alert>
            <RiAlertLine className="size-4" aria-hidden="true" />
            <AlertTitle>{t("Another Maintenance Mode Is Active")}</AlertTitle>
            <AlertDescription>
              {t(
                "Cluster maintenance mode is currently locked for {activeMode}. Complete or abort it before starting {requestedMode} maintenance.",
                {
                  activeMode: status?.mode === "expand" ? t("Expansion") : t("Decommission"),
                  requestedMode: modeLabel,
                },
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        {reloadOutcome ? (
          hasPartialReloadFailure ? (
            <Alert variant="destructive">
              <RiErrorWarningLine className="size-4" aria-hidden="true" />
              <AlertTitle>{t("Hot-Reload Partially Applied — Peer Convergence Required")}</AlertTitle>
              <AlertDescription className="space-y-3">
                <p>
                  {reloadOutcome.message ||
                    t("One or more cluster peers have not yet acknowledged the target topology generation.")}
                </p>
                <p className="text-xs">
                  {t("Process PID")}: {reloadOutcome.processPid} · {t("Generation")}: {reloadOutcome.previousGeneration}{" "}
                  -&gt; {reloadOutcome.newGeneration} · {t("Pool Count")}: {reloadOutcome.previousPoolCount} -&gt;{" "}
                  {reloadOutcome.newPoolCount}
                </p>
                {reloadOutcome.peerResults.length > 0 ? (
                  <ul className="space-y-1.5 text-xs">
                    {reloadOutcome.peerResults.map((peer) => (
                      <li key={peer.endpoint} className="flex flex-wrap items-center gap-2">
                        <code className="font-mono">{peer.endpoint}</code>
                        <Badge variant={peer.success ? "secondary" : "destructive"}>
                          {peer.success ? t("Converged") : t("Failed")}
                        </Badge>
                        {peer.generation !== undefined ? (
                          <span className="tabular-nums text-muted-foreground">#{peer.generation}</span>
                        ) : null}
                        {peer.error ? <span className="text-destructive">{peer.error}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {!reloadOutcome.maintenanceExited || pendingUnackedPeers.length > 0 ? (
                  <div>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleRetryPendingPeers()}
                      disabled={controlsDisabled}
                    >
                      <RiRefreshLine
                        className={busyAction === "retry" ? "size-4 animate-spin" : "size-4"}
                        aria-hidden="true"
                      />
                      <span>{busyAction === "retry" ? t("Retrying Peers...") : t("Retry Unacknowledged Peers")}</span>
                    </Button>
                  </div>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : (
            <Alert>
              {reloadOutcome.aborted ? (
                <RiLockUnlockLine className="size-4" aria-hidden="true" />
              ) : (
                <RiCheckboxCircleLine
                  className={isNoopReloadExit ? "size-4" : "size-4 text-emerald-600 dark:text-emerald-400"}
                  aria-hidden="true"
                />
              )}
              <AlertTitle>
                {reloadOutcome.aborted
                  ? t("Maintenance Mode Aborted")
                  : isNoopReloadExit
                    ? t("Maintenance Mode Exited (No Topology Changes)")
                    : t("Zero-Downtime Hot-Reload Succeeded")}
              </AlertTitle>
              <AlertDescription className="space-y-1">
                <p>{reloadOutcome.message}</p>
                <p className="text-xs text-muted-foreground">
                  {t("Process PID")}: {reloadOutcome.processPid} · {t("Generation")}: {reloadOutcome.previousGeneration}{" "}
                  -&gt; {reloadOutcome.newGeneration} · {t("Pool Count")}: {reloadOutcome.previousPoolCount} -&gt;{" "}
                  {reloadOutcome.newPoolCount}
                </p>
              </AlertDescription>
            </Alert>
          )
        ) : pendingUnackedPeers.length > 0 ? (
          <Alert variant="destructive">
            <RiErrorWarningLine className="size-4" aria-hidden="true" />
            <AlertTitle>{t("Pending Topology Commit Requires Peer Convergence")}</AlertTitle>
            <AlertDescription className="space-y-3">
              <p>
                {t("Unacknowledged peers")}: <code className="font-mono text-xs">{pendingUnackedPeers.join(", ")}</code>
                {status?.pendingCommit?.targetGeneration !== undefined
                  ? ` (#${status.pendingCommit.targetGeneration})`
                  : ""}
              </p>
              <div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleRetryPendingPeers()}
                  disabled={controlsDisabled}
                >
                  <RiRefreshLine
                    className={busyAction === "retry" ? "size-4 animate-spin" : "size-4"}
                    aria-hidden="true"
                  />
                  <span>{busyAction === "retry" ? t("Retrying Peers...") : t("Retry Unacknowledged Peers")}</span>
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : null}

        {loading && !status ? (
          <div className="flex items-center justify-center py-8">
            <Spinner className="size-5 text-muted-foreground" />
          </div>
        ) : (
          <>
            {/* Step 1: Maintenance Mode & Config Lock */}
            <section className="space-y-4 border-t pt-5" aria-label={t("Step 1: Maintenance Mode & Config Lock")}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">{t("1. Maintenance Mode & In-Memory Config Lock")}</h3>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Keep current cluster traffic serving from memory while you update /etc/default/rustfs or join new pool nodes.",
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!status?.active ? (
                    <Button onClick={handleEnterMaintenance} disabled={controlsDisabled || otherModeActive}>
                      <RiLockLine className="size-4" aria-hidden="true" />
                      <span>{busyAction === "enter" ? t("Locking...") : t("Enter Maintenance Mode")}</span>
                    </Button>
                  ) : (
                    <Button variant="outline" onClick={handleAbortMaintenance} disabled={controlsDisabled}>
                      <RiLockUnlockLine className="size-4" aria-hidden="true" />
                      <span>{busyAction === "abort" ? t("Unlocking...") : t("Abort & Unlock")}</span>
                    </Button>
                  )}
                </div>
              </div>

              {status ? (
                <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div className="space-y-1">
                    <dt className="text-xs text-muted-foreground">{t("Topology Generation")}</dt>
                    <dd className="font-medium tabular-nums">#{status.topologyGeneration}</dd>
                  </div>
                  <div className="space-y-1">
                    <dt className="text-xs text-muted-foreground">{t("Process PID")}</dt>
                    <dd className="font-medium tabular-nums">{status.processPid || "--"}</dd>
                  </div>
                  <div className="space-y-1">
                    <dt className="text-xs text-muted-foreground">{t("Config File Status")}</dt>
                    <dd className="font-medium">
                      {status.configFileExists
                        ? status.configFileChanged
                          ? t("Updated on Disk")
                          : t("Pinned & Unchanged")
                        : t("Inline / API Managed")}
                    </dd>
                  </div>
                  <div className="space-y-1">
                    <dt className="text-xs text-muted-foreground">{t("Last Verified")}</dt>
                    <dd className="font-medium">
                      {status.lastPreflightAt
                        ? formatDateTime(status.lastPreflightAt)
                        : status.lastCheckAt
                          ? formatDateTime(status.lastCheckAt)
                          : "--"}
                    </dd>
                  </div>
                  {status.configFilePath ? (
                    <div className="space-y-1 sm:col-span-2">
                      <dt className="text-xs text-muted-foreground">{t("Server Config File")}</dt>
                      <dd>
                        <code className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                          {status.configFilePath}
                        </code>
                      </dd>
                    </div>
                  ) : null}
                  {status.active && (status.enteredBy || status.enteredAt) ? (
                    <div className="space-y-1">
                      <dt className="text-xs text-muted-foreground">{t("Locked By")}</dt>
                      <dd className="text-xs font-medium">
                        {status.enteredBy || "--"}
                        {status.enteredAt ? ` · ${formatDateTime(status.enteredAt)}` : ""}
                      </dd>
                    </div>
                  ) : null}
                  {status.active && status.reason ? (
                    <div className="space-y-1">
                      <dt className="text-xs text-muted-foreground">{t("Maintenance Reason")}</dt>
                      <dd className="break-words text-xs font-medium">{status.reason}</dd>
                    </div>
                  ) : null}
                </dl>
              ) : null}

              {status?.lastError ? (
                <Alert variant="destructive">
                  <RiAlertLine className="size-4" aria-hidden="true" />
                  <AlertTitle>{t("Last Maintenance Error")}</AlertTitle>
                  <AlertDescription>{status.lastError}</AlertDescription>
                </Alert>
              ) : null}

              {!status?.active ? (
                <div className="max-w-lg space-y-2">
                  <Label htmlFor={`maintenance-reason-${mode}`}>{t("Maintenance Reason (Optional)")}</Label>
                  <Input
                    id={`maintenance-reason-${mode}`}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    placeholder={
                      mode === "expand"
                        ? t("e.g. Expand cluster with pool node{5...8}", { skipInterpolation: true })
                        : t("e.g. Remove drained pool node{1...4}", { skipInterpolation: true })
                    }
                    disabled={controlsDisabled}
                  />
                </div>
              ) : null}
            </section>

            {/* Step 2: Candidate Pool Configuration */}
            <section className="space-y-4 border-t pt-5" aria-label={t("Step 2: Stage Target Pool Configuration")}>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">{t("2. Target Storage Pool Configuration")}</h3>
                  <p className="text-xs text-muted-foreground">
                    {mode === "expand"
                      ? t(
                          "Keep existing pools in their exact order and append the new pool expression(s), or leave blank to read the server config file.",
                        )
                      : t(
                          "Remove only fully decommissioned pools while keeping surviving pools in order, or leave blank to read the server config file.",
                        )}
                  </p>
                </div>
                {mode === "decommission" && suggestedDecommissionSpec ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleFillRemainingPools}
                    disabled={controlsDisabled}
                  >
                    {t("Fill Remaining Pools")}
                  </Button>
                ) : null}
              </div>

              <div className="space-y-2">
                <Label htmlFor={`target-volumes-${mode}`}>{t("Target RUSTFS_VOLUMES")}</Label>
                <Textarea
                  id={`target-volumes-${mode}`}
                  rows={3}
                  value={volumesSpec}
                  onChange={(event) => {
                    userEditedSpecRef.current = true
                    setVolumesSpec(event.target.value)
                    setActionError(null)
                    setConfigReport(null)
                    setPreflightReport(null)
                    setReloadOutcome(null)
                  }}
                  placeholder={
                    mode === "expand"
                      ? "https://node{1...4}:9000/data/rustfs{1...4} https://node{5...8}:9000/data/rustfs{1...8}"
                      : "https://node{5...8}:9000/data/rustfs{1...8}"
                  }
                  className="font-mono text-xs"
                  disabled={controlsDisabled}
                />
                <p className="text-xs text-muted-foreground">
                  {t("Leave Target RUSTFS_VOLUMES empty to validate the staged config file directly from disk.")}
                </p>
              </div>
            </section>

            {/* Step 3: Config Check & Preflight Check */}
            <section className="space-y-4 border-t pt-5" aria-label={t("Step 3: Config & Preflight Verification")}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">{t("3. Configuration Check & Live Preflight")}</h3>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      "Verify pool syntax, erasure stripes, storage class parity, disk formats, peer reachability, clock skew, and FD limits.",
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" onClick={() => void handleCheckConfig()} disabled={controlsDisabled}>
                    <RiShieldCheckLine className="size-4" aria-hidden="true" />
                    <span>{busyAction === "check" ? t("Checking...") : t("Check Configuration")}</span>
                  </Button>
                  <Button variant="secondary" onClick={() => void handlePreflight()} disabled={controlsDisabled}>
                    <RiServerLine className="size-4" aria-hidden="true" />
                    <span>{busyAction === "preflight" ? t("Running Preflight...") : t("Run Preflight Check")}</span>
                  </Button>
                </div>
              </div>

              {preflightReport ? (
                <Alert variant={preflightReport.readyForHotReload ? "default" : "destructive"}>
                  {preflightReport.readyForHotReload ? (
                    <RiCheckboxCircleLine
                      className="size-4 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <RiAlertLine className="size-4" aria-hidden="true" />
                  )}
                  <AlertTitle>
                    {preflightReport.readyForHotReload
                      ? t("Ready to Exit Maintenance Mode & Hot-Reload")
                      : t("Preflight Verification Blocked Hot-Reload")}
                  </AlertTitle>
                  <AlertDescription className="space-y-1.5">
                    {preflightReport.summary ? <p>{preflightReport.summary}</p> : null}
                    {!preflightReport.readyForHotReload && preflightReport.errors.length > 0 ? (
                      <ul className="list-disc space-y-0.5 ps-4 text-xs">
                        {preflightReport.errors.map((err, idx) => (
                          <li key={`preflight-err-${idx}`} className="break-words">
                            {err}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : configReport ? (
                <Alert variant={configReport.valid ? "default" : "destructive"}>
                  {configReport.valid ? (
                    <RiCheckboxCircleLine
                      className="size-4 text-emerald-600 dark:text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <RiAlertLine className="size-4" aria-hidden="true" />
                  )}
                  <AlertTitle>
                    {configReport.valid ? t("Configuration Check Passed") : t("Configuration Check Failed")}
                  </AlertTitle>
                  <AlertDescription className="space-y-1.5">
                    {configReport.summary ? <p>{configReport.summary}</p> : null}
                    {!configReport.valid && configReport.errors.length > 0 ? (
                      <ul className="list-disc space-y-0.5 ps-4 text-xs">
                        {configReport.errors.map((err, idx) => (
                          <li key={`config-err-${idx}`} className="break-words">
                            {err}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}

              {activeDiff ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span>
                      {t("Topology Transition")}:{" "}
                      <strong className="text-foreground">{formatTransitionKind(activeDiff.kind, t)}</strong>
                    </span>
                    <span>
                      {t("Retained Pools")}:{" "}
                      <strong className="text-foreground">{activeDiff.retainedPools.length}</strong>
                    </span>
                    <span>
                      {t("Added Pools")}: <strong className="text-foreground">{activeDiff.addedPools.length}</strong>
                    </span>
                    <span>
                      {t("Removed Pools")}:{" "}
                      <strong className="text-foreground">{activeDiff.removedPools.length}</strong>
                    </span>
                  </div>

                  {diffPoolRows.length > 0 ? (
                    <>
                      <div className="space-y-3 md:hidden">
                        {diffPoolRows.map(({ key, pool, change }) => (
                          <div key={key} className="space-y-2 rounded-lg border p-3">
                            <div className="flex items-start justify-between gap-2">
                              <span className="break-all font-mono text-xs">{pool.cmdLine}</span>
                              <Badge variant={diffChangeBadgeVariant(change)}>{formatDiffChangeLabel(change, t)}</Badge>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                              <span className="tabular-nums">{formatGeometryLabel(pool)}</span>
                              <span className="tabular-nums">
                                {t("Drives")}: {pool.endpointCount}
                              </span>
                              <span className="tabular-nums">
                                {t("Hosts")}: {pool.hosts.length}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="hidden md:block">
                        <Table>
                          <TableCaption className="sr-only">
                            {t("Target storage pool geometry and erasure stripe preview")}
                          </TableCaption>
                          <TableHeader>
                            <TableRow>
                              <TableHead scope="col">{t("Pool")}</TableHead>
                              <TableHead scope="col">{t("Change")}</TableHead>
                              <TableHead scope="col">{t("Erasure Stripe Geometry")}</TableHead>
                              <TableHead scope="col">{t("Drives")}</TableHead>
                              <TableHead scope="col">{t("Hosts")}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {diffPoolRows.map(({ key, pool, change }) => (
                              <TableRow key={key}>
                                <TableCell className="max-w-[26rem] break-all font-mono text-xs">
                                  {pool.cmdLine}
                                </TableCell>
                                <TableCell>
                                  <Badge variant={diffChangeBadgeVariant(change)}>
                                    {formatDiffChangeLabel(change, t)}
                                  </Badge>
                                </TableCell>
                                <TableCell className="tabular-nums text-xs">{formatGeometryLabel(pool)}</TableCell>
                                <TableCell className="tabular-nums text-xs">{pool.endpointCount}</TableCell>
                                <TableCell className="tabular-nums text-xs">{pool.hosts.length}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </>
                  ) : null}
                </div>
              ) : null}

              {activeChecks.length > 0 ? (
                <>
                  <div className="space-y-3 md:hidden">
                    {activeChecks.map((item) => (
                      <div key={item.id} className="space-y-2 rounded-lg border p-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2">
                            {severityIcon(item.status)}
                            <span className="text-sm font-medium">{item.title}</span>
                          </div>
                          <Badge variant={severityBadgeVariant(item.status)}>
                            {formatSeverityLabel(item.status, t)}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">{item.summary}</p>
                        {item.remediation ? (
                          <p className="text-xs text-amber-600 dark:text-amber-400">{item.remediation}</p>
                        ) : null}
                        {item.details.length > 0 ? (
                          <ul className="list-disc space-y-0.5 ps-4 font-mono text-[11px] text-muted-foreground">
                            {item.details.map((detail, idx) => (
                              <li key={`${item.id}-detail-${idx}`} className="break-all">
                                {detail}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </div>
                    ))}
                  </div>

                  <div className="hidden md:block">
                    <Table>
                      <TableCaption className="sr-only">
                        {t("Pool configuration and preflight verification checks")}
                      </TableCaption>
                      <TableHeader>
                        <TableRow>
                          <TableHead scope="col">{t("Check")}</TableHead>
                          <TableHead scope="col">{t("Status")}</TableHead>
                          <TableHead scope="col">{t("Result")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {activeChecks.map((item) => (
                          <TableRow key={item.id}>
                            <TableCell className="font-medium">
                              <div className="flex items-center gap-2">
                                {severityIcon(item.status)}
                                <span>{item.title}</span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant={severityBadgeVariant(item.status)}>
                                {formatSeverityLabel(item.status, t)}
                              </Badge>
                            </TableCell>
                            <TableCell className="max-w-[34rem] whitespace-normal text-xs">
                              <p>{item.summary}</p>
                              {item.remediation ? (
                                <p className="mt-1 text-amber-600 dark:text-amber-400">{item.remediation}</p>
                              ) : null}
                              {item.details.length > 0 ? (
                                <ul className="mt-1 list-disc space-y-0.5 ps-4 font-mono text-[11px] text-muted-foreground">
                                  {item.details.map((detail, idx) => (
                                    <li key={`${item.id}-detail-${idx}`} className="break-all">
                                      {detail}
                                    </li>
                                  ))}
                                </ul>
                              ) : null}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              ) : null}

              {hasDiskProbeIssues && preflightReport?.diskProbe ? (
                <Alert variant={preflightReport.diskProbe.ok ? "default" : "destructive"}>
                  <RiAlertLine className="size-4" aria-hidden="true" />
                  <AlertTitle>{t("Candidate Disk Probe Diagnostics")}</AlertTitle>
                  <AlertDescription className="space-y-2 text-xs">
                    {preflightReport.diskProbe.errors.map((err, idx) => (
                      <p key={`probe-err-${idx}`}>{err}</p>
                    ))}
                    {preflightReport.diskProbe.warnings.map((warn, idx) => (
                      <p key={`probe-warn-${idx}`} className="text-amber-600 dark:text-amber-400">
                        {warn}
                      </p>
                    ))}
                    {failingDiskProbes.length > 0 ? (
                      <ul className="list-disc space-y-0.5 ps-4 font-mono">
                        {failingDiskProbes.map((disk) => (
                          <li key={disk.endpoint} className="break-all">
                            {disk.endpoint} ({disk.formatState || t("Offline")}){disk.error ? `: ${disk.error}` : ""}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </AlertDescription>
                </Alert>
              ) : null}

              {preflightReport && preflightReport.nodes.length > 0 ? (
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {t("Cluster Nodes Preflight")}
                  </h4>

                  <div className="space-y-3 md:hidden">
                    {preflightReport.nodes.map((node) => (
                      <div key={node.endpoint} className="space-y-2 rounded-lg border p-3">
                        <div className="flex items-start justify-between gap-2">
                          <span className="break-all font-mono text-xs">
                            {node.endpoint} {node.isLocal ? `(${t("Local")})` : ""}
                          </span>
                          <Badge variant={node.reachable ? "default" : "destructive"}>
                            {node.reachable ? t("Online") : t("Offline")}
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <span>
                            {t("Config Match")}:{" "}
                            {node.configMatches === undefined ? (
                              "--"
                            ) : node.configMatches ? (
                              <strong className="text-foreground">{t("Synced")}</strong>
                            ) : (
                              <strong className="text-destructive">{t("Mismatch")}</strong>
                            )}
                          </span>
                          <span>
                            {t("Disk Formats")}:{" "}
                            {node.formatsReady === undefined ? (
                              "--"
                            ) : node.formatsReady ? (
                              <strong className="text-foreground">{t("Formats Ready")}</strong>
                            ) : (
                              <strong className="text-destructive">{t("Formats Pending")}</strong>
                            )}
                          </span>
                          <span className="tabular-nums">
                            {t("Clock Skew")}: {typeof node.clockSkewMs === "number" ? `${node.clockSkewMs} ms` : "--"}
                          </span>
                          <span className="tabular-nums">
                            {t("RLIMIT_NOFILE")}:{" "}
                            {typeof node.rlimitNofileSoft === "number" ? node.rlimitNofileSoft : "--"}
                          </span>
                        </div>
                        {node.error ? <p className="text-xs text-destructive">{node.error}</p> : null}
                      </div>
                    ))}
                  </div>

                  <div className="hidden md:block">
                    <Table>
                      <TableCaption className="sr-only">
                        {t("Per-node reachability, config sync, clock skew, and FD limits")}
                      </TableCaption>
                      <TableHeader>
                        <TableRow>
                          <TableHead scope="col">{t("Node")}</TableHead>
                          <TableHead scope="col">{t("Reachable")}</TableHead>
                          <TableHead scope="col">{t("Config Match")}</TableHead>
                          <TableHead scope="col">{t("Disk Formats")}</TableHead>
                          <TableHead scope="col">{t("Clock Skew")}</TableHead>
                          <TableHead scope="col">{t("RLIMIT_NOFILE")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {preflightReport.nodes.map((node) => (
                          <TableRow key={node.endpoint}>
                            <TableCell className="max-w-[20rem] whitespace-normal font-mono text-xs">
                              <span className="break-all">
                                {node.endpoint} {node.isLocal ? `(${t("Local")})` : ""}
                              </span>
                              {node.error ? (
                                <p className="mt-1 font-sans text-xs text-destructive">{node.error}</p>
                              ) : null}
                            </TableCell>
                            <TableCell>
                              <Badge variant={node.reachable ? "default" : "destructive"}>
                                {node.reachable ? t("Online") : t("Offline")}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              {node.configMatches === undefined ? (
                                <span className="text-xs text-muted-foreground">--</span>
                              ) : (
                                <Badge variant={node.configMatches ? "secondary" : "destructive"}>
                                  {node.configMatches ? t("Synced") : t("Mismatch")}
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell>
                              {node.formatsReady === undefined ? (
                                <span className="text-xs text-muted-foreground">--</span>
                              ) : (
                                <Badge variant={node.formatsReady ? "secondary" : "destructive"}>
                                  {node.formatsReady ? t("Formats Ready") : t("Formats Pending")}
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell className="tabular-nums text-xs">
                              {typeof node.clockSkewMs === "number" ? `${node.clockSkewMs} ms` : "--"}
                            </TableCell>
                            <TableCell className="tabular-nums text-xs">
                              {typeof node.rlimitNofileSoft === "number" ? node.rlimitNofileSoft : "--"}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </div>
              ) : null}
            </section>

            {/* Step 4: Exit Maintenance & Hot-Reload */}
            <section className="flex flex-col gap-3 border-t pt-5 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">{t("4. Exit Maintenance Mode & Apply Hot-Reload")}</h3>
                <p className="text-xs text-muted-foreground">
                  {canHotReload
                    ? t(
                        "All checks passed. Exit maintenance mode now to atomically swap pool topology with zero downtime.",
                      )
                    : t("Enter maintenance mode and pass the live preflight check to enable zero-downtime hot-reload.")}
                </p>
              </div>
              <Button onClick={handleExitAndReload} disabled={!canHotReload}>
                <RiPlayCircleLine className="size-4" aria-hidden="true" />
                <span>{busyAction === "reload" ? t("Hot-Reloading...") : t("Exit Maintenance & Hot-Reload")}</span>
              </Button>
            </section>
          </>
        )}
      </CardContent>
    </Card>
  )
}
