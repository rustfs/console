"use client"

import { RiArrowDownSLine, RiCheckboxCircleLine, RiInformationLine, RiPulseLine, RiRefreshLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { formatDateTime } from "@/lib/functions"
import type { ClusterDiagnostics, OperationalStatus, StatusDiagnostic } from "@/lib/performance-data"
import { PerformanceDetailRow } from "./performance-detail-sheet"

type Translate = (key: string) => string

const priority: Record<OperationalStatus, number> = { degraded: 0, stale: 1, unknown: 2, not_reported: 3, healthy: 4 }

function needsAttention(state: OperationalStatus) {
  return state === "degraded" || state === "stale" || state === "unknown"
}

function getStatusLabel(state: OperationalStatus, t: Translate) {
  if (state === "healthy") return t("Healthy")
  if (state === "degraded") return t("Degraded")
  if (state === "stale") return t("Stale")
  if (state === "not_reported") return t("Not reported")
  return t("Unknown")
}

function statusColor(state: OperationalStatus) {
  if (state === "healthy") return "text-success"
  if (state === "degraded") return "text-destructive"
  if (state === "not_reported") return "text-muted-foreground"
  return "text-warning"
}

function getDefaultDescription(state: OperationalStatus, t: Translate) {
  if (state === "healthy") return t("No issue was reported by this source.")
  if (state === "degraded") return t("This status source requires attention.")
  if (state === "stale") return t("Previously reported data may be out of date.")
  if (state === "not_reported") return t("This status source was not reported by the server.")
  return t("The server reported this status source with an unknown condition.")
}

interface DiagnosticItem {
  key: "peerHealth" | "storageReadiness" | "usageFreshness" | "listingHealth" | "workloadAdmission"
  label: string
  diagnostic: StatusDiagnostic
}

function DiagnosticRow({ item, t }: { item: DiagnosticItem; t: Translate }) {
  const { key, label, diagnostic } = item
  const { state, reason, scope } = diagnostic
  const scopeParts = [
    scope?.bucket ? `${t("Bucket")}: ${scope.bucket}` : undefined,
    scope?.prefix ? `${t("Prefix")}: ${scope.prefix}` : undefined,
    scope?.set ? `${t("Set")}: ${scope.set}` : undefined,
    scope?.timeout ? `${t("Timeout")}: ${scope.timeout}` : undefined,
  ].filter(Boolean)
  const missingSaveResult =
    key === "usageFreshness" && state === "unknown" && reason === "no usage cache save result has been reported"
  const showDetails =
    missingSaveResult ||
    diagnostic.lastError ||
    scopeParts.length > 0 ||
    diagnostic.source ||
    diagnostic.historicalStallTimeouts !== undefined ||
    diagnostic.hint ||
    key === "listingHealth"

  return (
    <details className="group/check" open={needsAttention(state)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-4 font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <span className="me-auto">{label}</span>
        <span className={`flex items-center gap-1.5 text-xs ${statusColor(state)}`}>
          <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
          {getStatusLabel(state, t)}
        </span>
        <RiArrowDownSLine className="size-4 shrink-0 text-muted-foreground group-open/check:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-3 pb-4 text-sm text-muted-foreground">
        <p>
          {missingSaveResult
            ? t("The server has not reported whether usage data was saved. Refresh after the next successful scan.")
            : (reason ?? getDefaultDescription(state, t))}
        </p>
        {diagnostic.lastSuccessfulUpdate || key === "usageFreshness" ? (
          <p>
            {t("Last successful update")}: {formatDateTime(diagnostic.lastSuccessfulUpdate, t("Unknown"))}
          </p>
        ) : null}
        {showDetails ? (
          <details className="bg-muted px-3 text-xs">
            <summary className="cursor-pointer py-3 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              {t("Details")}
            </summary>
            <div className="space-y-2 pb-3">
              {missingSaveResult ? <p>{reason}</p> : null}
              {diagnostic.lastError ? (
                <p>
                  {t("Last error")}: {diagnostic.lastError}
                </p>
              ) : null}
              {scopeParts.length ? <p>{scopeParts.join(" · ")}</p> : null}
              {diagnostic.source ? (
                <p>
                  {t("Source")}: <code>{diagnostic.source}</code>
                </p>
              ) : null}
              {diagnostic.historicalStallTimeouts !== undefined ? (
                <>
                  <p className="text-foreground">
                    {t("Historical internode stall timeouts")}: {diagnostic.historicalStallTimeouts}
                  </p>
                  <p>
                    {t(
                      "This lifetime counter has no sampling window and does not indicate current degradation by itself.",
                    )}
                  </p>
                </>
              ) : null}
              {diagnostic.hint ? (
                <p>
                  {t("Backend guidance")}: {diagnostic.hint}
                </p>
              ) : null}
              {key === "listingHealth" ? (
                <>
                  <p>
                    {t("Troubleshooting")}:{" "}
                    {t(
                      "Correlate time-windowed walk_dir metrics and metacache logs before treating listing symptoms as a disk failure.",
                    )}
                  </p>
                  <a
                    className="inline-block font-medium text-foreground underline underline-offset-4"
                    href="https://github.com/rustfs/backlog/issues/1392#issuecomment-5040442761"
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t("Open the real multi-node metrics verification guide")}
                  </a>
                </>
              ) : null}
            </div>
          </details>
        ) : null}
      </div>
    </details>
  )
}

export function PerformanceStatusSources({
  diagnostics,
  usageFreshness,
  stale,
  refreshing,
  onRefresh,
  t,
}: {
  diagnostics?: ClusterDiagnostics
  usageFreshness?: StatusDiagnostic
  stale?: boolean
  refreshing?: boolean
  onRefresh?: () => void
  t: Translate
}) {
  const rows: DiagnosticItem[] = diagnostics
    ? [
        { key: "peerHealth", label: t("Peer Health"), diagnostic: diagnostics.peerHealth },
        { key: "storageReadiness", label: t("Storage Readiness"), diagnostic: diagnostics.storageReadiness },
        {
          key: "usageFreshness",
          label: t("Usage Freshness"),
          diagnostic: usageFreshness ?? diagnostics.usageFreshness,
        },
        { key: "listingHealth", label: t("Listing and Metacache"), diagnostic: diagnostics.listingHealth },
        { key: "workloadAdmission", label: t("Workload Admission"), diagnostic: diagnostics.workloadAdmission },
      ]
    : []
  rows.sort((a, b) => priority[a.diagnostic.state] - priority[b.diagnostic.state])
  const attention = rows.filter(({ diagnostic }) => needsAttention(diagnostic.state))
  const reported = rows.filter(({ diagnostic }) => diagnostic.state !== "not_reported")
  const first = attention[0]
  const allHealthy = !stale && rows.length > 0 && rows.every(({ diagnostic }) => diagnostic.state === "healthy")
  const Icon = allHealthy ? RiCheckboxCircleLine : RiInformationLine
  const summaryState = stale ? "stale" : (first?.diagnostic.state ?? (allHealthy ? "healthy" : "not_reported"))
  const summary = stale
    ? reported.length
      ? t("Stale")
      : t("Unavailable")
    : first
      ? `${first.label} · ${getStatusLabel(first.diagnostic.state, t)}${attention.length > 1 ? ` +${attention.length - 1}` : ""}`
      : allHealthy
        ? t("Healthy")
        : reported.length
          ? t("Partial")
          : t("Not reported")

  return (
    <PerformanceDetailRow
      title={t("Diagnostic Details")}
      label={t("Cluster diagnostics")}
      icon={<RiPulseLine className="text-muted-foreground" aria-hidden />}
      summary={
        <span role="status" className={`flex items-center gap-1.5 ${statusColor(summaryState)}`}>
          <Icon aria-hidden />
          {summary}
        </span>
      }
    >
      <div className="space-y-2" role="status">
        {stale ? (
          <p className="text-warning">
            {reported.length ? t("Previously loaded values may be stale.") : t("Unavailable")}
          </p>
        ) : null}
        {!reported.length && !stale ? <p>{t("No diagnostic sources were reported by the server.")}</p> : null}
        {allHealthy ? <p className="text-success">{t("All reported diagnostics are healthy.")}</p> : null}
      </div>
      <div className="divide-y">
        {rows.map((item) => (
          <DiagnosticRow key={item.key} item={item} t={t} />
        ))}
      </div>
      {onRefresh && (stale || first) ? (
        <Button
          type="button"
          variant="outline"
          className="mt-3 min-h-11 sm:min-h-0"
          onClick={onRefresh}
          disabled={refreshing}
        >
          <RiRefreshLine className={refreshing ? "motion-safe:animate-spin" : undefined} aria-hidden />
          {refreshing ? t("Refreshing…") : t("Refresh")}
        </Button>
      ) : null}
    </PerformanceDetailRow>
  )
}
