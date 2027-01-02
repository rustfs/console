"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useMemo, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Badge } from "@/components/ui/badge"
import type { PoolsOverview } from "@/lib/pool-operations"
import { useS3ExpressCapabilities } from "@/hooks/use-s3-express"
import {
  CAP_S3_EXPRESS_DIRECTORY_READ_V1,
  CAP_S3_EXPRESS_DIRECTORY_WRITE_V1,
  type S3ExpressCapabilities,
} from "@/lib/s3-express"

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="font-heading text-2xl font-medium tabular-nums">{value}</p>
    </div>
  )
}

export function PoolsOverviewCard({
  overview,
  operationLabel,
  actions,
  allowSinglePool = false,
}: {
  overview: PoolsOverview
  operationLabel: string
  actions?: ReactNode
  allowSinglePool?: boolean
}) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const expressState = useS3ExpressCapabilities() as { capabilities?: S3ExpressCapabilities } | null | undefined
  const expressCaps = expressState && "capabilities" in expressState ? (expressState.capabilities ?? null) : null

  const usedPercent = useMemo(() => {
    if (!overview.totalCapacity) return 0
    return Math.round((overview.totalUsedCapacity / overview.totalCapacity) * 100)
  }, [overview])
  const isSupported = overview.supportState === "supported" || (allowSinglePool && overview.poolCount >= 1)

  return (
    <section className="grid gap-8 border-y py-6 lg:grid-cols-[minmax(0,1fr)_auto]" aria-label={operationLabel}>
      <div className="flex flex-col items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">{t("Pool")}</h2>
          <p className="text-sm text-muted-foreground">{t("Pool overview for the current cluster state.")}</p>
        </div>
        <Badge variant={isSupported ? "default" : "secondary"}>{isSupported ? t("Supported") : t("Unsupported")}</Badge>
      </div>
      {actions ? <div className="flex flex-wrap items-start gap-2">{actions}</div> : null}
      <div className="grid grid-cols-2 items-end gap-x-10 gap-y-6 sm:grid-cols-4 lg:col-span-2">
        <Stat label={t("Pool Count")} value={String(overview.poolCount)} />
        <Stat label={t("Total Capacity")} value={formatBytes(overview.totalCapacity)} />
        <Stat label={t("Used Capacity")} value={formatBytes(overview.totalUsedCapacity)} />
        <Stat label={t("Usage")} value={`${usedPercent}%`} />
      </div>

      {expressCaps ? (
        <div className="space-y-3 border-t pt-4 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">{t("S3 Express One Zone Topology")}</h3>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={expressCaps.readEnabled ? "secondary" : "outline"} className="font-mono text-[11px]">
                {CAP_S3_EXPRESS_DIRECTORY_READ_V1}: {expressCaps.readEnabled ? t("Supported") : t("Unsupported")}
              </Badge>
              <Badge variant={expressCaps.writeEnabled ? "secondary" : "outline"} className="font-mono text-[11px]">
                {CAP_S3_EXPRESS_DIRECTORY_WRITE_V1}: {expressCaps.writeEnabled ? t("Supported") : t("Unsupported")}
              </Badge>
            </div>
          </div>

          {expressCaps.zones.length > 0 ? (
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {expressCaps.zones.map((zone) => (
                <div key={zone.zoneId} className="space-y-1 bg-muted/30 p-3">
                  <dt className="flex items-center justify-between gap-2">
                    <span className="font-mono font-medium">
                      <bdi dir="ltr">{zone.zoneId}</bdi>
                    </span>
                    <Badge variant={zone.available ? "secondary" : "destructive"} className="text-[11px]">
                      {zone.available ? t("Available") : t("Unavailable")}
                    </Badge>
                  </dt>
                  <dd className="text-xs text-muted-foreground">
                    {t("Pools")}: {zone.poolIds.length > 0 ? zone.poolIds.join(", ") : "-"}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("No Availability Zone to pool mappings reported by this cluster.")}
            </p>
          )}
        </div>
      ) : null}
    </section>
  )
}
