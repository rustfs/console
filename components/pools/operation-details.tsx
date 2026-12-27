"use client"

import type { ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { DataTable } from "@/components/data-table/data-table"
import { Button } from "@/components/ui/button"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useDataTable } from "@/hooks/use-data-table"
import type {
  GetPoolResponse,
  GetRebalanceResponse,
  ListDecommissionsResponse,
  ListPoolsResponse,
} from "@/lib/admin-v5-contract"

type Section = ListPoolsResponse["maintenanceStatus"]
type Decommission = ListDecommissionsResponse["decommissions"][number]
type Progress = GetRebalanceResponse["pools"][number]

const labels = {
  CONFIGURED: "Configured",
  BLOCKED: "Blocked",
  DECOMMISSIONED: "Decommissioned",
  DECOMMISSIONING: "Decommissioning",
  UNKNOWN: "Unknown",
  AVAILABLE: "Available",
  PERMISSION_DENIED: "Access Denied",
  UNSUPPORTED: "Unsupported",
  UNAVAILABLE: "Unavailable",
  NOT_CONFIGURED: "Not configured",
  RUNNING: "Running",
  STOPPING: "Stopping",
  STOPPED: "Stopped",
  COMPLETED: "Completed",
  FAILED: "Failed",
  NOT_STARTED: "Never run",
  NOT_PARTICIPATING: "Not participating",
  QUEUED: "Queued",
  COMPLETE: "Complete",
  CANCELLED: "Canceled",
} as const

export function SectionValue({ status, children }: { status: Section; children?: ReactNode }) {
  const { t } = useTranslation()
  return (
    <>
      {children ?? t(labels[status?.state ?? "UNKNOWN"])}
      {status?.stale && <span className="ms-2 text-warning">{t("Stale")}</span>}
    </>
  )
}

export function Maintenance({ page }: { page: ListPoolsResponse }) {
  const { t } = useTranslation()
  const window = page.maintenance
  return (
    <SectionValue status={page.maintenanceStatus}>
      {window && (
        <>
          {window.active
            ? t("Maintenance Active ({mode})", {
                mode:
                  window.mode === "EXPAND"
                    ? t("Expansion")
                    : window.mode === "DECOMMISSION"
                      ? t("Decommission")
                      : t("Unknown"),
              })
            : t("Not in maintenance")}
          {window.owner && <span className="ms-1 break-all">({window.owner})</span>}
          {window.pendingCommit && <p className="text-warning">{t("Commit pending")}</p>}
        </>
      )}
    </SectionValue>
  )
}

function Bytes({ value }: { value?: string }) {
  const { t } = useTranslation()
  const format = useFormatBytes()
  return value === undefined ? (
    t("Unknown")
  ) : (
    <span className="tabular-nums" title={value}>
      {format(BigInt(value))}
    </span>
  )
}

export function Retirement({ record }: { record: Decommission }) {
  const { t } = useTranslation()
  const { progress } = record
  return (
    <div>
      {t(labels[progress.state])} · <Bytes value={progress.completed} /> / <Bytes value={progress.total} />
      {progress.lastError && (
        <p className="break-all text-destructive">
          {t("Last error")}: {progress.lastError.reason}
        </p>
      )}
      {progress.updateTime && (
        <p className="text-xs text-muted-foreground">
          {t("Updated At")}: {progress.updateTime}
        </p>
      )}
    </div>
  )
}

function Movement({ progress }: { progress: Progress }) {
  const { t } = useTranslation()
  return (
    <div>
      {t(labels[progress.state])} · {t("Bytes Moved")}: <Bytes value={progress.movedBytes} />
      {progress.lastError && (
        <p className="break-all text-destructive">
          {t("Last error")}: {progress.lastError.reason}
        </p>
      )}
    </div>
  )
}

export function RebalanceState({ status, run }: { status: Section; run?: ListPoolsResponse["rebalance"] }) {
  const { t } = useTranslation()
  return (
    <SectionValue status={status}>
      {run && (
        <>
          {t(labels[run.state])}
          {run.pendingTerminalReload && <p className="text-warning">{t("Pending terminal reload")}</p>}
        </>
      )}
    </SectionValue>
  )
}

export function RunDetails({ run }: { run: GetRebalanceResponse }) {
  const { t } = useTranslation()
  const stop = run.stopPropagation
  return (
    <section aria-label={t("Rebalance Status")} className="min-w-0 space-y-3 text-sm">
      {stop && (
        <div className="space-y-1">
          <p>
            {t("Stop propagation failures")}: {stop.stopFailureCount}
            {stop.stopAttemptTime && <span className="ms-2 text-muted-foreground">{stop.stopAttemptTime}</span>}
          </p>
          <p>
            {t("Terminal reload failures")}: {stop.terminalReloadFailureCount}
            {stop.terminalReloadAttemptTime && (
              <span className="ms-2 text-muted-foreground">{stop.terminalReloadAttemptTime}</span>
            )}
          </p>
        </div>
      )}
      {run.pools.length > 0 && (
        <>
          <h2 className="font-semibold">
            {run.poolBinding === "HISTORICAL" ? t("Historical pools") : t("Storage pools")}
          </h2>
          <dl className="divide-y">
            {run.pools.map((entry) => (
              <div key={entry.pool} className="grid gap-2 py-3 md:grid-cols-2">
                <dt className="font-mono text-xs break-all">{entry.pool}</dt>
                <dd>
                  <Movement progress={entry} />
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </section>
  )
}

export function PoolFacts({ row }: { row: GetPoolResponse }) {
  const { t } = useTranslation()
  return (
    <div className="min-w-0 space-y-1 text-sm">
      <div>
        {t(labels[row.state])} · {t("Used Capacity")}: <Bytes value={row.usedBytes} /> /{" "}
        <Bytes value={row.totalBytes} />
      </div>
      <p className="text-xs text-muted-foreground">
        {t("Erasure Stripe Geometry")}: {row.erasureSets} × {row.stripeWidth} · {t("Standard Storage Parity")}:{" "}
        {row.standardParity} · {t("Reduced Redundancy Parity")}: {row.rrsParity}
      </p>
    </div>
  )
}

export function PoolRows({
  page,
  showProgress,
  action,
  onDetails,
}: {
  page: ListPoolsResponse
  showProgress: boolean
  action?: (name: string) => ReactNode
  onDetails?: (name: string) => void
}) {
  const { t } = useTranslation()
  const { table } = useDataTable<GetPoolResponse>({
    data: page.pools,
    disablePagination: true,
    getRowId: (row) => row.name,
    columns: [
      {
        id: "name",
        header: t("Pool"),
        meta: { width: "38%" },
        cell: ({ row: { original } }) => (
          <div className="grid min-w-0 gap-1 whitespace-normal">
            <code className="text-xs break-all">{original.name}</code>
            {action?.(original.name)}
            {onDetails && (
              <Button
                variant="link"
                size="sm"
                className="w-fit px-0"
                aria-label={t("Details") + " " + original.name}
                onClick={() => onDetails(original.name)}
              >
                {t("Details")}
              </Button>
            )}
          </div>
        ),
      },
      {
        id: "state",
        header: t("Status"),
        cell: ({ row: { original } }) => (
          <div className="space-y-2 whitespace-normal">
            <PoolFacts row={original} />
            {original.decommission && (
              <div>
                {t("Decommission")}
                <Retirement record={original.decommission} />
              </div>
            )}
            {showProgress && original.rebalanceProgress && (
              <div>
                {t("Rebalance")}
                <Movement progress={original.rebalanceProgress} />
              </div>
            )}
          </div>
        ),
      },
    ],
  })
  return <DataTable table={table} tableClass="table-fixed" caption={t("Storage pools")} emptyTitle={t("No Data")} />
}
