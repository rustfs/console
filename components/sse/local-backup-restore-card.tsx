"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { DANGER_BUTTON_CLASS } from "@/components/danger-button"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/dialog"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Spinner } from "@/components/ui/spinner"
import { useSSE } from "@/hooks/use-sse"
import { useMessage } from "@/lib/feedback/message"
import {
  buildKmsLocalRestoreDryRunRequest,
  isValidKmsBundleName,
  kmsLocalRestorePermitted,
  parseKmsObservedGeneration,
} from "@/lib/sse/kms-backup"
import type { KmsBackupRestoreCardProps } from "@/components/sse/archive-backup-restore-card"
import type {
  KmsBackupCapabilities,
  KmsLocalBackupResponse,
  KmsLocalBackupStatusResponse,
  KmsLocalRestoreAbortResponse,
  KmsLocalRestoreDryRunRequest,
  KmsLocalRestoreDryRunResponse,
  KmsLocalRestoreReport,
} from "@/types/kms"

type DryRunResult = {
  request: KmsLocalRestoreDryRunRequest
  response: KmsLocalRestoreDryRunResponse
}

const RESTORE_CONFLICT_POLICY = "restore-into-empty-target" as const

const RESPONSIBILITY_LABELS: Record<NonNullable<KmsLocalBackupStatusResponse["responsibility"]>, string> = {
  "full-material": "Full material",
  "reference-only": "Reference only",
  "metadata-plus-external-root": "Metadata plus external root",
}

function restoreTargetCoordinates(status: KmsLocalBackupStatusResponse): string {
  return JSON.stringify([
    status.backend,
    status.responsibility,
    status.export_supported,
    status.deployment_identity,
    status.backup_root,
    status.backup_kek_configured,
    status.backup_kek_id,
    status.backup_kek_version,
    status.target_key_dir,
    status.unavailable_reason ?? null,
  ])
}

function responsibilityLabel(value: KmsLocalBackupStatusResponse["responsibility"]): string {
  if (!value) return "Not available"
  return RESPONSIBILITY_LABELS[value] ?? value
}

function formatBoolean(value: boolean, t: (key: string) => string): string {
  return value ? t("Yes") : t("No")
}

function ComparisonRow({
  label,
  bundle,
  current,
}: {
  label: string
  bundle: React.ReactNode
  current: React.ReactNode
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="grid gap-1 sm:grid-cols-2">
        <div className="break-all" dir="ltr">
          <span className="text-muted-foreground" dir="auto">
            {t("Bundle")}:{" "}
          </span>
          {bundle}
        </div>
        <div className="break-all" dir="ltr">
          <span className="text-muted-foreground" dir="auto">
            {t("Running")}:{" "}
          </span>
          {current}
        </div>
      </dd>
    </div>
  )
}

export function KmsLocalBackupRestoreCard({
  statusKey,
  configKey,
  serviceStatus,
  targetKeyDir,
  onRestoreComplete,
  renderWorkflowSelector,
  onRefreshWorkflows,
}: KmsBackupRestoreCardProps = {}) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction, hasFetchedPolicy } = usePermissions()
  useActionChecks([{ action: "kms:Backup" }, { action: "kms:Restore" }])
  const canBackup = canAction("kms:Backup")
  const canRestore = canAction("kms:Restore")
  // Policy refresh can revoke an action while its previous permission check is still pending.
  const access = React.useRef({ canBackup, canRestore })
  React.useEffect(() => {
    access.current = { canBackup, canRestore }
  }, [canBackup, canRestore])
  const {
    getKmsLocalBackupCapabilities,
    getKmsLocalBackupStatus,
    createKmsLocalBackup,
    dryRunKmsLocalRestore,
    restoreLocalKms,
    abortKmsLocalRestore,
  } = useSSE()

  const sessionRef = React.useRef(0)
  const [capabilities, setCapabilities] = React.useState<KmsBackupCapabilities | null>(null)
  const [status, setStatus] = React.useState<KmsLocalBackupStatusResponse | null>(null)
  const [statusLoading, setStatusLoading] = React.useState(false)
  const [statusError, setStatusError] = React.useState<string | null>(null)
  const statusRequestRef = React.useRef(0)
  const dryRunRequestRef = React.useRef(0)
  const previousBackupStatusRef = React.useRef<{ coordinates: string; serviceStatus: string } | null>(null)

  const [backupId, setBackupId] = React.useState("")
  const [creatingBackup, setCreatingBackup] = React.useState(false)
  const [backupResult, setBackupResult] = React.useState<KmsLocalBackupResponse | null>(null)
  const [backupError, setBackupError] = React.useState<string | null>(null)

  const [bundleInput, setBundleInput] = React.useState("")
  const [generationInput, setGenerationInput] = React.useState("")
  const [dryRunLoading, setDryRunLoading] = React.useState(false)
  const [dryRunResult, setDryRunResult] = React.useState<DryRunResult | null>(null)
  const [dryRunError, setDryRunError] = React.useState<string | null>(null)

  const [restoreDialogOpen, setRestoreDialogOpen] = React.useState(false)
  const [confirmBackupId, setConfirmBackupId] = React.useState("")
  const [confirmConflictPolicy, setConfirmConflictPolicy] = React.useState("")
  const [restoring, setRestoring] = React.useState(false)
  const [restoreError, setRestoreError] = React.useState<string | null>(null)
  const [restoreResult, setRestoreResult] = React.useState<KmsLocalRestoreReport | null>(null)

  const [confirmTargetKeyDir, setConfirmTargetKeyDir] = React.useState("")
  const [aborting, setAborting] = React.useState(false)
  const [abortError, setAbortError] = React.useState<string | null>(null)
  const [abortResult, setAbortResult] = React.useState<KmsLocalRestoreAbortResponse | null>(null)

  const clearDryRunState = React.useCallback(() => {
    dryRunRequestRef.current += 1
    setDryRunLoading(false)
    setDryRunResult(null)
    setDryRunError(null)
    setRestoreResult(null)
    setRestoreError(null)
    setRestoreDialogOpen(false)
    setConfirmBackupId("")
    setConfirmConflictPolicy("")
  }, [])

  const loadBackupStatus = React.useCallback(async () => {
    if (!canBackup && !canRestore) return null
    const requestId = ++statusRequestRef.current
    setStatusLoading(true)
    setStatusError(null)
    try {
      const offer = await getKmsLocalBackupCapabilities()
      if (requestId !== statusRequestRef.current) return null
      setCapabilities(offer)
      if (!canBackup || !offer.status) {
        if (previousBackupStatusRef.current) clearDryRunState()
        previousBackupStatusRef.current = null
        setStatus(null)
        return null
      }
      const response = await getKmsLocalBackupStatus()
      if (requestId !== statusRequestRef.current) return null
      const coordinates = restoreTargetCoordinates(response)
      const previous = previousBackupStatusRef.current
      if (previous) {
        const serviceStatus = response.service_status.toLowerCase()
        const serviceTransitionAllowed =
          previous.serviceStatus.toLowerCase() === "running" && serviceStatus === "configured"
        if (
          previous.coordinates !== coordinates ||
          (previous.serviceStatus.toLowerCase() !== serviceStatus && !serviceTransitionAllowed)
        ) {
          clearDryRunState()
        }
      }
      previousBackupStatusRef.current = { coordinates, serviceStatus: response.service_status }
      setStatus(response)
      return response
    } catch (error) {
      if (requestId !== statusRequestRef.current) return null
      previousBackupStatusRef.current = null
      setCapabilities(null)
      clearDryRunState()
      const description = (error as Error).message || t("Failed to load KMS backup status")
      setStatusError(description)
      return null
    } finally {
      if (requestId === statusRequestRef.current) setStatusLoading(false)
    }
  }, [canBackup, canRestore, clearDryRunState, getKmsLocalBackupCapabilities, getKmsLocalBackupStatus, t])

  React.useEffect(() => {
    setBackupId("")
    setBackupResult(null)
    setBackupError(null)
    setBundleInput("")
    setGenerationInput("")
    setConfirmTargetKeyDir("")
    setAbortResult(null)
    setAbortError(null)
    setCreatingBackup(false)
    setRestoring(false)
    setAborting(false)
    setCapabilities(null)
    setStatus(null)
    previousBackupStatusRef.current = null
    clearDryRunState()
    return () => {
      sessionRef.current += 1
      dryRunRequestRef.current += 1
    }
  }, [getKmsLocalBackupCapabilities, clearDryRunState])

  React.useEffect(() => {
    if ((!canBackup && !canRestore) || !hasFetchedPolicy) {
      statusRequestRef.current += 1
      previousBackupStatusRef.current = null
      setCapabilities(null)
      clearDryRunState()
      setStatus(null)
      setStatusError(null)
      setStatusLoading(false)
      return
    }
    void loadBackupStatus()
    return () => {
      statusRequestRef.current += 1
    }
  }, [canBackup, canRestore, clearDryRunState, hasFetchedPolicy, loadBackupStatus, statusKey])

  const previousConfigKeyRef = React.useRef(configKey)
  React.useEffect(() => {
    const previousConfigKey = previousConfigKeyRef.current
    if (previousConfigKey === undefined || previousConfigKey === configKey) {
      previousConfigKeyRef.current = configKey
      return
    }
    previousConfigKeyRef.current = configKey
    clearDryRunState()
  }, [configKey, clearDryRunState])

  const trimmedBackupId = backupId.trim()
  const backupIdInvalid = trimmedBackupId.length > 0 && !isValidKmsBundleName(trimmedBackupId)

  const trimmedBundle = bundleInput.trim()
  const bundleInvalid = trimmedBundle.length > 0 && !isValidKmsBundleName(trimmedBundle)
  const parsedGeneration = parseKmsObservedGeneration(generationInput)
  const generationInvalid = parsedGeneration.invalid === true
  const serviceRunning = serviceStatus === "Running" || status?.service_status?.toLowerCase() === "running"
  const backupAvailable = Boolean(
    canBackup &&
    capabilities?.backup &&
    status &&
    !statusLoading &&
    !statusError &&
    status.export_supported &&
    !status.unavailable_reason &&
    status.service_status === "Running" &&
    (!serviceStatus || serviceStatus === "Running"),
  )
  const restoreUnavailableReason = canBackup
    ? statusError ||
      (status
        ? status.unavailable_reason ||
          (!status.export_supported ? t("This backend or configuration cannot export a RustFS backup bundle.") : null)
        : null)
    : null
  const statusKnownUnavailable = Boolean(
    statusLoading ||
    statusError ||
    !capabilities?.validateRestore ||
    (canBackup && capabilities.status && (!status || restoreUnavailableReason)),
  )
  const restoreExecutionBlocked = statusKnownUnavailable || !capabilities?.restore || serviceRunning
  // Abort uses the persisted target and needs neither an exportable backend nor the backup KEK.
  const abortBlocked = statusLoading || !capabilities?.abortRestore || Boolean(statusError) || serviceRunning
  const mutationInFlight = creatingBackup || dryRunLoading || restoring || aborting

  const handleCreateBackup = async () => {
    if (!backupAvailable || creatingBackup || dryRunLoading || restoring || aborting || backupIdInvalid) return
    const sessionId = sessionRef.current
    setCreatingBackup(true)
    setBackupError(null)
    try {
      const allowed = await checkAction("kms:Backup")
      if (sessionId !== sessionRef.current) return
      if (!allowed || !access.current.canBackup) throw new Error(t("Access Denied"))
      const result = await createKmsLocalBackup(trimmedBackupId || undefined)
      if (sessionId !== sessionRef.current) return
      setBackupResult(result)
      message.success(t("KMS backup created"))
      void loadBackupStatus()
    } catch (error) {
      if (sessionId !== sessionRef.current) return
      const description = (error as Error).message || t("Failed to create KMS backup")
      setBackupError(description)
      message.error(description)
    } finally {
      if (sessionId === sessionRef.current) setCreatingBackup(false)
    }
  }

  const handleDryRun = async () => {
    if (
      !canRestore ||
      dryRunLoading ||
      aborting ||
      creatingBackup ||
      restoring ||
      !trimmedBundle ||
      bundleInvalid ||
      generationInvalid ||
      statusKnownUnavailable
    )
      return
    const requestId = ++dryRunRequestRef.current
    setDryRunLoading(true)
    setDryRunError(null)
    setDryRunResult(null)
    setRestoreResult(null)
    try {
      if (!(await checkAction("kms:Restore")) || !access.current.canRestore) throw new Error(t("Access Denied"))
      if (requestId !== dryRunRequestRef.current) return
      const request = buildKmsLocalRestoreDryRunRequest(trimmedBundle, parsedGeneration.generation)
      const response = await dryRunKmsLocalRestore(request)
      if (requestId !== dryRunRequestRef.current) return
      setDryRunResult({ request, response })
    } catch (error) {
      if (requestId !== dryRunRequestRef.current) return
      const description = (error as Error).message || t("Failed to preview KMS restore")
      setDryRunError(description)
      message.error(description)
    } finally {
      if (requestId === dryRunRequestRef.current) setDryRunLoading(false)
    }
  }

  const expectedBackupId = dryRunResult?.response.report.backup_id ?? ""
  const comparison = dryRunResult?.response.config_comparison ?? null
  const restorePermitted = dryRunResult?.response.plan_id
    ? kmsLocalRestorePermitted(dryRunResult.response.report)
    : false
  const restoreConfirmationValid =
    Boolean(dryRunResult) &&
    restorePermitted &&
    expectedBackupId.length > 0 &&
    confirmBackupId === expectedBackupId &&
    confirmConflictPolicy === RESTORE_CONFLICT_POLICY

  const openRestoreDialog = () => {
    if (
      !dryRunResult ||
      !restorePermitted ||
      !canRestore ||
      restoreExecutionBlocked ||
      creatingBackup ||
      restoring ||
      aborting
    )
      return
    setConfirmBackupId("")
    setConfirmConflictPolicy("")
    setRestoreError(null)
    setRestoreDialogOpen(true)
  }

  const handleRestore = async () => {
    if (
      !dryRunResult?.response.plan_id ||
      !canRestore ||
      creatingBackup ||
      restoring ||
      aborting ||
      !restoreConfirmationValid ||
      restoreExecutionBlocked
    )
      return
    const requestVersion = dryRunRequestRef.current
    const sessionId = sessionRef.current
    setRestoring(true)
    setRestoreError(null)
    try {
      const allowed = await checkAction("kms:Restore")
      if (sessionId !== sessionRef.current) return
      if (!allowed || !access.current.canRestore) throw new Error(t("Access Denied"))
      if (requestVersion !== dryRunRequestRef.current) return
      const result = await restoreLocalKms({
        ...dryRunResult.request,
        plan_id: dryRunResult.response.plan_id,
        confirm_backup_id: confirmBackupId,
        confirm_conflict_policy: RESTORE_CONFLICT_POLICY,
      })
      if (sessionId !== sessionRef.current) return
      setRestoreResult(result)
      setDryRunResult(null)
      setRestoreDialogOpen(false)
      message.success(t("KMS restore completed"))
      void loadBackupStatus()
      void onRestoreComplete?.()
    } catch (error) {
      if (sessionId !== sessionRef.current) return
      const description = (error as Error).message || t("Failed to restore KMS")
      const status = (error as { status?: number })?.status
      if (status === 409 || status === 412) {
        clearDryRunState()
        setDryRunError(description)
      } else {
        setRestoreError(description)
      }
      message.error(description)
    } finally {
      if (sessionId === sessionRef.current) setRestoring(false)
    }
  }

  const configuredTargetKeyDir = status?.target_key_dir ?? targetKeyDir ?? ""
  const abortDirectoryMismatch = Boolean(
    configuredTargetKeyDir && confirmTargetKeyDir.length > 0 && confirmTargetKeyDir !== configuredTargetKeyDir,
  )
  const abortConfirmationValid = configuredTargetKeyDir
    ? confirmTargetKeyDir === configuredTargetKeyDir
    : confirmTargetKeyDir.trim().length > 0

  const handleAbort = async () => {
    if (
      !canRestore ||
      aborting ||
      creatingBackup ||
      dryRunLoading ||
      restoring ||
      !abortConfirmationValid ||
      abortBlocked
    )
      return
    const sessionId = sessionRef.current
    setAborting(true)
    setAbortError(null)
    try {
      const allowed = await checkAction("kms:Restore")
      if (sessionId !== sessionRef.current) return
      if (!allowed || !access.current.canRestore) throw new Error(t("Access Denied"))
      const result = await abortKmsLocalRestore(confirmTargetKeyDir)
      if (sessionId !== sessionRef.current) return
      clearDryRunState()
      setAbortResult(result)
      setConfirmTargetKeyDir("")
      message.success(t("KMS restore aborted"))
      void loadBackupStatus()
      void onRestoreComplete?.()
    } catch (error) {
      if (sessionId !== sessionRef.current) return
      const description = (error as Error).message || t("Failed to abort KMS restore")
      setAbortError(description)
      message.error(description)
    } finally {
      if (sessionId === sessionRef.current) setAborting(false)
    }
  }

  const refresh = () => {
    onRefreshWorkflows?.()
    void loadBackupStatus()
  }

  if (!canBackup && !canRestore) return null

  return (
    <>
      <Card className="shadow-none">
        <CardHeader className="gap-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <h2 className="text-base font-semibold sm:text-lg">{t("KMS Backup & Restore")}</h2>
              <CardDescription>
                {t("Export the local KMS key store into an encrypted backup bundle and restore it after a loss.")}
              </CardDescription>
            </div>
            {canBackup || statusError || onRefreshWorkflows ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={statusLoading || mutationInFlight}
                onClick={refresh}
              >
                {statusLoading ? <Spinner className="size-4" /> : <RiRefreshLine className="size-4" aria-hidden />}
                {t("Refresh")}
              </Button>
            ) : null}
          </div>
          {renderWorkflowSelector?.(statusLoading || mutationInFlight || restoreDialogOpen)}
        </CardHeader>
        <CardContent className="space-y-6">
          {canBackup ? (
            <section className="space-y-3" aria-label={t("Backup Status")}>
              <h3 className="text-sm font-medium">{t("Backup Status")}</h3>
              {statusError ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("Failed to load KMS backup status")}</AlertTitle>
                  <AlertDescription>{statusError}</AlertDescription>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="mt-3"
                    disabled={statusLoading || mutationInFlight}
                    onClick={refresh}
                  >
                    {t("Refresh")}
                  </Button>
                </Alert>
              ) : statusLoading ? (
                <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground" role="status">
                  <Spinner className="size-4" />
                  {t("Loading backup status…")}
                </div>
              ) : status ? (
                <>
                  <dl className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Service status")}</dt>
                      <dd className="break-all text-sm font-medium" dir="ltr">
                        {status.service_status || "-"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Backend")}</dt>
                      <dd className="break-all text-sm font-medium" dir="ltr">
                        {status.backend || t("Not configured")}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Backup responsibility")}</dt>
                      <dd className="break-all text-sm font-medium">{t(responsibilityLabel(status.responsibility))}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Export supported")}</dt>
                      <dd className="text-sm font-medium">{formatBoolean(status.export_supported, t)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Backup root")}</dt>
                      <dd className="break-all text-sm font-medium" dir="ltr">
                        {status.backup_root || t("Not configured")}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Backup encryption key")}</dt>
                      <dd className="break-all text-sm font-medium" dir="ltr">
                        {status.backup_kek_configured
                          ? `${status.backup_kek_id ?? "-"} (v${status.backup_kek_version ?? "-"})`
                          : t("Not configured")}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Deployment identity")}</dt>
                      <dd className="break-all text-sm font-medium" dir="ltr">
                        {status.deployment_identity || "-"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">{t("Target key directory")}</dt>
                      <dd className="break-all text-sm font-medium" dir="ltr">
                        {status.target_key_dir || "-"}
                      </dd>
                    </div>
                  </dl>
                  {status.unavailable_reason ? (
                    <Alert variant="destructive">
                      <AlertTitle>{t("Backup unavailable")}</AlertTitle>
                      <AlertDescription>{status.unavailable_reason}</AlertDescription>
                    </Alert>
                  ) : status.export_supported === false ? (
                    <Alert>
                      <AlertTitle>{t("Backup unavailable")}</AlertTitle>
                      <AlertDescription>
                        {t("This backend or configuration cannot export a RustFS backup bundle.")}
                      </AlertDescription>
                    </Alert>
                  ) : !serviceRunning ? (
                    <Alert>
                      <AlertTitle>{t("Backup unavailable")}</AlertTitle>
                      <AlertDescription>{t("Start KMS to make SSE and key management available.")}</AlertDescription>
                    </Alert>
                  ) : null}
                </>
              ) : null}
            </section>
          ) : null}

          {canBackup ? (
            <section className="space-y-3 border-t pt-6" aria-label={t("Create Backup")}>
              <h3 className="text-sm font-medium">{t("Create Backup")}</h3>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="kms-backup-id">{t("Backup ID (optional)")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="kms-backup-id"
                      name="kms-backup-id"
                      value={backupId}
                      onChange={(event) => {
                        setBackupId(event.target.value)
                        setBackupError(null)
                      }}
                      autoComplete="off"
                      spellCheck={false}
                      dir="ltr"
                      placeholder={t("Generated automatically when omitted")}
                      disabled={creatingBackup}
                      aria-invalid={backupIdInvalid}
                      aria-describedby="kms-backup-id-help"
                    />
                  </FieldContent>
                  <FieldDescription
                    id="kms-backup-id-help"
                    role={backupIdInvalid ? "alert" : undefined}
                    className={backupIdInvalid ? "text-destructive" : undefined}
                  >
                    {backupIdInvalid
                      ? t("Use 1–128 letters, digits, dots, dashes, or underscores and do not start with a dot.")
                      : t("A single bundle name used as the backup ID. Leave blank to generate one.")}
                  </FieldDescription>
                </Field>
              </FieldGroup>
              {backupError ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("Failed to create KMS backup")}</AlertTitle>
                  <AlertDescription>{backupError}</AlertDescription>
                </Alert>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => void handleCreateBackup()}
                  disabled={
                    !backupAvailable || creatingBackup || dryRunLoading || restoring || aborting || backupIdInvalid
                  }
                >
                  {creatingBackup ? <Spinner className="size-4" /> : null}
                  {t("Create Backup")}
                </Button>
              </div>
              {backupResult ? (
                <div className="space-y-2 border-t pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-medium">{t("Backup Created")}</h4>
                    <Badge variant="secondary" className="break-all" dir="ltr">
                      {backupResult.backup_id}
                    </Badge>
                  </div>
                  <dl className="grid gap-2 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground">{t("Snapshot generation")}</dt>
                      <dd className="break-all" dir="ltr">
                        {String(backupResult.snapshot_generation)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Artifacts")}</dt>
                      <dd>{backupResult.artifact_count}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Deployment identity")}</dt>
                      <dd className="break-all" dir="ltr">
                        {backupResult.deployment_identity}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Backup encryption key")}</dt>
                      <dd className="break-all" dir="ltr">
                        {backupResult.backup_kek_id} (v{backupResult.backup_kek_version})
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-muted-foreground">{t("Manifest digest")}</dt>
                      <dd className="break-all font-mono" dir="ltr">
                        {backupResult.manifest_digest}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Sanitized configuration included")}</dt>
                      <dd>{formatBoolean(backupResult.sanitized_config_included, t)}</dd>
                    </div>
                  </dl>
                </div>
              ) : null}
            </section>
          ) : null}

          {canRestore ? (
            <section className="space-y-3 border-t pt-6" aria-label={t("Restore from Backup")}>
              <div className="space-y-1">
                <h3 className="text-sm font-medium">{t("Restore from Backup")}</h3>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Preview a backup bundle before restoring. Restoring writes the local key directory, so KMS must be stopped first.",
                  )}
                </p>
              </div>
              {statusError || (canBackup && restoreUnavailableReason) ? (
                <Alert variant={statusError ? "destructive" : undefined}>
                  <AlertTitle>{t("Restore unavailable")}</AlertTitle>
                  <AlertDescription>{statusError || restoreUnavailableReason}</AlertDescription>
                </Alert>
              ) : serviceRunning ? (
                <Alert>
                  <AlertTitle>{t("Restore unavailable")}</AlertTitle>
                  <AlertDescription>{t("Stop the KMS service before restoring a backup bundle.")}</AlertDescription>
                </Alert>
              ) : null}
              <FieldGroup className="grid gap-4 lg:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="kms-restore-bundle">{t("Backup bundle")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="kms-restore-bundle"
                      name="kms-restore-bundle"
                      value={bundleInput}
                      onChange={(event) => {
                        setBundleInput(event.target.value)
                        clearDryRunState()
                      }}
                      autoComplete="off"
                      spellCheck={false}
                      dir="ltr"
                      placeholder={t("Bundle directory name")}
                      disabled={dryRunLoading || restoring}
                      aria-invalid={bundleInvalid}
                      aria-describedby="kms-restore-bundle-help"
                    />
                  </FieldContent>
                  <FieldDescription
                    id="kms-restore-bundle-help"
                    role={bundleInvalid ? "alert" : undefined}
                    className={bundleInvalid ? "text-destructive" : undefined}
                  >
                    {bundleInvalid
                      ? t("Use 1–128 letters, digits, dots, dashes, or underscores and do not start with a dot.")
                      : t("The backup ID or bundle directory name to restore.")}
                  </FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="kms-restore-generation">{t("Observed generation (optional)")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="kms-restore-generation"
                      name="kms-restore-generation"
                      value={generationInput}
                      onChange={(event) => {
                        setGenerationInput(event.target.value)
                        clearDryRunState()
                      }}
                      inputMode="numeric"
                      autoComplete="off"
                      spellCheck={false}
                      dir="ltr"
                      placeholder="0"
                      disabled={dryRunLoading || restoring}
                      aria-invalid={generationInvalid}
                      aria-describedby="kms-restore-generation-help"
                    />
                  </FieldContent>
                  <FieldDescription
                    id="kms-restore-generation-help"
                    role={generationInvalid ? "alert" : undefined}
                    className={generationInvalid ? "text-destructive" : undefined}
                  >
                    {generationInvalid
                      ? t("Enter a non-negative snapshot generation.")
                      : t("Highest snapshot generation already observed by the target, when tracked.")}
                  </FieldDescription>
                </Field>
              </FieldGroup>
              {dryRunError ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("Failed to preview KMS restore")}</AlertTitle>
                  <AlertDescription>{dryRunError}</AlertDescription>
                </Alert>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleDryRun()}
                  disabled={
                    !canRestore ||
                    dryRunLoading ||
                    creatingBackup ||
                    aborting ||
                    restoring ||
                    statusKnownUnavailable ||
                    !trimmedBundle ||
                    bundleInvalid ||
                    generationInvalid
                  }
                >
                  {dryRunLoading ? <Spinner className="size-4" /> : null}
                  {t("Preview Restore")}
                </Button>
              </div>

              {dryRunResult ? (
                <div className="space-y-4">
                  <Alert variant={restorePermitted ? undefined : "destructive"}>
                    <AlertTitle>
                      {restorePermitted ? t("Restore preflight found no issues") : t("Restore preflight found issues")}
                    </AlertTitle>
                    <AlertDescription>
                      <span className="block">{t("Preflight writes nothing to the KMS key store.")}</span>
                      <span className="mt-2 block break-all">
                        {t("Backup ID")}: <span dir="ltr">{dryRunResult.response.report.backup_id}</span>
                      </span>
                      <span className="mt-1 block break-all">
                        {t("Target deployment identity")}:{" "}
                        <span dir="ltr">{dryRunResult.response.report.target_deployment_identity}</span>
                      </span>
                    </AlertDescription>
                  </Alert>

                  {dryRunResult.response.report.blockers.length > 0 ? (
                    <div className="space-y-2">
                      <h4 className="text-sm font-medium">{t("Blockers")}</h4>
                      <ul className="space-y-2">
                        {dryRunResult.response.report.blockers.map((blocker, index) => (
                          <li key={`${blocker.code}-${index}`} className="border-s-2 border-destructive ps-3 text-sm">
                            <p className="break-all font-mono text-xs" dir="ltr">
                              {blocker.code}
                            </p>
                            <p className="break-words text-xs text-muted-foreground">{blocker.detail}</p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {dryRunResult.response.report.conflicts.length > 0 ? (
                    <div className="space-y-2">
                      <h4 className="text-sm font-medium">{t("Conflicts")}</h4>
                      <ul className="space-y-2">
                        {dryRunResult.response.report.conflicts.map((conflict, index) => (
                          <li
                            key={`${conflict.key_id}-${conflict.kind}-${index}`}
                            className="border-s-2 border-muted ps-3 text-sm"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="break-all font-medium" dir="ltr">
                                {conflict.key_id}
                              </span>
                              <Badge variant="outline">{conflict.kind}</Badge>
                            </div>
                            <p className="mt-1 break-words text-xs text-muted-foreground">{conflict.detail}</p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {dryRunResult.response.report.external_mismatches.length > 0 ? (
                    <div className="space-y-2">
                      <h4 className="text-sm font-medium">{t("External dependency mismatches")}</h4>
                      <ul className="space-y-2">
                        {dryRunResult.response.report.external_mismatches.map((mismatch, index) => (
                          <li
                            key={`${mismatch.dependency}-${index}`}
                            className="border-s-2 border-destructive ps-3 text-sm"
                          >
                            <p className="break-all font-medium">{mismatch.dependency}</p>
                            <p className="break-words text-xs text-muted-foreground">
                              {t("Expected")}: <span dir="ltr">{mismatch.expected}</span> · {t("Observed")}:{" "}
                              <span dir="ltr">{mismatch.observed}</span>
                            </p>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {comparison ? (
                    <div className="space-y-2">
                      <h4 className="text-sm font-medium">{t("Configuration Comparison")}</h4>
                      <p className="text-xs text-muted-foreground">
                        {comparison.identical
                          ? t("The bundle's sanitized configuration matches the running configuration.")
                          : t(
                              "The bundle's sanitized configuration differs from the running configuration. Restore never applies configuration changes.",
                            )}
                      </p>
                      {!comparison.identical ? (
                        <dl className="space-y-3 text-xs">
                          <ComparisonRow
                            label={t("Format version")}
                            bundle={comparison.bundle.format_version}
                            current={comparison.current.format_version}
                          />
                          <ComparisonRow
                            label={t("Backend")}
                            bundle={comparison.bundle.backend}
                            current={comparison.current.backend}
                          />
                          <ComparisonRow
                            label={t("Allow insecure development defaults")}
                            bundle={formatBoolean(comparison.bundle.allow_insecure_dev_defaults, t)}
                            current={formatBoolean(comparison.current.allow_insecure_dev_defaults, t)}
                          />
                          <ComparisonRow
                            label={t("Default key")}
                            bundle={comparison.bundle.default_key_id || t("Not set")}
                            current={comparison.current.default_key_id || t("Not set")}
                          />
                          <ComparisonRow
                            label={t("Timeout (seconds)")}
                            bundle={comparison.bundle.timeout_secs}
                            current={comparison.current.timeout_secs}
                          />
                          <ComparisonRow
                            label={t("Retry attempts")}
                            bundle={comparison.bundle.retry_attempts}
                            current={comparison.current.retry_attempts}
                          />
                          <ComparisonRow
                            label={t("Cache enabled")}
                            bundle={formatBoolean(comparison.bundle.enable_cache, t)}
                            current={formatBoolean(comparison.current.enable_cache, t)}
                          />
                          <ComparisonRow
                            label={t("Backend reference")}
                            bundle={
                              <pre className="whitespace-pre-wrap break-all font-mono text-xs" dir="ltr">
                                {JSON.stringify(comparison.bundle.backend_reference, null, 2)}
                              </pre>
                            }
                            current={
                              <pre className="whitespace-pre-wrap break-all font-mono text-xs" dir="ltr">
                                {JSON.stringify(comparison.current.backend_reference, null, 2)}
                              </pre>
                            }
                          />
                        </dl>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={openRestoreDialog}
                      disabled={
                        !canRestore ||
                        dryRunLoading ||
                        creatingBackup ||
                        !restorePermitted ||
                        restoring ||
                        aborting ||
                        restoreExecutionBlocked
                      }
                    >
                      {t("Restore from Bundle")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {restoreResult ? (
                <div className="space-y-2 border-t pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-medium">{t("Restore Completed")}</h4>
                    <Badge variant="secondary" className="break-all" dir="ltr">
                      {restoreResult.backup_id}
                    </Badge>
                  </div>
                  <dl className="grid gap-2 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground">{t("Snapshot generation")}</dt>
                      <dd className="break-all">{String(restoreResult.snapshot_generation)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Salt restored")}</dt>
                      <dd>{formatBoolean(restoreResult.salt_restored, t)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Resumed interrupted restore")}</dt>
                      <dd>{formatBoolean(restoreResult.resumed, t)}</dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-muted-foreground">{t("Restored key IDs")}</dt>
                      <dd className="break-all" dir="ltr">
                        {restoreResult.restored_key_ids.join(", ") || t("None")}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : null}
            </section>
          ) : null}

          {canRestore ? (
            <section className="space-y-3 border-t pt-6" aria-label={t("Abort Interrupted Restore")}>
              <div className="space-y-1">
                <h3 className="text-sm font-medium">{t("Abort Interrupted Restore")}</h3>
                <p className="text-xs text-muted-foreground">
                  {t(
                    "Takes back an interrupted restore by rolling the target key directory back to its pre-restore state.",
                  )}
                </p>
              </div>
              {configuredTargetKeyDir ? (
                <p className="break-all text-xs text-muted-foreground">
                  {t("Configured target key directory")}:{" "}
                  <span className="font-mono text-foreground" dir="ltr">
                    {configuredTargetKeyDir}
                  </span>
                </p>
              ) : null}
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="kms-restore-confirm-target-dir">{t("Target key directory")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="kms-restore-confirm-target-dir"
                      name="kms-restore-confirm-target-dir"
                      value={confirmTargetKeyDir}
                      onChange={(event) => {
                        setConfirmTargetKeyDir(event.target.value)
                        setAbortError(null)
                        setAbortResult(null)
                      }}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t("Type the configured target key directory to confirm")}
                      disabled={aborting || creatingBackup}
                      dir="ltr"
                      aria-invalid={abortDirectoryMismatch}
                      aria-describedby="kms-restore-target-dir-help"
                    />
                  </FieldContent>
                  <FieldDescription
                    id="kms-restore-target-dir-help"
                    className={abortDirectoryMismatch ? "text-destructive" : undefined}
                    role={abortDirectoryMismatch ? "alert" : undefined}
                  >
                    {configuredTargetKeyDir
                      ? t("Type the exact target key directory reported by the backup status to confirm the abort.")
                      : t("Type the configured target key directory to confirm")}
                  </FieldDescription>
                </Field>
              </FieldGroup>
              {abortError ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("Failed to abort KMS restore")}</AlertTitle>
                  <AlertDescription>{abortError}</AlertDescription>
                </Alert>
              ) : null}
              {abortResult ? (
                <Alert>
                  <AlertTitle>{t("Restore aborted")}</AlertTitle>
                  <AlertDescription className="break-all" dir="ltr">
                    {abortResult.target_key_dir}
                  </AlertDescription>
                </Alert>
              ) : null}
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => void handleAbort()}
                  disabled={
                    !canRestore ||
                    aborting ||
                    creatingBackup ||
                    dryRunLoading ||
                    restoring ||
                    !abortConfirmationValid ||
                    abortBlocked
                  }
                >
                  {aborting ? <Spinner className="size-4" /> : null}
                  {t("Abort Restore")}
                </Button>
              </div>
            </section>
          ) : null}
        </CardContent>
      </Card>

      <AlertDialog
        open={restoreDialogOpen}
        onOpenChange={(open) => {
          if (!open && !restoring) setRestoreDialogOpen(false)
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Confirm KMS Restore")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(
                "Restoring from this bundle writes the local KMS key directory. Review the preflight report and confirm both values before continuing.",
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto pe-1">
            <p className="break-all text-xs text-muted-foreground">
              {t("Backup ID")}:{" "}
              <span className="font-mono text-foreground" dir="ltr">
                {expectedBackupId}
              </span>
            </p>
            <p className="break-all text-xs text-muted-foreground">
              {t("Target deployment identity")}:{" "}
              <span className="font-mono text-foreground" dir="ltr">
                {dryRunResult?.response.report.target_deployment_identity ?? "-"}
              </span>
            </p>
            {configuredTargetKeyDir ? (
              <p className="break-all text-xs text-muted-foreground">
                {t("Target key directory")}:{" "}
                <span className="font-mono text-foreground" dir="ltr">
                  {configuredTargetKeyDir}
                </span>
              </p>
            ) : null}
            <Field>
              <FieldLabel htmlFor="kms-restore-confirm-backup-id">{t("Type the backup ID to confirm")}</FieldLabel>
              <FieldContent>
                <Input
                  id="kms-restore-confirm-backup-id"
                  name="kms-restore-confirm-backup-id"
                  value={confirmBackupId}
                  onChange={(event) => setConfirmBackupId(event.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                  disabled={restoring}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="kms-restore-conflict-policy">{t("Conflict policy")}</FieldLabel>
              <FieldContent>
                <NativeSelect
                  id="kms-restore-conflict-policy"
                  name="kms-restore-conflict-policy"
                  value={confirmConflictPolicy}
                  onChange={(event) => setConfirmConflictPolicy(event.target.value)}
                  disabled={restoring}
                  aria-describedby="kms-restore-conflict-policy-help"
                  className="w-full"
                >
                  <NativeSelectOption value="">{t("Select a conflict policy")}</NativeSelectOption>
                  <NativeSelectOption value="restore-into-empty-target">
                    {t("Restore into an empty target")}
                  </NativeSelectOption>
                </NativeSelect>
              </FieldContent>
              <FieldDescription id="kms-restore-conflict-policy-help">
                {t("Restore only writes when the target key directory is empty.")}
              </FieldDescription>
            </Field>
            {restoreError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Failed to restore KMS")}</AlertTitle>
                <AlertDescription>{restoreError}</AlertDescription>
              </Alert>
            ) : null}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={restoring}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleRestore()}
              disabled={
                !canRestore ||
                creatingBackup ||
                restoring ||
                aborting ||
                !restorePermitted ||
                !restoreConfirmationValid ||
                restoreExecutionBlocked
              }
              className={DANGER_BUTTON_CLASS}
            >
              {restoring ? <Spinner className="size-4" /> : null}
              {t("Restore KMS")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
