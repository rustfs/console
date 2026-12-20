"use client"

import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { usePerformanceData, type PerformanceDataSource } from "@/hooks/use-performance-data"
import { usePermissions } from "@/hooks/use-permissions"
import {
  buildRunningStatusView,
  infrastructureHealth,
  hasUsageSnapshot,
  resolveUsageFreshness,
} from "@/lib/performance-data"
import { cn } from "@/lib/utils"
import { RiArchiveDrawerFill, RiListSettingsFill, RiRefreshLine, RiSecurePaymentFill } from "@remixicon/react"
import { useMemo } from "react"
import { useTranslation } from "react-i18next"
import { PerformanceBackendCard } from "../_components/performance-backend-card"
import { PerformanceExpressCard } from "../_components/performance-express-card"
import { InfrastructureStatus, PerformanceInfrastructureCard } from "../_components/performance-infrastructure-card"
import { PerformanceRecoveryWarnings } from "../_components/performance-recovery-warnings"
import { PerformanceServerList } from "../_components/performance-server-list"
import { PerformanceSummaryCards, StatusTime } from "../_components/performance-summary-cards"
import { PerformanceStatusSources } from "../_components/performance-status-sources"
import { PerformanceScanner } from "../_components/performance-scanner"
import { PerformanceUsageCard } from "../_components/performance-usage-card"

export default function PerformancePage() {
  const { t } = useTranslation()
  const { canAccessPath } = usePermissions()
  const {
    systemInfo,
    metricsInfo,
    datausageinfo,
    storageinfo,
    diagnosticsInfo: lastDiagnostics,
    replacementRecoveryInfo: lastReplacementRecovery,
    replacementRecoveryPending,
    loading,
    refreshing,
    hasLoaded,
    error,
    sourceErrors,
    lastUpdatedAt,
    usageUpdatedAt,
    metricsUpdatedAt,
    refetch,
  } = usePerformanceData()
  const browserHref = canAccessPath("/browser") ? "/browser" : undefined

  const storageBackend = storageinfo.backend
  const diagnosticsInfo = sourceErrors.diagnostics ? undefined : lastDiagnostics
  const replacementRecovery = sourceErrors.replacementRecovery ? undefined : lastReplacementRecovery
  const runningStatus = useMemo(
    () => buildRunningStatusView(systemInfo, diagnosticsInfo),
    [diagnosticsInfo, systemInfo],
  )
  const health = infrastructureHealth(runningStatus, systemInfo.backend, diagnosticsInfo, replacementRecovery)
  const staleTopology = Boolean(sourceErrors.system && lastUpdatedAt)
  const nodeCount = runningStatus.servers?.length ?? 0
  const compact = nodeCount <= 5

  const usageFreshness = useMemo(
    () =>
      resolveUsageFreshness(diagnosticsInfo?.usageFreshness, {
        hasData: hasUsageSnapshot(datausageinfo),
        error: sourceErrors.usage,
        lastUpdatedAt: usageUpdatedAt,
      }),
    [datausageinfo, diagnosticsInfo?.usageFreshness, sourceErrors.usage, usageUpdatedAt],
  )

  const backendInfo = useMemo(
    () => [
      {
        icon: RiArchiveDrawerFill,
        title: t("Backend Type"),
        value: systemInfo.backend?.backendType ?? storageBackend?.BackendType,
      },
      {
        icon: RiSecurePaymentFill,
        title: t("Standard Storage Parity"),
        value: storageBackend?.StandardSCParity,
      },
      {
        icon: RiListSettingsFill,
        title: t("Reduced Redundancy Parity"),
        value: storageBackend?.RRSCParity,
      },
    ],
    [storageBackend, systemInfo.backend?.backendType, t],
  )

  const unavailableSources = Object.keys(sourceErrors) as PerformanceDataSource[]
  const sourceLabels: Record<PerformanceDataSource, string> = {
    system: t("Cluster information"),
    usage: t("Storage Usage Statistics"),
    storage: t("Storage Configuration"),
    metrics: t("Scanner metrics"),
    diagnostics: t("Cluster diagnostics"),
    replacementRecovery: t("Replacement recovery"),
  }

  const refreshAction = (
    <div className="flex flex-wrap items-center gap-3">
      {lastUpdatedAt && (
        <span className="text-xs text-muted-foreground">
          {t("Last refreshed")} · <StatusTime value={lastUpdatedAt.toISOString()} />
        </span>
      )}
      <Button variant="outline" className="min-h-11 sm:min-h-0" onClick={refetch} disabled={refreshing}>
        <RiRefreshLine
          className={cn("me-2 size-4", refreshing && "animate-spin motion-reduce:animate-none")}
          aria-hidden
        />
        {refreshing ? t("Refreshing…") : t("Refresh")}
      </Button>
    </div>
  )

  if (loading && !hasLoaded) {
    return (
      <Page>
        <PageHeader>
          <h1 className="text-2xl font-bold">{t("Running Status")}</h1>
        </PageHeader>
        <div className="flex min-h-64 items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
          <Spinner className="size-6 motion-reduce:animate-none" role="presentation" aria-hidden />
          <span>{t("Loading…")}</span>
        </div>
      </Page>
    )
  }

  if (error) {
    return (
      <Page>
        <PageHeader actions={refreshAction}>
          <h1 className="text-2xl font-bold">{t("Running Status")}</h1>
        </PageHeader>
        <div className="border border-destructive/50 bg-destructive/10 p-6" role="alert">
          <p className="font-medium text-destructive">{t(error)}</p>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("Check your connection, then refresh the status page.")}
          </p>
          <Button variant="outline" className="mt-4 min-h-11 sm:min-h-0" onClick={refetch} disabled={refreshing}>
            <RiRefreshLine
              className={cn("me-2 size-4", refreshing && "animate-spin motion-reduce:animate-none")}
              aria-hidden
            />
            {refreshing ? t("Refreshing…") : t("Refresh")}
          </Button>
        </div>
      </Page>
    )
  }

  return (
    <Page className="@container gap-5">
      <PageHeader actions={refreshAction} className="[&>div]:gap-3">
        <h1 className="text-2xl font-bold">{t("Running Status")}</h1>
        <InfrastructureStatus state={health.state} stale={staleTopology} t={t} />
      </PageHeader>
      <div className="space-y-5" aria-busy={refreshing}>
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {refreshing
            ? t("Refreshing…")
            : !unavailableSources.length && lastUpdatedAt
              ? t("Status refreshed successfully")
              : ""}
        </span>

        {unavailableSources.length ? (
          <div className="border border-warning/40 bg-warning/10 p-4" role="status" aria-live="polite">
            <p className="text-sm font-medium">{t("Some status data is unavailable.")}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("Previously loaded values may be stale.")} {t("Unavailable")}:{" "}
              {unavailableSources.map((source) => sourceLabels[source]).join(", ")}. {t("Refresh to try again.")}
            </p>
          </div>
        ) : null}

        <PerformanceRecoveryWarnings health={health} stale={staleTopology} pending={replacementRecoveryPending} t={t} />

        <div className="grid min-w-0 border bg-card xl:grid-cols-[minmax(0,1.46fr)_minmax(0,1fr)] xl:py-5">
          <PerformanceInfrastructureCard
            health={health}
            stale={staleTopology}
            recoveryPending={replacementRecoveryPending}
            t={t}
          />
          <PerformanceUsageCard capacity={datausageinfo} failed={Boolean(sourceErrors.usage)} t={t} />
        </div>

        <div className="grid items-start gap-4 @min-[56rem]:grid-cols-[minmax(0,1.46fr)_minmax(0,1fr)] 2xl:gap-5">
          <div
            className={cn(
              "grid min-w-0 gap-4 2xl:gap-5 @min-[56rem]:col-start-2 @min-[56rem]:row-start-1",
              compact ? "@min-[56rem]:contents" : "grid-rows-[1fr_min-content]",
              nodeCount <= 8 && "self-stretch",
            )}
          >
            <div
              className={cn(
                "grid min-w-0 gap-4 @min-[40rem]:grid-cols-2 @min-[56rem]:grid-cols-1 2xl:gap-5",
                compact && "@min-[56rem]:col-start-2 @min-[56rem]:row-span-2 @min-[56rem]:row-start-1 self-stretch",
              )}
            >
              <PerformanceSummaryCards
                system={systemInfo}
                browserHref={browserHref}
                previous={sourceErrors.system && lastUpdatedAt ? lastUpdatedAt : undefined}
              />
              <PerformanceScanner
                metrics={metricsInfo}
                failed={Boolean(sourceErrors.metrics)}
                lastUpdatedAt={metricsUpdatedAt}
              />
            </div>
            <div
              className={cn(
                "min-w-0 divide-y border bg-card",
                compact && "@min-[56rem]:col-start-1 @min-[56rem]:row-start-2",
              )}
            >
              <PerformanceStatusSources
                diagnostics={lastDiagnostics}
                usageFreshness={diagnosticsInfo ? usageFreshness : undefined}
                stale={Boolean(sourceErrors.system || sourceErrors.diagnostics)}
                refreshing={refreshing}
                onRefresh={refetch}
                t={t}
              />
              <PerformanceBackendCard
                items={backendInfo}
                stale={Boolean(sourceErrors.system || sourceErrors.storage)}
                t={t}
              />
            </div>
          </div>
          <div className="min-w-0 @min-[56rem]:col-start-1 @min-[56rem]:row-start-1">
            <PerformanceServerList
              servers={runningStatus.servers}
              diagnostics={diagnosticsInfo}
              topology={runningStatus.topology}
              stale={staleTopology}
              t={t}
            />
          </div>
        </div>

        <PerformanceExpressCard t={t} />
      </div>
    </Page>
  )
}
