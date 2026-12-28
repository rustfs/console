"use client"

import { useCallback, useEffect, useId, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiDeleteBinLine, RiShieldCheckLine } from "@remixicon/react"
import { ObjectJobDialog } from "@/components/object/job-dialog"
import { CopyButton } from "@/components/copy-button"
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
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useAdmin } from "@/contexts/api-context"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { usePermissions } from "@/hooks/use-permissions"
import { useResource } from "@/hooks/use-resource"
import type { ObjectJob } from "@/lib/admin-object-jobs"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"
import { isKvMissing, type KvClient } from "@/lib/kv-cache/client"
import { canDeleteSelection, removeEntries, validEntryKey, type DeleteFailure } from "@/lib/kv-cache/entries"
import { assertKvBinding } from "@/lib/kv-cache/workspace"
import type { VerificationControls } from "./verification"

type Scope = {
  bucket: string
  client: KvClient
  close: () => void
}

export function EntryReadStatus({ entryKey, verify }: { entryKey: string; verify: VerificationControls }) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const result = verify.results.get(entryKey)
  if (!result || !verify.canRead(entryKey)) return null
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-2 text-xs whitespace-normal text-muted-foreground">
      <span className={result.state === "failed" ? "text-destructive" : undefined}>
        {t(`kvCache.entries.read.${result.state}`)}
      </span>
      {result.bytesVerified !== undefined && <span className="tabular-nums">{formatBytes(result.bytesVerified)}</span>}
      <time dir="ltr" dateTime={new Date(result.time).toISOString()}>
        {formatDateTime(result.time)}
      </time>
    </p>
  )
}

export function EntryDetails({
  bucket,
  client,
  initialKey,
  prefix,
  verify,
  onDelete,
  close,
}: Scope & {
  initialKey: string | null
  prefix: string
  verify: VerificationControls
  onDelete: (keys: string[]) => void
}) {
  const { t } = useTranslation()
  const { canAction, hasPendingChecks, checkAction } = usePermissions()
  const formatBytes = useFormatBytes()
  const [key, setKey] = useState(initialKey !== null && validEntryKey(initialKey) ? initialKey : null)
  const [input, setInput] = useState(initialKey ?? prefix)
  const field = useId()
  const canRead = key !== null && verify.canRead(key)
  const load = useCallback((signal: AbortSignal) => client.head(bucket, key!, signal), [bucket, client, key])
  const { data, error, loading, reload } = useResource(canRead ? load : null)
  const missing = isKvMissing(error)
  const checking = !canRead && hasPendingChecks()
  const invalid = !validEntryKey(input)
  const form = (
    <form
      id={field}
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (!invalid) setKey(input)
      }}
    >
      <label htmlFor={field + "-key"} className="font-medium">
        {t("kvCache.entries.exact")}
      </label>
      <Input
        id={field + "-key"}
        name="key"
        dir="ltr"
        value={input}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={!!input && invalid}
        aria-describedby={field + (input && invalid ? "-error" : "-hint")}
        className="font-mono max-sm:h-11"
        onChange={(e) => setInput(e.target.value)}
      />
      <p id={field + "-hint"} className="text-muted-foreground">
        {t("kvCache.entries.exactHint")}
      </p>
      {input && invalid && (
        <p id={field + "-error"} role="alert" className="text-destructive">
          {t("kvCache.entries.invalidKey")}
        </p>
      )}
    </form>
  )
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t(key === null ? "kvCache.entries.find" : "kvCache.entries.details")}</DialogTitle>
          <DialogDescription className="break-all">{bucket}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {key === null ? (
            form
          ) : (
            <>
              <div className="flex items-start justify-between gap-2 bg-muted px-3 py-2">
                <bdi dir="ltr" className="min-w-0 font-mono break-all whitespace-pre-wrap">
                  {key}
                </bdi>
                <CopyButton iconOnly value={key} />
              </div>
              {loading || checking ? (
                <Spinner aria-label={t("Loading…")} />
              ) : !canRead || error ? (
                <div className="space-y-2">
                  <p role="alert">
                    {t(
                      !canRead
                        ? "kvCache.entries.checkRead"
                        : missing
                          ? "kvCache.entries.missing"
                          : "kvCache.entries.headError",
                    )}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => (canRead ? reload() : void checkAction("s3:GetObject", { bucket, objectKey: key }))}
                  >
                    {t("Retry")}
                  </Button>
                </div>
              ) : data ? (
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 tabular-nums [&>dt]:text-muted-foreground">
                  <dt>{t("kvCache.entries.index")}</dt>
                  <dd>{t("kvCache.entries.hit")}</dd>
                  <dt>{t("Size")}</dt>
                  <dd>{data.size === undefined ? "—" : formatBytes(data.size)}</dd>
                  <dt>ETag</dt>
                  <dd className="font-mono break-all">{data.etag || "—"}</dd>
                  <dt>{t("kvCache.entries.written")}</dt>
                  <dd>{formatDateTime(data.lastModified)}</dd>
                </dl>
              ) : null}
              <EntryReadStatus entryKey={key} verify={verify} />
              <p className="text-muted-foreground">{t("kvCache.entries.headHint")}</p>
            </>
          )}
        </DialogBody>
        <DialogFooter className="sm:flex-wrap">
          {key !== null && (
            <Button type="button" variant="ghost" className="sm:me-auto" onClick={() => setKey(null)}>
              {t("kvCache.entries.another")}
            </Button>
          )}
          {key !== null && data && canAction("s3:DeleteObject", { bucket, objectKey: key }) && (
            <Button type="button" variant="ghost" className="text-destructive" onClick={() => onDelete([key])}>
              <RiDeleteBinLine aria-hidden />
              {t("Delete")}
            </Button>
          )}
          <Button type="button" variant="outline" onClick={close}>
            {t("Close")}
          </Button>
          {key === null ? (
            <Button type="submit" form={field} disabled={invalid}>
              {t("kvCache.entries.lookup")}
            </Button>
          ) : (
            canRead && (
              <Button
                type="button"
                disabled={loading || verify.results.get(key)?.state === "reading"}
                onClick={() => {
                  close()
                  verify.request(key)
                }}
              >
                <RiShieldCheckLine aria-hidden />
                {t("kvCache.entries.verify")}
              </Button>
            )
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function EntryDelete({
  bucket,
  bindingEtag,
  client,
  keys,
  onDeleted,
  close,
}: Scope & {
  bindingEtag?: string
  keys: string[]
  onDeleted: (deleted: string[]) => void
}) {
  const { t } = useTranslation()
  const message = useMessage()
  const { checkAction } = usePermissions()
  const { getKvEntryDeletion } = useAdmin()
  const prepare = useCallback(
    async (signal: AbortSignal) => ({ submit: await getKvEntryDeletion(bucket, keys, bindingEtag, signal) }),
    [bucket, keys, bindingEtag, getKvEntryDeletion],
  )
  const { data, loading, error } = useResource(prepare)
  const [job, setJob] = useState<ObjectJob>()
  const [blocked, setBlocked] = useState("")
  const [pending, setPending] = useState(keys)
  const [failures, setFailures] = useState<Map<string, DeleteFailure>>()
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [busy, setBusy] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [prepare])

  async function confirm() {
    if (controller.current || !data || blocked || job) return
    const request = new AbortController()
    controller.current = request
    setBusy(true)
    setUnconfirmed(false)
    try {
      const checks = {
        confirmBinding: () => assertKvBinding(client, bucket, request.signal),
        canDelete: (key: string) => checkAction("s3:DeleteObject", { bucket, objectKey: key }),
      }
      if (data.submit) {
        if (!(await canDeleteSelection(keys, checks, request.signal))) {
          setBlocked(t("Access Denied"))
          return
        }
        const next = await data.submit()
        if (!request.signal.aborted) setJob(next)
        return
      }
      const result = await removeEntries(
        pending,
        {
          ...checks,
          remove: (key) => client.deleteEntry(bucket, key, request.signal),
        },
        request.signal,
      )
      if (request.signal.aborted) return
      if (result.deleted.length) onDeleted(result.deleted)
      if (!result.retry.length) {
        message.success(t("Delete Success"))
        close()
      } else {
        setPending(result.retry)
        setFailures(result.failures)
      }
    } catch (error) {
      if (request.signal.aborted) return
      if (data.submit) {
        const status = (error as { status?: number })?.status
        setBlocked(status === 403 ? t("Access Denied") : t("Delete Failed"))
      } else setUnconfirmed(true)
    } finally {
      controller.current = null
      if (!request.signal.aborted) setBusy(false)
    }
  }

  if (job) {
    const finish = () => {
      // Closing after a partial or uncertain result also invalidates the old selection.
      onDeleted(keys)
      close()
    }
    return (
      <ObjectJobDialog
        initial={job}
        title={t("kvCache.entries.deleteKeys", { total: keys.length })}
        onSuccess={() => {
          message.success(t("Delete Success"))
          finish()
        }}
        onClose={finish}
      />
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !controller.current && close()}>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {t(failures ? "kvCache.entries.incomplete" : "kvCache.entries.confirm", { total: keys.length })}
          </DialogTitle>
          <DialogDescription className="break-all">{bucket}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {(blocked || Boolean(error)) && (
            <p role="alert" className="text-destructive">
              {blocked || t("Configuration changed. Refresh and try again.")}
            </p>
          )}
          {unconfirmed && (
            <p role="alert" className="text-destructive">
              {t("kvCache.entries.unconfirmed")}
            </p>
          )}
          {failures && (
            <p role="alert">
              {t("kvCache.entries.failedCount", { deleted: keys.length - pending.length, remaining: pending.length })}
            </p>
          )}
          <p>
            {data && !data.submit
              ? t(failures ? "kvCache.entries.retryHint" : "kvCache.entries.deleteHint")
              : t("This action cannot be undone.")}
          </p>
          <ul className="divide-y bg-muted px-3">
            {pending.map((key) => (
              <li key={key} className="grid gap-1 py-2">
                <bdi dir="ltr" className="font-mono break-all whitespace-pre-wrap">
                  {key}
                </bdi>
                {failures && (
                  <span className="text-destructive">
                    {t(
                      failures.get(key) === "permission"
                        ? "kvCache.entries.checkDelete"
                        : "kvCache.entries.requestFailed",
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            {t(failures ? "Close" : "Cancel")}
          </Button>
          <Button type="button" variant="destructive" disabled={busy || !data || !!blocked} onClick={confirm}>
            {(busy || loading) && <Spinner aria-label={t("Loading…")} />}
            {t(failures ? "kvCache.entries.retry" : "kvCache.entries.deleteKeys", { total: pending.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
