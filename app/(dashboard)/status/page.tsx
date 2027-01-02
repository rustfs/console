"use client"

import { RiArchiveDrawerFill, RiListSettingsFill, RiRefreshLine, RiSecurePaymentFill } from "@remixicon/react"
import { Suspense } from "react"
import { useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { Page } from "@/components/page"
import { EnterpriseSupportPrompt } from "@/components/enterprise/entry"
import { PageHeader } from "@/components/page-header"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { usePerformanceData } from "@/hooks/use-performance-data"
import { usePermissions } from "@/hooks/use-permissions"
import { buildRunningStatusView } from "@/lib/performance-data"
import { cn } from "@/lib/utils"
import { PerformanceBackendCard } from "../_components/performance-backend-card"
import { PerformanceExpressCard } from "../_components/performance-express-card"
import { PerformanceServerList } from "../_components/performance-server-list"
import { PerformanceSummaryCards, StatusTime } from "../_components/performance-summary-cards"
import { PerformanceUsageCard } from "../_components/performance-usage-card"
import { HealDialog } from "./heal-dialog"

export default function RunningStatusPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <RunningStatus />
    </Suspense>
  )
}

function RunningStatus() {
  const { t } = useTranslation()
  const { canAccessPath, permissionServiceStatus, hasPendingChecks } = usePermissions()
  const endpoint = useSearchParams().get("node")
  const { system, inventory, capacity, storage, loading, refreshing, refetch } = usePerformanceData()
  const waiting =
    loading ||
    (!system && !inventory && !capacity && !storage && (permissionServiceStatus === "pending" || hasPendingChecks()))
  const summary = {
    ...system?.value,
    inventory: inventory?.value ?? system?.value?.inventory,
    backend: storage?.value?.topology ?? system?.value?.backend,
  }
  const view = system?.value && buildRunningStatusView(summary)
  const backend = storage?.value?.backend
  const capacityValue = storage?.value?.capacity ?? capacity?.value
  const stale = Boolean(system?.error || (storage?.value?.topology && storage.error))
  const lastUpdatedAt = system?.updatedAt ?? inventory?.updatedAt ?? capacity?.updatedAt ?? storage?.updatedAt
  const errors = [
    { label: t("Cluster information"), source: system },
    { label: t("Measured objects"), source: inventory },
    { label: t("Storage capacity"), source: capacity },
    { label: t("Storage Configuration"), source: storage },
  ].filter(({ source }) => source?.error)
  const hasData = Boolean(system?.value || inventory?.value || capacityValue || storage?.value)
  const status = stale
    ? t("Stale")
    : view?.health === "online"
      ? t("All nodes and disks online")
      : view?.health === "attention"
        ? t("Cluster needs attention")
        : t("Cluster status is incomplete")

  return (
    <Page className="@container gap-4">
      <PageHeader
        className="[&>div]:gap-3"
        actions={
          <>
            {lastUpdatedAt && (
              <span className="me-1 text-xs text-muted-foreground">
                {t("Last refreshed")} <StatusTime value={lastUpdatedAt.toISOString()} />
              </span>
            )}
            <HealDialog />
            <Button variant="outline" className="min-h-11 sm:min-h-0" onClick={refetch} disabled={refreshing}>
              <RiRefreshLine
                className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")}
                aria-hidden
              />
              {refreshing ? t("Refreshing…") : t("Refresh")}
            </Button>
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Running Status")}</h1>
        {view && (
          <span className="inline-flex items-center gap-2 self-center text-sm" role="status">
            <span
              aria-hidden
              className={cn(
                "size-2",
                stale || view.health === "unknown"
                  ? "bg-warning"
                  : view.health === "online"
                    ? "bg-success"
                    : "bg-destructive",
              )}
            />
            {status}
          </span>
        )}
      </PageHeader>
      <div className="space-y-4" aria-busy={refreshing}>
        {waiting ? (
          <div className="flex min-h-64 items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
            <Spinner className="size-6 motion-reduce:animate-none" role="presentation" aria-hidden />
            {t("Loading…")}
          </div>
        ) : !hasData ? (
          <p role="alert" className="border-s-2 border-destructive bg-destructive/10 p-4 text-sm">
            {errors.some(({ source }) => source?.error === "failed")
              ? t("Unable to load cluster status. Check your connection and refresh.")
              : t("Access Denied")}
          </p>
        ) : null}
        {hasData && errors.length > 0 && (
          <div role="status" className="border-s-2 border-warning bg-warning/10 p-4 text-sm">
            <p className="font-medium">{t("Some status data is unavailable.")}</p>
            {errors.map(({ label, source }) => (
              <p key={label} className="mt-1">
                {label} ·{" "}
                {source?.error === "denied" ? (
                  t("Access Denied")
                ) : source?.updatedAt ? (
                  <>
                    {t("Stale")} · {t("Last successful update")} <StatusTime value={source.updatedAt.toISOString()} />
                  </>
                ) : (
                  t("Unavailable")
                )}
              </p>
            ))}
          </div>
        )}
        {(view || summary.inventory) && (
          <PerformanceSummaryCards
            system={summary}
            view={view}
            browserHref={canAccessPath("/browser") ? "/browser" : undefined}
          />
        )}
        {capacityValue && (
          <PerformanceUsageCard
            capacity={capacityValue}
            failed={Boolean(storage?.value?.capacity ? storage.error : capacity?.error)}
            t={t}
          />
        )}
        {view && (
          <PerformanceServerList key={endpoint} servers={view.servers} initialEndpoint={endpoint} stale={stale} t={t} />
        )}
        {backend && (
          <div className="border bg-card">
            <PerformanceBackendCard
              items={[
                {
                  icon: RiArchiveDrawerFill,
                  title: t("Backend Type"),
                  value: backend.BackendType ?? system?.value?.backend?.backendType,
                },
                { icon: RiSecurePaymentFill, title: t("Standard Storage Parity"), value: backend.StandardSCParity },
                { icon: RiListSettingsFill, title: t("Reduced Redundancy Parity"), value: backend.RRSCParity },
              ]}
              stale={Boolean(storage?.error)}
              t={t}
            />
          </div>
        )}

        <PerformanceExpressCard t={t} />
      </div>
      {!waiting && view?.health === "online" && errors.length === 0 && <EnterpriseSupportPrompt source="status" />}
    </Page>
  )
}
