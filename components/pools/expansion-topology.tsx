"use client"

import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAddBoxLine, RiArrowRightLine, RiInformationLine } from "@remixicon/react"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { buildExpansionTopology, type ExpansionTopologyProps, type TopologyRow } from "@/lib/expansion-topology"
import { cn } from "@/lib/utils"

type Topology = ReturnType<typeof buildExpansionTopology>

function ServerGlyph({ added }: { added: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 80 66" className="w-full max-w-19 2xl:max-w-21">
      <path className={added ? "fill-primary/20" : "fill-muted-foreground/20"} d="M2 44L35 25L78 43L43 65Z" />
      <path className={added ? "fill-blue-600" : "fill-neutral-400 dark:fill-neutral-600"} d="M42 31L73 15V43L42 61Z" />
      <path className={added ? "fill-blue-500" : "fill-neutral-300 dark:fill-neutral-400"} d="M7 17L42 32V61L7 46Z" />
      <path
        className={added ? "fill-blue-300" : "fill-neutral-100 dark:fill-neutral-300"}
        d="M7 17L38 1L73 15L42 32Z"
      />
      <path d="M7 17L42 32L73 15M42 32V60M24 15L37 8L54 15L41 22Z" fill="none" className="stroke-blue-100/80" />
      <g className={added ? "fill-blue-800" : "fill-neutral-600 dark:fill-neutral-700"}>
        <g transform="matrix(1 .43 0 1 9 20)">
          {[0, 1, 2, 3].map((slot) => (
            <g key={slot} transform={`translate(0 ${slot * 6.4})`}>
              <rect x="1" width="29" height="4.8" rx=".8" />
              <path d="M4 2.4H15" strokeWidth="1.4" className="stroke-blue-200" />
              <circle cx="26.4" cy="2.4" r="1.13" className="fill-blue-100" />
            </g>
          ))}
        </g>
        <path
          transform="matrix(1 -.56 0 1 49 33)"
          d="M0 2v10M3 2v10M6 2v10M9 2v10M12 2v10M15 2v10"
          strokeWidth="1.6"
          stroke="currentColor"
          opacity=".55"
        />
      </g>
    </svg>
  )
}

function PoolHeading({ row }: { row: TopologyRow }) {
  const { t } = useTranslation()
  const changeLabels = {
    current: t("Current"),
    retained: t("Retained"),
    added: t("Added"),
    removed: t("Removed"),
    target: t("Target"),
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-1.5">
      <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
        {t("Pool {number}", { number: String(row.pool.poolIndex + 1).padStart(2, "0") })}
        <Badge
          variant={row.change === "removed" ? "destructive" : "secondary"}
          className={cn(
            "h-auto max-w-full px-1.5 text-xs whitespace-normal",
            row.change === "added" && "bg-primary/10 text-link",
          )}
        >
          {changeLabels[row.change]}
        </Badge>
      </h3>
      <span className="text-xs text-subtle tabular-nums">
        {t("{nodes} nodes · {disks} disks", { nodes: row.hosts.length || "—", disks: row.pool.endpointCount || "—" })}
      </span>
    </div>
  )
}

function PoolMap({ row, issues, showStripe }: { row: TopologyRow; issues: Topology["issues"]; showStripe: boolean }) {
  const { t } = useTranslation()
  const added = row.change === "added"
  const defaultPorts = row.hosts.every((host) => host.endsWith(":9000"))
  return (
    <section
      className={cn(
        "flex min-w-0 flex-col justify-center gap-2 border px-2.5 py-3 [background-image:radial-gradient(var(--border)_0.75px,transparent_0.9px)] bg-size-[12px_12px] xl:px-4",
        added && "border-dashed border-primary/55 bg-primary/5 dark:bg-primary/10",
        row.change === "removed" && "border-destructive/60 bg-destructive/5",
      )}
    >
      <PoolHeading row={row} />
      {row.hosts.length > 0 ? (
        <ul className="flex items-end justify-center gap-1">
          {row.hosts.slice(0, 4).map((host) => {
            const issue = issues.get(host)
            return (
              <li
                key={host}
                className={cn(
                  "grid min-w-0 w-1/4 justify-items-center gap-1 text-center text-xs",
                  added ? "text-link" : "text-subtle",
                  issue === "failed" && "font-semibold text-destructive ring-1 ring-destructive",
                  issue === "pending" && "font-semibold text-warning ring-1 ring-warning",
                )}
              >
                {issue && (
                  <span className="max-w-full bg-card px-1 wrap-anywhere">
                    {issue === "pending" ? t("Awaiting sync") : t("Check failed")}
                  </span>
                )}
                <ServerGlyph added={added} />
                <span dir="ltr" className="line-clamp-2 max-w-full font-mono wrap-anywhere" title={host}>
                  {defaultPorts ? host.slice(0, -5) : host}
                </span>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="text-center text-xs text-muted-foreground">
          {t("Nodes")} · {t("Unknown")}
        </p>
      )}
      {(showStripe || row.hosts.length > 4) && (
        <div className="flex flex-wrap justify-between gap-1 text-xs text-subtle">
          {showStripe && <span>{row.stripe ?? t("Unknown")}</span>}
          {row.hosts.length > 4 && (
            <span>
              +{row.hosts.length - 4} {t("Nodes")}
            </span>
          )}
        </div>
      )}
    </section>
  )
}

function TopologyDetails({ rows, issues, pending }: Pick<Topology, "rows" | "issues" | "pending">) {
  const { t } = useTranslation()
  const [page, setPage] = useState(0)
  const pageSize = 10
  const pages = Math.ceil(rows.length / pageSize)
  const index = Math.min(page, pages - 1)
  return (
    <>
      <DialogBody key={index} className="min-w-0 divide-y py-0 sm:py-0">
        {issues.size > 0 && (
          <p className={cn("py-4 wrap-anywhere text-xs", pending ? "text-warning" : "text-destructive")}>
            {pending ? t("Awaiting sync") : t("Check failed")} ·{" "}
            <code dir="ltr">{Array.from(issues.keys()).join(", ")}</code>
          </p>
        )}
        {rows.slice(index * pageSize, (index + 1) * pageSize).map((row, i) => (
          <section key={i} className="space-y-2 py-4 text-xs">
            <PoolHeading row={row} />
            <code dir="ltr" className="block bg-muted p-2 break-all">
              {row.pool.cmdLine || "—"}
            </code>
            <p>
              {t("Erasure Stripe Geometry")} · {row.stripe ?? t("Unknown")}
            </p>
            <p dir="ltr" className="font-mono break-all text-subtle">
              {row.hosts.join(", ") || "—"}
            </p>
          </section>
        ))}
      </DialogBody>
      {pages > 1 && (
        <DialogFooter className="flex-row items-center justify-end">
          <Button type="button" variant="outline" disabled={!index} onClick={() => setPage(index - 1)}>
            {t("Previous")}
          </Button>
          <span className="tabular-nums" aria-live="polite">
            {index + 1} / {pages}
          </span>
          <Button type="button" variant="outline" disabled={index >= pages - 1} onClick={() => setPage(index + 1)}>
            {t("Next")}
          </Button>
        </DialogFooter>
      )}
    </>
  )
}

export function ExpansionTopology({ status, report, preflight, outcome }: ExpansionTopologyProps) {
  const { t } = useTranslation()
  const topology = useMemo(
    () => buildExpansionTopology({ status, report, preflight, outcome }),
    [status, report, preflight, outcome],
  )
  const { before, after, rows, preview, issues, pending, applied } = topology
  const commonStripe = rows.length && rows.every((row) => row.stripe === rows[0].stripe) ? rows[0].stripe : null
  const title = applied ? t("Topology changes") : t("Topology preview")
  const detail = after.pools ? t("Change details") : t("View Details")
  const metrics = [
    { label: t("Storage pools"), from: before.pools, to: after.pools },
    { label: t("Nodes"), from: before.nodes, to: after.nodes },
    { label: t("Disks"), from: before.disks, to: after.disks },
  ]
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-4 border bg-card p-4 text-card-foreground xl:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {rows.length > 0 && (
          <Dialog>
            <DialogTrigger
              render={
                <Button
                  type="button"
                  variant="link"
                  className="h-auto min-h-11 max-w-full gap-1 px-0 text-link whitespace-normal sm:min-h-6"
                />
              }
            >
              {detail}
              {rows.length > preview.length && ` (${rows.length})`}{" "}
              <RiArrowRightLine aria-hidden="true" className="size-4 rtl:rotate-180" />
            </DialogTrigger>
            <DialogContent className="sm:max-w-2xl">
              <DialogHeader>
                <DialogTitle>{detail}</DialogTitle>
              </DialogHeader>
              <TopologyDetails rows={rows} issues={issues} pending={pending} />
            </DialogContent>
          </Dialog>
        )}
      </div>
      <dl className="grid grid-cols-3 divide-x text-center">
        {metrics.map(({ label, from, to }) => (
          <div key={label} className="flex min-w-0 flex-col justify-between gap-1 px-1">
            <dt className="my-auto text-xs text-subtle wrap-anywhere">{label}</dt>
            <dd className="flex flex-wrap items-center justify-center gap-1 text-lg font-medium tabular-nums xl:gap-2 xl:text-2xl">
              <span className="sr-only">{t("Before")}</span>
              {from ?? "—"}
              <RiArrowRightLine aria-hidden="true" className="size-4 text-muted-foreground rtl:rotate-180" />
              <span className="sr-only">{t("Target")}</span>
              <strong className="font-semibold text-link">{to ?? "—"}</strong>
            </dd>
          </div>
        ))}
      </dl>
      <div className="grid flex-1 auto-rows-fr gap-2.5">
        {preview.map((row, i) => (
          <PoolMap key={i} row={row} issues={issues} showStripe={!commonStripe} />
        ))}
        {(!rows.length || (!after.pools && !pending && !outcome)) && (
          <p className="flex items-center justify-center gap-2 border border-dashed bg-muted p-4 text-center text-sm text-muted-foreground">
            {rows.length ? (
              <>
                <RiAddBoxLine className="size-4 shrink-0" aria-hidden="true" />
                {t("Check the configuration to preview added pools.")}
              </>
            ) : (
              t("Topology unavailable")
            )}
          </p>
        )}
      </div>
      {commonStripe && (
        <p className="flex items-center gap-1.5 text-xs text-subtle">
          <RiInformationLine aria-hidden="true" className="size-4 shrink-0" />
          {t("Erasure Stripe Geometry")} · {commonStripe}
        </p>
      )}
    </section>
  )
}
