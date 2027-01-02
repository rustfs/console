"use client"

import Link from "next/link"
import { useTranslation } from "react-i18next"
import { RiAlertLine, RiArrowRightUpLine, RiPulseLine, RiRefreshLine } from "@remixicon/react"
import { PoolReadBoundary } from "@/components/pools/operation-snapshot"
import { Page } from "@/components/page"
import { EnterpriseSupportPrompt } from "@/components/enterprise/entry"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/dialog"
import { OfflineGuide } from "@/components/pools/expansion-guide"
import { ExpansionWizard } from "@/components/pools/expansion-wizard"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { usePermissions } from "@/hooks/use-permissions"
import { useDataTable } from "@/hooks/use-data-table"
import { usePoolExpansion } from "@/hooks/use-pool-expansion"
import { formatDateTime } from "@/lib/functions"
import {
  findPoolGeometry,
  formatPoolStripeGeometry,
  type PoolSummary,
  type PoolMaintenanceStatus,
  type PoolsOverview,
} from "@/lib/pool-operations"

function RuntimeDetails({ status }: { status: PoolMaintenanceStatus }) {
  const { t } = useTranslation()
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="link" className="px-0 text-link" />}>
        <RiPulseLine aria-hidden />
        {t("Runtime details")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Runtime details")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <dl className="divide-y text-sm">
            {[
              [t("Topology Generation"), status.topologyGeneration],
              [t("Process PID"), status.processPid],
              [t("Server Config File"), status.configFilePath],
              [
                t("Config File Status"),
                status.configFileChanged
                  ? t("Updated on Disk")
                  : status.configFileLocked
                    ? t("Pinned & Unchanged")
                    : status.configFileExists
                      ? t("Available")
                      : t("Inline / API Managed"),
              ],
              [t("Locked By"), status.enteredBy],
              [t("Maintenance Reason"), status.reason],
              [t("Last Verified"), formatDateTime(status.lastPreflightAt ?? status.lastCheckAt)],
            ].map(([label, value]) => (
              <div className="flex justify-between gap-4 py-2" key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="text-end wrap-anywhere">{value ?? "—"}</dd>
              </div>
            ))}
          </dl>
          <h3 className="text-sm font-medium">{t("Active configuration")}</h3>
          <pre className="bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">
            {status.activeVolumes.join("\n")}
          </pre>
          {status.pendingCommit?.targetVolumes && (
            <>
              <h3 className="text-sm font-medium">{t("Target RUSTFS_VOLUMES")}</h3>
              <pre className="bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">
                {status.pendingCommit.targetVolumes.join("\n")}
              </pre>
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <DialogClose data-slot="button" render={<Button variant="outline" />}>
            {t("Close")}
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ActivePools({ overview, status }: { overview: PoolsOverview; status: PoolMaintenanceStatus | null }) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  function lifecycle(pool: PoolSummary) {
    switch (pool.status.trim().toLowerCase()) {
      case "active":
        return <span className="text-success">{t("Active")}</span>
      case "decommissioning":
        return t("Decommissioning")
      case "decommissioned":
        return t("Decommissioned")
      case "blocked":
        return t("Blocked")
      default:
        return pool.status || t("Unknown")
    }
  }
  function stripe(pool: PoolSummary) {
    const geometry = findPoolGeometry(pool, status?.activePools ?? [])
    return formatPoolStripeGeometry(geometry)
  }
  function usage(pool: PoolSummary) {
    return (
      <div className="flex min-w-28 items-center gap-2">
        <Progress className="min-w-0 flex-1" value={pool.usagePercent} aria-label={`${pool.name} ${t("Usage")}`} />
        <span className="text-xs tabular-nums">{Math.round(pool.usagePercent * 10) / 10}%</span>
      </div>
    )
  }
  const { table } = useDataTable<PoolSummary>({
    data: overview.pools,
    disablePagination: true,
    getRowId: (row) => row.id,
    columns: [
      {
        id: "name",
        header: t("Pool"),
        cell: ({ row }) => (
          <code className="block max-w-sm text-xs whitespace-normal wrap-anywhere">{row.original.name}</code>
        ),
      },
      { id: "status", header: t("Status"), cell: ({ row }) => lifecycle(row.original) },
      { id: "geometry", header: t("Erasure Stripe Geometry"), cell: ({ row }) => stripe(row.original) },
      { id: "capacity", header: t("Total Capacity"), cell: ({ row }) => formatBytes(row.original.total) },
      { id: "available", header: t("Available"), cell: ({ row }) => formatBytes(row.original.available) },
      { id: "usage", header: t("Usage"), cell: ({ row }) => usage(row.original) },
    ],
  })
  return (
    <section className="min-w-0 border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-x-4 px-4 py-3 xl:px-6">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          {t("Active Storage Pools")}
          <Badge variant="outline">{overview.poolCount}</Badge>
        </h2>
        {status && <RuntimeDetails status={status} />}
      </div>
      {overview.poolCount > 1 && (
        <p className="px-4 pb-3 text-xs text-muted-foreground xl:px-6">
          {t("Total Capacity")}: {formatBytes(overview.totalCapacity)} · {t("Used Capacity")}:{" "}
          {formatBytes(overview.totalUsedCapacity)} · {t("Available")}: {formatBytes(overview.totalAvailableCapacity)}
        </p>
      )}
      <div className="hidden lg:block">
        <DataTable table={table} caption={t("Active cluster storage pools")} />
      </div>
      <div className="divide-y border-t lg:hidden">
        {overview.pools.length === 0 && <p className="p-4 text-muted-foreground">{t("No Data")}</p>}
        {overview.pools.map((pool) => (
          <div key={pool.id} className="space-y-2 p-4 text-xs">
            <code className="wrap-anywhere">{pool.name}</code>
            <div className="flex flex-wrap justify-between gap-2">
              <span>{lifecycle(pool)}</span>
              <span>
                {t("Erasure Stripe Geometry")}: {stripe(pool)}
              </span>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <span>
                {t("Total Capacity")}: {formatBytes(pool.total)}
              </span>
              <span>
                {t("Available")}: {formatBytes(pool.available)}
              </span>
            </div>
            {usage(pool)}
          </div>
        ))}
      </div>
    </section>
  )
}

export default function PoolExpandPage() {
  return (
    <PoolReadBoundary mode="expand">
      <NativePoolExpandPage />
    </PoolReadBoundary>
  )
}

function NativePoolExpandPage() {
  const { t } = useTranslation()
  const { canAccessPath } = usePermissions()
  const wizard = usePoolExpansion()
  const { status, statusError, overview, overviewError, busy, pending } = wizard
  const loading = busy === "refresh" && !status && !overview
  const canRebalance = canAccessPath("/rebalance")
  const state =
    statusError || !status
      ? t("Maintenance status unknown")
      : pending
        ? t("Awaiting sync")
        : status.active
          ? t("Maintenance Active ({mode})", {
              mode:
                status.mode === "expand"
                  ? t("Expansion")
                  : status.mode === "decommission"
                    ? t("Decommission")
                    : t("Unknown"),
            })
          : t("Not in maintenance")
  return (
    <Page className="gap-5">
      <PageHeader
        actions={
          <>
            {!status?.active && !pending && !wizard.outcome && (
              <OfflineGuide onPlan={wizard.allowed.enter ? wizard.planOffline : undefined} />
            )}
            {canRebalance && !status?.active && !pending && !wizard.outcome && (
              <Link href="/rebalance" className={buttonVariants({ variant: "outline" })}>
                {t("Rebalance")}
                <RiArrowRightUpLine aria-hidden />
              </Link>
            )}
            <Button variant="outline" disabled={!!busy} onClick={() => void wizard.refresh()}>
              <RiRefreshLine className={busy === "refresh" ? "animate-spin" : ""} aria-hidden />
              {t("Refresh")}
            </Button>
          </>
        }
      >
        <h1 className="text-2xl font-bold">
          {wizard.step === "offline" ? t("Offline expansion") : t("Online expansion")}
        </h1>
        <Badge variant="outline">{t("Beta")}</Badge>
        {!loading && (
          <span
            role="status"
            className={`border-s ps-3 text-xs ${status?.active || pending ? "text-warning" : "text-muted-foreground"}`}
          >
            {state}
          </span>
        )}
      </PageHeader>
      {loading ? (
        <div className="flex justify-center py-12">
          <Spinner className="size-6" />
        </div>
      ) : (
        <>
          <ExpansionWizard wizard={wizard} canRebalance={canRebalance} />
          {wizard.allowed.enter && overview && !overviewError && !wizard.actionError && !status?.lastError && (
            <EnterpriseSupportPrompt source="expand" />
          )}
          {overviewError && (
            <Alert variant="destructive">
              <RiAlertLine aria-hidden />
              <AlertTitle>{overview ? t("Pool information is out of date.") : t("Load Failed")}</AlertTitle>
              <AlertDescription>{overviewError}</AlertDescription>
            </Alert>
          )}
          {overview && <ActivePools overview={overview} status={statusError ? null : status} />}
        </>
      )}
    </Page>
  )
}
