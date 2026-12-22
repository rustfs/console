import { useFormatBytes } from "@/contexts/storage-unit-context"
import { capacityUsedPercent, type CapacityObservationStatus, type DataUsageInfo } from "@/lib/performance-data"

export function PerformanceUsageCard({
  capacity,
  failed,
  t,
}: {
  capacity: DataUsageInfo
  failed: boolean
  t: (key: string) => string
}) {
  const totalStatus = capacity.total_capacity_status
  const usageStatus = capacity.used_free_capacity_status
  const percent = capacityUsedPercent(capacity)
  const format = useFormatBytes()
  const quantities = [
    [t("Used"), capacity.total_used_capacity, usageStatus],
    [t("Available"), capacity.total_free_capacity, usageStatus],
    [t("Total Capacity"), capacity.total_capacity, totalStatus],
  ] as const
  const label = (status?: CapacityObservationStatus) =>
    status === "partial" ? t("Incomplete disk coverage") : status === "cached" ? t("Cached data") : null
  const sameSource = usageStatus === totalStatus
  return (
    <section aria-labelledby="capacity-title" className="space-y-3 border bg-card p-4 sm:px-6 sm:py-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="capacity-title" className="flex flex-wrap items-center gap-2 text-base font-semibold">
          {t("Storage capacity")} · STANDARD
          {failed && <span className="text-xs font-normal text-warning">{t("Stale")}</span>}
          {sameSource && label(totalStatus) && (
            <span className="text-xs font-normal text-warning">{label(totalStatus)}</span>
          )}
        </h2>
        {percent !== undefined && (
          <span className="text-sm text-muted-foreground">
            <strong className="font-semibold text-foreground tabular-nums">{Number(percent.toFixed(1))}%</strong>{" "}
            {t("Used")}
          </span>
        )}
      </div>
      {percent !== undefined && (
        <div
          role="meter"
          aria-label={t("Usable Capacity Used")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-2.5 bg-muted"
        >
          <div className="h-full bg-brand" style={{ width: percent + "%" }} />
        </div>
      )}
      <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        {quantities.map(([name, value, source]) => (
          <div key={name} className="flex flex-wrap items-baseline gap-x-2">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="font-medium tabular-nums">
              {source === "unknown" || source === "partial" ? "—" : format(value, "—")}
            </dd>
            {!sameSource && label(source) && <dd className="text-xs text-warning">{label(source)}</dd>}
          </div>
        ))}
      </dl>
      {(totalStatus === "unknown" || usageStatus === "unknown") && (
        <p className="text-sm text-muted-foreground">{t("Some capacity measurements are unavailable.")}</p>
      )}
    </section>
  )
}
