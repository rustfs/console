"use client"

import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { RiArrowRightSLine, RiHardDrive3Line, RiServerLine, RiStackLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { CopyButton } from "@/components/copy-button"
import { Spinner } from "@/components/ui/spinner"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { usePermissions } from "@/hooks/use-permissions"
import { useResource } from "@/hooks/use-resource"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { formatDateTime } from "@/lib/functions"
import type { KvClient, KvPlacement, KvEntry } from "@/lib/kv-cache/client"
import type { DiagnosisResult } from "@/lib/kv-cache/diagnosis"
import { validEntryKey } from "@/lib/kv-cache/entries"
import type { KvSample, KvTab } from "@/lib/kv-cache/workspace"
import { HitStrip } from "./diagnosis"

function PlacementArt({ count }: { count: number }) {
  if (count > 8) return null
  const points = Array.from({ length: count }, (_, i) => {
    const theta = (i * Math.PI * 2) / count
    return [126 + Math.round(94 * Math.cos(theta)), 66 + Math.round(37 * Math.sin(theta))]
  })
  return (
    <svg
      aria-hidden="true"
      className="hidden h-32 w-56 shrink-0 text-primary @[44rem]:block"
      viewBox="0 0 252 132"
      fill="none"
    >
      {points.map(([x, y], i) => (
        <path key={i} d={`M126 66 L${x} ${y}`} stroke="currentColor" strokeWidth="2" opacity=".32" />
      ))}
      <path fill="currentColor" fillRule="evenodd" d="M126 59l14 7-14 7-14-7z M126 63l6 3-6 3-6-3z" />
      {points.map(([x, y], i) => (
        <g key={i} transform={`translate(${x} ${y})`}>
          <path d="M0 1l29 14-29 14-29-14z" fill="currentColor" opacity=".10" />
          {[-1, -10, -19].map((dy) => (
            <g key={dy} transform={`translate(0 ${dy})`} stroke="var(--card)" strokeWidth="1.2" fill="currentColor">
              <path d="M-23 0v8l23 11 23-11V0L0 11Z" />
              <path d="M0 11v8L23 8V0Z" fill="black" stroke="none" opacity=".2" />
              <path d="M-23 0L0-11 23 0 0 11Z" />
              <path d="M-23 0L0-11 23 0 0 11Z" fill="white" opacity=".43" />
              <path d="M-15 7v1m4 1v1m4 1v1" strokeLinecap="round" />
            </g>
          ))}
        </g>
      ))}
    </svg>
  )
}

function LayoutSummary({ placement, open }: { placement: KvPlacement; open?: () => void }) {
  const { t } = useTranslation()
  const metrics = [
    { label: t("kvCache.nodes"), value: placement.nodes.length, icon: RiServerLine },
    {
      label: t("kvCache.drives"),
      value: placement.nodes.reduce((sum, item) => sum + item.drives, 0),
      icon: RiHardDrive3Line,
    },
    { label: t("kvCache.replicas"), value: placement.replicas, icon: RiStackLine },
  ]
  return (
    <div className="@container">
      <div className="flex items-center gap-2 bg-primary/5 px-4 py-3">
        <div className="min-w-0 flex-1">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <h3 className="text-sm font-semibold">{t("kvCache.layout")}</h3>
            {open && (
              <Button variant="link" size="sm" className="h-auto px-0 text-link" onClick={open}>
                {t("kvCache.viewNodes")}
                <RiArrowRightSLine aria-hidden className="rtl:rotate-180" />
              </Button>
            )}
          </div>
          <dl className="grid grid-cols-3 divide-x divide-primary/20">
            {metrics.map(({ icon: Icon, label, value }) => (
              <div key={label} className="px-2 first:ps-0 sm:px-4">
                <dt className="flex items-center gap-1.5 text-xs break-words text-muted-foreground">
                  <Icon className="hidden size-4 shrink-0 @[28rem]:block" aria-hidden />
                  {label}
                </dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <PlacementArt count={placement.nodes.length} />
      </div>
    </div>
  )
}

type OverviewProps = {
  client: KvClient
  bucket: string
  placement: KvPlacement
  sample?: KvSample
  reload: () => void
  result: DiagnosisResult | null
  onInspect: (key: string) => void
  go: (tab: KvTab, options?: { index: number }) => void
}

function Sample({
  items,
  canInspect,
  onInspect,
}: {
  items: KvEntry[]
  canInspect?: (key: string) => boolean
  onInspect: (key: string) => void
}) {
  const { t } = useTranslation()
  const format = useFormatBytes()
  const { table } = useDataTable<KvEntry>({
    data: items,
    disablePagination: true,
    columns: [
      {
        accessorKey: "key",
        header: t("kvCache.entries.key"),
        cell: ({ row }) => (
          <button
            dir="ltr"
            type="button"
            title={row.original.key}
            className="block max-w-full truncate font-mono text-xs text-link hover:underline disabled:text-muted-foreground"
            disabled={!validEntryKey(row.original.key) || (canInspect && !canInspect(row.original.key))}
            onClick={() => onInspect(row.original.key)}
          >
            {row.original.key}
          </button>
        ),
      },
      {
        accessorKey: "size",
        header: t("Size"),
        cell: ({ row }) => (row.original.size === undefined ? "—" : format(row.original.size)),
      },
      {
        accessorKey: "etag",
        header: "ETag",
        cell: ({ row }) => (
          <span className="block truncate font-mono" title={row.original.etag}>
            {row.original.etag ?? "—"}
          </span>
        ),
      },
      {
        accessorKey: "lastModified",
        header: t("kvCache.entries.written"),
        cell: ({ row }) => formatDateTime(row.original.lastModified),
      },
    ],
  })
  return (
    <div className="@container">
      <DataTable
        table={table}
        caption={t("kvCache.sample")}
        tableClass="table-fixed [&_tr>:first-child]:w-[42%] [&_tr>:nth-child(2)]:w-[15%] @max-2xl:[&_tr>:nth-child(n+3)]:hidden @max-2xl:[&_tr>:first-child]:w-[70%] @max-2xl:[&_tr>:nth-child(2)]:w-[30%]"
      />
    </div>
  )
}

export function Overview({ client, bucket, placement, sample, reload, result, onInspect, go }: OverviewProps) {
  const { t } = useTranslation()
  const { canAction, hasPendingChecks } = usePermissions()
  const listable = sample ? sample.state !== "PERMISSION_DENIED" : canAction("s3:ListBucket", { bucket, prefix: "" })
  const load = useCallback(
    (signal: AbortSignal) => client.list(bucket, { limit: 4, prefix: "" }, signal),
    [client, bucket],
  )
  const listing = useResource(!sample && listable ? load : null)
  const items = sample?.state === "AVAILABLE" ? sample.items : listing.data?.items
  const empty = items?.length === 0
  return (
    <div className="min-w-0 space-y-6">
      <LayoutSummary placement={placement} open={() => go("nodes")} />
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold">{t("kvCache.tabs.diagnosis")}</h3>
          {result && (
            <p className="text-xs text-muted-foreground">
              {t("kvCache.latest", { time: new Date(result.time).toLocaleTimeString() })}
            </p>
          )}
          <Button variant="link" size="sm" className="ms-auto px-0 text-link" onClick={() => go("diagnosis")}>
            {result ? t("kvCache.details") : t("kvCache.begin")}
            <RiArrowRightSLine aria-hidden className="rtl:rotate-180" />
          </Button>
        </div>
        {result ? (
          <HitStrip result={result} onJump={(index) => go("diagnosis", { index })} />
        ) : (
          <div className="space-y-3">
            <p className="text-sm leading-relaxed text-muted-foreground">
              {empty ? t("kvCache.first") : t("kvCache.noReport")}
            </p>
            <Button variant={empty ? "default" : "outline"} size="sm" onClick={() => go("connect")}>
              {t("kvCache.tabs.connect")}
            </Button>
          </div>
        )}
      </section>
      <section className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{t("kvCache.tabs.entries")}</h3>
          <Button variant="link" size="sm" className="px-0 text-link" onClick={() => go("entries")}>
            {t("kvCache.browse")}
            <RiArrowRightSLine aria-hidden className="rtl:rotate-180" />
          </Button>
        </div>
        {listing.loading || (!sample && !listable && hasPendingChecks()) ? (
          <Spinner />
        ) : !listable ? (
          <p className="text-muted-foreground">{t("kvCache.notListable")}</p>
        ) : sample?.state === "UNAVAILABLE" || listing.error ? (
          <div className="flex flex-wrap items-center gap-3" role="alert">
            {t("kvCache.sampleError")}
            <Button variant="outline" size="sm" onClick={sample ? reload : listing.reload}>
              {t("Retry")}
            </Button>
          </div>
        ) : (
          items &&
          (empty ? (
            <p className="text-muted-foreground">{t("kvCache.empty")}</p>
          ) : (
            <>
              {/* EntryDetails checks exact-key access before HEAD. Avoid per-key preflights for server samples. */}
              <Sample
                items={items}
                canInspect={
                  sample
                    ? undefined
                    : (objectKey) => canAction("s3:GetObject", { bucket, objectKey, authType: "REST-HEADER" })
                }
                onInspect={onInspect}
              />
              <p className="text-xs leading-relaxed text-muted-foreground">{t("kvCache.sampleHint")}</p>
            </>
          ))
        )}
      </section>
    </div>
  )
}

export function Nodes({ placement }: { placement: KvPlacement }) {
  const { t } = useTranslation()
  const { table } = useDataTable({
    data: placement.nodes,
    disablePagination: true,
    columns: [
      {
        accessorKey: "node",
        header: t("kvCache.nodes"),
        cell: ({ row }) => (
          <code className="break-all whitespace-normal">{row.original.node || t("kvCache.local")}</code>
        ),
      },
      { accessorKey: "drives", header: t("kvCache.drives") },
    ],
  })
  return (
    <div className="space-y-5">
      <LayoutSummary placement={placement} />
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span>
          {t("kvCache.algorithm")} <code className="break-all">{placement.hash}</code>
        </span>
        <span>
          {t("kvCache.version")} <code className="break-all">{placement.version}</code>
        </span>
        <div className="ms-auto flex items-center gap-1 text-xs">
          JSON
          <CopyButton iconOnly value={placement.raw} />
        </div>
      </div>
      <DataTable caption={t("kvCache.tabs.nodes")} table={table} />
      <p className="text-sm leading-relaxed text-muted-foreground">{t("kvCache.noHealth")}</p>
    </div>
  )
}
