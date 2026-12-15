"use client"

import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiArrowRightLine, RiListCheck, RiRefreshLine } from "@remixicon/react"
import type { ColumnDef } from "@tanstack/react-table"
import { DataTable } from "@/components/data-table/data-table"
import { EmptyState } from "@/components/empty-state"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useDataTable } from "@/hooks/use-data-table"
import type { RecoveryPageState } from "@/hooks/use-recovery"
import { Input } from "@/components/ui/input"
import { MRF_STATUS_LABELS } from "@/lib/recovery-display"
import { groupMrfResponsibilities } from "@/lib/recovery"
import type { MrfGroup } from "@/types/recovery"
import { MrfStatus, ObservationCoverage, RecoveryFailure } from "./status"

export type MrfTarget = MrfGroup["responsibilities"][number]

function GroupIdentity({ group }: { group: MrfGroup }) {
  const { t } = useTranslation()
  return (
    <div className="flex min-w-0 flex-col gap-1 text-xs">
      <span className="break-all">
        {t("Version slot")}: <span className="font-mono">{group.versionId ?? t("Null / unversioned slot")}</span>
      </span>
      <span className="break-all text-muted-foreground">
        {t("Source bucket identity")}:{" "}
        <span className="font-mono">{group.sourceBucketIncarnationId ?? t("Unknown")}</span>
      </span>
    </div>
  )
}

function GroupResponsibilities({ group, onInspect }: { group: MrfGroup; onInspect: (target: MrfTarget) => void }) {
  const { t } = useTranslation()
  return (
    <ul className="flex min-w-0 flex-col gap-3 whitespace-normal">
      {group.responsibilities.map((target) => (
        <li
          key={`${target.nodeId}:${target.responsibility.responsibilityId}`}
          className="flex min-w-0 flex-wrap items-center justify-between gap-3"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <span className="break-all text-xs">{target.host}</span>
            <MrfStatus status={target.responsibility.status} />
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-11 shrink-0 sm:min-h-0"
            data-recovery-target={target.nodeId + ":" + target.responsibility.responsibilityId}
            onClick={() => onInspect(target)}
            aria-label={t("View responsibility on {node}", { node: target.host })}
          >
            {t("View details")}
          </Button>
        </li>
      ))}
    </ul>
  )
}

export function RecoveryList({
  list,
  active,
  onActive,
  onInspect,
}: {
  list: RecoveryPageState
  active: boolean
  onActive: (value: boolean) => void
  onInspect: (target: MrfTarget) => void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState("")
  const [status, setStatus] = useState("")
  const all = useMemo(() => (list.data ? groupMrfResponsibilities(list.data) : []), [list.data])
  const known = all.filter((group) => group.sourceBucketIncarnationId !== null).length
  const unknown = all.length - known
  const rows = useMemo(
    () =>
      all.flatMap((group) =>
        group.responsibilities.map((target) => ({
          ...group,
          id: target.nodeId + ":" + target.responsibility.responsibilityId,
          responsibilities: [target],
        })),
      ),
    [all],
  )
  const groups = useMemo(
    () =>
      rows.filter(({ responsibilities: [target] }) => {
        const row = target.responsibility
        return (
          (!status || row.status === status) &&
          [target.nodeId, target.host, row.bucket, row.object, row.responsibilityId].some((value) =>
            value.toLowerCase().includes(query.trim().toLowerCase()),
          )
        )
      }),
    [rows, status, query],
  )
  const clear = () => {
    setQuery("")
    setStatus("")
  }
  const noResult = !groups.length && rows.length > 0
  const emptyTitle = noResult ? t("No matching records on this page") : t("No responsibilities observed on this page")
  const columns = useMemo<ColumnDef<MrfGroup>[]>(
    () => [
      {
        id: "object",
        header: t("Object"),
        cell: ({ row }) => (
          <div className="flex min-w-0 max-w-sm flex-col gap-2 whitespace-normal">
            <span className="text-xs text-muted-foreground break-all">{row.original.bucket}</span>
            <span className="line-clamp-3 break-all font-mono text-sm">{row.original.object}</span>
            <GroupIdentity group={row.original} />
          </div>
        ),
      },
      {
        id: "responsibilities",
        header: t("Responsibilities by node"),
        cell: ({ row }) => <GroupResponsibilities group={row.original} onInspect={onInspect} />,
      },
    ],
    [onInspect, t],
  )
  const { table } = useDataTable({ data: groups, columns, disablePagination: true, getRowId: (row) => row.id })
  return (
    <section aria-labelledby="recovery-list-title" className="flex min-w-0 flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 tabIndex={-1} id="recovery-list-title" className="text-lg font-semibold">
          {t("Recovery records")}
        </h2>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 sm:min-h-0"
            aria-pressed={active}
            onClick={() => {
              clear()
              onActive(!active)
            }}
          >
            {active ? t("Unverified responsibilities") : t("Active responsibilities")}
          </Button>
          <Button
            type="button"
            variant={list.data ? "outline" : "default"}
            disabled={list.loading}
            onClick={() => void list.load()}
            className="min-h-11 sm:min-h-0"
          >
            {list.loading ? (
              <Spinner data-icon="inline-start" />
            ) : list.data ? (
              <RiRefreshLine data-icon="inline-start" />
            ) : (
              <RiListCheck data-icon="inline-start" />
            )}
            {list.data ? t("Restart observation") : active ? t("Load active records") : t("Load responsibilities")}
          </Button>
          {list.data?.nextCursor && !list.invalid && (
            <Button
              type="button"
              variant="outline"
              disabled={list.loading}
              onClick={() => void list.load(list.data?.nextCursor ?? undefined)}
              className="min-h-11 sm:min-h-0"
            >
              {t("Next page")}
              <RiArrowRightLine data-icon="inline-end" />
            </Button>
          )}
        </div>
      </div>
      <p className="text-sm text-muted-foreground">
        {t(
          "Historical responsibilities refer to their source bucket identity and version slot. They do not establish the health of a current object with the same name.",
        )}
      </p>
      {list.error && <RecoveryFailure error={list.error} onRetry={() => void list.refresh()} />}
      {list.stale && list.data && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("Previous observation · may be stale")}
        </p>
      )}
      {list.data && (
        <>
          <ObservationCoverage data={list.data} cursor={list.cursor} />
          <div className="flex flex-col gap-3 sm:flex-row">
            <Input
              type="search"
              aria-label={t("Filter this page by node, bucket, key or ID")}
              placeholder={t("Filter this page by node, bucket, key or ID")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="min-h-11 sm:min-h-0 sm:max-w-md"
            />
            <select
              value={status}
              onChange={(event) => setStatus(event.target.value)}
              aria-label={t("State")}
              className="min-h-11 min-w-0 max-w-full border border-input bg-background px-3 text-sm sm:min-h-0"
            >
              <option value="">{t("All states")}</option>
              {Array.from(new Set(rows.map((row) => row.responsibilities[0].responsibility.status))).map((value) => (
                <option key={value} value={value}>
                  {Object.hasOwn(MRF_STATUS_LABELS, value) ? t(MRF_STATUS_LABELS[value]) : value}
                </option>
              ))}
            </select>
            {(status || query) && (
              <Button variant="ghost" type="button" className="min-h-11 sm:min-h-0" onClick={clear}>
                {t("Clear filters")}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(
              "This page: {known} observed object/version slots with known source identity; {unknown} responsibilities with unknown source, shown separately.",
              { known, unknown },
            )}
          </p>
        </>
      )}
      {list.data && !list.data.nodes.some((n) => n.state === "ok" && n.reply?.result === "list") ? (
        <p role="alert">{t("No readable nodes on this page. Check availability or upgrade the affected nodes.")}</p>
      ) : !list.data && list.error ? null : !list.data && !list.loading ? (
        <EmptyState
          title={active ? t("Active responsibilities") : t("Details load on request")}
          description={t(
            "Load one bounded page to inspect retained responsibilities. No object content is read by this view.",
          )}
        />
      ) : (
        <>
          <div className="hidden md:block">
            <DataTable
              table={table}
              caption={t("Unverified responsibilities by source identity and node")}
              isLoading={list.loading}
              keepPreviousData
              emptyTitle={emptyTitle}
              emptyDescription={t("Absence from this observation does not establish data integrity.")}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-4 md:hidden" aria-busy={list.loading}>
            {list.loading && !groups.length && (
              <div className="flex items-center gap-2 py-6" role="status">
                <Spinner />
                {t("Loading")}
              </div>
            )}
            {!list.loading && !groups.length && (
              <EmptyState
                title={emptyTitle}
                description={t("Absence from this observation does not establish data integrity.")}
              />
            )}
            {groups.map((group) => (
              <article key={group.id} className="flex min-w-0 flex-col gap-4 border p-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <span className="break-all text-xs text-muted-foreground">{group.bucket}</span>
                  <h3 className="line-clamp-3 break-all font-mono text-sm font-medium">{group.object}</h3>
                </div>
                <GroupIdentity group={group} />
                <GroupResponsibilities group={group} onInspect={onInspect} />
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
