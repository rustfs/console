"use client"

import { RiListSettingsLine } from "@remixicon/react"
import { PerformanceDetailRow } from "./performance-detail-sheet"

export interface BackendInfoItem {
  icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>
  title: string
  value?: string | number
}

export function PerformanceBackendCard({
  items,
  stale,
  t,
}: {
  items: BackendInfoItem[]
  stale?: boolean
  t: (key: string) => string
}) {
  const title = t("Storage Configuration")
  const hasData = items.some((item) => item.value !== undefined)
  const backend = items[0]?.value ?? t("Unknown")
  return (
    <PerformanceDetailRow
      title={title}
      label={title}
      description={t("Parity and backend settings reported by the cluster.")}
      icon={<RiListSettingsLine className="text-muted-foreground" aria-hidden />}
      summary={stale ? <span className="text-warning">{hasData ? t("Stale") : t("Unavailable")}</span> : backend}
    >
      {stale ? (
        <p role="status" className="text-warning">
          {hasData ? t("Previously loaded values may be stale.") : t("Unavailable")}
        </p>
      ) : null}
      <dl className="divide-y">
        {items.map((item) => (
          <div key={item.title} className="flex items-center justify-between gap-4 py-4">
            <dt className="flex min-w-0 items-center gap-2 text-muted-foreground">
              <item.icon className="size-4 shrink-0" aria-hidden />
              {item.title}
            </dt>
            <dd className="min-w-0 text-end font-medium tabular-nums">{item.value ?? t("Unknown")}</dd>
          </div>
        ))}
      </dl>
    </PerformanceDetailRow>
  )
}
