"use client"

import { useCallback, useMemo, type ReactNode } from "react"
import type { ColumnDef } from "@tanstack/react-table"
import { useTranslation } from "react-i18next"
import { DataTable } from "@/components/data-table/data-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useDataTable } from "@/hooks/use-data-table"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { useRecoveryClient, useRecoveryRead } from "@/hooks/use-recovery"
import { formatDateTimeWithOffset } from "@/lib/functions"
import { RecoveryError } from "@/lib/recovery"
import {
  normalizeBackgroundHealActivity,
  normalizeScannerRecoveryObservation,
  type BackgroundHealActivity,
  type HealSourceActivity,
  type ScannerRecoveryObservation,
} from "@/lib/recovery-sources"

const scannerLabels: Record<ScannerRecoveryObservation["observer"], string> = {
  active: "Active",
  not_started: "Not started",
  stopped: "Stopped",
  unknown: "Unknown",
}

const healLabels: Record<BackgroundHealActivity["state"], string> = {
  active: "Active",
  idle: "Idle",
  degraded: "Degraded",
  disabled: "Disabled",
  uninitialized: "Not initialized",
  unknown: "Unknown",
}

const coverageLabels: Record<BackgroundHealActivity["scope"], string> = {
  complete: "Full cluster coverage",
  partial: "Partial cluster coverage",
  unknown: "Coverage not reported",
}

const reasonLabels = new Map([
  ["notification_system_unavailable", "Peer notification is unavailable."],
  ["peer_topology_incomplete", "Peer topology is incomplete."],
  ["peer_status_unsupported", "Some peers do not support Heal status."],
  ["peer_status_unavailable", "Some peers could not report Heal status."],
])

const sourceLabels: Record<HealSourceActivity["source"], string> = {
  scanner: "Scanner",
  readRepair: "Read repair",
  mrf: "MRF",
  autoHeal: "Automatic heal",
  admin: "Administrator",
  internal: "Internal heal",
}

const activityLabels = { queued: "Queued", active: "Running", retrying: "Waiting to retry" } as const
const activityKeys = ["queued", "active", "retrying"] as const
type Translate = ReturnType<typeof useTranslation>["t"]
type Permission = ReturnType<ReturnType<typeof usePermissions>["capabilityStatus"]>
type FormatCount = (value: number | undefined) => string

function Metrics({ entries }: { entries: { label: string; value: string }[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:flex sm:flex-wrap sm:gap-x-8">
      {entries.map(({ label, value }) => (
        <div className="min-w-0" key={label}>
          <dt className="break-words text-muted-foreground">{label}</dt>
          <dd className="mt-1 font-medium tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function SourceBreakdown({ rows, t, count }: { rows: HealSourceActivity[]; t: Translate; count: FormatCount }) {
  const columns = useMemo<ColumnDef<HealSourceActivity, unknown>[]>(
    () => [
      {
        id: "source",
        enableSorting: false,
        header: t("Source"),
        cell: ({ row }) => t(sourceLabels[row.original.source]),
      },
      ...activityKeys.map((key) => ({
        id: key,
        enableSorting: false,
        header: t(activityLabels[key]),
        cell: ({ row }: { row: { original: HealSourceActivity } }) => count(row.original[key]),
        meta: { align: "end" },
      })),
    ],
    [t, count],
  )
  const { table } = useDataTable({ data: rows, columns, disablePagination: true })
  return (
    <>
      <div className="hidden sm:block">
        <DataTable table={table} caption={t("Heal task sources")} />
      </div>
      <ul className="divide-y border-y text-sm sm:hidden" aria-label={t("Heal task sources")}>
        {rows.map((row) => (
          <li key={row.source} className="space-y-2 py-3">
            <p className="font-medium">{t(sourceLabels[row.source])}</p>
            <Metrics entries={activityKeys.map((key) => ({ label: t(activityLabels[key]), value: count(row[key]) }))} />
          </li>
        ))}
      </ul>
    </>
  )
}

function StatusPanel({
  title,
  permission,
  permissionRequired,
  error,
  loading,
  stale,
  hasData,
  refresh,
  retryPermissions,
  t,
  children,
}: {
  title: string
  permission: Permission
  permissionRequired: string
  error: RecoveryError | null
  loading: boolean
  stale: boolean
  hasData: boolean
  refresh: () => void
  retryPermissions: () => void
  t: Translate
  children: ReactNode
}) {
  return (
    <div className="min-w-0 space-y-3 border-t pt-4" aria-busy={loading}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{title}</h3>
        {permission === "allowed" || permission === "unavailable" ? (
          <Button
            onClick={permission === "allowed" ? refresh : retryPermissions}
            disabled={loading}
            variant="outline"
            size="sm"
            type="button"
            aria-label={title + " · " + t("Refresh")}
            className="min-h-11 sm:min-h-0"
          >
            {loading ? t("Refreshing…") : t("Refresh")}
          </Button>
        ) : null}
      </div>
      {permission === "pending" ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("Loading…")}
        </p>
      ) : permission === "unavailable" ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("Unable to check permissions. Refresh and try again.")}
        </p>
      ) : permission === "denied" || error?.code === "denied" ? (
        <p role="status" className="text-sm text-muted-foreground">
          {permissionRequired}
        </p>
      ) : (
        <>
          {error ? (
            <p role="status" className="text-sm text-muted-foreground">
              {error.code === "unsupported" ? t("This server does not report these observations.") : t(error.message)}
            </p>
          ) : !hasData ? (
            <p role="status" className="text-sm text-muted-foreground">
              {loading ? t("Loading…") : t("Not reported")}
            </p>
          ) : null}
          {hasData ? (
            <>
              {stale ? <Badge variant="outline">{t("Stale")}</Badge> : null}
              {children}
            </>
          ) : null}
        </>
      )}
    </div>
  )
}

export function RecoverySources() {
  const { t, i18n } = useTranslation()
  const client = useRecoveryClient()
  const { capabilityStatus, retryPermissions } = usePermissions()
  useCapabilityChecks([{ capability: "recovery.readiness.view" }, { capability: "recovery.mrf" }])
  const scannerPermission = capabilityStatus("recovery.readiness.view")
  const healPermission = capabilityStatus("recovery.mrf")
  const formatter = useMemo(() => new Intl.NumberFormat(i18n.resolvedLanguage), [i18n.resolvedLanguage])
  const count = useCallback<FormatCount>(
    (value) => (value === undefined ? t("Not reported") : formatter.format(value)),
    [formatter, t],
  )

  const loadScanner = useCallback(
    async (signal: AbortSignal) => {
      if (!client) throw new RecoveryError("network")
      const observation = normalizeScannerRecoveryObservation(await client.scannerHealingStatus(signal))
      if (!observation) throw new RecoveryError("unsupported")
      return observation
    },
    [client],
  )
  const loadHeal = useCallback(
    async (signal: AbortSignal) => {
      if (!client) throw new RecoveryError("network")
      const observation = normalizeBackgroundHealActivity(await client.backgroundHealStatus(signal))
      if (!observation) throw new RecoveryError("unsupported")
      return { observation, retrievedAt: Date.now() }
    },
    [client],
  )
  const scanner = useRecoveryRead(loadScanner, {
    enabled: Boolean(client) && scannerPermission === "allowed",
    identity: client,
    resume: false,
  })
  const heal = useRecoveryRead(loadHeal, {
    enabled: Boolean(client) && healPermission === "allowed",
    identity: client,
    resume: false,
  })

  const healStatus = heal.data?.observation
  return (
    <section id="recovery-sources" aria-labelledby="recovery-sources-heading" className="scroll-mt-20 space-y-5">
      <div>
        <h2 id="recovery-sources-heading" className="text-lg font-semibold">
          {t("Recovery sources")}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("Scanner observations and Heal tasks are separate. Both describe activity, not proof of repair.")}
        </p>
      </div>
      <StatusPanel
        title={t("Scanner repair observations")}
        permission={scannerPermission}
        permissionRequired={t("Scanner observations require the ServerInfo permission.")}
        error={scanner.error}
        loading={scanner.loading}
        stale={scanner.stale}
        hasData={scanner.data !== null}
        refresh={() => void scanner.refresh()}
        retryPermissions={retryPermissions}
        t={t}
      >
        {scanner.data ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="secondary">{t("Read from this node")}</Badge>
              {scanner.data.sampledAt !== undefined ? (
                <span className="text-muted-foreground">
                  {t("Sample time")} · {formatDateTimeWithOffset(scanner.data.sampledAt)}
                </span>
              ) : null}
            </div>
            <Metrics
              entries={[
                {
                  label: t("Heal observer status"),
                  value: t(
                    scanner.data.enabled === false && scanner.data.observer === "not_started"
                      ? "Disabled"
                      : scannerLabels[scanner.data.observer],
                  ),
                },
                { label: t("Tracked tasks"), value: count(scanner.data.pendingTasks) },
                { label: t("Pending candidates"), value: count(scanner.data.pendingCandidates) },
                { label: t("Lost completion notifications"), value: count(scanner.data.lostNotifications) },
              ]}
            />
          </>
        ) : null}
      </StatusPanel>
      <StatusPanel
        title={t("Background heal activity")}
        permission={healPermission}
        permissionRequired={t("Background heal activity requires the Heal permission.")}
        error={heal.error}
        loading={heal.loading}
        stale={heal.stale}
        hasData={heal.data !== null}
        refresh={() => void heal.refresh()}
        retryPermissions={retryPermissions}
        t={t}
      >
        {heal.data && healStatus ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant={healStatus.scope === "complete" ? "secondary" : "outline"}>
                {t(coverageLabels[healStatus.scope])}
              </Badge>
              {healStatus.coverage ? (
                <span className="text-muted-foreground">
                  {t("Responding nodes")} {count(healStatus.coverage.responded)} / {count(healStatus.coverage.expected)}
                </span>
              ) : null}
              <span className="text-muted-foreground">
                {t("Result retrieved at")} · {formatDateTimeWithOffset(heal.data.retrievedAt)}
              </span>
            </div>
            {healStatus.reasons.length > 0 && (
              <ul className="list-disc space-y-1 ps-5 text-sm text-muted-foreground">
                {[...new Set(healStatus.reasons.map((reason) => reasonLabels.get(reason) ?? "Unknown"))].map(
                  (reason) => (
                    <li key={reason}>{t(reason)}</li>
                  ),
                )}
              </ul>
            )}
            <Metrics
              entries={[
                { label: t("Status"), value: t(healLabels[healStatus.state]) },
                ...activityKeys.map((key) => ({ label: t(activityLabels[key]), value: count(healStatus[key]) })),
              ]}
            />
            {healStatus.sources.length > 0 ? <SourceBreakdown rows={healStatus.sources} t={t} count={count} /> : null}
          </>
        ) : null}
      </StatusPanel>
    </section>
  )
}
