"use client"

import * as React from "react"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { useS3 } from "@/contexts/s3-context"
import { useAdmin } from "@/contexts/api-context"
import { useKvDirectory } from "@/components/kv-cache/directory"
import type { ObjectJob } from "@/lib/admin-object-jobs"
import { useBucketPage } from "@/hooks/use-bucket-page"
import { BucketPages } from "@/components/buckets/pages"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { buildBucketPath } from "@/lib/bucket-path"
import { useMessage } from "@/lib/feedback/message"
import {
  ObjectTransferError,
  transferObject,
  validateObjectTransfer,
  type ObjectTransferProgress,
  type ObjectTransferRequest,
} from "@/lib/object-transfer"

interface ObjectTransferDialogProps {
  mode: ObjectTransferRequest["mode"]
  bucket: string
  objectKey: string
  onClose: () => void
  onRefresh: () => void
  onJob: (job: ObjectJob, destination: { bucket: string; object: string }) => void
  returnFocus: () => HTMLElement | null
}

export function ObjectTransferDialog({
  mode,
  bucket,
  objectKey,
  onClose,
  onRefresh,
  onJob,
  returnFocus,
}: ObjectTransferDialogProps) {
  const { t } = useTranslation()
  const client = useS3()
  const { getObjectTransfer } = useAdmin()
  const { names: kvBuckets } = useKvDirectory()
  const message = useMessage()
  const { mayCapability, checkAction } = usePermissions()
  const [targetBucket, setTargetBucket] = React.useState(bucket)
  const [targetKey, setTargetKey] = React.useState(objectKey)
  const suggestions = useBucketPage({
    view: "BASIC",
    manualEntry: true,
    search: targetBucket === bucket ? "" : targetBucket,
  })
  const buckets = [...new Set([bucket, ...suggestions.rows.map((row) => row.Name)])].filter(
    (name) => !kvBuckets.has(name),
  )
  const [validation, setValidation] = React.useState<ReturnType<typeof validateObjectTransfer>>(null)
  const [error, setError] = React.useState<ObjectTransferError | null>(null)
  const [progress, setProgress] = React.useState<ObjectTransferProgress | null>(null)
  const submittingRef = React.useRef(false)
  const bucketRef = React.useRef<HTMLInputElement>(null)
  const keyRef = React.useRef<HTMLInputElement>(null)
  const id = React.useId()
  const request: ObjectTransferRequest = { mode, sourceBucket: bucket, sourceKey: objectKey, targetBucket, targetKey }
  const submitting = progress !== null
  const action = mode === "copy" ? t("Copy") : t("Move")
  const sourceCapability = mode === "copy" ? "objects.copy" : "objects.move"
  const sourceContext = { bucket, objectKey }
  // The initial destination is the source itself. It cannot be a valid write target.
  const targetCheck = validateObjectTransfer(request)
    ? undefined
    : { capability: "objects.transferDestination" as const, context: { bucket: targetBucket, objectKey: targetKey } }
  const canTransfer =
    !kvBuckets.has(bucket) &&
    !kvBuckets.has(targetBucket) &&
    mayCapability(sourceCapability, sourceContext) &&
    (!targetCheck || mayCapability(targetCheck.capability, targetCheck.context))
  useCapabilityChecks([{ capability: sourceCapability, context: sourceContext }, ...(targetCheck ? [targetCheck] : [])])

  React.useEffect(() => {
    if (!submitting) return
    const handleBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => window.removeEventListener("beforeunload", handleBeforeUnload)
  }, [submitting])

  const submit = async () => {
    if (submittingRef.current || error?.copied) return
    const nextValidation = validateObjectTransfer(request)
    setValidation(nextValidation)
    setError(null)
    if (nextValidation) {
      ;(nextValidation.field === "bucket" ? bucketRef : keyRef).current?.focus()
      return
    }
    if (!canTransfer) {
      setError(new ObjectTransferError("You do not have permission to transfer this object to the destination."))
      return
    }

    submittingRef.current = true
    setProgress({ phase: "preparing", copiedBytes: 0, totalBytes: 0 })
    let legacy = false
    try {
      const submit = await getObjectTransfer()
      if (submit) {
        const job = await submit({
          source: { bucket, object: objectKey },
          destination: { bucket: targetBucket, object: targetKey },
          mode: mode === "copy" ? "COPY" : "MOVE",
        })
        onJob(job, { bucket: targetBucket, object: targetKey })
        onClose()
        return
      }
      legacy = true
      await transferObject(client, request, setProgress, async (checks) => {
        const allowed = await Promise.all(checks.map(({ action, context }) => checkAction(action, context)))
        return allowed.every(Boolean)
      })
      message.success(mode === "copy" ? t("Object copied") : t("Object moved"))
      onRefresh()
      onClose()
    } catch (cause) {
      if (!legacy) {
        const status = (cause as { status?: number })?.status
        setError(
          new ObjectTransferError(
            status === 403
              ? "You do not have permission to transfer this object to the destination."
              : status === 409
                ? "The source changed or the destination already exists. Refresh and choose a different destination."
                : "Request failed",
          ),
        )
        return
      }
      setError(
        cause instanceof ObjectTransferError
          ? cause
          : new ObjectTransferError(
              "Copy could not be confirmed. The source was not deleted. Check the destination before retrying.",
              false,
              cause,
            ),
      )
      onRefresh()
    } finally {
      submittingRef.current = false
      setProgress(null)
    }
  }

  const targetPrefix = targetKey.slice(0, targetKey.lastIndexOf("/") + 1)
  const progressLabel =
    progress?.phase === "deleting"
      ? t("Removing the source object")
      : progress?.phase === "copying"
        ? t("Copying object")
        : t("Preparing object transfer")

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submittingRef.current) onClose()
      }}
      disablePointerDismissal
    >
      <DialogContent
        className="max-h-[90dvh] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg"
        showCloseButton={false}
        initialFocus={keyRef}
        finalFocus={returnFocus}
        aria-busy={submitting}
      >
        <DialogHeader>
          <DialogTitle>{mode === "copy" ? t("Copy Object") : t("Move Object")}</DialogTitle>
          <DialogDescription className="truncate" title={`${bucket}/${objectKey}`}>
            {t("Source")}:{" "}
            <bdi>
              {bucket}/{objectKey}
            </bdi>
          </DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          noValidate
        >
          <DialogBody className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain">
            {bucket.length + objectKey.length > 80 ? (
              <p className="break-all text-xs text-muted-foreground">
                {t("Source")}:{" "}
                <bdi>
                  {bucket}/{objectKey}
                </bdi>
              </p>
            ) : null}
            <FieldGroup>
              <Field data-invalid={validation?.field === "bucket"}>
                <FieldLabel htmlFor={`${id}-bucket`}>{t("Destination Bucket")}</FieldLabel>
                <Input
                  ref={bucketRef}
                  id={`${id}-bucket`}
                  name="destination-bucket"
                  className="min-h-11 sm:min-h-0"
                  list={`${id}-buckets`}
                  value={targetBucket}
                  onChange={(event) => {
                    setTargetBucket(event.target.value)
                    setValidation(null)
                    setError(null)
                  }}
                  disabled={submitting || error?.copied}
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                  required
                  aria-invalid={validation?.field === "bucket"}
                  aria-describedby={`${id}-bucket-help${validation?.field === "bucket" ? ` ${id}-bucket-error` : ""}`}
                />
                <datalist id={`${id}-buckets`}>
                  {buckets.map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
                <FieldDescription id={`${id}-bucket-help`}>
                  {suggestions.pending ? <span role="status">{t("Loading")} </span> : null}
                  {suggestions.error
                    ? t("Bucket suggestions could not be loaded. Enter a bucket name or retry.")
                    : t("Select or enter a bucket name on this server.")}
                  {suggestions.error ? (
                    <Button type="button" variant="link" size="sm" disabled={submitting} onClick={suggestions.refresh}>
                      {t("Retry")}
                    </Button>
                  ) : null}
                </FieldDescription>
                <BucketPages {...suggestions} />
                {validation?.field === "bucket" ? (
                  <FieldError id={`${id}-bucket-error`}>{t(validation.message)}</FieldError>
                ) : null}
              </Field>
              <Field data-invalid={validation?.field === "key"}>
                <FieldLabel htmlFor={`${id}-key`}>{t("Destination Object Path")}</FieldLabel>
                <Input
                  ref={keyRef}
                  id={`${id}-key`}
                  name="destination-object-path"
                  className="min-h-11 sm:min-h-0"
                  value={targetKey}
                  onChange={(event) => {
                    setTargetKey(event.target.value)
                    setValidation(null)
                    setError(null)
                  }}
                  disabled={submitting || error?.copied}
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                  required
                  aria-invalid={validation?.field === "key"}
                  aria-describedby={`${id}-key-help${validation?.field === "key" ? ` ${id}-key-error` : ""}`}
                />
                <FieldDescription id={`${id}-key-help`}>
                  {t("Use the full path, including the object name. Existing objects will not be overwritten.")}
                </FieldDescription>
                {validation?.field === "key" ? (
                  <FieldError id={`${id}-key-error`}>{t(validation.message)}</FieldError>
                ) : null}
              </Field>
            </FieldGroup>
            {mode === "move" ? (
              <p className="text-xs text-muted-foreground">
                {t("The source is deleted only after copying succeeds. Versioned buckets retain historical versions.")}
              </p>
            ) : null}
            {error ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>
                  <p>{t(error.message)}</p>
                  {error.cause instanceof Error ? <p className="break-words">{t(error.cause.message)}</p> : null}
                  {error.copied ? (
                    <p className="break-all">
                      <bdi>
                        {targetBucket}/{targetKey}
                      </bdi>
                    </p>
                  ) : null}
                  <Link className="underline" href={buildBucketPath(targetBucket, targetPrefix)} onClick={onClose}>
                    {t("View destination")}
                  </Link>
                </AlertDescription>
              </Alert>
            ) : null}
            {progress ? (
              <div className="flex flex-col gap-2" role="status" aria-live="polite">
                <div className="flex items-center gap-2">
                  <Spinner aria-hidden />
                  <span>{progressLabel}</span>
                </div>
                {progress.totalBytes > 5 * 1024 ** 3 && progress.phase === "copying" ? (
                  <Progress
                    className="w-full"
                    aria-label={t("Copying object")}
                    max={progress.totalBytes}
                    value={progress.copiedBytes}
                  />
                ) : null}
                <p className="text-xs text-muted-foreground">{t("Keep this page open until the transfer finishes.")}</p>
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 sm:min-h-0"
              disabled={submitting}
              onClick={onClose}
            >
              {error?.copied ? t("Close") : t("Cancel")}
            </Button>
            {!error?.copied ? (
              <Button type="submit" className="min-h-11 sm:min-h-0" disabled={submitting || !canTransfer}>
                {submitting ? <Spinner data-icon="inline-start" aria-hidden /> : null}
                {action}
              </Button>
            ) : null}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
