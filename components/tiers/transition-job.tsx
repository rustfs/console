"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine, RiStopCircleLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { transitionCounts, transitionLimit, UnconfirmedTransitionStart } from "@/lib/tier-transition"
import { TierChangeError, tierChangeMessage, tierWriteUnconfirmed } from "@/lib/admin-tier-changes"
import { useTiers, type ManualTransitionJobResponse } from "@/hooks/use-tiers"
import { useMessage } from "@/lib/feedback/message"

interface TiersTransitionJobProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  tierName: string
  tiers?: string[]
  lookupOnly?: boolean
  initialJobId?: string
  onReport?: (response: ManualTransitionJobResponse) => void
}

function getJobId(response: ManualTransitionJobResponse | null) {
  if (!response) return ""
  return response.job_id || response.jobId || ""
}

function getJobState(response: ManualTransitionJobResponse | null) {
  if (!response) return ""
  return response.state || response.status || ""
}

function isTerminalState(state: string) {
  return ["completed", "partial", "failed", "cancelled", "unknown"].includes(state.toLowerCase())
}

export function TiersTransitionJob({
  open,
  onOpenChange,
  tierName,
  tiers,
  lookupOnly = false,
  initialJobId = "",
  onReport,
}: TiersTransitionJobProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:SetTier" }])
  const canManageTier = canAction("admin:SetTier")
  const { runManualTransition, getManualTransitionJob, cancelManualTransitionJob } = useTiers()

  const [targetTier, setTargetTier] = React.useState(tierName)
  const [bucket, setBucket] = React.useState("")
  const [prefix, setPrefix] = React.useState("")
  const [maxObjects, setMaxObjects] = React.useState("1000")
  const [dryRun, setDryRun] = React.useState(true)
  const [jobId, setJobId] = React.useState("")
  const [job, setJob] = React.useState<ManualTransitionJobResponse | null>(null)
  const [error, setError] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)
  const [pendingStart, setPendingStart] = React.useState<UnconfirmedTransitionStart>()
  const [pendingCancel, setPendingCancel] = React.useState(false)
  const submittingRef = React.useRef(false)
  const fieldsLocked = submitting || !!pendingStart || pendingCancel

  const jobState = getJobState(job)
  const cancelling = job?.cancel_requested === true && !isTerminalState(jobState)
  const canCancel = Boolean(jobId.trim()) && !cancelling && !isTerminalState(jobState)
  const counts = transitionCounts(job?.report)
  const updateJob = (response: ManualTransitionJobResponse, id = "") => {
    const returned = getJobId(response)
    if ((id && returned && returned !== id) || (!id && !returned)) throw new Error(t("Unable to load transition job"))
    const currentId = returned || id
    if (response.progress && job && getJobId(job) === currentId) {
      const source = job.bucket ?? job.report?.bucket
      if (source && response.bucket !== source) throw new Error(t("Unable to load transition job"))
      response = { ...response, tier: job.tier ?? job.report?.tier, dry_run: job.dry_run ?? job.report?.dry_run }
    }
    setJob(response)
    setJobId(currentId)
    onReport?.({ ...response, job_id: currentId })
  }

  React.useEffect(() => {
    if (!open) return
    setBucket("")
    setPrefix("")
    setMaxObjects("1000")
    setTargetTier(tierName)
    setDryRun(true)
    setJobId(initialJobId)
    setJob(null)
    setError("")
    setSubmitting(false)
    setPendingStart(undefined)
    setPendingCancel(false)
  }, [open, tierName, initialJobId])

  const begin = () => {
    submittingRef.current = true
    setSubmitting(true)
    setError("")
  }

  const finish = () => {
    submittingRef.current = false
    setSubmitting(false)
  }

  const runJob = async () => {
    if (lookupOnly || submittingRef.current || pendingCancel) return
    const limit = transitionLimit(maxObjects)
    if (!limit) {
      setError(t("Enter a scan limit from 1 to 100,000."))
      return
    }
    if (!targetTier.trim()) {
      setError(t("Target tier is required."))
      return
    }
    const sourceBucket = bucket.trim()
    if (!sourceBucket) {
      setError(t("Bucket is required"))
      return
    }

    begin()
    try {
      if (!(await checkAction("admin:SetTier"))) throw new Error(t("Access Denied"))
      const response = pendingStart
        ? await pendingStart.retry()
        : await runManualTransition({
            bucket: sourceBucket,
            prefix: prefix || undefined,
            tier: targetTier.trim(),
            dryRun,
            maxObjects: limit,
          })
      updateJob(response)
      setPendingStart(undefined)
      message.success(t("Transition job started"))
    } catch (caught) {
      if (caught instanceof UnconfirmedTransitionStart) setPendingStart(caught)
      const errorMessage = tierChangeMessage(caught, "Transition job failed", t)
      setError(errorMessage)
      message.error(errorMessage)
    } finally {
      finish()
    }
  }

  const refreshJob = async () => {
    if (submittingRef.current || pendingStart) return
    const id = jobId.trim()
    if (!id) {
      setError(t("Job ID is required"))
      return
    }

    begin()
    try {
      if (!(await checkAction("admin:SetTier"))) throw new Error(t("Access Denied"))
      const response = await getManualTransitionJob(id)
      updateJob(response, id)
      setPendingCancel(false)
    } catch (caught) {
      const errorMessage = (caught as Error).message || t("Unable to load transition job")
      setError(errorMessage)
      message.error(errorMessage)
    } finally {
      finish()
    }
  }

  const cancelJob = async () => {
    const id = jobId.trim()
    if (submittingRef.current || !canCancel || pendingStart || pendingCancel) return

    begin()
    try {
      if (!(await checkAction("admin:SetTier"))) throw new Error(t("Access Denied"))
      const response = await cancelManualTransitionJob(id, job ?? undefined)
      updateJob(response, id)
      if (getJobState(response).toLowerCase() === "cancelled") message.success(t("Transition job cancelled"))
    } catch (caught) {
      if (caught instanceof TierChangeError && caught.message === tierWriteUnconfirmed) setPendingCancel(true)
      const errorMessage = tierChangeMessage(caught, "Unable to cancel transition job", t)
      setError(errorMessage)
      message.error(errorMessage)
    } finally {
      finish()
    }
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal={submitting}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen)
      }}
    >
      <DialogContent className="max-h-[min(90dvh,44rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{lookupOnly ? t("Find transition job") : t("Manual Transition")}</DialogTitle>
        </DialogHeader>

        <DialogBody className="min-h-0 space-y-5 overflow-y-auto overscroll-contain">
          {!lookupOnly && (
            <>
              <Alert>
                <AlertTitle>{t("Run lifecycle transition manually")}</AlertTitle>
                <AlertDescription>
                  {t(
                    "Start a durable background job for objects in a source bucket that should transition to this tier.",
                  )}
                </AlertDescription>
              </Alert>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="manual-transition-tier">{t("Target Tier")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="manual-transition-tier"
                      name="manual-transition-tier"
                      value={targetTier}
                      disabled={fieldsLocked}
                      readOnly={Boolean(tierName)}
                      list="manual-tier-options"
                      onChange={(event) => setTargetTier(event.target.value)}
                    />
                    <datalist id="manual-tier-options">
                      {tiers?.map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  </FieldContent>
                </Field>

                <Field>
                  <FieldLabel htmlFor="manual-transition-bucket">{t("Source Bucket")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="manual-transition-bucket"
                      name="manual-transition-bucket"
                      value={bucket}
                      onChange={(event) => setBucket(event.target.value)}
                      disabled={fieldsLocked}
                      placeholder={t("Bucket")}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </FieldContent>
                </Field>

                <Field>
                  <FieldLabel htmlFor="manual-transition-prefix">{t("Prefix")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="manual-transition-prefix"
                      name="manual-transition-prefix"
                      value={prefix}
                      onChange={(event) => setPrefix(event.target.value)}
                      disabled={fieldsLocked}
                      placeholder={t("Optional")}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </FieldContent>
                </Field>

                <Field>
                  <FieldLabel htmlFor="manual-transition-max-objects">{t("Max Objects")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="manual-transition-max-objects"
                      name="manual-transition-max-objects"
                      type="number"
                      min={1}
                      max={100000}
                      value={maxObjects}
                      onChange={(event) => setMaxObjects(event.target.value)}
                      disabled={fieldsLocked}
                    />
                    <FieldDescription>{t("Maximum objects to scan, not a progress total.")}</FieldDescription>
                  </FieldContent>
                </Field>
              </div>

              <label className="flex min-h-11 items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  name="manual-transition-dry-run"
                  checked={dryRun}
                  onChange={(event) => setDryRun(event.target.checked)}
                  disabled={fieldsLocked}
                  className="mt-1 size-4"
                />
                <span>
                  <span className="block font-medium">{t("Dry Run")}</span>
                  <span className="text-muted-foreground">{t("Scan and report without moving objects.")}</span>
                </span>
              </label>
            </>
          )}

          <Field>
            <FieldLabel htmlFor="manual-transition-job-id">{t("Job ID")}</FieldLabel>
            <FieldContent>
              <Input
                id="manual-transition-job-id"
                name="manual-transition-job-id"
                value={jobId}
                onChange={(event) => {
                  setJobId(event.target.value)
                  setJob(null)
                  setError("")
                }}
                disabled={fieldsLocked}
                placeholder={t("Paste an existing job ID to refresh or cancel it.")}
                autoComplete="off"
                spellCheck={false}
              />
            </FieldContent>
            <FieldDescription>{t("A job ID is returned after starting an async transition job.")}</FieldDescription>
          </Field>

          {error ? (
            <Alert variant="destructive" role="alert">
              <AlertTitle>
                {pendingStart || pendingCancel ? t("Transition Job Status") : t("Transition job failed")}
              </AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}

          {job ? (
            <section className="space-y-3" aria-label={t("Transition Job Status")}>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold">{t("Transition Job Status")}</h2>
                {jobState ? (
                  <Badge variant={isTerminalState(jobState) ? "secondary" : "outline"}>{jobState}</Badge>
                ) : null}
              </div>
              <p className="text-sm text-muted-foreground break-all">
                {[
                  job.bucket ?? job.report?.bucket,
                  job.tier ?? job.report?.tier,
                  (job.dry_run ?? job.report?.dry_run) && t("Dry Run"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {cancelling && (
                <p role="status" className="text-sm text-warning">
                  {t("Cancellation requested. Refresh to confirm the final state.")}
                </p>
              )}
              {(job.report?.truncated_by_limit || job.report?.truncated_by_duration) && (
                <p className="text-sm text-warning">{t("The scan reached a limit and may be incomplete.")}</p>
              )}
              {job.report?.lifecycle_config_found === false && (
                <p className="text-sm text-warning">{t("No lifecycle configuration found.")}</p>
              )}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm md:grid-cols-3">
                {(job.progress
                  ? ([
                      [t("Completed Status"), job.progress.completed],
                      [t("Total"), job.progress.total],
                    ] as const)
                  : ([
                      [t("Scanned"), counts.scanned],
                      [t("Eligible"), counts.eligible],
                      [t("Enqueued"), counts.enqueued],
                      [t("Transitioned"), counts.transitioned],
                      [t("Skipped"), counts.skipped],
                      [t("Failed Status"), counts.failed],
                      [t("Tier Failures"), counts.tierFailures],
                    ] as const)
                ).map(([name, value]) => (
                  <div key={name} className="min-w-0 wrap-anywhere">
                    <dt className="text-muted-foreground">{name}</dt>
                    <dd className="font-medium tabular-nums">{value ?? "—"}</dd>
                  </div>
                ))}
              </dl>
              {(job.failure_reason || job.error) && (
                <p className="text-sm text-destructive">{job.failure_reason || job.error}</p>
              )}
            </section>
          ) : null}
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            {t("Close")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={refreshJob}
            disabled={!canManageTier || submitting || !!pendingStart || !jobId.trim()}
          >
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Refresh Status")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={cancelJob}
            disabled={!canManageTier || fieldsLocked || !canCancel}
          >
            <RiStopCircleLine className="size-4" aria-hidden />
            {t("Cancel Job")}
          </Button>
          {!lookupOnly && (
            <Button type="button" onClick={runJob} disabled={!canManageTier || submitting || pendingCancel}>
              {pendingStart ? t("Retry original request") : t("Start Job")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
