"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import type { ObjectJob, DeletionPage } from "@/lib/admin-object-jobs"

type JobProps = {
  initial: ObjectJob
  title: string
  onSuccess: () => void
  onClose: () => void
}

export function ObjectJobDialog({ initial, title, onSuccess, onClose }: JobProps) {
  const { t } = useTranslation()
  const [job, setJob] = React.useState(initial)
  const [page, setPage] = React.useState<DeletionPage>()
  const [busy, setBusy] = React.useState(false)
  const [failed, setFailed] = React.useState<"denied" | "unavailable">()
  const [polls, setPolls] = React.useState(0)
  const refreshing = React.useRef(false)
  const done = React.useRef(false)
  const readFailed = React.useCallback((error: unknown) => {
    if ((error as { status?: number })?.status === 403) {
      setPage((current) => current && { filter: current.filter, items: [] })
      setFailed("denied")
    } else setFailed("unavailable")
  }, [])
  const refresh = React.useCallback(
    async (stop = false) => {
      const load = stop ? job.cancel : job.read
      if (refreshing.current || !load) return
      refreshing.current = true
      setBusy(true)
      try {
        setJob(await load())
        setFailed(undefined)
        setPolls((n) => n + 1)
      } catch (error) {
        readFailed(error)
      } finally {
        setBusy(false)
        refreshing.current = false
      }
    },
    [job, readFailed],
  )
  React.useEffect(() => {
    if (job.state === "SUCCEEDED" && !done.current) {
      done.current = true
      onSuccess()
    }
  }, [job, onSuccess])
  React.useEffect(() => {
    if (job.state !== "RUNNING" || failed || busy || polls >= 10) return
    const timer = setTimeout(() => void refresh(), 1000)
    return () => clearTimeout(timer)
  }, [job, failed, busy, polls, refresh])

  const firstPage = job.results
  const details = page ? page.next : firstPage
  async function showResults(load: DeletionPage["next"]) {
    if (!load || refreshing.current) return
    refreshing.current = true
    setBusy(true)
    try {
      setPage(await load())
      setFailed(undefined)
    } catch (error) {
      readFailed(error)
    } finally {
      refreshing.current = false
      setBusy(false)
    }
  }
  function status() {
    switch (job.state) {
      case "RUNNING":
        return t("Running")
      case "PARTIAL":
        return t("Some objects were not deleted.")
      case "CANCELLED":
        return t("Canceled")
      case "UNCONFIRMED":
        return t("This operation may have taken effect. Refresh its status without submitting it again.")
      case "COPIED_SOURCE_RETAINED":
        return t("The object was copied. The source was kept.")
      case "COPIED_DELETE_UNCONFIRMED":
        return t(
          "The destination was copied, but source deletion could not be confirmed. Check both locations before retrying.",
        )
      case "FAILED":
        if (job.code === 7) return t("Access Denied")
        if (job.code === 9)
          return t("The source changed or the destination already exists. Refresh and choose a different destination.")
        if (job.code === 2)
          return t("Copy could not be confirmed. The source was not deleted. Check the destination before retrying.")
        if (job.code === 14)
          return t("This operation may have taken effect. Refresh its status without submitting it again.")
        return t("Failed Status")
      default:
        return t("Success Status")
    }
  }
  const states = {
    SUCCEEDED: t("Success Status"),
    FAILED: t("Failed Status"),
    SKIPPED: t("Skipped"),
    CANCELLED: t("Canceled"),
    UNCONFIRMED: t("Unknown"),
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      disablePointerDismissal
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription aria-live="polite">{status()}</DialogDescription>
          {failed && (
            <p role="alert" className="text-sm text-destructive">
              {failed === "denied" ? t("Access Denied") : t("Failed to refresh status")}
            </p>
          )}
        </DialogHeader>
        <DialogBody className="space-y-3 text-sm">
          <p className="break-all text-muted-foreground">
            {t("Job ID")} <bdi>{job.name}</bdi>
          </p>
          {job.counts && failed !== "denied" && (
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 tabular-nums">
              <dt>{t("Deleted")}</dt>
              <dd>{job.counts.deleted}</dd>
              <dt>{t("Failed Status")}</dt>
              <dd>{job.counts.failed}</dd>
              <dt>{t("Skipped")}</dt>
              <dd>{job.counts.skipped}</dd>
            </dl>
          )}
          {page && firstPage && (
            <div role="group" aria-label={t("Details")} className="flex flex-wrap items-center gap-2">
              {([undefined, "FAILED"] as const).map((filter) => (
                <Button
                  key={filter ?? "all"}
                  variant={page.filter === filter ? "secondary" : "outline"}
                  className="aria-pressed:opacity-100"
                  aria-pressed={page.filter === filter}
                  disabled={busy || page.filter === filter}
                  onClick={() => void showResults(() => firstPage(filter))}
                >
                  {filter ? t("Failed Status") : t("All")}
                </Button>
              ))}
              <Button
                variant="ghost"
                className="ms-auto"
                disabled={busy}
                onClick={() => void showResults(() => firstPage(page.filter))}
              >
                {t("Refresh")}
              </Button>
            </div>
          )}
          {page && !failed && !page.items.length && (
            <p role="status" className="text-muted-foreground">
              {t("No results found")}
            </p>
          )}
          {page && page.items.length > 0 && (
            <ul className="divide-y">
              {page.items.map(({ sequence, item, state }) => (
                <li key={sequence} className="flex items-start justify-between gap-3 py-2">
                  <span className="min-w-0 break-all">
                    {sequence} {item && <bdi>{item.object}</bdi>}
                    {item?.versionId && <bdi className="block text-xs text-muted-foreground">{item.versionId}</bdi>}
                  </span>
                  <span className="shrink-0">{states[state]}</span>
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("Close")}
          </Button>
          {job.cancel && !failed && (
            <Button variant="destructive" disabled={busy} onClick={() => void refresh(true)}>
              {t("Stop")}
            </Button>
          )}
          {(job.read || details) && (
            <Button onClick={() => void (job.read ? refresh() : showResults(details))} disabled={busy}>
              {busy && <Spinner data-icon="inline-start" aria-hidden />}
              {job.read ? t("Refresh Status") : page ? t("Next") : t("Details")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
