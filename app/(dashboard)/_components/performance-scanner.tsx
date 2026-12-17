import { RiArrowRightSLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { formatDateTimeWithOffset } from "@/lib/functions"
import { formatStatusDuration, scannerActivity, scannerAttemptLabels, type MetricsInfo } from "@/lib/performance-data"
import { cn } from "@/lib/utils"
import { PerformanceDetailSheet } from "./performance-detail-sheet"
import { StatusTime } from "./performance-summary-cards"

export function PerformanceScanner({
  metrics,
  failed,
  lastUpdatedAt,
}: {
  metrics: MetricsInfo
  failed: boolean
  lastUpdatedAt: Date | null
}) {
  const { t, i18n } = useTranslation()
  const { state, cluster, current, elapsed, local, incomplete } = scannerActivity(metrics, failed)
  const locale = i18n.resolvedLanguage
  const missing = t("Not reported")
  const unknown = t("Unknown")
  const number = new Intl.NumberFormat(locale)
  const count = (n?: number) => (n === undefined ? unknown : number.format(n))
  const duration = (n?: number) => formatStatusDuration(n, locale) ?? unknown
  const date = (time?: string) => (time ? formatDateTimeWithOffset(time) : missing)
  const title = local ? t("Local scanner") : t("Cluster scanner")
  const label = { idle: t("Idle"), scanning: t("Scanning"), unknown }[state]
  const attempt = cluster?.lastAttempt
  const result = attempt
    ? scannerAttemptLabels(attempt.result, attempt.partialReason)
        .map((key) => t(key))
        .join(" · ")
    : missing
  const lastSuccess = local ? local.completedAt : cluster?.lastSuccessAt
  const lastLabel = local ? t("Last completed scan on this node") : t("Last successful scan")
  const coverage =
    cluster?.nodesResponded !== undefined &&
    cluster.nodesTotal !== undefined &&
    cluster.nodesResponded <= cluster.nodesTotal
      ? count(cluster.nodesResponded) + " / " + count(cluster.nodesTotal)
      : unknown
  const showAttempt = Boolean(attempt && !failed && state !== "scanning")
  const issue = attempt && attempt.result !== "success"
  const metricsToShow: [string, string][] = failed
    ? []
    : local
      ? [[t("Cycle reported by this node"), count(local.cycle)]]
      : state === "scanning"
        ? [
            [t("Objects scanned"), count(current?.objectsScanned)],
            [t("Elapsed"), duration(elapsed)],
          ]
        : showAttempt
          ? [
              [t("Last scan attempt"), result],
              [t("Scan Duration"), duration(attempt?.durationSeconds)],
            ]
          : cluster
            ? [[t("Responding nodes"), coverage]]
            : []
  const details: [string, string][] = [[local ? t("Scanner status on this node") : t("Cluster scanner status"), label]]
  if (local) details.push([t("Cycle reported by this node"), count(local.cycle)])
  if (cluster) details.push([t("Responding nodes"), coverage], [t("Sample time"), date(cluster.sampledAt)])
  if (current)
    details.push(
      [t("Current cycle"), count(current.cycle)],
      [t("Started"), date(current.startedAt)],
      [t("Scanner leader"), current.leader ?? missing],
      [t("Objects scanned"), count(current.objectsScanned)],
      [t("Elapsed"), duration(elapsed)],
    )
  if (attempt)
    details.push([
      t("Last scan attempt"),
      [
        attempt.cycle === undefined ? undefined : "#" + count(attempt.cycle),
        result,
        attempt.durationSeconds === undefined ? undefined : duration(attempt.durationSeconds),
      ]
        .filter(Boolean)
        .join(" · "),
    ])
  details.push([lastLabel, date(lastSuccess)])
  const stale = failed && (
    <p className="text-xs text-warning">
      {lastUpdatedAt ? (
        <>
          {t("Stale")} · {t("Last successful update")} <StatusTime value={lastUpdatedAt.toISOString()} />
        </>
      ) : (
        t("Unavailable")
      )}
    </p>
  )
  return (
    <section
      aria-labelledby="scanner-title"
      className="@container flex min-w-0 flex-col justify-between gap-4 border bg-card p-4 sm:p-5"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="scanner-title" className="text-base font-semibold">
            {title}
          </h2>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium",
              state === "scanning" ? "bg-brand/10 text-link" : "bg-muted text-muted-foreground",
            )}
          >
            <span className="size-1.5 rounded-full bg-current" aria-hidden />
            {label}
          </span>
        </div>
        <PerformanceDetailSheet
          title={title}
          trigger={
            <Button variant="link" type="button" className="min-w-11 px-0 text-link max-sm:h-11">
              <span className="@max-[21rem]:sr-only">{t("Details")}</span>
              <RiArrowRightSLine aria-hidden className="size-4 rtl:rotate-180" />
            </Button>
          }
        >
          {stale}
          <dl className="divide-y text-sm">
            {details.map(([key, value]) => (
              <div key={key} className="flex flex-wrap justify-between gap-2 py-3">
                <dt className="text-muted-foreground">{key}</dt>
                <dd className="min-w-0 font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
        </PerformanceDetailSheet>
      </div>
      {stale}
      {metricsToShow.length > 0 && (
        <dl className="grid grid-cols-2 gap-3">
          {metricsToShow.map(([key, value]) => (
            <div key={key} className="min-w-0 only:col-span-2">
              <dt className="text-xs text-muted-foreground">{key}</dt>
              <dd
                className={cn(
                  "mt-1 font-heading font-semibold tabular-nums [overflow-wrap:anywhere]",
                  showAttempt ? "text-base" : "text-xl 2xl:text-2xl",
                  showAttempt && issue && "text-warning",
                )}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!failed && issue && !showAttempt && (
        <p className="text-xs text-warning">
          {t("Last scan attempt")} · {result}
        </p>
      )}
      {!failed && incomplete && (showAttempt || state === "scanning") && (
        <p className="text-xs text-warning">
          {t("Responding nodes")} · {coverage}
        </p>
      )}
      <div className="flex flex-wrap justify-between gap-2 border-t pt-3 text-xs text-muted-foreground">
        <span>{lastLabel}</span>
        <span className="font-medium text-foreground">
          {lastSuccess ? <StatusTime value={lastSuccess} /> : missing}
        </span>
      </div>
    </section>
  )
}
