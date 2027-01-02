"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { RiErrorWarningLine, RiPlayLine, RiStopCircleLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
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
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Checkbox } from "@/components/ui/checkbox"
import { usePermissions } from "@/hooks/use-permissions"
import { useOnDemandMigration } from "@/hooks/use-on-demand-migration"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatInteger } from "@/lib/functions"
import {
  getOnDemandMigrationErrorKind,
  isOnDemandMigrationBackfillActive,
  migrationSourceChangeAllowed,
} from "@/lib/on-demand-migration"
import { scheduleMicrotask } from "@/lib/schedule-microtask"
import type { OnDemandMigrationJobView, OnDemandMigrationSkipExisting } from "@/types/on-demand-migration"

interface BackfillDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bucketName: string
  moduleEnabled: boolean
  job: OnDemandMigrationJobView | null
  configUpdatedAt?: string
  bucketIncarnationId?: string
  onCancelResult: (job: OnDemandMigrationJobView) => void
  onChanged: (runId?: string) => void | Promise<void>
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

export function OnDemandMigrationBackfillDialog({
  open,
  onOpenChange,
  bucketName,
  moduleEnabled,
  job,
  configUpdatedAt,
  bucketIncarnationId,
  onCancelResult,
  onChanged,
}: BackfillDialogProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const dialog = useDialog()
  const { startBackfill, cancelBackfill, supportsBackfillCancellation, getStatus } = useOnDemandMigration()
  const { checkCapability } = usePermissions()
  const [prefix, setPrefix] = React.useState("")
  const [skipExisting, setSkipExisting] = React.useState<OnDemandMigrationSkipExisting>("always")
  const [dryRun, setDryRun] = React.useState(true)
  const [operationError, setOperationError] = React.useState<unknown>(null)
  const [submitting, setSubmitting] = React.useState<"start" | "cancel" | null>(null)
  const [canCancel, setCanCancel] = React.useState<boolean>()
  const active = isOnDemandMigrationBackfillActive(job?.state)

  React.useEffect(() => {
    if (!open) return
    let disposed = false
    scheduleMicrotask(() => {
      if (disposed) return
      setPrefix("")
      setSkipExisting("always")
      setDryRun(true)
      setOperationError(null)
      setSubmitting(null)
      setCanCancel(undefined)
      if (active) {
        void supportsBackfillCancellation().then(
          (supported) => {
            if (!disposed) setCanCancel(supported)
          },
          (error) => {
            if (!disposed) setOperationError(error)
          },
        )
      }
    })
    return () => {
      disposed = true
    }
  }, [open, active, supportsBackfillCancellation])

  const handleStart = async () => {
    if (!moduleEnabled || active || submitting) return
    setSubmitting("start")
    setOperationError(null)
    try {
      if (!(await checkCapability("bucket.onDemandMigration.view"))) throw new Error(t("Permission required"))
      const current = await getStatus(bucketName)
      if (
        !current.enabled ||
        !current.module_enabled ||
        (bucketIncarnationId !== undefined && current.revision?.bucketIncarnationId !== bucketIncarnationId) ||
        current.updated_at !== configUpdatedAt ||
        (current.backfill?.state !== "paused" && !migrationSourceChangeAllowed(current.backfill?.state)) ||
        current.backfill?.job_id !== job?.job_id
      ) {
        throw new Error(t("Configuration changed. Refresh and try again."))
      }
      if (!(await checkCapability("bucket.onDemandMigration.edit"))) throw new Error(t("Permission required"))
      const runId = await startBackfill(
        bucketName,
        {
          ...(prefix ? { prefix } : {}),
          skip_existing: skipExisting,
          dry_run: dryRun,
        },
        current.revision,
      )
      message.success(dryRun ? t("Backfill dry run started") : t("Backfill started"))
      await onChanged(runId)
      onOpenChange(false)
    } catch (error) {
      setOperationError(error)
    } finally {
      setSubmitting(null)
    }
  }

  const performCancel = async () => {
    if (!active || !job?.job_id || !canCancel || submitting) return
    setSubmitting("cancel")
    setOperationError(null)
    try {
      if (!(await checkCapability("bucket.onDemandMigration.view"))) throw new Error(t("Permission required"))
      if (!(await checkCapability("bucket.onDemandMigration.edit"))) throw new Error(t("Permission required"))
      const result = await cancelBackfill(bucketName, job.job_id, bucketIncarnationId)
      if (!result) {
        // A bucket-only cancel could stop a replacement run even after a fresh status check.
        setCanCancel(false)
        return
      }
      onCancelResult(result)
      message.success(t("Backfill cancellation requested"))
      onOpenChange(false)
    } catch (error) {
      setOperationError(
        getOnDemandMigrationErrorKind(error) === "backfill_running"
          ? new Error(t("Configuration changed. Refresh and try again."))
          : error,
      )
    } finally {
      setSubmitting(null)
    }
  }

  const confirmCancel = () => {
    dialog.warning({
      title: `${t("Cancel the running backfill?")} · ${bucketName}`,
      content: t("Objects already migrated remain in the local bucket. You can start a new job later."),
      positiveText: t("Cancel backfill"),
      negativeText: t("Keep running"),
      onPositiveClick: performCancel,
    })
  }

  const errorKind = getOnDemandMigrationErrorKind(operationError)

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (nextOpen) onOpenChange(true)
        else if (!submitting) onOpenChange(false)
      }}
      disablePointerDismissal
    >
      <DialogContent
        className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-xl"
        showCloseButton={!submitting}
      >
        <DialogHeader>
          <DialogTitle>{active ? t("Backfill in progress") : t("Start background backfill")}</DialogTitle>
          <DialogDescription>
            {t("Bucket")}: <span className="break-all font-medium text-foreground">{bucketName}</span>
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="min-h-0 space-y-5 overflow-y-auto">
          {operationError ? (
            <Alert variant="destructive">
              <RiErrorWarningLine aria-hidden />
              <AlertTitle>
                {errorKind === "backfill_running"
                  ? t("A backfill job is already running")
                  : errorKind === "module_disabled"
                    ? t("On-demand migration is not enabled on this server")
                    : errorKind === "license_denied"
                      ? t("The server rejected this operation")
                      : errorKind === "access_denied"
                        ? t("You do not have permission to control backfill")
                        : t("Backfill operation failed")}
              </AlertTitle>
              <AlertDescription>
                <p>{errorMessage(operationError)}</p>
                {errorKind === "license_denied" ? (
                  <p>
                    <Link href="/license">{t("Open license settings")}</Link>
                  </p>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}

          {!moduleEnabled ? (
            <Alert variant="destructive">
              <RiErrorWarningLine aria-hidden />
              <AlertTitle>{t("On-demand migration is not enabled on this server")}</AlertTitle>
              <AlertDescription>
                {t("Backfill cannot start until the module is enabled on every server node.")}
              </AlertDescription>
            </Alert>
          ) : null}

          {active && job ? (
            <div className="space-y-4">
              {canCancel === false ? (
                <Alert>
                  <AlertDescription>
                    {t("This view is read-only. The legacy API cannot cancel a backfill by job ID.")}
                  </AlertDescription>
                </Alert>
              ) : null}
              <p className="text-sm text-muted-foreground">
                {t("The source is still being scanned, so no completion percentage is shown.")}
              </p>
              <dl className="grid divide-y border sm:grid-cols-2 sm:divide-x sm:divide-y-0">
                <div className="p-3">
                  <dt className="text-xs text-muted-foreground">{t("Objects listed")}</dt>
                  <dd className="mt-1 text-base font-medium tabular-nums">{formatInteger(job.listed)}</dd>
                </div>
                {!job.dry_run ? (
                  <div className="p-3">
                    <dt className="text-xs text-muted-foreground">{t("Objects pulled")}</dt>
                    <dd className="mt-1 text-base font-medium tabular-nums">{formatInteger(job.pulled)}</dd>
                  </div>
                ) : null}
              </dl>
              <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
                {!job.dry_run ? (
                  <>
                    <div>
                      <dt className="text-muted-foreground">{t("Skipped existing")}</dt>
                      <dd className="tabular-nums">{formatInteger(job.skipped_existing)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Failed objects")}</dt>
                      <dd className={job.failed > 0 ? "text-destructive tabular-nums" : "tabular-nums"}>
                        {formatInteger(job.failed)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Migrated data")}</dt>
                      <dd className="tabular-nums">{formatBytes(job.bytes)}</dd>
                    </div>
                  </>
                ) : null}
                <div>
                  <dt className="text-muted-foreground">{t("Job ID")}</dt>
                  <dd className="break-all font-mono text-xs">{job.job_id}</dd>
                </div>
              </dl>
            </div>
          ) : (
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="odm-backfill-prefix">{t("Source listing prefix (optional)")}</FieldLabel>
                <FieldContent>
                  <Input
                    id="odm-backfill-prefix"
                    name="prefix"
                    value={prefix}
                    autoComplete="off"
                    placeholder="photos/2025/"
                    aria-describedby="odm-backfill-prefix-description"
                    onChange={(event) => {
                      setPrefix(event.target.value)
                      setOperationError(null)
                    }}
                  />
                  <FieldDescription id="odm-backfill-prefix-description">
                    {t("Leave empty to scan the complete configured source namespace.")}
                  </FieldDescription>
                </FieldContent>
              </Field>

              {!dryRun ? (
                <Field>
                  <FieldLabel htmlFor="odm-backfill-skip-existing">{t("Existing local objects")}</FieldLabel>
                  <FieldContent>
                    <Select
                      name="skipExisting"
                      items={[
                        { value: "always", label: t("Always skip") },
                        { value: "etag_or_size", label: t("Compare source ETag and size") },
                      ]}
                      value={skipExisting}
                      onValueChange={(value) => value && setSkipExisting(value as OnDemandMigrationSkipExisting)}
                    >
                      <SelectTrigger id="odm-backfill-skip-existing" className="w-full">
                        <SelectValue>
                          {skipExisting === "always" ? t("Always skip") : t("Compare source ETag and size")}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="always">{t("Always skip")}</SelectItem>
                          <SelectItem value="etag_or_size">{t("Compare source ETag and size")}</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <FieldDescription>
                      {skipExisting === "always"
                        ? t("Any current local object is skipped.")
                        : t("Differences may trigger a pull. Existing local objects are not overwritten.")}
                    </FieldDescription>
                  </FieldContent>
                </Field>
              ) : null}

              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel htmlFor="odm-backfill-dry-run">{t("List source objects only")}</FieldLabel>
                  <FieldDescription id="odm-backfill-dry-run-description">
                    {t("List matching objects without queueing or writing any object.")}
                  </FieldDescription>
                </FieldContent>
                <Checkbox
                  id="odm-backfill-dry-run"
                  name="dryRun"
                  checked={dryRun}
                  aria-describedby="odm-backfill-dry-run-description"
                  onCheckedChange={(checked) => setDryRun(checked === true)}
                />
              </Field>
            </FieldGroup>
          )}
        </DialogBody>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 sm:min-h-0"
            onClick={() => onOpenChange(false)}
            disabled={Boolean(submitting)}
          >
            {t("Close")}
          </Button>
          {active ? (
            <Button
              type="button"
              variant="destructive"
              className="min-h-11 sm:min-h-0"
              onClick={confirmCancel}
              disabled={!canCancel || !job?.job_id || Boolean(submitting)}
            >
              {submitting === "cancel" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RiStopCircleLine data-icon="inline-start" aria-hidden />
              )}
              {submitting === "cancel" ? t("Cancelling") : t("Cancel backfill")}
            </Button>
          ) : (
            <Button
              type="button"
              className="min-h-11 sm:min-h-0"
              onClick={handleStart}
              disabled={!moduleEnabled || Boolean(submitting)}
            >
              {submitting === "start" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <RiPlayLine data-icon="inline-start" aria-hidden />
              )}
              {submitting === "start" ? t("Starting") : dryRun ? t("Start dry run") : t("Start backfill")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
