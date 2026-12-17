import { RiDatabase2Line } from "@remixicon/react"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { capacityUsedPercent, type DataUsageInfo } from "@/lib/performance-data"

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
  const totalCapacity = totalStatus === "unknown" ? undefined : capacity.total_capacity
  const totalUsedCapacity = usageStatus === "unknown" ? undefined : capacity.total_used_capacity
  const totalFreeCapacity = usageStatus === "unknown" ? undefined : capacity.total_free_capacity
  const usedPercent = capacityUsedPercent(capacity)
  const quality = (status: string | undefined) =>
    status === "cached" ? t("Stale") : status === "partial" ? t("Partial") : undefined
  const comparable = usedPercent !== undefined && totalStatus === usageStatus
  const formatBytes = useFormatBytes()
  const size = (value?: number) => formatBytes(value, t("Unknown"))
  return (
    <section
      aria-labelledby="storage-usage-title"
      className="flex min-w-0 flex-col justify-between gap-2 border-t px-4 py-4 sm:px-5 xl:border-s xl:border-t-0 xl:py-1 2xl:px-7"
    >
      <div className="flex flex-wrap items-center justify-between gap-1 text-sm font-medium">
        <h2 id="storage-usage-title" className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
          <RiDatabase2Line aria-hidden className="size-4" />
          {t("Storage capacity")}
        </h2>
        <span className="flex flex-wrap items-center gap-2 text-xs">
          {failed && (
            <span className="text-warning">
              {totalCapacity === undefined && totalUsedCapacity === undefined ? t("Unavailable") : t("Stale")}
            </span>
          )}
          {comparable && !failed && quality(totalStatus) && (
            <span className="text-warning">{quality(totalStatus)}</span>
          )}
          {comparable && (
            <span className="tabular-nums">
              {Number(usedPercent.toFixed(1))}% {t("Used")}
            </span>
          )}
        </span>
      </div>
      {comparable ? (
        <>
          <div
            role="meter"
            aria-label={t("Usable Capacity Used")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={usedPercent}
            className="grid h-3 grid-cols-[repeat(40,minmax(0,1fr))] gap-0.5"
          >
            {Array.from({ length: 40 }, (_, i) => (
              <span key={i} aria-hidden className="bg-secondary">
                <span
                  className="block size-full origin-left bg-brand rtl:origin-right"
                  style={{ transform: `scaleX(${Math.max(0, Math.min(1, (usedPercent / 100) * 40 - i))})` }}
                />
              </span>
            ))}
          </div>
          <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
            <p>
              {t("Used")} <span className="font-medium text-foreground">{size(totalUsedCapacity)}</span> /{" "}
              <span className="sr-only">{t("Total Capacity")} </span>
              {size(totalCapacity)}
            </p>
            <p>
              {t("Available")} <span className="font-medium text-foreground">{size(totalFreeCapacity)}</span>
            </p>
          </div>
        </>
      ) : (
        <dl className="grid grid-cols-3 gap-2 text-xs [overflow-wrap:anywhere]">
          {[
            [t("Used"), size(totalUsedCapacity), quality(usageStatus)],
            [t("Available"), size(totalFreeCapacity), quality(usageStatus)],
            [t("Total Capacity"), size(totalCapacity), quality(totalStatus)],
          ].map(([label, value, source]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium tabular-nums">{value}</dd>
              {source && <dd className="text-warning">{source}</dd>}
            </div>
          ))}
        </dl>
      )}
    </section>
  )
}
