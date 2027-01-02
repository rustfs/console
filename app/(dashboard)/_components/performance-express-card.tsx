"use client"

import { Badge } from "@/components/ui/badge"
import { useS3ExpressCapabilities } from "@/hooks/use-s3-express"
import {
  CAP_S3_EXPRESS_DIRECTORY_READ_V1,
  CAP_S3_EXPRESS_DIRECTORY_WRITE_V1,
  type S3ExpressCapabilities,
} from "@/lib/s3-express"

interface PerformanceExpressCardProps {
  t: (key: string) => string
}

export function PerformanceExpressCard({ t }: PerformanceExpressCardProps) {
  const expressState = useS3ExpressCapabilities() as
    | { capabilities?: S3ExpressCapabilities; isLoading?: boolean }
    | null
    | undefined
  const caps = expressState && "capabilities" in expressState ? (expressState.capabilities ?? null) : null

  if (!caps) return null

  return (
    <section aria-labelledby="s3-express-topology-heading" className="space-y-4 border-t pt-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 id="s3-express-topology-heading" className="font-heading text-base font-semibold tracking-tight">
            {t("S3 Express One Zone Topology")}
          </h2>
          <p className="text-sm text-muted-foreground">
            {t("Availability Zone to storage pool mapping and directory bucket runtime capability gates.")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={caps.readEnabled ? "secondary" : "outline"} className="font-mono text-[11px]">
            {CAP_S3_EXPRESS_DIRECTORY_READ_V1}: {caps.readEnabled ? t("Supported") : t("Unsupported")}
          </Badge>
          <Badge variant={caps.writeEnabled ? "secondary" : "outline"} className="font-mono text-[11px]">
            {CAP_S3_EXPRESS_DIRECTORY_WRITE_V1}: {caps.writeEnabled ? t("Supported") : t("Unsupported")}
          </Badge>
        </div>
      </div>

      {caps.zones.length > 0 ? (
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {caps.zones.map((zone) => (
            <div key={zone.zoneId} className="space-y-1.5 border bg-muted/20 p-3.5 text-sm">
              <dt className="flex items-center justify-between gap-2">
                <span className="font-mono font-medium">
                  <bdi dir="ltr">{zone.zoneId}</bdi>
                </span>
                <Badge variant={zone.available ? "secondary" : "destructive"} className="text-[11px]">
                  {zone.available ? t("Available") : t("Unavailable")}
                </Badge>
              </dt>
              <dd className="space-y-0.5 text-xs text-muted-foreground">
                <p>
                  {t("Pools")}:{" "}
                  <span className="font-mono text-foreground">
                    {zone.poolIds.length > 0 ? zone.poolIds.join(", ") : "-"}
                  </span>
                </p>
                {zone.region ? (
                  <p>
                    {t("Region")}: <span className="font-mono text-foreground">{zone.region}</span>
                  </p>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">
          {caps.reason ? t(caps.reason) : t("No Availability Zone to pool mappings reported by this cluster.")}
        </p>
      )}
    </section>
  )
}
