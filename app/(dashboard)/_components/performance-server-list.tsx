"use client"

import { useMemo, useState } from "react"
import { RiArrowRightSLine, RiArrowUpDownLine, RiFilter3Line } from "@remixicon/react"
import type { ColumnDef } from "@tanstack/react-table"
import { DataTable } from "@/components/data-table/data-table"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Sheet, SheetTrigger } from "@/components/ui/sheet"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useDataTable } from "@/hooks/use-data-table"
import { useTranslation } from "react-i18next"
import {
  driveHealth,
  formatStatusDuration,
  resolveServerHealth,
  type ClusterDiagnostics,
  type RunningStatusTopology,
  type ServerHealthState,
  type ServerInfo,
} from "@/lib/performance-data"
import { cn } from "@/lib/utils"
import { PerformanceDetailContent } from "./performance-detail-sheet"

type Translate = (key: string) => string
type Drive = NonNullable<ServerInfo["drives"]>[number]
type ServerRow = {
  id: string
  identity: string | ServerInfo
  server: ServerInfo
  health: ReturnType<typeof resolveServerHealth>
}
type ServerFilter = "all" | ServerHealthState

const priority: ServerHealthState[] = ["offline", "degraded", "unknown", "initializing", "online"]

function getStateLabel(state: ServerHealthState, t: Translate) {
  switch (state) {
    case "online":
      return t("Online")
    case "offline":
      return t("Offline")
    case "degraded":
      return t("Degraded")
    case "initializing":
      return t("Initializing")
    default:
      return t("Unknown")
  }
}

function Uptime({ seconds }: { seconds?: number }) {
  const { t, i18n } = useTranslation()
  return formatStatusDuration(seconds, i18n.resolvedLanguage) ?? t("Unknown")
}

function State({ state, t }: { state: ServerHealthState; t: Translate }) {
  const colors = {
    online: "text-success",
    degraded: "text-warning",
    offline: "text-destructive",
    initializing: "text-link",
    unknown: "text-muted-foreground",
  }
  return (
    <span className={cn("inline-flex items-center gap-1.5 font-medium", colors[state])}>
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      {getStateLabel(state, t)}
    </span>
  )
}

function driveCount(server: ServerInfo, t: Translate) {
  const drives = server.drives
  if (!drives?.length) return t("Unknown")
  const states = drives.map((d) => driveHealth(d.state))
  if (states.every((state) => state === "unknown")) return t("Unknown")
  const online = states.filter((state) => state === "online").length
  return (
    <span className={states.includes("offline") ? "text-destructive" : undefined}>
      {online} / {drives.length}
    </span>
  )
}

function networkCount(server: ServerInfo, t: Translate) {
  const hosts = Object.values(server.network ?? {})
  if (!hosts.length || hosts.every((state) => state.toLowerCase() === "unknown")) return t("Unknown")
  return `${hosts.filter((state) => state.toLowerCase() === "online").length} / ${hosts.length}`
}

function DriveUsage({ drive, t }: { drive: Drive; t: Translate }) {
  const format = useFormatBytes()
  const path = drive.drive_path || drive.path || drive.endpoint || t("Unknown")
  const { totalspace, usedspace, availspace, capacityObservationSource: source } = drive
  const state = drive.state?.trim().toLowerCase()
  // Mirror Disk::has_capacity_observation. Synthesized topology slots contain zeroes.
  const observed =
    totalspace !== undefined &&
    totalspace > 0 &&
    (source === "snapshot" ||
      source === "live_probe" ||
      (source === undefined && (state === "ok" || state === "online")))
  const percent = observed && usedspace !== undefined ? Math.min(100, (usedspace / totalspace) * 100) : undefined
  const missingIdentity = !drive.uuid && driveHealth(drive.state) === "online"

  return (
    <li className="space-y-3 py-4">
      <div className="flex items-start justify-between gap-3">
        <h4 className="min-w-0 font-medium">
          {path}
          {state && !["ok", "online", "offline", "unknown"].includes(state) ? (
            <code className="ms-2 text-xs text-muted-foreground">{state}</code>
          ) : null}
        </h4>
        <State state={driveHealth(drive.state)} t={t} />
      </div>
      {missingIdentity || drive.healing ? (
        <p className="flex flex-wrap gap-x-2 text-xs text-warning">
          {missingIdentity ? <span>{t("Missing drive identity")}</span> : null}
          {drive.healing ? <span>{t("Healing")}</span> : null}
        </p>
      ) : null}
      {!observed ? (
        <p className="text-xs text-muted-foreground">
          {t("Storage Usage Statistics")} · {t("Unknown")}
        </p>
      ) : (
        <>
          {source === "snapshot" ? <p className="text-xs text-warning">{t("Stale")}</p> : null}
          {percent !== undefined ? (
            <Progress aria-label={`${path} · ${t("Storage Usage Statistics")}`} value={percent} />
          ) : null}
          <dl className="grid grid-cols-3 gap-2 text-xs tabular-nums">
            {[
              [t("Used"), format(usedspace, t("Unknown"))],
              [t("Available"), format(availspace, t("Unknown"))],
              [t("Total"), format(totalspace, t("Unknown"))],
            ].map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="mt-1 font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
    </li>
  )
}

function ServerDetails({ row: { server, health }, t }: { row: ServerRow; t: Translate }) {
  return (
    <>
      <State state={health.state} t={t} />
      {health.reason ? <p className="mt-2 text-muted-foreground">{health.reason}</p> : null}
      <dl className="mt-3 divide-y text-sm">
        {(
          [
            [t("Uptime"), <Uptime key="uptime" seconds={server.uptime} />],
            [t("Version"), server.version || t("Unknown")],
            [t("Network"), networkCount(server, t)],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="text-end font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <h3 className="mt-5 font-semibold">
        {t("Disks")} · {driveCount(server, t)}
      </h3>
      {server.drives?.length ? (
        <ul className="divide-y">
          {server.drives.map((drive, index) => (
            <DriveUsage key={`${drive.uuid || drive.endpoint || drive.path || "drive"}-${index}`} drive={drive} t={t} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-muted-foreground">{t("No drive information was reported for this server.")}</p>
      )}
    </>
  )
}

function serverColumns(t: Translate): ColumnDef<ServerRow>[] {
  return [
    {
      id: "endpoint",
      header: t("Endpoint"),
      accessorFn: ({ server }) => server.endpoint?.trim() || undefined,
      sortingFn: "alphanumeric",
      sortDescFirst: false,
      sortUndefined: "last",
      enableMultiSort: false,
      cell: ({
        row: {
          original: { identity, server, health },
        },
      }) => (
        <SheetTrigger
          type="button"
          payload={identity}
          className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 pe-6 text-start before:absolute before:inset-0 hover:text-link focus-visible:outline-2 focus-visible:outline-ring @lg:block @lg:pe-0"
        >
          <span className="font-medium">{server.endpoint || t("Unknown")}</span>
          <span className="sr-only">{t("View Details")}</span>
          <span className="text-end @lg:hidden">
            <State state={health.state} t={t} />
          </span>
          <span className="text-xs text-muted-foreground @lg:hidden">
            {t("Disks")} {driveCount(server, t)}
          </span>
          <span className="text-end text-xs text-muted-foreground @lg:hidden">
            <span className="sr-only">{t("Uptime")}</span>
            <Uptime seconds={server.uptime} />
          </span>
          <RiArrowRightSLine
            aria-hidden
            className="absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground rtl:rotate-180"
          />
        </SheetTrigger>
      ),
    },
    {
      id: "status",
      header: t("Status"),
      meta: { width: "18%" },
      cell: ({ row }) => <State state={row.original.health.state} t={t} />,
    },
    {
      id: "disks",
      header: t("Disks"),
      meta: { width: "13%" },
      cell: ({ row }) => driveCount(row.original.server, t),
    },
    {
      id: "network",
      header: t("Network"),
      meta: { width: "16%" },
      cell: ({ row }) => networkCount(row.original.server, t),
    },
    {
      id: "uptime",
      header: t("Uptime"),
      accessorFn: ({ server }) => server.uptime,
      sortingFn: "basic",
      sortDescFirst: true,
      sortUndefined: "last",
      enableMultiSort: false,
      meta: { width: "23%" },
      cell: ({ row }) => <Uptime seconds={row.original.server.uptime} />,
    },
  ]
}

export function PerformanceServerList({
  servers,
  diagnostics,
  topology,
  stale = false,
  t,
}: {
  servers?: ServerInfo[]
  diagnostics?: ClusterDiagnostics
  topology: RunningStatusTopology
  stale?: boolean
  t: Translate
}) {
  const [filterBy, setFilterBy] = useState<ServerFilter>("all")
  const rows = useMemo(() => {
    const occurrences = new Map<string | undefined, number>()
    const endpoints = new Set<string>()
    const duplicates = new Set<string>()
    for (const { endpoint } of servers ?? []) {
      if (!endpoint) continue
      if (endpoints.has(endpoint)) duplicates.add(endpoint)
      endpoints.add(endpoint)
    }
    return (servers ?? []).map((server) => {
      const occurrence = occurrences.get(server.endpoint) ?? 0
      occurrences.set(server.endpoint, occurrence + 1)
      return {
        id: JSON.stringify([server.endpoint, occurrence]),
        // Row positions are not identities across refreshes.
        identity: server.endpoint && !duplicates.has(server.endpoint) ? server.endpoint : server,
        server,
        health: resolveServerHealth(server, diagnostics),
      }
    })
  }, [diagnostics, servers])

  const visibleServers = useMemo(
    () =>
      rows
        .filter(({ health }) => filterBy === "all" || health.state === filterBy)
        .sort(
          (left, right) =>
            priority.indexOf(left.health.state) - priority.indexOf(right.health.state) ||
            Number(!left.server.endpoint) - Number(!right.server.endpoint) ||
            (left.server.endpoint ?? "").localeCompare(right.server.endpoint ?? "", undefined, {
              numeric: true,
              sensitivity: "base",
            }),
        ),
    [filterBy, rows],
  )

  const columns = useMemo(() => serverColumns(t), [t])
  const { table } = useDataTable({ data: visibleServers, columns, getRowId: (row) => row.id, disablePagination: true })
  const sort = table.getState().sorting[0]
  const sortBy = sort ? `${sort.id}-${sort.desc ? "desc" : "asc"}` : "attention"
  const sortLabels: Record<string, string> = {
    attention: t("Needs attention first"),
    "endpoint-asc": t("Endpoint, ascending"),
    "endpoint-desc": t("Endpoint, descending"),
    "uptime-desc": t("Uptime, longest first"),
    "uptime-asc": t("Uptime, shortest first"),
  }
  const filters: ServerFilter[] = [
    "all",
    ...priority.filter((state) => state === filterBy || rows.some((row) => row.health.state === state)),
  ]
  const filterLabel = (filter: ServerFilter) =>
    filter === "all"
      ? `${t("All")} (${rows.length})`
      : `${getStateLabel(filter, t)} (${rows.filter((row) => row.health.state === filter).length})`

  return (
    <section className="@container min-w-0 border bg-card" aria-labelledby="server-list-title">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 @lg:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="server-list-title" className="text-base font-semibold">
            {t("Nodes")}
          </h2>
          {stale ? <span className="text-xs text-warning">{t("Stale")}</span> : null}
          <span className={topology.incomplete ? "text-xs text-warning" : "sr-only"} role="status">
            {t("Reported")}: {topology.reportedServers ?? servers?.length ?? t("Unknown")} /{" "}
            {topology.expectedServers ?? t("Unknown")}
          </span>
        </div>
        {rows.length ? (
          <div className="flex min-w-0 flex-wrap gap-2">
            <Select<ServerFilter> value={filterBy} onValueChange={(value) => setFilterBy(value ?? "all")}>
              <SelectTrigger aria-label={t("Filter servers")} className="min-h-11 max-w-full shadow-none sm:min-h-0">
                <RiFilter3Line aria-hidden />
                <SelectValue>{filterLabel(filterBy)}</SelectValue>
              </SelectTrigger>
              <SelectContent className="w-max max-w-[var(--available-width)]">
                {filters.map((filter) => (
                  <SelectItem key={filter} value={filter} className="min-h-11 sm:min-h-0">
                    {filterLabel(filter)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={sortBy}
              onValueChange={(value) => {
                if (!value) return
                const [id, direction] = value.split("-")
                table.setSorting(value === "attention" ? [] : [{ id, desc: direction === "desc" }])
              }}
            >
              <SelectTrigger aria-label={t("Sort by")} className="min-h-11 max-w-full shadow-none sm:min-h-0">
                <RiArrowUpDownLine aria-hidden />
                <SelectValue>{sortLabels[sortBy]}</SelectValue>
              </SelectTrigger>
              <SelectContent className="w-max max-w-[var(--available-width)]">
                {Object.entries(sortLabels).map(([value, label]) => (
                  <SelectItem key={value} value={value} className="min-h-11 sm:min-h-0">
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
      </div>
      <Sheet>
        {({ payload }) => {
          const selected = rows.find((row) => row.identity === payload)
          return (
            <>
              {visibleServers.length ? (
                <DataTable
                  table={table}
                  caption={t("Server List")}
                  className="[&_.workspace-table]:border-0"
                  tableClass={cn(
                    "table-fixed [overflow-wrap:anywhere] [&_tbody_tr]:relative [&_td]:h-12! [&_td]:px-2! [&_td]:whitespace-normal [&_td:first-child]:ps-4! @lg:[&_td:first-child]:ps-5!",
                    "[&_th]:h-9! [&_th]:bg-muted! [&_th]:px-2! [&_th]:py-0 [&_th]:font-sans! [&_th]:text-xs! [&_th]:tracking-normal! [&_th]:whitespace-normal [&_th]:normal-case! [&_th:first-child]:ps-5!",
                    "@max-lg:[&_thead]:hidden @max-lg:[&_td:not(:first-child)]:hidden @lg:[&_td:last-child]:pe-8!",
                  )}
                />
              ) : (
                <div className="px-4 py-8 text-center text-sm" role="status">
                  {rows.length ? (
                    <>
                      <p>{t("No servers match the current filter")}</p>
                      <Button type="button" variant="link" className="mt-2 min-h-11" onClick={() => setFilterBy("all")}>
                        {t("Show all servers")}
                      </Button>
                    </>
                  ) : (
                    <p>{t("No server information was reported.")}</p>
                  )}
                </div>
              )}
              <PerformanceDetailContent
                title={selected?.server.endpoint || t("Unknown")}
                description={stale ? t("Previously loaded values may be stale.") : undefined}
              >
                {selected ? <ServerDetails row={selected} t={t} /> : <p>{t("No server information was reported.")}</p>}
              </PerformanceDetailContent>
            </>
          )
        }}
      </Sheet>
    </section>
  )
}
