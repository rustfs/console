"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { useAdmin } from "@/contexts/api-context"
import { useAddUploadFiles, useTasks } from "@/contexts/task-context"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { ObjectJobDialog } from "@/components/object/job-dialog"
import type { ObjectJob, ObjectOperation } from "@/lib/admin-object-jobs"
import { cancelRemoteUpload, recoverUpload, UploadExpired, UploadUnconfirmed } from "@/lib/upload-task"

type Upload = Extract<ObjectOperation, { kind: "upload" }>
type Recovery = Awaited<ReturnType<typeof recoverUpload>>

function UploadHistoryItem({ row, onResume }: { row: Upload; onResume: () => void }) {
  const { t } = useTranslation()
  const { objects } = useAdmin()
  const add = useAddUploadFiles()
  const local = useTasks().find(
    (task) =>
      (task.upload?.id === row.id ||
        ((task.creating || task.createMayExist) && (task.unconfirmedUploadId ?? task.createRequestId) === row.id)) &&
      (task.cancelRequestId || !["failed", "canceled", "completed"].includes(task.status)),
  )
  const [pending, setPending] = React.useState(false)
  const [failed, setFailed] = React.useState<"denied" | "unavailable" | "expired">()
  const [reason, setReason] = React.useState<string>()
  const [recovered, setRecovered] = React.useState<Recovery>()
  const [completed, setCompleted] = React.useState(row.state === "SUCCEEDED")
  const [cancelled, setCancelled] = React.useState(false)
  const [cancelDenied, setCancelDenied] = React.useState(false)
  const [cancelling, setCancelling] = React.useState(!!row.cancelRequestId)
  const cancel = React.useRef({ cancelRequestId: row.cancelRequestId, cancelDenied: false })
  const controller = React.useRef<AbortController | null>(null)
  const run = React.useCallback(
    async (stop: boolean) => {
      if (controller.current) return
      const request = new AbortController()
      controller.current = request
      setPending(true)
      setFailed(undefined)
      setReason(undefined)
      setRecovered(undefined)
      try {
        if (stop) {
          setCancelling(true)
          await cancelRemoteUpload(objects, row.id, cancel.current, request.signal)
          if (!request.signal.aborted) setCancelled(true)
        } else {
          const upload = await recoverUpload(objects, row.id, request.signal, row.completeRequestId)
          if (request.signal.aborted) return
          if (upload) {
            setRecovered(upload)
            setReason(upload.recoveryReason)
          } else setCompleted(true)
        }
      } catch (error) {
        if (request.signal.aborted) return
        if (error instanceof UploadUnconfirmed) setReason(error.reason)
        else if (error instanceof UploadExpired) setFailed("expired")
        else setFailed((error as { status?: number }).status === 403 ? "denied" : "unavailable")
        setCancelling(!!cancel.current.cancelRequestId)
        if (cancel.current.cancelDenied) setCancelDenied(true)
      } finally {
        if (controller.current === request) {
          controller.current = null
          setPending(false)
        }
      }
    },
    [objects, row],
  )
  React.useEffect(() => {
    if (row.cancelRequestId) void run(true)
    return () => {
      controller.current?.abort()
      controller.current = null
    }
  }, [run, row.cancelRequestId])
  const status = cancelled
    ? t("Canceled")
    : completed
      ? t("Success Status")
      : cancelling
        ? t("Canceling")
        : row.state === "RUNNING"
          ? t("Running")
          : t("Unknown")
  return (
    <>
      <span role="status" className="break-all">
        {failed === "expired" ? t("Expired") : reason ? t("Unconfirmed") + " · " + reason : status}
      </span>
      {pending && <Spinner aria-hidden />}
      {!completed && !cancelled && !pending && !local && failed !== "expired" && (
        <>
          {!cancelling && (
            <Button size="sm" variant="outline" onClick={() => void run(false)}>
              {row.completeRequestId || reason ? t("Refresh Status") : t("Resume")}
            </Button>
          )}
          {!row.completeRequestId && !cancelDenied && (
            <Button size="sm" variant="outline" onClick={() => void run(true)}>
              {cancelling ? t("Refresh Status") : t("Cancel")}
            </Button>
          )}
        </>
      )}
      {recovered && (
        <label className="grid w-full gap-2 break-all">
          <bdi>
            {recovered.bucket}/{recovered.key}
          </bdi>
          {t("Select File")}
          <Input
            type="file"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              if (!file) return
              if (file.size !== recovered.size || file.name !== recovered.key.split("/").pop()) {
                setFailed("unavailable")
                return
              }
              add([{ file, key: recovered.key, upload: recovered.upload }], recovered.bucket)
              onResume()
            }}
          />
        </label>
      )}
      {failed && failed !== "expired" && (
        <span role="alert" className="text-destructive">
          {failed === "denied" ? t("Access Denied") : t("Failed to refresh status")}
        </span>
      )}
    </>
  )
}

export function TaskHistory({ bucket, onResume }: { bucket?: string; onResume: () => void }) {
  const { t } = useTranslation()
  const { listObjectOperations } = useAdmin()
  const [query, setQuery] = React.useState<{ pageToken?: string }>({})
  const [page, setPage] = React.useState<Awaited<ReturnType<typeof listObjectOperations>>>()
  const [job, setJob] = React.useState<ObjectJob>()
  const [failed, setFailed] = React.useState<"denied" | "unavailable">()
  const [opening, setOpening] = React.useState(false)
  React.useEffect(() => {
    const c = new AbortController()
    setPage(undefined)
    setJob(undefined)
    setFailed(undefined)
    setOpening(false)
    void listObjectOperations(bucket, query.pageToken, c.signal).then(
      (value) => {
        if (!c.signal.aborted) setPage(value)
      },
      (error) => {
        if (!c.signal.aborted) setFailed(error?.status === 403 ? "denied" : "unavailable")
      },
    )
    return () => c.abort()
  }, [listObjectOperations, bucket, query])
  return (
    <div className="min-h-0 overflow-auto px-5 pb-5 text-sm">
      <div className="mb-2 flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={opening} onClick={() => setQuery({})}>
          {t("Refresh")}
        </Button>
        {page?.nextPageToken && (
          <Button
            size="sm"
            variant="outline"
            disabled={opening}
            onClick={() => setQuery({ pageToken: page.nextPageToken })}
          >
            {t("Next")}
          </Button>
        )}
      </div>
      {failed ? (
        <p role="alert" className="text-destructive">
          {failed === "denied" ? t("Access Denied") : t("Failed to refresh status")}
        </p>
      ) : !page ? (
        <Spinner aria-label={t("Loading")} />
      ) : !page.rows.length ? (
        <p role="status">{t("No results found")}</p>
      ) : null}
      <ul className="divide-y">
        {page?.rows.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2 py-3">
            <bdi className="w-full break-all text-xs text-muted-foreground">{row.id}</bdi>
            {row.kind === "upload" ? (
              <UploadHistoryItem row={row} onResume={onResume} />
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={opening}
                onClick={async () => {
                  setOpening(true)
                  setFailed(undefined)
                  try {
                    setJob(await row.open())
                  } catch (error) {
                    setFailed((error as { status?: number }).status === 403 ? "denied" : "unavailable")
                  } finally {
                    setOpening(false)
                  }
                }}
              >
                {t("Details")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {job && (
        <ObjectJobDialog title={t("Operations")} initial={job} onClose={() => setJob(undefined)} onSuccess={() => {}} />
      )}
    </div>
  )
}
