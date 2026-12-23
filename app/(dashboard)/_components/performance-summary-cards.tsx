import Link from "next/link"
import { RiArrowRightUpLine, RiBox3Line, RiFileCopyLine, RiHardDrive2Line, RiServerLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { formatDateTimeWithOffset } from "@/lib/functions"
import type { SystemInfo, buildRunningStatusView } from "@/lib/performance-data"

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
  view,
  browserHref,
}: {
  system: SystemInfo
  view?: ReturnType<typeof buildRunningStatusView>
  browserHref?: string
}) {
  const { t, i18n } = useTranslation()
  const formatBytes = useFormatBytes()
  const { inventory, backend, servers } = system
  const { serverSummary, topology } = view ?? {}
  const number = new Intl.NumberFormat(i18n.resolvedLanguage)
  const count = (value?: number | bigint) => (value === undefined ? "—" : number.format(value))
  const buckets = inventory ? inventory.currentBuckets : system.buckets?.count
  const measured = inventory?.measuredBuckets
  const validCoverage = measured !== undefined && buckets !== undefined && measured <= buckets
  const complete = validCoverage && measured === buckets && inventory?.converged === true
  const objects = inventory ? inventory.measuredObjects : system.objects?.count
  const summary: Array<{
    icon: typeof RiServerLine
    label: string
    value?: number | bigint
    total?: number
    href?: string
  }> = [
    ...(view
      ? [
          {
            icon: RiServerLine,
            label: t("Nodes online"),
            value: serverSummary?.online,
            total: servers?.length || undefined,
          },
          {
            icon: RiHardDrive2Line,
            label: t("Disks online"),
            value: backend?.onlineDisks,
            total: topology?.expectedDrives,
          },
        ]
      : []),
    ...(inventory || system.buckets || system.objects
      ? [
          { icon: RiBox3Line, label: t("Buckets"), value: buckets, href: browserHref },
          {
            icon: RiFileCopyLine,
            label: complete ? t("Total objects") : inventory ? t("Measured objects") : t("Reported objects"),
            value: objects,
          },
        ]
      : []),
  ]
  return (
    <section aria-label={t("Cluster information")} className="border bg-card">
      <dl
        className={
          summary.length > 2
            ? "grid grid-cols-2 gap-px bg-border @2xl:grid-cols-[1fr_1fr_1fr_1.25fr]"
            : "grid grid-cols-2 gap-px bg-border"
        }
      >
        {summary.map(({ icon: Icon, label, value, total, href }) => (
          <div key={label} className="min-w-0 bg-card p-4 @4xl:px-6 @4xl:py-5">
            <dt className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon aria-hidden className="size-4 shrink-0" />
              {label}
            </dt>
            <dd className="mt-2 font-heading text-2xl font-semibold tabular-nums [overflow-wrap:anywhere] @4xl:text-3xl">
              {href ? (
                <Link
                  href={href}
                  className="inline-block focus-visible:outline-2 focus-visible:outline-ring hover:text-link"
                  aria-label={label + " " + count(value)}
                >
                  {count(value)}
                  <RiArrowRightUpLine className="ms-1 inline size-4 text-link" aria-hidden />
                </Link>
              ) : (
                count(value)
              )}
              {total !== undefined && (
                <span className="text-base font-normal text-muted-foreground"> / {count(total)}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {inventory && (
        <div className="flex flex-wrap gap-x-6 gap-y-2 border-t px-4 py-2.5 text-xs text-muted-foreground @4xl:px-6">
          <span>
            {t("Measured buckets")} {validCoverage ? count(measured) : "—"} / {count(buckets)}
          </span>
          <span>
            {t("Measured size")} {formatBytes(inventory.measuredBytes, "—")}
          </span>
          {inventory.snapshotAt && (
            <span>
              {t("Snapshot time")} <StatusTime value={inventory.snapshotAt} />
            </span>
          )}
          {!complete && (
            <span className="text-warning">
              {inventory.converged === false ? t("Usage has not converged") : t("Statistics pending")}
            </span>
          )}
        </div>
      )}
      {(topology?.incomplete || Boolean(backend?.unknownDisks || backend?.offlineDisks)) && (
        <div role="status" className="flex flex-wrap gap-x-6 gap-y-2 border-t px-4 py-3 text-sm text-warning @4xl:px-6">
          {Boolean(backend?.offlineDisks) && (
            <span>
              {t("Offline disks")} {count(backend?.offlineDisks)}
            </span>
          )}
          {Boolean(backend?.unknownDisks) && (
            <span>
              {t("Unconfirmed disks")} {count(backend?.unknownDisks)}
            </span>
          )}
          {topology?.incomplete && <span>{t("The reported health rows do not cover the full cluster topology.")}</span>}
        </div>
      )}
    </section>
  )
}
