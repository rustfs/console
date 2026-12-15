import { RiAlertLine, RiCheckboxCircleLine, RiCloseCircleLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { isFailedDiskProbe } from "@/lib/expansion-topology"
import { OfflineGuide } from "@/components/pools/expansion-guide"
import { showOfflineHint, isExpansion, readyToApply } from "@/lib/pool-expansion"
import type { PoolConfigCheckReport, PoolPreflightReport, ValidationCheckItem } from "@/lib/pool-operations"

function Checks({ items }: { items: ValidationCheckItem[] }) {
  const { t } = useTranslation()
  return items.map((item, index) => {
    const failed = item.status === "fail"
    const warning = item.status === "warn"
    const Icon = failed ? RiCloseCircleLine : warning ? RiAlertLine : RiCheckboxCircleLine
    return (
      <details key={`${item.id}-${index}`} open={failed} className="border-b py-2 text-sm">
        <summary className="cursor-pointer py-1">
          <Icon
            aria-hidden
            className={`me-2 inline size-4 ${failed ? "text-destructive" : warning ? "text-warning" : "text-success"}`}
          />
          {item.title}{" "}
          <span className="text-xs text-muted-foreground">
            {failed ? t("Fail") : warning ? t("Warning") : t("Pass")}
          </span>
        </summary>
        <div className="space-y-1 pb-1 ps-5 text-xs text-muted-foreground">
          <p>{item.summary}</p>
          {item.remediation && <p className="font-medium text-foreground">{item.remediation}</p>}
          {item.details.map((detail, i) => (
            <p key={i}>{detail}</p>
          ))}
        </div>
      </details>
    )
  })
}

export function ExpansionReport({
  report,
  preflight,
}: {
  report: PoolConfigCheckReport
  preflight: PoolPreflightReport | null
}) {
  const { t } = useTranslation()
  const ok = preflight ? readyToApply(preflight) : isExpansion(report)
  const disk = preflight?.diskProbe
  const errors = new Set([...report.errors, ...(preflight?.errors ?? []), ...(disk?.errors ?? [])])
  const warnings = new Set([...report.warnings, ...(preflight?.warnings ?? []), ...(disk?.warnings ?? [])])
  const issues = disk?.disks.filter(isFailedDiskProbe) ?? []
  return (
    <div className="min-w-0 space-y-3 wrap-anywhere">
      {ok ? (
        <div role="status" className="flex items-center gap-2 bg-success/10 px-3 py-3 text-sm font-medium text-success">
          <RiCheckboxCircleLine aria-hidden className="size-4 shrink-0" />
          {preflight ? t("Preflight check passed") : t("Configuration check passed")}
        </div>
      ) : (
        <Alert variant="destructive">
          <RiAlertLine aria-hidden />
          <AlertTitle>
            {report.transitionKind === "noop"
              ? t("No Topology Change")
              : preflight
                ? t("Preflight Verification Blocked Hot-Reload")
                : t("Configuration Check Failed")}
          </AlertTitle>
          <AlertDescription>
            {errors.size ? Array.from(errors, (err) => <p key={err}>{err}</p>) : (preflight ?? report).summary}
          </AlertDescription>
        </Alert>
      )}
      {preflight && !ok && !issues.length && showOfflineHint(preflight) && (
        <div className="space-y-2 text-sm">
          <p>{t("If startup settings must be changed offline, resolve errors and exit maintenance first.")}</p>
          <OfflineGuide />
        </div>
      )}
      {!!warnings.size && (
        <div className="bg-warning/10 p-3 text-sm text-warning">
          <strong>{t("Warning")}</strong>
          {Array.from(warnings, (text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
      {report.checks.length > 0 && (
        <details open={!report.valid}>
          <summary className="cursor-pointer text-sm font-medium">
            {t("Configuration checks")} ({report.checks.length})
          </summary>
          <Checks items={report.checks} />
        </details>
      )}
      {preflight && (
        <>
          <Checks
            items={preflight.checks.filter(
              (check) =>
                !report.checks.some(
                  (item) => item.id === check.id && item.status === check.status && item.summary === check.summary,
                ),
            )}
          />
          {preflight.nodes.length > 0 && (
            <details>
              <summary className="cursor-pointer text-sm font-medium">
                {t("Cluster Nodes Preflight")} ({preflight.nodes.length})
              </summary>
              <dl className="divide-y">
                {preflight.nodes.map((node, i) => (
                  <div key={i} className="space-y-1 py-2">
                    <dt className="font-mono">
                      {node.endpoint} {node.isLocal && t("Local")}
                    </dt>
                    <dd>
                      {node.reachable ? t("Reachable") : t("Offline")} · {t("Config Match")}:{" "}
                      {node.configMatches === undefined ? "—" : node.configMatches ? t("Synced") : t("Mismatch")} ·{" "}
                      {node.formatsReady === undefined
                        ? "—"
                        : node.formatsReady
                          ? t("Formats Ready")
                          : t("Formats Pending")}
                    </dd>
                    <dd>
                      {t("Clock Skew")}: {node.clockSkewMs ?? "—"} ms · {t("RLIMIT_NOFILE")}:{" "}
                      {node.rlimitNofileSoft ?? "—"} / {node.rlimitNofileHard ?? "—"}
                    </dd>
                    {node.error && <dd className="text-destructive">{node.error}</dd>}
                  </div>
                ))}
              </dl>
            </details>
          )}
          {disk && (
            <details open={issues.length > 0}>
              <summary className="cursor-pointer text-sm font-medium">
                {t("Candidate Disk Probe Diagnostics")} ({disk.disks.length})
              </summary>
              {issues.length ? (
                issues.map((probe, i) => (
                  <p key={i} className="py-1 text-destructive">
                    {probe.endpoint} · {probe.formatState} {probe.error}
                  </p>
                ))
              ) : (
                <p>{disk.ok ? t("Pass") : t("Fail")}</p>
              )}
            </details>
          )}
        </>
      )}
    </div>
  )
}
