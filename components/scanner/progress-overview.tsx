"use client"

import { RiBarChartBoxLine, RiTimeLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { formatDateTimeWithOffset } from "@/lib/functions"
import { formatStatusDuration } from "@/lib/performance-data"
import {
  scannerAttemptReasonKey,
  scannerAttemptResultKey,
  scannerEtaReasonKey,
  scannerProgressPercent,
  type ScannerProgressSnapshot,
} from "@/lib/scanner"
import { cn } from "@/lib/utils"

function stateLabel(state: "scanning" | "idle" | "unknown" | "disabled", t: (key: string) => string) {
  if (state === "disabled") return t("Disabled")
  if (state === "scanning") return t("Scanning")
  if (state === "idle") return t("Idle")
  return t("Unknown")
}

export function ScannerProgressOverview({ progress }: { progress: ScannerProgressSnapshot }) {
  const { t, i18n } = useTranslation()
  const locale = i18n.resolvedLanguage
  const number = new Intl.NumberFormat(locale)
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 })
  const count = (value?: number) => (value === undefined ? t("Not reported") : number.format(value))
  const duration = (value?: number) => formatStatusDuration(value, locale) ?? t("Unknown")
  const date = (value?: string) => (value ? formatDateTimeWithOffset(value) : t("Not reported"))
  const state = !progress.enabled ? "disabled" : progress.state
  const stateClass =
    state === "scanning"
      ? "bg-brand/10 text-link"
      : state === "unknown"
        ? "bg-warning/10 text-warning"
        : "bg-muted text-muted-foreground"
  const buckets = progress.buckets
  const percent = scannerProgressPercent(buckets)
  const percentLabel = percent === undefined ? undefined : `${decimal.format(percent)}%`
  const etaAvailable = progress.eta.state === "available" && progress.eta.seconds !== undefined
  const etaLabel = etaAvailable ? duration(progress.eta.seconds) : t("Insufficient information")
  const etaReason = etaAvailable ? undefined : t(scannerEtaReasonKey(progress.eta.reason))
  const attempt = progress.lastAttempt
  const attemptLabel = attempt
    ? [
        attempt.cycle === undefined ? undefined : `#${number.format(attempt.cycle)}`,
        [
          t(scannerAttemptResultKey(attempt.result)),
          attempt.partialReason ? t(scannerAttemptReasonKey(attempt.partialReason)) : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
        attempt.durationSeconds === undefined ? undefined : duration(attempt.durationSeconds),
      ]
        .filter(Boolean)
        .join(" · ")
    : undefined
  const coverage =
    progress.nodesResponded !== undefined && progress.nodesTotal !== undefined
      ? `${number.format(progress.nodesResponded)} / ${number.format(progress.nodesTotal)}`
      : t("Not reported")
  const objects = [
    { label: t("Objects scanned"), value: count(progress.objects.scanned) },
    {
      label: t("Estimated remaining"),
      value:
        progress.objects.estimatedRemaining !== undefined
          ? number.format(progress.objects.estimatedRemaining)
          : progress.state === "scanning"
            ? t("Insufficient information")
            : t("Not reported"),
    },
    {
      label: t("Observed throughput"),
      value:
        progress.objects.observedRatePerSecond !== undefined
          ? `${decimal.format(progress.objects.observedRatePerSecond)} ${t("objects/s")}`
          : t("Not reported"),
    },
  ]
  const details: [string, string][] = [
    [t("Responding nodes"), coverage],
    [t("Scanner leader"), progress.leader ?? t("Not reported")],
    [t("Current cycle"), progress.cycle === undefined ? t("Not reported") : `#${number.format(progress.cycle)}`],
    [t("Started"), date(progress.startedAt)],
    [t("Sample time"), date(progress.sampledAt)],
    [t("Last scan attempt"), attemptLabel ?? t("Not reported")],
    [t("Last successful scan"), date(progress.lastSuccessAt)],
  ]

  return (
    <section aria-labelledby="scanner-progress-heading" className="min-w-0 border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <RiBarChartBoxLine aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <h2 id="scanner-progress-heading" className="text-base font-semibold">
            {t("Scanner progress")}
          </h2>
          <span
            role="status"
            className={cn("inline-flex items-center gap-1.5 px-2 py-0.5 text-xs font-medium", stateClass)}
          >
            <span className="size-1.5 rounded-full bg-current" aria-hidden />
            {stateLabel(state, t)}
          </span>
        </div>
        {percentLabel ? (
          <span aria-live="polite" className="text-sm font-medium tabular-nums">
            {percentLabel}
          </span>
        ) : null}
      </div>

      <div className="mt-4 space-y-4">
        {buckets ? (
          buckets.total === 0 ? (
            <p className="text-sm text-muted-foreground">{t("No buckets to scan.")}</p>
          ) : (
            <>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>{t("Completed buckets")}</span>
                  <span className="tabular-nums">
                    {number.format(buckets.completed)} / {number.format(buckets.total)}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label={t("Bucket scan progress")}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percent === undefined ? 0 : Number(percent.toFixed(1))}
                  aria-valuetext={percentLabel}
                  className="h-2 w-full overflow-hidden bg-secondary"
                >
                  <div
                    className="h-full bg-brand transition-[width] duration-300 motion-reduce:transition-none"
                    style={{ width: `${percent ?? 0}%` }}
                  />
                </div>
              </div>
              <dl className="grid grid-cols-3 gap-3 border-t pt-4">
                {[
                  [t("Completed buckets"), buckets.completed],
                  [t("Active buckets"), buckets.active],
                  [t("Remaining buckets"), buckets.remaining],
                ].map(([label, value]) => (
                  <div key={String(label)} className="min-w-0">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="mt-1 font-heading text-xl font-semibold tabular-nums">
                      {number.format(Number(value))}
                    </dd>
                  </div>
                ))}
              </dl>
            </>
          )
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("Bucket progress is unavailable.")}{" "}
            {t("The scanner has not reported per-bucket progress for the current storage scope.")}
          </p>
        )}

        <dl className="grid gap-3 border-t pt-4 sm:grid-cols-3">
          {objects.map((item) => (
            <div key={item.label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{item.label}</dt>
              <dd className="mt-1 font-heading text-lg font-semibold tabular-nums [overflow-wrap:anywhere]">
                {item.value}
              </dd>
            </div>
          ))}
        </dl>

        <div className="flex min-w-0 items-start gap-2 border-t pt-4">
          <RiTimeLine aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">{t("Estimated completion")}</p>
            <p className="mt-1 text-base font-semibold tabular-nums">{etaLabel}</p>
            {etaReason ? <p className="mt-1 max-w-prose text-xs text-muted-foreground">{etaReason}</p> : null}
          </div>
        </div>

        <dl className="grid gap-x-6 gap-y-2 border-t pt-4 text-xs sm:grid-cols-2">
          {details.map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="min-w-0 text-end font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}
