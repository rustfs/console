"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { summarizeBucketUsage } from "@/lib/account-bucket-usage"
import { formatInteger } from "@/lib/functions"
import type { BucketRow } from "@/lib/admin-listings"

export function BucketUsageOverview({
  names,
  page,
  usage,
  unavailable,
  usageAvailable = true,
  usageLoading = false,
  initialUsage = new Map(),
  observedUsage = new Map(),
}: {
  names: string[]
  page?: { rows: BucketRow[]; number: number }
  usage: Map<string, { objectsCount: number; sizeBytes: number } | null>
  usageLoading?: boolean
  usageAvailable?: boolean
  unavailable: boolean
  initialUsage?: ReadonlyMap<string, { objectsCount: number; sizeBytes: number }>
  observedUsage?: ReadonlyMap<string, { objectsCount: number; sizeBytes: number; completedAt: number }>
}) {
  const { t, i18n } = useTranslation()
  const formatBytes = useFormatBytes()
  // The summary endpoint reports only this page. Never mix it with the account-wide legacy snapshot.
  const measured =
    page &&
    new Map(
      page.rows.flatMap((row) =>
        row.SizeBytes !== undefined && row.Count !== undefined
          ? [[row.Name, { sizeBytes: BigInt(row.SizeBytes), objectsCount: BigInt(row.Count) }] as const]
          : [],
      ),
    )
  const complete =
    !unavailable && usageAvailable
      ? measured
        ? {
            measuredBuckets: measured.size,
            sizeBytes: [...measured.values()].reduce((sum, entry) => sum + entry.sizeBytes, 0n),
            objectsCount: [...measured.values()].reduce((sum, entry) => sum + entry.objectsCount, 0n),
          }
        : summarizeBucketUsage(names, usage)
      : undefined
  const hasObservedVisible = names.some((name) => observedUsage.has(name))
  const initial =
    !page && complete && complete.measuredBuckets === 0 && !hasObservedVisible
      ? summarizeBucketUsage(names, initialUsage)
      : undefined
  const showingInitial = initial && initial.measuredBuckets > 0
  const summary = showingInitial ? initial : complete
  const hasValues = summary && (summary.measuredBuckets > 0 || names.length === 0)
  const measurementReported =
    summary &&
    (names.length === 0 ||
      (page
        ? page.rows.some((row) => row.UsageState === "AVAILABLE" || row.UsageState === "UNKNOWN")
        : names.some((name) => usage.has(name))))
  const statisticsState = usageLoading
    ? t("Loading…")
    : measurementReported
      ? t("Statistics pending")
      : t("Statistics unavailable")
  const coverage = measurementReported
    ? `${t("Measured buckets")} · ${formatInteger(summary.measuredBuckets)} / ${formatInteger(names.length)}`
    : usageLoading
      ? t("Loading…")
      : t("Usage unavailable")
  const distribution =
    !showingInitial &&
    summary &&
    summary.measuredBuckets === names.length &&
    summary.sizeBytes !== undefined &&
    summary.sizeBytes > 0
      ? names
          .map((name) => ({ name, size: measured ? measured.get(name)!.sizeBytes : usage.get(name)!.sizeBytes }))
          .filter((bucket) => bucket.size > 0)
          .sort((a, b) => (a.size < b.size ? 1 : a.size > b.size ? -1 : 0))
      : []
  const segments = distribution.slice(0, 4).map(({ name, size }, index) => ({
    name,
    size,
    color: ["bg-chart-1", "bg-chart-2", "bg-chart-3", "bg-chart-4"][index],
    href: `/browser?bucket=${encodeURIComponent(name)}` as string | undefined,
  }))
  if (distribution.length > 4) {
    segments.push({
      name: t("Other buckets"),
      size: measured
        ? distribution.slice(4).reduce((total, bucket) => total + BigInt(bucket.size), 0n)
        : distribution.slice(4).reduce((total, bucket) => total + Number(bucket.size), 0),
      color: "bg-muted-foreground",
      href: undefined,
    })
  }
  const percent = new Intl.NumberFormat(i18n.language, { style: "percent", maximumFractionDigits: 1 })
  const share = (size: number | bigint) => {
    const ratio = Number(size) / Number(summary!.sizeBytes!)
    if (ratio < 0.001) return `<${percent.format(0.001)}`
    if (ratio > 0.999 && ratio < 1) return `>${percent.format(0.999)}`
    return percent.format(ratio)
  }

  return (
    <section
      className="bucket-overview grid items-center gap-5 border bg-card p-4 sm:p-5 xl:grid-cols-2 xl:gap-8"
      aria-label={t("Storage Usage Statistics")}
    >
      <div className="min-w-0">
        {page && (
          <p className="mb-2 text-xs text-muted-foreground">
            {t("kvCache.entries.page", { page: page.number })}
            {page.rows.some((row) => row.Stale) ? " · " + t("Stale") : ""}
          </p>
        )}
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          {hasValues ? (
            <dl className="contents">
              {summary.sizeBytes !== undefined && (
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    {t(showingInitial ? "Scanned size" : "Measured size")}
                  </dt>
                  <dd className="mt-2 font-heading text-2xl font-semibold tracking-tight tabular-nums whitespace-nowrap">
                    {formatBytes(summary.sizeBytes)}
                  </dd>
                </div>
              )}
              {summary.objectsCount !== undefined && (
                <div>
                  <dt className="text-xs text-muted-foreground">
                    {t(showingInitial ? "Scanned objects" : "Measured objects")}
                  </dt>
                  <dd className="mt-2 font-heading text-2xl font-semibold tracking-tight tabular-nums">
                    {formatInteger(summary.objectsCount)}
                  </dd>
                </div>
              )}
            </dl>
          ) : (
            <p className="text-base font-medium" role="status">
              {statisticsState}
            </p>
          )}
          {!unavailable && (
            <dl>
              <dt className="text-xs text-muted-foreground">{t("Visible buckets")}</dt>
              <dd className="mt-2 font-heading text-2xl font-semibold tracking-tight tabular-nums">
                {formatInteger(names.length)}
              </dd>
            </dl>
          )}
        </div>
        {hasValues && (
          <p className="mt-3 text-xs text-muted-foreground" role="status">
            {showingInitial ? t("Initial statistics") : coverage}
          </p>
        )}
      </div>
      {segments.length ? (
        <div className="min-w-0 space-y-3 border-t pt-4 xl:border-s xl:border-t-0 xl:ps-6 xl:pt-0">
          <h2 className="text-xs text-muted-foreground">{t("Bucket size distribution")}</h2>
          <div className="flex h-2 gap-0.5 overflow-hidden" aria-hidden="true">
            {segments.map(({ name, size, color }) => (
              <span key={name} className={color} style={{ flex: Number(size) }} />
            ))}
          </div>
          <ul className="grid gap-2 text-xs">
            {segments.map(({ name, size, color, href }) => (
              <li key={name} className="flex min-w-0 items-center gap-2">
                <span className={`size-2 shrink-0 ${color}`} aria-hidden="true" />
                {href ? (
                  <Link
                    href={href}
                    title={name}
                    className="min-w-0 flex-1 truncate text-muted-foreground hover:text-link focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <bdi>{name}</bdi>
                  </Link>
                ) : (
                  <span className="min-w-0 flex-1 text-muted-foreground">{name}</span>
                )}
                <span className="shrink-0 font-mono tabular-nums" dir="ltr">
                  {formatBytes(size)}
                </span>
                <span className="w-16 shrink-0 text-end tabular-nums">
                  <bdi>{share(size)}</bdi>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}
