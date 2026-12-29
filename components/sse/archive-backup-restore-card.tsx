"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiCloseLine, RiDownload2Line, RiRefreshLine } from "@remixicon/react"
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
import { UploadZone } from "@/components/upload-zone"
import { useSSE } from "@/hooks/use-sse"
import { KmsRestoreUnconfirmed } from "@/lib/admin-kms-backup"
import { exportFile } from "@/lib/export-file"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"
import {
  isValidKmsBundleName,
  KMS_BACKUP_ARCHIVE_MAX_BYTES,
  kmsRestorePermitted,
  parseKmsObservedGeneration,
  parseKmsRestoreId,
} from "@/lib/sse/kms-backup"
import type {
  KmsBackupCapabilities,
  KmsBackupReadinessState,
  KmsBackupResponse,
  KmsBackupStatusResponse,
  KmsRestoreAbortResponse,
  KmsRestoreOperation,
  KmsRestoreValidationResult,
} from "@/types/kms"

const RESTORE_CONFLICT_POLICY = "RESTORE_INTO_EMPTY_TARGET" as const

export interface KmsBackupRestoreCardProps {
  renderWorkflowSelector?: (blocked: boolean) => React.ReactNode
  onRefreshWorkflows?: () => void
  statusKey?: string
  configKey?: string
  serviceStatus?: "NotConfigured" | "Configured" | "Running" | "Error"
  targetKeyDir?: string
  onRestoreComplete?: () => Promise<void> | void
}

function readinessLabel(state: KmsBackupReadinessState): string {
  switch (state) {
    case "READY":
      return "Ready"
    case "NOT_CONFIGURED":
      return "Not configured"
    case "UNSUPPORTED":
      return "Unsupported"
    case "UNAVAILABLE":
      return "Unavailable"
  }
}

function operationStateLabel(state: KmsRestoreOperation["state"]): string {
  switch (state) {
    case "SUCCEEDED":
      return "Completed Status"
    case "PARTIAL":
      return "Incomplete"
    case "FAILED":
      return "Failed Status"
    case "CANCELLED":
      return "Canceled"
    case "UNKNOWN":
      return "Unknown"
  }
}

function downloadBackupArchive(result: KmsBackupResponse) {
  const fileName = `${result.backup_id}.zip`
  exportFile(
    {
      data: result.archive,
      headers: {
        "content-type": "application/zip",
        filename: encodeURIComponent(fileName),
      },
    },
    fileName,
  )
}

export function KmsArchiveBackupRestoreCard({
  statusKey,
  configKey,
  serviceStatus,
  targetKeyDir,
  onRestoreComplete,
  renderWorkflowSelector,
  onRefreshWorkflows,
}: KmsBackupRestoreCardProps = {}) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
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
    getKmsBackupCapabilities,
    getKmsBackupStatus,
    createKmsBackup,
    validateKmsRestore,
    restoreKms,
    getKmsRestoreOperation,
    abortKmsRestore,
  } = useSSE()

  const [capabilities, setCapabilities] = React.useState<KmsBackupCapabilities | null>(null)
  const [status, setStatus] = React.useState<KmsBackupStatusResponse | null>(null)
  const [statusLoading, setStatusLoading] = React.useState(false)
  const [statusError, setStatusError] = React.useState<string | null>(null)
  const sessionRef = React.useRef(0)
  const hasMountedSessionRef = React.useRef(false)
  const statusRequestRef = React.useRef(0)
  const validationRequestRef = React.useRef(0)
  const serviceStatusRef = React.useRef(serviceStatus)
  const previousStateRef = React.useRef<{ readiness?: KmsBackupReadinessState; serviceStatus?: string } | null>(null)

  const [backupId, setBackupId] = React.useState("")
  const [creatingBackup, setCreatingBackup] = React.useState(false)
  const [backupResult, setBackupResult] = React.useState<KmsBackupResponse | null>(null)
  const [backupError, setBackupError] = React.useState<string | null>(null)

  const [selectedFile, setSelectedFile] = React.useState<File | null>(null)
  const [uploadError, setUploadError] = React.useState<"type" | "size" | null>(null)
  const [generationInput, setGenerationInput] = React.useState("")
  const [validating, setValidating] = React.useState(false)
  const [validationResult, setValidationResult] = React.useState<KmsRestoreValidationResult | null>(null)
  const [validationError, setValidationError] = React.useState<string | null>(null)

  const [restoreDialogOpen, setRestoreDialogOpen] = React.useState(false)
  const [confirmBackupId, setConfirmBackupId] = React.useState("")
  const [confirmConflictPolicy, setConfirmConflictPolicy] = React.useState("")
  const [restoring, setRestoring] = React.useState(false)
  const [restoreError, setRestoreError] = React.useState<string | null>(null)
  const [restoreOperation, setRestoreOperation] = React.useState<KmsRestoreOperation | null>(null)
  const [pending, setPending] = React.useState<{ request: KmsRestoreUnconfirmed; missing: boolean } | null>(null)
  const unconfirmedRestore = pending?.request
  const [checkingUnconfirmed, setCheckingUnconfirmed] = React.useState(false)

  const [abortIdInput, setAbortIdInput] = React.useState("")
  const [checkingAbortTarget, setCheckingAbortTarget] = React.useState(false)
  const [abortTarget, setAbortTarget] = React.useState<KmsRestoreOperation | null>(null)
  const [confirmTargetKeyDir, setConfirmTargetKeyDir] = React.useState("")
  const [aborting, setAborting] = React.useState(false)
  const [abortError, setAbortError] = React.useState<string | null>(null)
  const [abortResult, setAbortResult] = React.useState<KmsRestoreAbortResponse | null>(null)

  const clearPreflightState = React.useCallback(() => {
    validationRequestRef.current += 1
    setValidating(false)
    setValidationResult(null)
    setValidationError(null)
    setRestoreError(null)
    setRestoreDialogOpen(false)
    setConfirmBackupId("")
    setConfirmConflictPolicy("")
  }, [])

  const clearValidationState = React.useCallback(() => {
    clearPreflightState()
    setRestoreOperation(null)
  }, [clearPreflightState])

  const applyRestoreOperation = React.useCallback(
    (operation: KmsRestoreOperation) => {
      setRestoreError(null)
      setRestoreOperation(operation)
      if (operation.state === "UNKNOWN") setAbortIdInput(operation.operation)
      if (operation.state !== "UNKNOWN") {
        setPending(null)
      }
      if (operation.state === "PARTIAL" && operation.etag) {
        setAbortIdInput(operation.operation)
        setAbortTarget(operation)
        setAbortError(null)
        setAbortResult(null)
      }
      if (operation.state === "SUCCEEDED") {
        message.success(t("KMS restore completed"))
      }
      if (operation.state === "SUCCEEDED" || operation.state === "PARTIAL" || operation.state === "CANCELLED") {
        void onRestoreComplete?.()
      }
    },
    [message, onRestoreComplete, t],
  )

  React.useEffect(() => {
    if (hasMountedSessionRef.current) {
      sessionRef.current += 1
      setBackupId("")
      setGenerationInput("")
      statusRequestRef.current += 1
      previousStateRef.current = null
      clearPreflightState()
      setCreatingBackup(false)
      setBackupResult(null)
      setBackupError(null)
      setSelectedFile(null)
      setUploadError(null)
      setRestoring(false)
      setRestoreOperation(null)
      setPending(null)
      setCheckingUnconfirmed(false)
      setAbortIdInput("")
      setCheckingAbortTarget(false)
      setAbortTarget(null)
      setConfirmTargetKeyDir("")
      setAborting(false)
      setAbortError(null)
      setAbortResult(null)
    } else {
      hasMountedSessionRef.current = true
    }
    return () => {
      sessionRef.current += 1
    }
  }, [
    abortKmsRestore,
    clearPreflightState,
    createKmsBackup,
    getKmsBackupCapabilities,
    getKmsBackupStatus,
    getKmsRestoreOperation,
    restoreKms,
    validateKmsRestore,
  ])

  React.useEffect(() => {
    const previousServiceStatus = serviceStatusRef.current
    serviceStatusRef.current = serviceStatus
    if (previousServiceStatus !== serviceStatus) {
      clearPreflightState()
    }
  }, [serviceStatus, clearPreflightState])

  const loadBackupState = React.useCallback(async () => {
    if (!canBackup && !canRestore) return null
    const requestId = ++statusRequestRef.current
    setStatusLoading(true)
    setStatusError(null)
    try {
      const offer = await getKmsBackupCapabilities()
      if (requestId !== statusRequestRef.current) return null
      setCapabilities(offer)
      let nextStatus: KmsBackupStatusResponse | null = null
      if (canBackup && offer.status) {
        nextStatus = await getKmsBackupStatus()
        if (requestId !== statusRequestRef.current) return null
      }
      const currentServiceStatus = serviceStatusRef.current
      const previous = previousStateRef.current
      if (previous && (previous.readiness !== nextStatus?.state || previous.serviceStatus !== currentServiceStatus)) {
        clearPreflightState()
      }
      previousStateRef.current = { readiness: nextStatus?.state, serviceStatus: currentServiceStatus }
      setStatus(nextStatus)
      return nextStatus
    } catch (error) {
      if (requestId !== statusRequestRef.current) return null
      previousStateRef.current = null
      clearPreflightState()
      setCapabilities(null)
      setStatus(null)
      const description = (error as Error).message || t("Failed to load KMS backup status")
      setStatusError(description)
      return null
    } finally {
      if (requestId === statusRequestRef.current) setStatusLoading(false)
    }
  }, [canBackup, canRestore, clearPreflightState, getKmsBackupCapabilities, getKmsBackupStatus, t])

  const lastStatusKeyRef = React.useRef(statusKey)
  React.useEffect(() => {
    lastStatusKeyRef.current = statusKey
    if ((!canBackup && !canRestore) || !hasFetchedPolicy) {
      statusRequestRef.current += 1
      previousStateRef.current = null
      clearPreflightState()
      setCapabilities(null)
      setStatus(null)
      setStatusError(null)
      setStatusLoading(false)
      return
    }
    setStatusLoading(true)
    void loadBackupState()
    return () => {
      statusRequestRef.current += 1
    }
  }, [canBackup, canRestore, clearPreflightState, hasFetchedPolicy, loadBackupState, statusKey])

  const previousConfigKeyRef = React.useRef(configKey)
  React.useEffect(() => {
    const previousConfigKey = previousConfigKeyRef.current
    if (previousConfigKey === undefined || previousConfigKey === configKey) {
      previousConfigKeyRef.current = configKey
      return
    }
    previousConfigKeyRef.current = configKey
    clearPreflightState()
  }, [configKey, clearPreflightState])

  const zipLimitHint = t("Only ZIP files are supported, and file size should not exceed {size}", {
    size: formatBytes(KMS_BACKUP_ARCHIVE_MAX_BYTES),
  })

  const trimmedBackupId = backupId.trim()
  const backupIdInvalid = trimmedBackupId.length > 0 && !isValidKmsBundleName(trimmedBackupId)

  const parsedGeneration = parseKmsObservedGeneration(generationInput)
  const generationInvalid = parsedGeneration.invalid === true

  const mutationInFlight =
    creatingBackup || validating || restoring || checkingUnconfirmed || checkingAbortTarget || aborting
  const recoveryPending = Boolean(
    unconfirmedRestore || restoreOperation?.state === "UNKNOWN" || restoreOperation?.state === "PARTIAL",
  )
  const canDismiss = pending?.missing && !restoreOperation
  const readiness = status?.state
  const backupAvailable = Boolean(
    canBackup && capabilities?.backup && !statusLoading && !statusError && readiness === "READY",
  )
  const restoreBackendUnsupported = readiness === "NOT_CONFIGURED" || readiness === "UNSUPPORTED"
  const restoreUnavailableReason = statusError
    ? statusError
    : capabilities && !capabilities.validateRestore
      ? t("This backend or configuration cannot export a RustFS backup bundle.")
      : readiness === "UNSUPPORTED"
        ? t("This backend or configuration cannot export a RustFS backup bundle.")
        : readiness === "NOT_CONFIGURED"
          ? t("KMS server is not configured")
          : null
  const restoreBlockedByReadiness = Boolean(
    statusLoading ||
    statusError ||
    !capabilities ||
    !capabilities.validateRestore ||
    restoreBackendUnsupported ||
    recoveryPending,
  )
  const serviceRunning = serviceStatus === "Running" || readiness === "READY"
  const restoreExecutionBlocked = restoreBlockedByReadiness || !capabilities?.restore || serviceRunning

  const handleFileSelect = (file: File | null) => {
    if (mutationInFlight || recoveryPending) return
    clearValidationState()
    if (!file) {
      setSelectedFile(null)
      setUploadError(null)
      return
    }
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setSelectedFile(null)
      setUploadError("type")
      return
    }
    if (file.size <= 0 || file.size > KMS_BACKUP_ARCHIVE_MAX_BYTES) {
      setSelectedFile(null)
      setUploadError("size")
      return
    }
    setUploadError(null)
    setSelectedFile(file)
  }

  const handleCreateBackup = async () => {
    if (!backupAvailable || mutationInFlight || backupIdInvalid) return
    const sessionId = sessionRef.current
    setCreatingBackup(true)
    setBackupError(null)
    try {
      const allowed = await checkAction("kms:Backup")
      if (sessionId !== sessionRef.current) return
      if (!allowed || !access.current.canBackup) throw new Error(t("Access Denied"))
      const result = await createKmsBackup(trimmedBackupId || undefined)
      if (sessionId !== sessionRef.current) return
      setBackupResult(result)
      downloadBackupArchive(result)
      message.success(t("KMS backup created"))
      void loadBackupState()
    } catch (error) {
      if (sessionId !== sessionRef.current) return
      const description = (error as Error).message || t("Failed to create KMS backup")
      setBackupError(description)
      message.error(description)
    } finally {
      if (sessionId === sessionRef.current) setCreatingBackup(false)
    }
  }

  const handleValidateRestore = async () => {
    if (!canRestore || mutationInFlight || !selectedFile || generationInvalid || restoreBlockedByReadiness) return
    const sessionId = sessionRef.current
    const requestId = ++validationRequestRef.current
    setValidating(true)
    setValidationError(null)
    setValidationResult(null)
    setRestoreError(null)
    setRestoreOperation(null)
    setPending(null)
    try {
      const allowed = await checkAction("kms:Restore")
      if (sessionId !== sessionRef.current || requestId !== validationRequestRef.current) return
      if (!allowed || !access.current.canRestore) throw new Error(t("Access Denied"))
      const response = await validateKmsRestore(selectedFile, parsedGeneration.generation)
      if (sessionId !== sessionRef.current || requestId !== validationRequestRef.current) return
      setValidationResult(response)
    } catch (error) {
      if (sessionId !== sessionRef.current || requestId !== validationRequestRef.current) return
      const description = (error as Error).message || t("Failed to preview KMS restore")
      setValidationError(description)
      message.error(description)
    } finally {
      if (sessionId === sessionRef.current && requestId === validationRequestRef.current) setValidating(false)
    }
  }

  const validPlan = validationResult && kmsRestorePermitted(validationResult) ? validationResult : null
  const [planExpired, setPlanExpired] = React.useState(false)
  React.useEffect(() => {
    if (!validPlan) {
      setPlanExpired(false)
      return
    }
    const remainingMs = Date.parse(validPlan.expire_time) - Date.now()
    if (remainingMs <= 0) {
      setPlanExpired(true)
      return
    }
    setPlanExpired(false)
    const timer = setTimeout(() => setPlanExpired(true), Math.min(remainingMs, 0x7fffffff))
    return () => clearTimeout(timer)
  }, [validPlan])
  const expectedBackupId = validPlan?.backup_id ?? ""
  const restoreConfirmationValid =
    Boolean(validPlan) &&
    !planExpired &&
    expectedBackupId.length > 0 &&
    confirmBackupId === expectedBackupId &&
    confirmConflictPolicy === RESTORE_CONFLICT_POLICY

  const openRestoreDialog = () => {
    if (!validPlan || !canRestore || restoreExecutionBlocked || mutationInFlight) return
    if (Date.parse(validPlan.expire_time) <= Date.now()) {
      setPlanExpired(true)
      return
    }
    setConfirmBackupId("")
    setConfirmConflictPolicy("")
    setRestoreError(null)
    setRestoreDialogOpen(true)
  }

  const handleRestore = async () => {
    if (!validPlan || mutationInFlight || !restoreConfirmationValid || restoreExecutionBlocked) return
    if (Date.parse(validPlan.expire_time) <= Date.now()) {
      setPlanExpired(true)
      return
    }
    const sessionId = sessionRef.current
    const requestVersion = validationRequestRef.current
    setRestoring(true)
    setRestoreError(null)
    try {
      const allowed = await checkAction("kms:Restore")
      if (sessionId !== sessionRef.current || requestVersion !== validationRequestRef.current) return
      if (!allowed || !access.current.canRestore) throw new Error(t("Access Denied"))
      const operation = await restoreKms({
        upload: validPlan.upload,
        plan_id: validPlan.plan_id,
        expire_time: validPlan.expire_time,
        observed_generation: validPlan.observed_generation,
        confirm_backup_id: confirmBackupId,
        confirm_conflict_policy: RESTORE_CONFLICT_POLICY,
      })
      if (sessionId !== sessionRef.current) return
      setValidationResult(null)
      setSelectedFile(null)
      setRestoreDialogOpen(false)
      applyRestoreOperation(operation)
      void loadBackupState()
    } catch (error) {
      if (sessionId !== sessionRef.current) return
      if (error instanceof KmsRestoreUnconfirmed) {
        setValidationResult(null)
        setSelectedFile(null)
        setRestoreDialogOpen(false)
        setRestoreError(null)
        setPending({ request: error, missing: false })
        setAbortIdInput(error.operation)
        return
      }
      const description = (error as Error).message || t("Failed to restore KMS")
      setRestoreError(description)
      message.error(description)
    } finally {
      if (sessionId === sessionRef.current) setRestoring(false)
    }
  }

  const handleCheckUnconfirmedRestore = async () => {
    if (!unconfirmedRestore || mutationInFlight) return
    const sessionId = sessionRef.current
    setCheckingUnconfirmed(true)
    setPending({ request: unconfirmedRestore, missing: false })
    setRestoreError(null)
    try {
      const allowed = await checkAction("kms:Restore")
      if (sessionId !== sessionRef.current) return
      if (!allowed || !access.current.canRestore) throw new Error(t("Access Denied"))
      const operation = await unconfirmedRestore.check()
      if (sessionId !== sessionRef.current) return
      if (operation === null) {
        setPending({ request: unconfirmedRestore, missing: true })
        return
      }
      applyRestoreOperation(operation)
      void loadBackupState()
    } catch (error) {
      if (sessionId !== sessionRef.current) return
      const description = (error as Error).message || t("Failed to get data")
      setRestoreError(description)
      message.error(description)
    } finally {
      if (sessionId === sessionRef.current) setCheckingUnconfirmed(false)
    }
  }

  const parsedAbortRestoreId = parseKmsRestoreId(abortIdInput)
  const abortIdInvalid = abortIdInput.trim().length > 0 && parsedAbortRestoreId === null
  const abortCapabilityAvailable = Boolean(canRestore && capabilities?.abortRestore && !statusLoading && !statusError)

  const handleCheckAbortTarget = async () => {
    if (!abortCapabilityAvailable || !parsedAbortRestoreId || mutationInFlight) return
    if (unconfirmedRestore?.restoreId === parsedAbortRestoreId) return handleCheckUnconfirmedRestore()
    const sessionId = sessionRef.current
    setCheckingAbortTarget(true)
    setAbortError(null)
    setAbortResult(null)
    try {
      const allowed = await checkAction("kms:Restore")
      if (sessionId !== sessionRef.current) return
      if (!allowed || !access.current.canRestore) throw new Error(t("Access Denied"))
      const operation = await getKmsRestoreOperation(parsedAbortRestoreId)
      if (sessionId !== sessionRef.current) return
      setAbortTarget(operation)
      if (operation.operation === restoreOperation?.operation) applyRestoreOperation(operation)
    } catch (error) {
      if (sessionId !== sessionRef.current) return
      setAbortTarget(null)
      const description = (error as Error).message || t("Failed to get data")
      setAbortError(description)
      message.error(description)
    } finally {
      if (sessionId === sessionRef.current) setCheckingAbortTarget(false)
    }
  }

  const configuredTargetKeyDir = targetKeyDir ?? ""
  const abortDirectoryMismatch = Boolean(
    configuredTargetKeyDir && confirmTargetKeyDir.length > 0 && confirmTargetKeyDir !== configuredTargetKeyDir,
  )
  const abortConfirmationValid = configuredTargetKeyDir
    ? confirmTargetKeyDir === configuredTargetKeyDir
    : confirmTargetKeyDir.trim().length > 0
  const abortTargetReady = Boolean(
    !serviceRunning &&
    abortTarget &&
    abortTarget.restore_id === parsedAbortRestoreId &&
    abortTarget.state === "PARTIAL" &&
    abortTarget.etag,
  )

  const handleAbort = async () => {
    if (
      !abortCapabilityAvailable ||
      !abortTargetReady ||
      !abortTarget?.etag ||
      !abortConfirmationValid ||
      mutationInFlight
    )
      return
    const sessionId = sessionRef.current
    setAborting(true)
    setAbortError(null)
    try {
      const allowed = await checkAction("kms:Restore")
      if (sessionId !== sessionRef.current) return
      if (!allowed || !access.current.canRestore) throw new Error(t("Access Denied"))
      const result = await abortKmsRestore(abortTarget.restore_id, confirmTargetKeyDir, abortTarget.etag)
      if (sessionId !== sessionRef.current) return
      clearValidationState()
      setPending(null)
      setAbortTarget(null)
      setAbortIdInput("")
      setAbortResult(result)
      setConfirmTargetKeyDir("")
      message.success(t("KMS restore aborted"))
      void loadBackupState()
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
    void loadBackupState()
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
          </div>
          {renderWorkflowSelector?.(statusLoading || mutationInFlight || restoreDialogOpen || recoveryPending)}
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
                      <dt className="text-xs text-muted-foreground">{t("Status")}</dt>
                      <dd className="pt-1">
                        <Badge variant={status.state === "READY" ? "secondary" : "outline"}>
                          {t(readinessLabel(status.state))}
                        </Badge>
                      </dd>
                    </div>
                    {serviceStatus ? (
                      <div>
                        <dt className="text-xs text-muted-foreground">{t("Service status")}</dt>
                        <dd className="break-all text-sm font-medium" dir="ltr">
                          {serviceStatus}
                        </dd>
                      </div>
                    ) : null}
                    {configuredTargetKeyDir ? (
                      <div className="sm:col-span-2">
                        <dt className="text-xs text-muted-foreground">{t("Target key directory")}</dt>
                        <dd className="break-all text-sm font-medium" dir="ltr">
                          {configuredTargetKeyDir}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  {status.state === "UNSUPPORTED" ? (
                    <Alert>
                      <AlertTitle>{t("Backup unavailable")}</AlertTitle>
                      <AlertDescription>
                        {t("This backend or configuration cannot export a RustFS backup bundle.")}
                      </AlertDescription>
                    </Alert>
                  ) : status.state === "NOT_CONFIGURED" ? (
                    <Alert>
                      <AlertTitle>{t("Backup unavailable")}</AlertTitle>
                      <AlertDescription>{t("KMS server is not configured")}</AlertDescription>
                    </Alert>
                  ) : status.state === "UNAVAILABLE" ? (
                    <Alert variant={serviceStatus === "Configured" ? undefined : "destructive"}>
                      <AlertTitle>{t("Backup unavailable")}</AlertTitle>
                      <AlertDescription>
                        {serviceStatus === "Configured"
                          ? t("Start KMS to make SSE and key management available.")
                          : t("This backend or configuration cannot export a RustFS backup bundle.")}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                </>
              ) : capabilities && !capabilities.status ? (
                <Alert>
                  <AlertTitle>{t("Backup unavailable")}</AlertTitle>
                  <AlertDescription>
                    {t("This backend or configuration cannot export a RustFS backup bundle.")}
                  </AlertDescription>
                </Alert>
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
                  disabled={!backupAvailable || mutationInFlight || backupIdInvalid}
                >
                  {creatingBackup ? <Spinner className="size-4" /> : null}
                  {t("Create Backup")}
                </Button>
              </div>
              {backupResult ? (
                <div className="space-y-2 border-t pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-medium">{t("Backup Created")}</h4>
                      <Badge variant="secondary" className="break-all" dir="ltr">
                        {backupResult.backup_id}
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => downloadBackupArchive(backupResult)}
                    >
                      <RiDownload2Line className="size-4" aria-hidden />
                      {t("Download")}
                    </Button>
                  </div>
                  <dl className="grid gap-2 text-xs sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground">{t("Snapshot generation")}</dt>
                      <dd className="break-all" dir="ltr">
                        {backupResult.snapshot_generation}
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
                      <dt className="text-muted-foreground">{t("Size")}</dt>
                      <dd>{formatBytes(backupResult.artifact.size_bytes)}</dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-muted-foreground">{t("Manifest digest")}</dt>
                      <dd className="break-all font-mono" dir="ltr">
                        {backupResult.manifest_digest}
                      </dd>
                    </div>
                    <div className="sm:col-span-2">
                      <dt className="text-muted-foreground">{t("Operation ID")}</dt>
                      <dd className="break-all font-mono" dir="ltr">
                        {backupResult.operation}
                      </dd>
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
              {restoreUnavailableReason ? (
                <Alert variant={statusError ? "destructive" : undefined}>
                  <AlertTitle>{t("Restore unavailable")}</AlertTitle>
                  <AlertDescription>{restoreUnavailableReason}</AlertDescription>
                </Alert>
              ) : serviceRunning ? (
                <Alert>
                  <AlertTitle>{t("Restore unavailable")}</AlertTitle>
                  <AlertDescription>{t("Stop the KMS service before restoring a backup bundle.")}</AlertDescription>
                </Alert>
              ) : null}

              <div className="space-y-3">
                <UploadZone
                  accept=".zip,application/zip"
                  name="kms-restore-archive"
                  disabled={!canRestore || mutationInFlight || restoreBlockedByReadiness}
                  onChange={handleFileSelect}
                >
                  <p className="text-sm font-medium">{t("Click or drag ZIP file to this area to upload")}</p>
                  <p className="text-xs text-muted-foreground">{zipLimitHint}</p>
                </UploadZone>

                {uploadError ? (
                  <p className="text-sm text-destructive" role="alert">
                    {uploadError === "type"
                      ? zipLimitHint
                      : t("File size exceeds limit ({size})", { size: formatBytes(KMS_BACKUP_ARCHIVE_MAX_BYTES) })}
                  </p>
                ) : null}

                {selectedFile ? (
                  <div className="flex items-start justify-between gap-3 bg-muted/30 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-all text-sm font-medium text-foreground" dir="ltr">
                        {selectedFile.name}
                      </p>
                      <p className="text-xs text-muted-foreground">{formatBytes(selectedFile.size)}</p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="shrink-0 text-destructive"
                      aria-label={t("Remove")}
                      onClick={() => handleFileSelect(null)}
                      disabled={mutationInFlight}
                    >
                      <RiCloseLine className="size-4" aria-hidden />
                    </Button>
                  </div>
                ) : null}
              </div>

              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="kms-restore-generation">{t("Observed generation (optional)")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="kms-restore-generation"
                      name="kms-restore-generation"
                      value={generationInput}
                      onChange={(event) => {
                        setGenerationInput(event.target.value)
                        clearValidationState()
                      }}
                      inputMode="numeric"
                      autoComplete="off"
                      spellCheck={false}
                      dir="ltr"
                      placeholder="0"
                      disabled={validating || restoring || recoveryPending}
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

              {validationError ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("Failed to preview KMS restore")}</AlertTitle>
                  <AlertDescription>{validationError}</AlertDescription>
                </Alert>
              ) : null}

              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleValidateRestore()}
                  disabled={
                    !canRestore || mutationInFlight || restoreBlockedByReadiness || !selectedFile || generationInvalid
                  }
                >
                  {validating ? <Spinner className="size-4" /> : null}
                  {t("Preview Restore")}
                </Button>
              </div>

              {validationResult ? (
                <div className="space-y-4">
                  <Alert variant={validPlan && !planExpired ? undefined : "destructive"}>
                    <AlertTitle>
                      {validPlan
                        ? planExpired
                          ? t("Expired")
                          : t("Restore preflight found no issues")
                        : t("Restore preflight found issues")}
                    </AlertTitle>
                    <AlertDescription>
                      <span className="block">{t("Preflight writes nothing to the KMS key store.")}</span>
                      {validPlan ? (
                        <>
                          <span className="mt-2 block break-all">
                            {t("Backup ID")}: <span dir="ltr">{validPlan.backup_id}</span>
                          </span>
                          <span className="mt-1 block break-all">
                            {t("Snapshot generation")}: <span dir="ltr">{validPlan.observed_generation}</span>
                          </span>
                          <span className="mt-1 block break-all">
                            {t("Expiration")}: <span dir="ltr">{formatDateTime(validPlan.expire_time, "-")}</span>
                          </span>
                        </>
                      ) : null}
                    </AlertDescription>
                  </Alert>

                  {validationResult.issues.length > 0 ? (
                    <div className="space-y-2">
                      <h4 className="text-sm font-medium">{t("Blockers")}</h4>
                      <ul className="space-y-2">
                        {validationResult.issues.map((issue, index) => (
                          <li
                            key={`${issue.field}-${issue.reason}-${index}`}
                            className="border-s-2 border-destructive ps-3 text-sm"
                          >
                            <p className="break-all font-mono text-xs" dir="ltr">
                              {issue.reason}
                            </p>
                            {issue.message ? (
                              <p className="break-words text-xs text-muted-foreground">{issue.message}</p>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={openRestoreDialog}
                      disabled={!canRestore || mutationInFlight || !validPlan || planExpired || restoreExecutionBlocked}
                    >
                      {t("Restore from Bundle")}
                    </Button>
                  </div>
                </div>
              ) : null}

              {unconfirmedRestore ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("Failed to restore KMS")}</AlertTitle>
                  <AlertDescription>
                    <span className="block">
                      {canDismiss
                        ? t(
                            "No receipt was found. Check the server before trying again. Dismissing this alert does not cancel the restore.",
                          )
                        : t("This operation may have taken effect. Refresh its status without submitting it again.")}
                    </span>
                    <span className="mt-1 block break-all font-mono text-xs" dir="ltr">
                      {unconfirmedRestore.operation}
                    </span>
                  </AlertDescription>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={mutationInFlight}
                      onClick={() => void handleCheckUnconfirmedRestore()}
                    >
                      {checkingUnconfirmed ? <Spinner className="size-4" /> : null}
                      {t("Refresh Status")}
                    </Button>
                    {canDismiss ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={mutationInFlight}
                        onClick={() => {
                          clearPreflightState()
                          setPending(null)
                        }}
                      >
                        {t("Dismiss")}
                      </Button>
                    ) : null}
                  </div>
                </Alert>
              ) : null}

              {!restoreDialogOpen && restoreError ? (
                <Alert variant="destructive">
                  <AlertTitle>{t("Failed to restore KMS")}</AlertTitle>
                  <AlertDescription>{restoreError}</AlertDescription>
                </Alert>
              ) : null}

              {restoreOperation ? (
                <div className="space-y-2 border-t pt-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-medium">
                      {restoreOperation.state === "SUCCEEDED" ? t("Restore Completed") : t("Restore from Backup")}
                    </h4>
                    <Badge variant={restoreOperation.state === "SUCCEEDED" ? "secondary" : "destructive"}>
                      {t(operationStateLabel(restoreOperation.state))}
                    </Badge>
                  </div>
                  <dl className="grid gap-2 text-xs">
                    <div>
                      <dt className="text-muted-foreground">{t("Operation ID")}</dt>
                      <dd className="break-all font-mono" dir="ltr">
                        {restoreOperation.operation}
                      </dd>
                    </div>
                    {restoreOperation.message ? (
                      <div>
                        <dt className="text-muted-foreground">{t("Status")}</dt>
                        <dd className="break-words text-destructive">{restoreOperation.message}</dd>
                      </div>
                    ) : null}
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
              <FieldGroup className="grid gap-4 lg:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="kms-restore-abort-id">{t("Operation ID")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="kms-restore-abort-id"
                      name="kms-restore-abort-id"
                      value={abortIdInput}
                      onChange={(event) => {
                        setAbortIdInput(event.target.value)
                        setAbortTarget(null)
                        setAbortError(null)
                        setAbortResult(null)
                      }}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="operations/create-kms-restore-…"
                      disabled={mutationInFlight || !abortCapabilityAvailable || recoveryPending}
                      dir="ltr"
                      aria-invalid={abortIdInvalid}
                    />
                  </FieldContent>
                  <div className="flex justify-end pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!abortCapabilityAvailable || !parsedAbortRestoreId || mutationInFlight}
                      onClick={() => void handleCheckAbortTarget()}
                    >
                      {checkingAbortTarget ? <Spinner className="size-4" /> : null}
                      {t("Refresh Status")}
                    </Button>
                  </div>
                </Field>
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
                      disabled={mutationInFlight || !abortCapabilityAvailable}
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
              {abortTarget ? (
                <Alert variant={abortTargetReady ? undefined : "destructive"}>
                  <AlertTitle>{t(operationStateLabel(abortTarget.state))}</AlertTitle>
                  <AlertDescription className="break-all font-mono text-xs" dir="ltr">
                    {abortTarget.operation}
                  </AlertDescription>
                </Alert>
              ) : null}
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
                    !abortCapabilityAvailable || !abortTargetReady || !abortConfirmationValid || mutationInFlight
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
              {t("Snapshot generation")}:{" "}
              <span className="font-mono text-foreground" dir="ltr">
                {validPlan?.observed_generation ?? "-"}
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
                  <NativeSelectOption value={RESTORE_CONFLICT_POLICY}>
                    {t("Restore into an empty target")}
                  </NativeSelectOption>
                </NativeSelect>
              </FieldContent>
              <FieldDescription id="kms-restore-conflict-policy-help">
                {t("Restore only writes when the target key directory is empty.")}
              </FieldDescription>
            </Field>
            {planExpired ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Expired")}</AlertTitle>
                <AlertDescription>
                  {t(
                    "Preview a backup bundle before restoring. Restoring writes the local key directory, so KMS must be stopped first.",
                  )}
                </AlertDescription>
              </Alert>
            ) : null}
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
                mutationInFlight ||
                !validPlan ||
                planExpired ||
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
