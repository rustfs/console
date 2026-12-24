"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { RiNotification3Line, RiServerLine, RiStackLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useAdmin } from "@/contexts/api-context"
import { useSystem } from "@/hooks/use-system"
import { usePoolOperations } from "@/hooks/use-pool-operations"
import { usePermissions } from "@/hooks/use-permissions"
import { buildRunningStatusView, normalizeSystemInfo } from "@/lib/performance-data"

type Notice = { label: string; href: string; message: string }

export function ConsoleNotices() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [viewed, setViewed] = useState(false)
  const { canAction, canAccessPath, hasFetchedPolicy } = usePermissions()
  const info = hasFetchedPolicy && canAction("admin:ServerInfo") && canAccessPath("/status")
  const maintenance = canAccessPath("/pool-expand") || canAccessPath("/pool-decommission")
  if (!info && !maintenance) return null
  return (
    <Popover
      open={open}
      onOpenChange={(visible) => {
        setOpen(visible)
        if (visible) setViewed(true)
      }}
    >
      <PopoverTrigger
        render={<Button size="icon" variant="ghost" className="relative" aria-label={t("Notifications")} />}
      >
        <RiNotification3Line aria-hidden />
        {!viewed && info && (
          <span aria-hidden className="absolute end-2 top-2 size-1.5 bg-primary ring-2 ring-background" />
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(21rem,calc(100vw-2rem))] gap-2 p-0">
        <h2 className="border-b px-4 py-3 text-sm font-medium">{t("Notifications")}</h2>
        {open && (
          <CurrentNotices
            key={String(info) + String(maintenance)}
            info={info}
            maintenance={maintenance}
            close={() => setOpen(false)}
          />
        )}
      </PopoverContent>
    </Popover>
  )
}

// Read only when opened. No background polling, cross-device state or synthetic alerts.
function CurrentNotices({ info, maintenance, close }: { info: boolean; maintenance: boolean; close: () => void }) {
  const { t } = useTranslation()
  const { getSystemInfo } = useSystem()
  const { getPoolMaintenance } = useAdmin()
  const { getMaintenanceStatus } = usePoolOperations()
  const { canAccessPath } = usePermissions()
  const [revision, setRevision] = useState(0)
  const [results, setResults] = useState<PromiseSettledResult<Notice | null>[]>()

  useEffect(() => {
    const controller = new AbortController()
    const requests: Promise<Notice | null>[] = []
    if (maintenance)
      requests.push(
        getPoolMaintenance(controller.signal).then(async (snapshot) => {
          controller.signal.throwIfAborted()
          const status = snapshot ?? (await getMaintenanceStatus())
          if (!status.active && !status.pendingCommit) return null
          const removal = status.mode === "decommission" || status.mode === "DECOMMISSION"
          return {
            label: t("Pool Management"),
            href: removal ? "/pool-decommission" : "/pool-expand",
            message: status.pendingCommit ? t("Commit pending") : t("Maintenance mode is active"),
          }
        }),
      )
    if (info)
      requests.push(
        getSystemInfo(controller.signal, { suppress403Redirect: true }).then((data) => {
          const { health } = buildRunningStatusView(normalizeSystemInfo(data))
          return {
            label: t("Running Status"),
            href: "/status",
            message: health === "online" ? t("Healthy") : health === "attention" ? t("Needs attention") : t("Unknown"),
          }
        }),
      )
    void Promise.allSettled(requests).then((values) => {
      if (!controller.signal.aborted) setResults(values)
    })
    return () => controller.abort()
  }, [info, maintenance, getPoolMaintenance, getMaintenanceStatus, getSystemInfo, revision, t])

  if (!results)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        {t("Loading…")}
      </p>
    )
  const failed = results.some((result) => result.status === "rejected")
  const notices = results.flatMap((result) =>
    result.status === "fulfilled" && result.value && canAccessPath(result.value.href) ? [result.value] : [],
  )
  return (
    <div className="divide-y">
      {notices.map(({ label, href, message }) => (
        <Link
          key={href}
          href={href}
          onNavigate={close}
          className="flex min-h-11 items-center gap-3 px-4 py-3 text-sm hover:bg-accent focus-visible:outline-ring"
        >
          {href === "/status" ? (
            <RiServerLine className="size-4" aria-hidden />
          ) : (
            <RiStackLine className="size-4" aria-hidden />
          )}
          <span className="grid gap-0.5">
            <span className="font-medium">{label}</span>
            <span className="text-xs text-muted-foreground">{message}</span>
          </span>
        </Link>
      ))}
      {!notices.length && !failed && <p className="px-4 py-3 text-sm text-muted-foreground">{t("No notifications")}</p>}
      {failed && (
        <div role="alert" className="flex items-center justify-between gap-2 px-4 py-3 text-xs">
          <span>{t("Some resources could not be loaded.")}</span>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setResults(undefined)
              setRevision((n) => n + 1)
            }}
          >
            {t("Retry")}
          </Button>
        </div>
      )}
    </div>
  )
}
