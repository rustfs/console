"use client"

import { RiFileList3Line } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { scannerAttemptReasonKey, scannerCheckpointEventKey, type ScannerCheckpoint } from "@/lib/scanner"

function reasonLabel(reason: string, t: (key: string) => string) {
  if (!reason) return t("Not reported")
  return t(scannerAttemptReasonKey(reason))
}

export function ScannerCheckpointStatus({ checkpoint }: { checkpoint?: ScannerCheckpoint }) {
  const { t, i18n } = useTranslation()
  const number = new Intl.NumberFormat(i18n.resolvedLanguage)
  const hasCursor = Boolean(checkpoint && (checkpoint.resumeAfter || checkpoint.reason || checkpoint.lastEvent))
  const counters = checkpoint
    ? [
        [t("Persisted checkpoints"), checkpoint.persistedSets],
        [t("Reused"), checkpoint.used],
        [t("Ignored"), checkpoint.ignored],
        [t("Stale"), checkpoint.stale],
        [t("Cleared"), checkpoint.cleared],
        [t("Save failures"), checkpoint.saveFailures],
      ]
    : []

  return (
    <section aria-labelledby="scanner-checkpoint-heading" className="min-w-0 border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <RiFileList3Line aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 id="scanner-checkpoint-heading" className="text-base font-semibold">
          {t("Checkpoint progress")}
        </h2>
        {checkpoint ? (
          <span className="inline-flex items-center gap-1.5 bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {hasCursor ? t("Active") : t("Not reported")}
          </span>
        ) : null}
      </div>

      {!checkpoint ? (
        <p role="status" className="mt-4 text-sm text-muted-foreground">
          {t("Checkpoint status is unavailable.")}
        </p>
      ) : (
        <div className="mt-4 space-y-4">
          {hasCursor ? (
            <dl className="space-y-3 text-sm">
              <div className="grid gap-1">
                <dt className="text-xs text-muted-foreground">{t("Resume point")}</dt>
                <dd className="min-w-0 font-mono text-xs [overflow-wrap:anywhere]">
                  {checkpoint.resumeAfter || t("Not reported")}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <dt className="text-muted-foreground">{t("Checkpoint reason")}</dt>
                <dd className="font-medium">{reasonLabel(checkpoint.reason, t)}</dd>
              </div>
              <div className="flex flex-wrap justify-between gap-2">
                <dt className="text-muted-foreground">{t("Last checkpoint event")}</dt>
                <dd className="font-medium">
                  {checkpoint.lastEvent ? t(scannerCheckpointEventKey(checkpoint.lastEvent)) : t("Not reported")}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">{t("No active checkpoint is reported.")}</p>
          )}
          <dl className="grid grid-cols-2 gap-3 border-t pt-4 sm:grid-cols-3">
            {counters.map(([label, value]) => (
              <div key={String(label)} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 font-heading text-lg font-semibold tabular-nums">{number.format(Number(value))}</dd>
              </div>
            ))}
          </dl>
          <p className="border-t pt-3 text-xs text-muted-foreground">
            {t("Checkpoint counters are reported by the current scanner leader and reset when it restarts.")}
          </p>
        </div>
      )}
    </section>
  )
}
