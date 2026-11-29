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
import { usePoolOperations } from "@/hooks/use-pool-operations"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"
import {
  buildSuggestedDecommissionVolumes,
  formatVolumesSpec,
  type CheckSeverity,
  type PoolConfigCheckReport,
  type PoolGeometrySummary,
  type PoolHotReloadOutcome,
  type PoolMaintenanceStatus,
  type PoolPreflightReport,
  type PoolReloadMode,
  type ValidationCheckItem,
} from "@/lib/pool-operations"

interface PoolMaintenancePanelProps {
  mode: PoolReloadMode
  completedPoolNames?: string[]
  onReloadCompleted?: () => void
}

function severityBadgeVariant(severity: CheckSeverity): "default" | "secondary" | "destructive" | "outline" {
  if (severity === "fail") return "destructive"
  if (severity === "warn") return "outline"
  return "default"
}

function severityIcon(severity: CheckSeverity) {
  if (severity === "fail") return <RiCloseCircleLine className="size-4 shrink-0 text-destructive" aria-hidden="true" />
  if (severity === "warn") return <RiErrorWarningLine className="size-4 shrink-0 text-amber-500" aria-hidden="true" />
  return <RiCheckboxCircleLine className="size-4 shrink-0 text-emerald-600" aria-hidden="true" />
}

function formatGeometryLabel(pool: PoolGeometrySummary) {
  return `${pool.setCount} x ${pool.drivesPerSet} (EC:${pool.dataDrives}+${pool.parityDrives})`
}

export function PoolMaintenancePanel({ mode, completedPoolNames = [], onReloadCompleted }: PoolMaintenancePanelProps) {
  const { t } = useTranslation()
  const dialog = useDialog()
  const message = useMessage()
  const { getMaintenanceStatus, enterMaintenanceMode, exitMaintenanceMode, checkPoolConfig, preflightPoolReload } =
    usePoolOperations()

  const [loading, setLoading] = useState(true)
  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [status, setStatus] = useState<PoolMaintenanceStatus | null>(null)
  const [reason, setReason] = useState("")
  const [configFilePath, setConfigFilePath] = useState("")
  const [volumesSpec, setVolumesSpec] = useState("")
  const [configReport, setConfigReport] = useState<PoolConfigCheckReport | null>(null)
  const [preflightReport, setPreflightReport] = useState<PoolPreflightReport | null>(null)
  const [reloadOutcome, setReloadOutcome] = useState<PoolHotReloadOutcome | null>(null)

  const initializedSpecRef = useRef(false)
  const requestVersionRef = useRef(0)
  const mutationRef = useRef(false)
  const mountedRef = useRef(true)

  const loadStatus = useCallback(
    async (showSpinner = true) => {
      const requestId = ++requestVersionRef.current
      if (showSpinner) setLoading(true)
      setLoadError(null)
      try {
        const nextStatus = await getMaintenanceStatus()
        if (!mountedRef.current || requestId !== requestVersionRef.current) return
        setStatus(nextStatus)
        if (nextStatus.configFilePath && !configFilePath) {
          setConfigFilePath(nextStatus.configFilePath)
        }
        if (!initializedSpecRef.current && nextStatus.activeVolumes.length > 0) {
          initializedSpecRef.current = true
          if (mode === "decommission" && completedPoolNames.length > 0) {
            setVolumesSpec(buildSuggestedDecommissionVolumes(nextStatus.activeVolumes, completedPoolNames))
          } else {
            setVolumesSpec(formatVolumesSpec(nextStatus.activeVolumes))
          }
        }
      } catch (err) {
        if (!mountedRef.current || requestId !== requestVersionRef.current) return
        setLoadError(err instanceof Error ? err.message : t("Failed to load maintenance status"))
      } finally {
        if (mountedRef.current && requestId === requestVersionRef.current) {
          setLoading(false)
        }
      }
    },
    [completedPoolNames, configFilePath, getMaintenanceStatus, mode, t],
  )

  useEffect(() => {
    mountedRef.current = true
    void loadStatus()
    return () => {
      mountedRef.current = false
      requestVersionRef.current += 1
    }
  }, [loadStatus])

  const modeMatches = status?.active && status.mode === mode
  const otherModeActive = Boolean(status?.active && status.mode && status.mode !== mode)
  const isBusy = loading || Boolean(busyAction)

  const suggestedDecommissionSpec = useMemo(() => {
    if (!status || completedPoolNames.length === 0) return ""
    return buildSuggestedDecommissionVolumes(status.activeVolumes, completedPoolNames)
  }, [completedPoolNames, status])

  const activeChecks: ValidationCheckItem[] = useMemo(() => {
    if (preflightReport) return preflightReport.checks
    if (configReport) return configReport.checks
    return []
  }, [configReport, preflightReport])

  const activeDiff = preflightReport?.configCheck.diff ?? configReport?.diff

  const buildPayload = useCallback(() => {
    const trimmedSpec = volumesSpec.trim()
    const trimmedPath = configFilePath.trim()
    return {
      mode,
      ...(trimmedSpec ? { volumesSpec: trimmedSpec } : {}),
      ...(trimmedPath ? { configFilePath: trimmedPath } : {}),
    }
  }, [configFilePath, mode, volumesSpec])

  const handleEnterMaintenance = () => {
    if (mutationRef.current || isBusy || otherModeActive) return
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
        setBusyAction("enter")
        setReloadOutcome(null)
        try {
          const next = await enterMaintenanceMode({
            mode,
            reason: reason.trim() || undefined,
            configFilePath: configFilePath.trim() || undefined,
          })
          if (!mountedRef.current) return
          setStatus(next)
          setConfigReport(null)
          setPreflightReport(null)
          message.success(t("Entered pool maintenance mode; active configuration is locked in memory"))
        } catch (err) {
          message.error(err instanceof Error ? err.message : t("Failed to enter maintenance mode"))
        } finally {
          mutationRef.current = false
          if (mountedRef.current) setBusyAction(null)
        }
      },
    })
  }

  const handleAbortMaintenance = () => {
    if (mutationRef.current || isBusy || !status?.active) return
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
        setBusyAction("abort")
        try {
          const outcome = await exitMaintenanceMode({ apply: false })
          if (!mountedRef.current) return
          setReloadOutcome(outcome)
          setConfigReport(null)
          setPreflightReport(null)
          message.success(t("Exited maintenance mode without changing active topology"))
          await loadStatus(false)
        } catch (err) {
          message.error(err instanceof Error ? err.message : t("Failed to abort maintenance mode"))
        } finally {
          mutationRef.current = false
          if (mountedRef.current) setBusyAction(null)
        }
      },
    })
  }

  const handleCheckConfig = async () => {
    if (mutationRef.current || isBusy) return
    mutationRef.current = true
    setBusyAction("check")
    setReloadOutcome(null)
    try {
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
      message.error(err instanceof Error ? err.message : t("Configuration check failed"))
    } finally {
      mutationRef.current = false
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handlePreflight = async () => {
    if (mutationRef.current || isBusy) return
    mutationRef.current = true
    setBusyAction("preflight")
    setReloadOutcome(null)
    try {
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
      message.error(err instanceof Error ? err.message : t("Preflight check failed"))
    } finally {
      mutationRef.current = false
      if (mountedRef.current) setBusyAction(null)
    }
  }

  const handleExitAndReload = () => {
    if (mutationRef.current || isBusy || !modeMatches || !preflightReport?.readyForHotReload) return
    const targetCount = activeDiff?.targetPools.length ?? status?.activePoolCount ?? 0
    const currentCount = status?.activePoolCount ?? 0
    dialog.warning({
      title: t("Exit Maintenance & Hot-Reload"),
      content: t(
        "Apply the validated pool topology live without restarting the cluster (pools: {{from}} -> {{to}}, process PID {{pid}} preserved)?",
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
        setBusyAction("reload")
        try {
          const outcome = await exitMaintenanceMode({
            apply: true,
            ...buildPayload(),
          })
          if (!mountedRef.current) return
          setReloadOutcome(outcome)
          setVolumesSpec(formatVolumesSpec(outcome.activeVolumes))
          setPreflightReport(outcome.preflight ?? null)
          setConfigReport(outcome.preflight?.configCheck ?? null)
          message.success(outcome.message || t("Zero-downtime pool hot-reload completed"))
          await loadStatus(false)
          onReloadCompleted?.()
        } catch (err) {
          message.error(err instanceof Error ? err.message : t("Hot-reload failed; original topology remains active"))
        } finally {
          mutationRef.current = false
          if (mountedRef.current) setBusyAction(null)
        }
      },
    })
  }

  const modeLabel = mode === "expand" ? t("Expansion") : t("Decommission")
  const canHotReload = Boolean(modeMatches && preflightReport?.readyForHotReload && !isBusy)

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <CardTitle>{t("Zero-Downtime Maintenance & Hot-Reload")}</CardTitle>
            <Badge variant={status?.active ? "default" : "secondary"}>
              {status?.active
                ? t("Maintenance Active ({{mode}})", {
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
        <Button variant="outline" size="sm" onClick={() => void loadStatus(false)} disabled={isBusy}>
          <RiRefreshLine className={busyAction ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />
          <span>{t("Refresh")}</span>
        </Button>
      </CardHeader>

      <CardContent className="space-y-6">
        {loadError ? (
          <Alert variant="destructive">
            <RiAlertLine className="size-4" aria-hidden="true" />
            <AlertTitle>{t("Maintenance Status Unavailable")}</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : null}

        {otherModeActive ? (
          <Alert>
            <RiAlertLine className="size-4" aria-hidden="true" />
            <AlertTitle>{t("Another Maintenance Mode Is Active")}</AlertTitle>
            <AlertDescription>
              {t(
                "Cluster maintenance mode is currently locked for {{activeMode}}. Complete or abort it before starting {{requestedMode}} maintenance.",
                {
                  activeMode: status?.mode === "expand" ? t("Expansion") : t("Decommission"),
                  requestedMode: modeLabel,
                },
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        {reloadOutcome ? (
          <Alert variant={reloadOutcome.reloaded ? "default" : undefined}>
            <RiCheckboxCircleLine className="size-4" aria-hidden="true" />
            <AlertTitle>
              {reloadOutcome.aborted ? t("Maintenance Mode Aborted") : t("Zero-Downtime Hot-Reload Succeeded")}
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
                    <Button onClick={handleEnterMaintenance} disabled={isBusy || otherModeActive}>
                      <RiLockLine className="size-4" aria-hidden="true" />
                      <span>{busyAction === "enter" ? t("Locking...") : t("Enter Maintenance Mode")}</span>
                    </Button>
                  ) : (
                    <Button variant="outline" onClick={handleAbortMaintenance} disabled={isBusy}>
                      <RiLockUnlockLine className="size-4" aria-hidden="true" />
                      <span>{busyAction === "abort" ? t("Unlocking...") : t("Abort & Unlock")}</span>
                    </Button>
                  )}
                </div>
              </div>

              {status ? (
                <div className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{t("Topology Generation")}</p>
                    <p className="font-medium tabular-nums">#{status.topologyGeneration}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{t("Process PID")}</p>
                    <p className="font-medium tabular-nums">{status.processPid || "--"}</p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{t("Config File Status")}</p>
                    <p className="font-medium">
                      {status.configFileExists
                        ? status.configFileChanged
                          ? t("Updated on Disk")
                          : t("Pinned & Unchanged")
                        : t("Inline / API Managed")}
                    </p>
                  </div>
                  <div className="space-y-1">
                    <p className="text-xs text-muted-foreground">{t("Last Verified")}</p>
                    <p className="font-medium">
                      {status.lastPreflightAt
                        ? formatDateTime(status.lastPreflightAt)
                        : status.lastCheckAt
                          ? formatDateTime(status.lastCheckAt)
                          : "--"}
                    </p>
                  </div>
                </div>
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
                        ? t("e.g. Expand cluster with pool node{5...8}")
                        : t("e.g. Remove drained pool node{1...4}")
                    }
                    disabled={isBusy}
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
                    onClick={() => setVolumesSpec(suggestedDecommissionSpec)}
                    disabled={isBusy}
                  >
                    {t("Fill Remaining Pools")}
                  </Button>
                ) : null}
              </div>

              <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <div className="space-y-2">
                  <Label htmlFor={`target-volumes-${mode}`}>{t("Target RUSTFS_VOLUMES")}</Label>
                  <Textarea
                    id={`target-volumes-${mode}`}
                    rows={3}
                    value={volumesSpec}
                    onChange={(event) => {
                      setVolumesSpec(event.target.value)
                      setPreflightReport(null)
                    }}
                    placeholder={
                      mode === "expand"
                        ? "https://node{1...4}:9000/data/rustfs{1...4} https://node{5...8}:9000/data/rustfs{1...8}"
                        : "https://node{5...8}:9000/data/rustfs{1...8}"
                    }
                    className="font-mono text-xs"
                    disabled={isBusy}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor={`config-file-path-${mode}`}>{t("Server Config File Path (Optional)")}</Label>
                  <Input
                    id={`config-file-path-${mode}`}
                    value={configFilePath}
                    onChange={(event) => {
                      setConfigFilePath(event.target.value)
                      setPreflightReport(null)
                    }}
                    placeholder="/etc/default/rustfs"
                    className="font-mono text-xs"
                    disabled={isBusy}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("Leave Target RUSTFS_VOLUMES empty to validate the staged config file directly from disk.")}
                  </p>
                </div>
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
                  <Button variant="outline" onClick={() => void handleCheckConfig()} disabled={isBusy}>
                    <RiShieldCheckLine className="size-4" aria-hidden="true" />
                    <span>{busyAction === "check" ? t("Checking...") : t("Check Configuration")}</span>
                  </Button>
                  <Button variant="secondary" onClick={() => void handlePreflight()} disabled={isBusy}>
                    <RiServerLine className="size-4" aria-hidden="true" />
                    <span>{busyAction === "preflight" ? t("Running Preflight...") : t("Run Preflight Check")}</span>
                  </Button>
                </div>
              </div>

              {preflightReport ? (
                <Alert variant={preflightReport.readyForHotReload ? "default" : "destructive"}>
                  {preflightReport.readyForHotReload ? (
                    <RiCheckboxCircleLine className="size-4" aria-hidden="true" />
                  ) : (
                    <RiAlertLine className="size-4" aria-hidden="true" />
                  )}
                  <AlertTitle>
                    {preflightReport.readyForHotReload
                      ? t("Ready to Exit Maintenance Mode & Hot-Reload")
                      : t("Preflight Verification Blocked Hot-Reload")}
                  </AlertTitle>
                  <AlertDescription>{preflightReport.summary}</AlertDescription>
                </Alert>
              ) : configReport ? (
                <Alert variant={configReport.valid ? "default" : "destructive"}>
                  {configReport.valid ? (
                    <RiCheckboxCircleLine className="size-4" aria-hidden="true" />
                  ) : (
                    <RiAlertLine className="size-4" aria-hidden="true" />
                  )}
                  <AlertTitle>
                    {configReport.valid ? t("Configuration Check Passed") : t("Configuration Check Failed")}
                  </AlertTitle>
                  <AlertDescription>{configReport.summary}</AlertDescription>
                </Alert>
              ) : null}

              {activeDiff ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                    <span>
                      {t("Transition")}: <strong className="text-foreground">{activeDiff.kind}</strong>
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

                  {activeDiff.targetPools.length > 0 ? (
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
                          {activeDiff.targetPools.map((pool) => {
                            const isAdded = activeDiff.addedPools.some((item) => item.cmdLine === pool.cmdLine)
                            return (
                              <TableRow key={`${pool.poolIndex}-${pool.cmdLine}`}>
                                <TableCell className="max-w-[26rem] break-all font-mono text-xs">
                                  {pool.cmdLine}
                                </TableCell>
                                <TableCell>
                                  <Badge variant={isAdded ? "default" : "secondary"}>
                                    {isAdded ? t("Added") : t("Retained")}
                                  </Badge>
                                </TableCell>
                                <TableCell className="tabular-nums text-xs">{formatGeometryLabel(pool)}</TableCell>
                                <TableCell className="tabular-nums text-xs">{pool.endpointCount}</TableCell>
                                <TableCell className="tabular-nums text-xs">{pool.hosts.length}</TableCell>
                              </TableRow>
                            )
                          })}
                        </TableBody>
                      </Table>
                    </div>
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
                          <Badge variant={severityBadgeVariant(item.status)}>{item.status.toUpperCase()}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">{item.summary}</p>
                        {item.remediation ? <p className="text-xs text-amber-600">{item.remediation}</p> : null}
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
                              <Badge variant={severityBadgeVariant(item.status)}>{item.status.toUpperCase()}</Badge>
                            </TableCell>
                            <TableCell className="max-w-[34rem] whitespace-normal text-xs">
                              <p>{item.summary}</p>
                              {item.remediation ? (
                                <p className="mt-1 text-muted-foreground">{item.remediation}</p>
                              ) : null}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </>
              ) : null}

              {preflightReport && preflightReport.nodes.length > 0 ? (
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {t("Cluster Nodes Preflight")}
                  </h4>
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
                          <TableHead scope="col">{t("Clock Skew")}</TableHead>
                          <TableHead scope="col">{t("RLIMIT_NOFILE")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {preflightReport.nodes.map((node) => (
                          <TableRow key={node.endpoint}>
                            <TableCell className="font-mono text-xs">
                              {node.endpoint} {node.isLocal ? `(${t("Local")})` : ""}
                            </TableCell>
                            <TableCell>
                              <Badge variant={node.reachable ? "default" : "destructive"}>
                                {node.reachable ? t("Online") : t("Offline")}
                              </Badge>
                            </TableCell>
                            <TableCell>
                              <Badge variant={node.configMatches === false ? "destructive" : "secondary"}>
                                {node.configMatches === false ? t("Mismatch") : t("Synced")}
                              </Badge>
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
