"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { AdminClient } from "@/lib/admin-client"

type Snapshot = NonNullable<Awaited<ReturnType<AdminClient["getBucketNotifications"]>>>

const labels = {
  AVAILABLE: "Available",
  NOT_CONFIGURED: "Not configured",
  PERMISSION_DENIED: "Access Denied",
  UNSUPPORTED: "Unsupported",
  UNKNOWN: "Unknown",
  UNAVAILABLE: "Unavailable",
} as const

export function NotificationSummary({ snapshot }: { snapshot: Snapshot }) {
  const { t } = useTranslation()
  const { module, rules, targets, nextTargets } = snapshot
  const [page, setPage] = React.useState(targets.data)
  const [pending, setPending] = React.useState(false)
  const [failed, setFailed] = React.useState(false)
  const consumed = React.useRef(new Set<string>())

  async function more() {
    const token = page?.nextPageToken
    if (!nextTargets || !token || consumed.current.has(token)) return
    consumed.current.add(token)
    setPending(true)
    try {
      const next = await nextTargets(token)
      const names = new Set(page.rows.map((row) => row.name))
      if (
        (next.nextPageToken && consumed.current.has(next.nextPageToken)) ||
        next.rows.some((row) => names.has(row.name))
      )
        throw new Error("Invalid notification cursor")
      setPage({ ...next, rows: [...page.rows, ...next.rows] })
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="flex flex-col gap-3 border p-4 text-sm">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <Badge variant="secondary">{t("Read only")}</Badge>
        <span>
          {t("Notify")} · {t(module.data === undefined ? labels[module.state] : module.data ? "Enabled" : "Disabled")}
        </span>
        <span>
          {t("Event Destinations")} · {page && !page.nextPageToken ? page.rows.length : t(labels[targets.state])}
        </span>
      </div>
      {rules.state !== "AVAILABLE" && (
        <p role="status">
          {t(rules.state === "NOT_CONFIGURED" ? "Bucket Events" : "Event subscriptions unavailable")} ·{" "}
          {t(labels[rules.state])}
        </p>
      )}
      {page && (page.rows.length > 0 || page.nextPageToken) && (
        <details>
          <summary className="cursor-pointer text-link">{t("ARN")}</summary>
          <ul className="mt-2 space-y-1 font-mono text-xs">
            {page.rows.map(({ name, arn }) => (
              <li key={name} className="break-all">
                {arn}
              </li>
            ))}
          </ul>
          {failed ? (
            <p role="alert" className="mt-2 text-destructive">
              {t("Unable to load event targets.")}
            </p>
          ) : page.nextPageToken ? (
            nextTargets ? (
              <Button type="button" size="sm" variant="outline" className="mt-2" onClick={more} disabled={pending}>
                {t(pending ? "Loading" : "Load more")}
              </Button>
            ) : (
              <p className="mt-2 text-muted-foreground">
                {t("Load more")} · {t("Unsupported")}
              </p>
            )
          ) : null}
        </details>
      )}
    </div>
  )
}
