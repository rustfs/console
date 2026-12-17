import Link from "next/link"
import { RiArrowRightUpLine, RiTimeLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { cn } from "@/lib/utils"
import { formatDateTimeWithOffset } from "@/lib/functions"
import type { SystemInfo } from "@/lib/performance-data"

export function StatusTime({ value }: { value: string }) {
  const full = formatDateTimeWithOffset(value)
  const sameDay = new Date(value).toDateString() === new Date().toDateString()
  return (
    <time dateTime={value} title={full} aria-label={full} className="tabular-nums">
      {sameDay ? full.slice(11, 19) : full.slice(0, 19)}
    </time>
  )
}

export function PerformanceSummaryCards({
  system,
  browserHref,
  previous,
}: {
  system: SystemInfo
  browserHref?: string
  previous?: Date
}) {
  const { t, i18n } = useTranslation()
  const formatBytes = useFormatBytes()
  const { inventory } = system
  const number = new Intl.NumberFormat(i18n.resolvedLanguage)
  const count = (value?: number) => (value === undefined ? t("Unknown") : number.format(value))
  const buckets = inventory ? inventory.currentBuckets : system.buckets?.count
  const measured = inventory?.measuredBuckets
  const coverage = measured !== undefined && buckets !== undefined && measured <= buckets
  const bucketLabel = inventory ? t("Measured buckets") : t("Reported buckets")
  const bucketValue = inventory ? (
    <>
      {coverage ? count(measured) : t("Unknown")}{" "}
      <span className="text-base font-normal text-muted-foreground">/ {count(buckets)}</span>
    </>
  ) : (
    count(buckets)
  )
  const valueStyle =
    "mt-1 break-words font-heading text-base font-semibold tabular-nums [overflow-wrap:anywhere] @min-[21rem]:text-xl @min-[32rem]:text-2xl"
  return (
    <section
      aria-labelledby="inventory-title"
      className="@container flex min-w-0 flex-col justify-between gap-4 border bg-card p-4 sm:p-5"
    >
      <header className="flex flex-wrap items-center justify-between gap-1">
        <h2 id="inventory-title" className="text-base font-semibold">
          {t("Object inventory")}
        </h2>
        {inventory?.snapshotAt && (
          <span className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <RiTimeLine className="size-3.5" aria-hidden />
            {t("Snapshot time")} <StatusTime value={inventory.snapshotAt} />
          </span>
        )}
      </header>
      <dl
        className={cn(
          "grid gap-x-3 [&>div]:row-span-2 [&>div]:grid [&>div]:grid-rows-subgrid",
          inventory ? "grid-cols-3" : "grid-cols-2",
        )}
      >
        <div className="min-w-0">
          <dt className="text-xs break-words text-muted-foreground">{bucketLabel}</dt>
          <dd className={valueStyle}>
            {browserHref ? (
              <Link
                className="inline-block hover:text-link focus-visible:outline-2 focus-visible:outline-ring"
                href={browserHref}
                aria-label={[
                  bucketLabel,
                  inventory ? count(coverage ? measured : undefined) : count(buckets),
                  inventory && t("Current buckets"),
                  inventory && count(buckets),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                {bucketValue}
                <RiArrowRightUpLine className="ms-1 inline size-4 text-link" aria-hidden />
              </Link>
            ) : (
              bucketValue
            )}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-xs break-words text-muted-foreground">
            {inventory ? t("Measured objects") : t("Reported objects")}
          </dt>
          <dd className={valueStyle}>{count(inventory ? inventory.measuredObjects : system.objects?.count)}</dd>
        </div>
        {inventory && (
          <div className="min-w-0">
            <dt className="text-xs break-words text-muted-foreground">{t("Measured size")}</dt>
            <dd className={valueStyle}>{formatBytes(inventory.measuredBytes, t("Unknown"))}</dd>
          </div>
        )}
      </dl>
      {inventory?.converged === false && <p className="text-xs text-warning">{t("Usage has not converged")}</p>}
      {!inventory && (
        <p className="text-xs text-muted-foreground">{t("Snapshot coverage and time were not reported")}</p>
      )}
      {previous && (
        <p role="status" className="text-xs text-warning">
          {t("Stale")} · {t("Last successful update")} <StatusTime value={previous.toISOString()} />
        </p>
      )}
    </section>
  )
}
