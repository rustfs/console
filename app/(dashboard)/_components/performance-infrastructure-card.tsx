import {
  RiCheckboxCircleFill,
  RiErrorWarningLine,
  RiHardDrive2Line,
  RiQuestionLine,
  RiServerLine,
} from "@remixicon/react"
import type { ResourceHealth, infrastructureHealth } from "@/lib/performance-data"
import { cn } from "@/lib/utils"

type Translate = (key: string) => string
type Health = ReturnType<typeof infrastructureHealth>

export function InfrastructureStatus({ state, stale, t }: { state: Health["state"]; stale: boolean; t: Translate }) {
  const attention = !stale && state === "attention"
  const healthy = !stale && state === "healthy"
  const Icon = attention ? RiErrorWarningLine : healthy ? RiCheckboxCircleFill : RiQuestionLine
  return (
    <span
      role="status"
      className={cn(
        "inline-flex items-center gap-1.5 px-2 py-1 text-xs font-medium",
        attention
          ? "bg-destructive/10 text-destructive"
          : healthy
            ? "bg-success/10 text-success"
            : "bg-muted text-muted-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {stale
        ? t("Stale")
        : attention
          ? t("Cluster needs attention")
          : healthy
            ? t("Storage ready")
            : t("Cluster status is incomplete")}
    </span>
  )
}

function HealthMetric({
  nodes = false,
  group,
  t,
  stale,
}: {
  nodes?: boolean
  group: ResourceHealth
  t: Translate
  stale: boolean
}) {
  const Icon = nodes ? RiServerLine : RiHardDrive2Line
  const { online, offline, unknown, expected, reported, unreported, degraded, initializing } = group
  const hasDenominator =
    expected !== undefined &&
    expected > 0 &&
    (reported === undefined || reported <= expected) &&
    (online === undefined || online <= expected)
  // Node reconciliation already counts missing members as unknown.
  const otherUnknown = nodes && unknown !== undefined ? Math.max(0, unknown - (unreported ?? 0)) : unknown
  const details = [
    [t("Offline"), offline, "text-destructive"],
    [t("Degraded"), degraded, "text-warning"],
    [t("Initializing"), initializing, "text-muted-foreground"],
    [t("Unknown"), otherUnknown, "text-muted-foreground"],
    [t("Unreported"), unreported, "text-muted-foreground"],
  ] as const
  const hasFullCounts = online !== undefined && offline !== undefined && unknown !== undefined
  const showBlocks =
    !stale &&
    hasFullCounts &&
    hasDenominator &&
    expected <= 32 &&
    Number.isInteger(expected) &&
    online + offline + (degraded ?? 0) + (initializing ?? 0) + (otherUnknown ?? 0) + (unreported ?? 0) === expected
  return (
    <div className="flex min-w-0 flex-col justify-center gap-2 px-3 py-1 sm:px-5 2xl:px-7">
      <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground sm:text-sm">
        <Icon aria-hidden className="size-4 shrink-0" />
        {nodes ? t("Nodes online") : t("Disks online")}
      </dt>
      <dd className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-heading text-2xl font-semibold tabular-nums sm:text-3xl">
          {online ?? t("Unknown")}
          {hasDenominator && (
            <span className="text-base font-normal text-muted-foreground sm:text-lg"> / {expected}</span>
          )}
        </span>
        {showBlocks && (
          <span className="hidden grid-flow-col grid-rows-2 gap-0.5 sm:grid xl:gap-1" aria-hidden>
            {Array.from({ length: expected }, (_, i) => (
              <span
                key={i}
                className={cn(
                  "size-2 2xl:size-3",
                  i < online
                    ? "bg-success"
                    : i < online + offline
                      ? "bg-destructive"
                      : i < online + offline + (degraded ?? 0)
                        ? "bg-warning"
                        : "bg-muted-foreground/50",
                )}
              />
            ))}
          </span>
        )}
      </dd>
      <dd className="flex flex-wrap gap-x-3 gap-y-1 text-xs empty:hidden">
        {details.map(([label, count, color]) =>
          count ? (
            <span className={color} key={label}>
              {label} · {count}
            </span>
          ) : null,
        )}
        {!hasFullCounts && online !== undefined && <span className="text-muted-foreground">{t("Partial")}</span>}
        {!hasDenominator && reported !== undefined && (
          <span className="text-muted-foreground">
            {t("Reported")} · {reported}
            {expected !== undefined && (
              <>
                {" "}
                / {t("Expected")} · {expected}
              </>
            )}
          </span>
        )}
      </dd>
    </div>
  )
}

export function PerformanceInfrastructureCard({ health, stale, t }: { health: Health; stale: boolean; t: Translate }) {
  return (
    <dl className="grid min-w-0 grid-cols-2 divide-x py-4 xl:py-0">
      <HealthMetric nodes group={health.nodes} stale={stale} t={t} />
      <HealthMetric group={health.disks} stale={stale} t={t} />
    </dl>
  )
}
