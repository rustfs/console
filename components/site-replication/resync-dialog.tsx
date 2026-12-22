"use client"

import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { formatDateTime, formatInteger } from "@/lib/functions"
import { resyncActivity } from "@/lib/site-replication-operations"
import type { SiteReplicationResyncResponse } from "@/types/site-replication"

interface Props {
  name: string
  result: SiteReplicationResyncResponse
  busy: boolean
  error?: string
  onClose: () => void
  onRefresh: () => void
  onCancel: () => void
}

const labels: Record<string, string> = {
  pending: "Waiting",
  running: "Running",
  canceling: "Canceling",
  canceled: "Canceled",
  completed: "Done",
  failed: "Error",
}

export function SiteResyncState({ result }: { result: SiteReplicationResyncResponse }) {
  const { t } = useTranslation()
  const { hasFailures, percent } = resyncActivity(result)
  const state =
    result.state === "completed" && hasFailures
      ? t("Completed with errors")
      : labels[result.state]
        ? t(labels[result.state])
        : t("Unknown")
  return (
    <Badge variant={hasFailures ? "destructive" : "outline"}>
      {state}
      {percent !== null ? ` · ${percent}%` : ""}
    </Badge>
  )
}

export function SiteResyncDialog({ name, result, busy, error, onClose, onRefresh, onCancel }: Props) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const { running, failures } = resyncActivity(result)
  const metrics = [
    [
      t("Buckets"),
      result.totalBuckets > 0
        ? `${formatInteger(result.completedBuckets)} / ${formatInteger(result.totalBuckets)}`
        : "—",
    ],
    [t("Failed buckets"), formatInteger(result.failedBuckets)],
    [t("Canceled buckets"), formatInteger(result.canceledBuckets)],
    [t("Replicated objects"), formatInteger(result.replicatedObjects)],
    [t("Failed objects"), formatInteger(result.failedObjects)],
    [t("Replicated data"), formatBytes(result.replicatedBytes)],
  ]
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("Resync Status")}</DialogTitle>
          <DialogDescription className="break-all">{name}</DialogDescription>
        </DialogHeader>
        <DialogBody className="min-h-0 space-y-5 overflow-y-auto">
          {error ? (
            <p role="alert" className="break-all text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {result.status === "not-found" ? (
            <p className="text-sm text-muted-foreground">{t("No resync has been started for this site.")}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-3" role="status">
                <SiteResyncState result={result} />
                {result.updatedAt ? (
                  <span className="text-xs text-muted-foreground">
                    {t("Updated")} · {formatDateTime(result.updatedAt)}
                  </span>
                ) : null}
              </div>
              <p className="break-all font-mono text-xs">{result.resyncId}</p>
              <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
                {metrics.map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="mt-1 font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              {result.errorDetail ? (
                <p role="alert" className="break-all text-sm text-destructive">
                  {result.errorDetail}
                </p>
              ) : null}
              {failures.length ? (
                <ul className="divide-y border-y text-sm">
                  {failures.map((bucket, i) => (
                    <li className="space-y-1 break-all py-3" key={`${bucket.bucket}-${i}`}>
                      <p className="font-medium">{bucket.bucket}</p>
                      <p className="text-destructive">{bucket.errorDetail || bucket.status}</p>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onRefresh} disabled={busy}>
            <RiRefreshLine aria-hidden />
            {t("Refresh")}
          </Button>
          {running && result.state !== "canceling" ? (
            <Button type="button" variant="destructive" onClick={onCancel} disabled={busy}>
              {t("Cancel Resync")}
            </Button>
          ) : null}
          <Button type="button" onClick={onClose}>
            {t("Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
