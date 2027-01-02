"use client"

import { useState } from "react"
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
import { paginateResyncFailures, resyncActivity } from "@/lib/site-replication-operations"
import type { SiteReplicationResyncPagination, SiteReplicationResyncResponse } from "@/types/site-replication"

interface Props {
  name: string
  result: SiteReplicationResyncResponse
  busy: boolean
  error?: string
  onClose: () => void
  onRefresh: () => void
  onCancel: () => void
  onLoadPage?: (pagination: SiteReplicationResyncPagination) => void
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

export function SiteResyncDialog({ name, result, busy, error, onClose, onRefresh, onCancel, onLoadPage }: Props) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const [page, setPage] = useState(1)
  const { running, failures } = resyncActivity(result)
  const paginatedFailures = paginateResyncFailures(failures, page)
  const range =
    result.nativePage && (result.hasMoreBuckets || result.nativePage.first > 1n) ? result.nativePage : undefined
  const metrics = [
    [
      t("Buckets"),
      result.totalBuckets > 0
        ? `${formatInteger(result.completedBuckets)} / ${formatInteger(result.totalBuckets)}`
        : "—",
    ],
    [t("Pending buckets"), formatInteger(result.pendingBuckets)],
    [t("Running buckets"), formatInteger(result.runningBuckets)],
    [t("Failed buckets"), formatInteger(result.failedBuckets)],
    [t("Canceled buckets"), formatInteger(result.canceledBuckets)],
    [t("Replicated objects"), formatInteger(result.replicatedObjects)],
    [t("Failed objects"), formatInteger(result.failedObjects)],
    [t("Replicated data"), formatBytes(result.replicatedBytes)],
    [t("Failed data"), formatBytes(result.failedBytes)],
  ]
  const canLoadNextServerPage = Boolean(
    onLoadPage &&
    result.hasMoreBuckets &&
    (result.nativePage || result.nextBucketOffset !== undefined || result.nextCursor || result.nextContinuationToken),
  )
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
              {paginatedFailures.totalItems > 0 || canLoadNextServerPage || range ? (
                <div className="space-y-3">
                  {range && (
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {t("Buckets")} {formatInteger(range.first)}–{formatInteger(range.last)} /{" "}
                      {formatInteger(result.totalBuckets)}
                    </p>
                  )}
                  {paginatedFailures.totalItems > 0 && (
                    <ul className="divide-y border-y text-sm">
                      {paginatedFailures.items.map((bucket, i) => (
                        <li
                          className="space-y-1 break-all py-3"
                          key={`${bucket.bucket}-${paginatedFailures.page}-${i}`}
                        >
                          <p className="font-medium">{bucket.bucket}</p>
                          <p className="text-destructive">{bucket.errorDetail || bucket.status}</p>
                          {bucket.failedObjects || bucket.failedBytes ? (
                            <p className="text-xs text-muted-foreground tabular-nums">
                              {bucket.failedObjects
                                ? `${t("Failed objects")}: ${formatInteger(bucket.failedObjects)}`
                                : ""}
                              {bucket.failedObjects && bucket.failedBytes ? " · " : ""}
                              {bucket.failedBytes ? `${t("Failed data")}: ${formatBytes(bucket.failedBytes)}` : ""}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  {paginatedFailures.totalPages > 1 || canLoadNextServerPage ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      {paginatedFailures.totalPages > 1 && (
                        <span className="tabular-nums">
                          {paginatedFailures.page} / {paginatedFailures.totalPages}
                        </span>
                      )}
                      <div className="flex items-center gap-2">
                        {paginatedFailures.totalPages > 1 ? (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={paginatedFailures.page <= 1}
                              onClick={() => setPage((current) => Math.max(1, current - 1))}
                            >
                              {t("Previous")}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={paginatedFailures.page >= paginatedFailures.totalPages}
                              onClick={() => setPage((current) => Math.min(paginatedFailures.totalPages, current + 1))}
                            >
                              {t("Next")}
                            </Button>
                          </>
                        ) : null}
                        {canLoadNextServerPage && paginatedFailures.page >= paginatedFailures.totalPages ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() => {
                              setPage(1)
                              onLoadPage?.(
                                result.nativePage
                                  ? {}
                                  : result.nextContinuationToken
                                    ? { continuationToken: result.nextContinuationToken }
                                    : {
                                        offset: result.nextBucketOffset,
                                        limit: result.bucketLimit,
                                        cursor: result.nextCursor,
                                      },
                              )
                            }}
                          >
                            {t("Load more")}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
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
