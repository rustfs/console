"use client"

import { useEffect, useId, useMemo, useState } from "react"
import { RiArrowDownSLine, RiHardDrive2Line, RiServerLine, RiArrowUpDownLine, RiFilter3Line } from "@remixicon/react"
import type { ColumnDef } from "@tanstack/react-table"
import { DataTable } from "@/components/data-table/data-table"
import { Button } from "@/components/ui/button"
import { TableCell, TableRow } from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useDataTable } from "@/hooks/use-data-table"
import { useTranslation } from "react-i18next"
import {
  driveHealth,
  formatStatusDuration,
  nodeCapacity,
  observedDriveCapacity,
  type ServerHealthState,
  type ServerInfo,
} from "@/lib/performance-data"
import { cn } from "@/lib/utils"

type Translate = (key: string) => string
type Drive = NonNullable<ServerInfo["drives"]>[number]
type ServerRow = {
  id: string
  identity: string | ServerInfo
  server: ServerInfo
  state: ServerHealthState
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

const signals = {
  online: "bg-success",
  degraded: "bg-warning",
  offline: "bg-destructive",
  initializing: "bg-link",
  unknown: "bg-warning",
}

function State({ state, t }: { state: ServerHealthState; t: Translate }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className={cn("size-2 shrink-0", signals[state])} />
      {getStateLabel(state, t)}
    </span>
  )
}

function driveCount(server: ServerInfo, t: Translate) {
  if (!server.drives?.length) return t("Unknown")
  const states = server.drives.map((drive) => driveHealth(drive.state))
  const online = states.filter((state) => state === "online").length
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
      <span className="hidden flex-wrap gap-0.5 @3xl:flex" aria-hidden>
        {states.map((state, index) => (
          <span key={index} className={cn("size-2", signals[state])} />
        ))}
      </span>
      <span>
        {states.every((state) => state === "unknown") ? "—" : online} / {states.length}
      </span>
    </span>
  )
}

function Capacity({ server, t }: { server: ServerInfo; t: Translate }) {
  const format = useFormatBytes()
  const capacity = nodeCapacity(server)
  if (!capacity) return "—"
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
      <span className="hidden h-1.5 max-w-28 min-w-10 flex-1 bg-muted @3xl:block" aria-hidden>
        <span
          className="block h-full bg-brand"
          style={{ width: (100 * Number(capacity.used)) / Number(capacity.total) + "%" }}
        />
      </span>
      <span>
        {format(capacity.used)} / {format(capacity.total)}
      </span>
      {capacity.cached && <span className="text-xs text-warning">{t("Cached data")}</span>}
    </span>
  )
}

function DriveDetails({ drive, t }: { drive: Drive; t: Translate }) {
  const format = useFormatBytes()
  const capacity = observedDriveCapacity(drive)
  const state = driveHealth(drive.state)
  return (
    <li className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <span className="flex min-w-0 items-center gap-2">
          <RiHardDrive2Line className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <code className="text-xs">
            {drive.displayId || drive.drive_path || drive.path || drive.endpoint || t("Unknown")}
          </code>
        </span>
        <State state={state} t={t} />
      </div>
      {capacity && (
        <p className="text-xs text-muted-foreground tabular-nums">
          {t("Used / raw capacity")} {format(capacity.used)} / {format(capacity.total)}
          {drive.availspace !== undefined && (
            <>
              {" "}
              · {t("Available")} {format(drive.availspace)}
            </>
          )}
          {capacity.cached && <span className="text-warning"> · {t("Cached data")}</span>}
        </p>
      )}
      {state === "online" && !drive.uuid && <p className="text-xs text-warning">{t("Missing drive identity")}</p>}
    </li>
  )
}

function ServerDetails({ server, t }: { server: ServerInfo; t: Translate }) {
  return (
    <div className="space-y-3 py-2 text-sm">
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
        <span className="@3xl:hidden">
          {t("Used / raw capacity")} <Capacity server={server} t={t} />
        </span>
        <span>
          {t("Version")} {server.version || t("Unknown")}
        </span>
      </div>
      {server.drives?.length ? (
        <ul className="grid gap-x-6 gap-y-4 @xl:grid-cols-2 @5xl:grid-cols-4">
          {server.drives.map((drive, index) => (
            <DriveDetails key={index} drive={drive} t={t} />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{t("No drive information was reported for this server.")}</p>
      )}
    </div>
  )
}

function serverColumns(
  t: Translate,
  expanded: ReadonlySet<string>,
  toggle: (key: ServerRow["identity"]) => void,
  prefix: string,
): ColumnDef<ServerRow>[] {
  return [
    {
      id: "endpoint",
      header: t("Node"),
      accessorFn: ({ server }) => server.endpoint?.trim() || undefined,
      sortingFn: "alphanumeric",
      sortDescFirst: false,
      sortUndefined: "last",
      enableMultiSort: false,
      cell: ({
        row: {
          id,
          original: { server, identity, state },
        },
      }) => (
        <button
          type="button"
          id={prefix + id}
          aria-expanded={expanded.has(id)}
          aria-controls={expanded.has(id) ? prefix + id + "-drives" : undefined}
          onClick={() => toggle(identity)}
          className="grid min-h-11 w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 pe-6 text-start before:absolute before:inset-0 hover:text-link focus-visible:outline-2 focus-visible:outline-ring @3xl:block @3xl:min-h-0 @3xl:pe-0"
        >
          <span className="flex items-center gap-2 font-medium">
            <RiServerLine aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            {server.endpoint || t("Unknown")}
          </span>
          <span className="sr-only">{t("View Details")}</span>
          <span className="text-end @3xl:hidden">
            <State state={state} t={t} />
          </span>
          <span className="text-xs text-muted-foreground @3xl:hidden">
            {t("Disks online")} {driveCount(server, t)}
          </span>
          <span className="text-end text-xs text-muted-foreground @3xl:hidden">
            <span className="sr-only">{t("Uptime")}</span>
            <Uptime seconds={server.uptime} />
          </span>
          <RiArrowDownSLine
            aria-hidden
            className={cn(
              "absolute end-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground",
              expanded.has(id) && "rotate-180",
            )}
          />
        </button>
      ),
    },
    {
      id: "status",
      header: t("Status"),
      meta: { width: "14%" },
      cell: ({ row }) => <State state={row.original.state} t={t} />,
    },
    {
      id: "disks",
      header: t("Disks online"),
      meta: { width: "17%" },
      cell: ({ row }) => driveCount(row.original.server, t),
    },
    {
      id: "capacity",
      header: t("Used / raw capacity"),
      meta: { width: "29%" },
      cell: ({ row }) => <Capacity server={row.original.server} t={t} />,
    },
    {
      id: "uptime",
      header: t("Uptime"),
      accessorFn: ({ server }) => server.uptime,
      sortingFn: "basic",
      sortDescFirst: true,
      sortUndefined: "last",
      enableMultiSort: false,
      meta: { width: "18%" },
      cell: ({ row }) => <Uptime seconds={row.original.server.uptime} />,
    },
  ]
}

export function PerformanceServerList({
  servers,
  initialEndpoint,
  stale = false,
  t,
}: {
  servers?: ServerInfo[]
  initialEndpoint?: string | null
  stale?: boolean
  t: Translate
}) {
  const prefix = useId()
  const [filterBy, setFilterBy] = useState<ServerFilter>("all")
  const rows = useMemo<ServerRow[]>(() => {
    const endpoints = new Set<string>()
    const duplicates = new Set<string>()
    for (const { endpoint } of servers ?? []) {
      if (!endpoint) continue
      if (endpoints.has(endpoint)) duplicates.add(endpoint)
      endpoints.add(endpoint)
    }
    return (servers ?? []).map((server, index) => {
      return {
        id: String(index),
        // Row positions are not identities across refreshes.
        identity: server.endpoint && !duplicates.has(server.endpoint) ? server.endpoint : server,
        server,
        state: server.state ?? "unknown",
      }
    })
  }, [servers])

  const visibleServers = useMemo(
    () =>
      rows
        .filter(({ state }) => filterBy === "all" || state === filterBy)
        .sort(
          (left, right) =>
            priority.indexOf(left.state) - priority.indexOf(right.state) ||
            Number(!left.server.endpoint) - Number(!right.server.endpoint) ||
            (left.server.endpoint ?? "").localeCompare(right.server.endpoint ?? "", undefined, {
              numeric: true,
              sensitivity: "base",
            }),
        ),
    [filterBy, rows],
  )

  const [open, setOpen] = useState<Set<ServerRow["identity"]>>(() => new Set(initialEndpoint ? [initialEndpoint] : []))
  const expanded = useMemo(
    () => new Set(rows.filter((row) => open.has(row.identity)).map((row) => row.id)),
    [open, rows],
  )
  const allOpen = visibleServers.every((row) => expanded.has(row.id))
  const targetId = rows.find((row) => row.identity === initialEndpoint)?.id
  useEffect(() => {
    if (targetId !== undefined) document.getElementById(prefix + targetId)?.scrollIntoView({ block: "center" })
  }, [prefix, targetId])
  const columns = useMemo(
    () =>
      serverColumns(
        t,
        expanded,
        (identity) =>
          setOpen((previous) => {
            const next = new Set(previous)
            if (next.has(identity)) next.delete(identity)
            else next.add(identity)
            return next
          }),
        prefix,
      ),
    [expanded, prefix, t],
  )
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
    ...priority.filter((state) => state === filterBy || rows.some((row) => row.state === state)),
  ]
  const filterLabel = (filter: ServerFilter) =>
    filter === "all"
      ? `${t("All")} (${rows.length})`
      : `${getStateLabel(filter, t)} (${rows.filter((row) => row.state === filter).length})`

  return (
    <section className="@container min-w-0 border bg-card" aria-labelledby="server-list-title">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 @3xl:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="server-list-title" className="text-base font-semibold">
            {t("Nodes and disks")}
          </h2>
          {stale ? <span className="text-xs text-warning">{t("Stale")}</span> : null}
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
            {visibleServers.length > 0 && (
              <Button
                variant="link"
                className="min-h-11 px-1 text-link sm:min-h-0"
                aria-expanded={allOpen}
                onClick={() => setOpen(new Set(allOpen ? [] : visibleServers.map((row) => row.identity)))}
              >
                {allOpen ? t("Collapse all") : t("Expand all")}
              </Button>
            )}
          </div>
        ) : null}
      </div>
      {visibleServers.length ? (
        <DataTable
          table={table}
          caption={t("Nodes and disks")}
          expandedRowId={expanded}
          renderExpandedRow={(row) => (
            <TableRow id={prefix + row.id + "-drives"} aria-labelledby={prefix + row.id} className="bg-muted/40">
              <TableCell colSpan={row.getVisibleCells().length}>
                <ServerDetails server={row.original.server} t={t} />
              </TableCell>
            </TableRow>
          )}
          className="[&_.workspace-table]:border-0"
          tableClass={cn(
            "table-fixed [overflow-wrap:anywhere] [&_tbody_tr]:relative [&_td]:h-12! [&_td]:px-2! [&_td]:whitespace-normal [&_td:first-child]:ps-4! @3xl:[&_td:first-child]:ps-5!",
            "[&_th]:h-9! [&_th]:bg-background! [&_th]:px-2! [&_th]:py-0 [&_th]:font-mono! [&_th]:text-xs! [&_th]:tracking-normal! [&_th]:whitespace-normal [&_th]:normal-case! [&_th:first-child]:ps-5!",
            "@max-3xl:[&_thead]:hidden @max-3xl:[&_td:not(:first-child)]:hidden @3xl:[&_td:last-child]:pe-8!",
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
    </section>
  )
}
