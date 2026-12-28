"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { SectionNavigation } from "@/components/section-navigation"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiArrowLeftSLine, RiArrowRightSLine, RiCloseLine, RiRefreshLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { KmsKeyCreationUnconfirmed, useSSE } from "@/hooks/use-sse"
import { KmsDefaultUnavailable, type KmsKeyRecovery, type KmsKeyResult } from "@/lib/admin-kms"
import type { KmsKeySubmission } from "@/lib/admin-kms-keys"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"
import { isImmediateKeyDeletionConfirmed, isKeyPendingDeletion } from "@/lib/sse/key-deletion"
import { normalizeUnreadableKeyIds } from "@/lib/sse/unreadable-keys"
import {
  isReservedKmsTagKey,
  isValidKmsDescription,
  validateKmsTag,
  type KmsTagValidationError,
} from "@/lib/sse/kms-metadata"
import {
  INITIAL_FORM_STATE,
  buildFormStateFromStatus,
  getFormSyncDecision,
  isSafeLocalFilePermissions,
  type ConfigFormState,
} from "@/lib/sse/config"
import { KmsConfigurationSummary } from "@/components/sse/configuration-summary"
import { UnreadableKmsKeys } from "@/components/sse/unreadable-keys"
import { ResourceLookup } from "@/components/resource-lookup"
import { RekeyCard } from "@/components/sse/rekey-card"
import { KmsBackupRestoreCard } from "@/components/sse/backup-restore-card"
import { KeyImpactReport } from "@/components/sse/key-impact-report"
import { DANGER_BUTTON_CLASS } from "@/components/danger-button"
import type {
  KmsBackendCapabilities,
  KmsConfigPayload,
  KmsKeyImpactReport,
  KmsKeyInfo,
  KmsKeyMarker,
  KmsKeyMetadata,
  KmsServiceStatusResponse,
} from "@/types/kms"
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

const KEY_LIST_LIMIT = 20
const DEFAULT_PENDING_DELETE_DAYS = 7
const ADVANCED_CONFIG_FIELDS = new Set([
  "timeoutSeconds",
  "retryAttempts",
  "enableCache",
  "maxCachedKeys",
  "cacheTtlSeconds",
])
const TLS_CONFIG_FIELDS = new Set(["caCertPath", "clientCertPath", "clientKeyPath"])

type KeyActionState = {
  type: "scheduleDelete" | "forceDelete" | "cancelDeletion" | "enable" | "disable" | "rotate"
  key: KmsKeyInfo
  preparing?: boolean
  submit?: KmsKeySubmission
} | null

// The IAM action each confirmed key action rechecks before it mutates anything.
const KEY_ACTION_PERMISSIONS = {
  scheduleDelete: "kms:DeleteKey",
  forceDelete: "kms:DeleteKey",
  cancelDeletion: "kms:DeleteKey",
  enable: "kms:EnableKey",
  disable: "kms:DisableKey",
  rotate: "kms:RotateKey",
} as const

const KEY_ACTION_SUCCESS_MESSAGES = {
  scheduleDelete: "Key deletion scheduled successfully",
  cancelDeletion: "Key deletion canceled successfully",
  enable: "Key enabled successfully",
  disable: "Key disabled successfully",
  rotate: "Key rotated successfully",
} as const

type PendingNavigation = {
  destination?: string
  historyDelta?: number
} | null

function isKeyDisabled(status?: string | null) {
  return (status ?? "").toLowerCase() === "disabled"
}

function isKeyEnabled(status?: string | null) {
  // The key listing reports a usable key as "Active"; the lifecycle responses
  // report the same key state as "Enabled".
  const normalized = (status ?? "").toLowerCase()
  return normalized === "enabled" || normalized === "active"
}

function getStatusKind(status: KmsServiceStatusResponse | null): "NotConfigured" | "Configured" | "Running" | "Error" {
  if (!status?.status) return "NotConfigured"
  if (typeof status.status === "object" && status.status && "Error" in status.status) return "Error"
  if (status.status === "Running" || status.status === "Configured" || status.status === "NotConfigured") {
    return status.status
  }
  return "Error"
}

function formatTimestamp(value?: string | null) {
  return formatDateTime(value, "-")
}

function getKeyDisplayName(key: KmsKeyInfo | KmsKeyMetadata | null) {
  if (!key) return "-"
  return key.tags?.name ?? key.description ?? key.key_id
}

function getStateBadgeVariant(value?: string | null) {
  const normalized = value?.toLowerCase() ?? ""
  if (normalized.includes("pending") || normalized.includes("error") || normalized.includes("unavailable")) {
    return "destructive" as const
  }
  if (normalized.includes("running") || normalized.includes("enabled")) {
    return "secondary" as const
  }
  return "outline" as const
}

function parseOptionalInteger(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const parsed = Number.parseInt(trimmed, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

function KmsPanel({ visible, ...props }: React.ComponentProps<typeof Card> & { visible: boolean }) {
  return visible ? <Card {...props} /> : null
}

export default function SSEPage() {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction, capabilityState, mayCapability, hasFetchedPolicy, permissionVersion } =
    usePermissions()
  useActionChecks([
    { action: "kms:Configure" },
    { action: "kms:ServiceControl" },
    { action: "kms:ClearCache" },
    { action: "kms:Backup" },
    { action: "kms:Restore" },
  ])
  const canConfigureKms = canAction("kms:Configure")
  const canControlKms = canAction("kms:ServiceControl")
  const canClearKmsCache = canAction("kms:ClearCache")
  const canListKeys = canAction("kms:ListKeys")
  const canLookUpKey = mayCapability("kms.describe")
  const canRekey = canAction("kms:Rekey")
  const canBackupKms = canAction("kms:Backup")
  const canRestoreKms = canAction("kms:Restore")
  const {
    getKMSStatus,
    getDetailedStatus,
    configureKMS,
    reconfigureKMS,
    clearCache,
    startKMS,
    stopKMS,
    createKey,
    rotateKey,
    enableKey,
    disableKey,
    reloadKMS,
    updateKeyDescription,
    addKeyTags,
    removeKeyTags,
    getKeyDetails,
    getKeyList,
    prepareKeyAction,
    deleteKey,
    forceDeleteKey,
    cancelKeyDeletion,
  } = useSSE()

  const [status, setStatus] = React.useState<KmsServiceStatusResponse | null>(null)
  const [statusError, setStatusError] = React.useState<string | null>(null)
  const [capabilities, setCapabilities] = React.useState<KmsBackendCapabilities | null>(null)
  const statusRequestRef = React.useRef(0)
  const [formState, setFormState] = React.useState<ConfigFormState>(INITIAL_FORM_STATE)
  const [baselineFormState, setBaselineFormState] = React.useState<ConfigFormState>(INITIAL_FORM_STATE)
  const [configFormError, setConfigFormError] = React.useState<string | null>(null)
  const [configFormErrorField, setConfigFormErrorField] = React.useState<string | null>(null)
  const [configBaselineConflict, setConfigBaselineConflict] = React.useState<string | null>(null)
  const formStateRef = React.useRef(formState)
  const baselineFormStateRef = React.useRef(baselineFormState)
  const advancedSettingsRef = React.useRef<HTMLDetailsElement>(null)
  const advancedTlsRef = React.useRef<HTMLDetailsElement>(null)
  const [loadingStatus, setLoadingStatus] = React.useState(false)
  const [refreshingStatus, setRefreshingStatus] = React.useState(false)
  const [submittingConfig, setSubmittingConfig] = React.useState(false)
  const [clearingCache, setClearingCache] = React.useState(false)
  const [reloadingKMS, setReloadingKMS] = React.useState(false)
  const [startingKMS, setStartingKMS] = React.useState(false)
  const [stoppingKMS, setStoppingKMS] = React.useState(false)

  const [keys, setKeys] = React.useState<KmsKeyInfo[]>([])
  const [unreadableKeyIds, setUnreadableKeyIds] = React.useState<string[]>([])
  const [loadingKeys, setLoadingKeys] = React.useState(false)
  const [keysError, setKeysError] = React.useState<string | null>(null)
  const keysRequestRef = React.useRef(0)
  const [currentMarker, setCurrentMarker] = React.useState<KmsKeyMarker>("")
  const [previousMarkers, setPreviousMarkers] = React.useState<KmsKeyMarker[]>([])
  const [nextMarker, setNextMarker] = React.useState<KmsKeyMarker | null>(null)

  const [createKeyOpen, setCreateKeyOpen] = React.useState(false)
  const [creatingKey, setCreatingKey] = React.useState(false)
  const [createKeyName, setCreateKeyName] = React.useState("")
  const [createKeyDescription, setCreateKeyDescription] = React.useState("")
  const [createKeySetAsDefault, setCreateKeySetAsDefault] = React.useState<{ etag?: string }>()
  const [keyRecovery, setKeyRecovery] = React.useState<KmsKeyRecovery | null>(null)
  React.useEffect(() => {
    setKeyRecovery(null)
    setCreateKeySetAsDefault(undefined)
  }, [createKey])

  const [selectedKeyId, setSelectedKeyId] = React.useState<string | null>(null)
  const selectedKeyIdRef = React.useRef<string | null>(selectedKeyId)
  const [loadingKeyDetails, setLoadingKeyDetails] = React.useState(false)
  const [keyDetails, setKeyDetails] = React.useState<KmsKeyMetadata | null>(null)
  const keyDetailsRef = React.useRef<KmsKeyMetadata | null>(null)
  const [keyDetailsError, setKeyDetailsError] = React.useState<string | null>(null)
  const [keyDetailsReloadVersion, setKeyDetailsReloadVersion] = React.useState(0)
  const keyDetailsRequestRef = React.useRef(0)
  const [keyDetailsEtag, setKeyDetailsEtag] = React.useState<string | undefined>(undefined)
  const [keyImpact, setKeyImpact] = React.useState<KmsKeyImpactReport | null>(null)
  const [keyImpactKey, setKeyImpactKey] = React.useState<string | null>(null)
  const [loadingKeyImpact, setLoadingKeyImpact] = React.useState(false)
  const [keyImpactError, setKeyImpactError] = React.useState<string | null>(null)
  const [keyImpactMissing, setKeyImpactMissing] = React.useState(false)
  const keyImpactRequestRef = React.useRef(0)
  const [descriptionInput, setDescriptionInput] = React.useState("")
  const [tagKeyInput, setTagKeyInput] = React.useState("")
  const [tagValueInput, setTagValueInput] = React.useState("")
  const [tagValidationError, setTagValidationError] = React.useState<KmsTagValidationError | null>(null)
  const [savingKeyMetadata, setSavingKeyMetadata] = React.useState<string | null>(null)
  const [keyMetadataError, setKeyMetadataError] = React.useState<string | null>(null)

  const loadKeyImpact = React.useCallback(
    async (keyId: string) => {
      const requestId = ++keyImpactRequestRef.current
      setKeyImpactKey(keyId)
      setLoadingKeyImpact(true)
      setKeyImpactError(null)
      setKeyImpactMissing(false)
      try {
        const response = await getKeyDetails(keyId, { impact: true })
        if (requestId !== keyImpactRequestRef.current) return
        const impact = response.impact ?? null
        setKeyImpact(impact)
        setKeyImpactMissing(impact === null)
        if (impact === null) {
          setKeyImpactError(t("The server did not return a configuration impact report."))
        }
      } catch (error) {
        if (requestId !== keyImpactRequestRef.current) return
        setKeyImpact(null)
        setKeyImpactMissing(false)
        setKeyImpactError((error as Error).message || t("Failed to load configuration impact"))
      } finally {
        if (requestId === keyImpactRequestRef.current) setLoadingKeyImpact(false)
      }
    },
    [getKeyDetails, t],
  )

  const [pendingKeyAction, setPendingKeyActionState] = React.useState<KeyActionState>(null)
  const keyActionRequestRef = React.useRef(0)
  const [confirmKeyId, setConfirmKeyId] = React.useState("")
  const setPendingKeyAction = React.useCallback(
    (action: KeyActionState) => {
      const requestId = ++keyActionRequestRef.current
      if (action) {
        setConfirmKeyId("")
        if (action.type === "scheduleDelete" || action.type === "forceDelete") {
          keyImpactRequestRef.current += 1
          setKeyImpactKey(null)
          setKeyImpact(null)
          setKeyImpactError(null)
          setLoadingKeyImpact(false)
        }
        setPendingKeyActionState({ ...action, preparing: true })
        void prepareKeyAction(action.type, action.key, DEFAULT_PENDING_DELETE_DAYS).then(
          (submit) => {
            if (requestId === keyActionRequestRef.current) setPendingKeyActionState({ ...action, submit })
          },
          () => {
            if (requestId !== keyActionRequestRef.current) return
            setPendingKeyActionState(null)
            message.error(t("Failed to load key details"))
          },
        )
        return
      }
      setConfirmKeyId("")
      setPendingKeyActionState(action)
    },
    [message, prepareKeyAction, t],
  )
  const pendingDeleteKeyId =
    pendingKeyAction && (pendingKeyAction.type === "scheduleDelete" || pendingKeyAction.type === "forceDelete")
      ? pendingKeyAction.key.key_id
      : null
  React.useEffect(() => {
    if (!pendingDeleteKeyId) return
    if (!canAction("kms:DescribeKey", { keyId: pendingDeleteKeyId })) return
    if (keyImpactKey === pendingDeleteKeyId) return
    void loadKeyImpact(pendingDeleteKeyId)
  }, [pendingDeleteKeyId, permissionVersion, canAction, keyImpactKey, loadKeyImpact])
  const [processingKeyAction, setProcessingKeyAction] = React.useState(false)
  const [serviceRequest, setPendingServiceAction] = React.useState<{
    action: "start" | "restart" | "stop"
    etag?: string
  } | null>(null)
  const pendingServiceAction = serviceRequest?.action
  const [pendingNavigation, setPendingNavigation] = React.useState<PendingNavigation>(null)
  const allowNavigationRef = React.useRef(false)
  const mutationRef = React.useRef<string | null>(null)
  const [activeMutation, setActiveMutation] = React.useState<string | null>(null)

  const beginMutation = React.useCallback((name: string) => {
    if (mutationRef.current) return false
    mutationRef.current = name
    setActiveMutation(name)
    return true
  }, [])

  const endMutation = React.useCallback((name: string) => {
    if (mutationRef.current !== name) return
    mutationRef.current = null
    setActiveMutation(null)
  }, [])

  const statusKind = React.useMemo(() => (statusError ? "Error" : getStatusKind(status)), [status, statusError])
  const isRunning = canControlKms && statusKind === "Running"
  // The list and lifecycle APIs are authorized independently of ServiceControl.
  const statusUnavailable = !canControlKms || Boolean(statusError)
  const showKeys = canListKeys && (isRunning || statusUnavailable)
  const showLookup = !canListKeys && canLookUpKey && (isRunning || statusUnavailable)
  const showRekey = canRekey && (statusUnavailable || (isRunning && !!capabilities))
  const hasConfiguration = !statusUnavailable && statusKind !== "NotConfigured"
  const configurationReadable = status?.status === "NotConfigured" || !!status?.config_summary
  const defaultKeyUnavailable = statusUnavailable || !status?.config_summary
  const localKmsConfigured = hasConfiguration && status?.backend_type === "Local"
  const hasStoredVaultCredentials = status?.config_summary?.backend_summary?.has_stored_credentials === true
  const hasStoredCustomCa = status?.config_summary?.backend_summary?.has_custom_ca === true
  const hasStoredClientIdentity = status?.config_summary?.backend_summary?.has_client_identity === true
  const hasStoredLocalMasterKey = status?.config_summary?.backend_summary?.has_master_key === true
  const hasStoredLocalFilePermissions = status?.config_summary?.backend_summary?.file_permissions != null
  const statusBadgeValue =
    statusKind === "Error" ? "Error" : typeof status?.status === "string" ? status.status : statusKind

  React.useEffect(() => {
    formStateRef.current = formState
  }, [formState])

  React.useEffect(() => {
    baselineFormStateRef.current = baselineFormState
  }, [baselineFormState])

  const applyStatusToForm = React.useCallback(
    (nextStatus: KmsServiceStatusResponse | null, force = false) => {
      const nextFormState = buildFormStateFromStatus(nextStatus)
      const decision = force
        ? "sync"
        : getFormSyncDecision(formStateRef.current, baselineFormStateRef.current, nextFormState)

      if (decision === "sync") {
        setFormState(nextFormState)
        setBaselineFormState(nextFormState)
        setConfigBaselineConflict(null)
        return
      }

      if (decision === "conflict") {
        setConfigBaselineConflict(
          t("KMS configuration changed on the server. Reset the form to the current status before saving."),
        )
      }
    },
    [t],
  )

  const loadStatus = React.useCallback(
    async (syncForm = false) => {
      const requestId = ++statusRequestRef.current
      setLoadingStatus(true)
      setStatusError(null)
      try {
        const res = await getKMSStatus()
        if (requestId !== statusRequestRef.current) return res
        setStatus(res)
        setStatusError(null)
        if (res.status === "NotConfigured" || res.config_summary) applyStatusToForm(res, syncForm)
        return res
      } catch (error) {
        if (requestId !== statusRequestRef.current) throw error
        const description = (error as Error).message || t("Failed to load KMS status")
        setStatusError(description)
        throw error
      } finally {
        if (requestId === statusRequestRef.current) setLoadingStatus(false)
      }
    },
    [applyStatusToForm, getKMSStatus, t],
  )

  const loadKeys = React.useCallback(
    async (marker: KmsKeyMarker = "", notifyOnError = true) => {
      if (!canListKeys) return false
      const requestId = ++keysRequestRef.current
      setLoadingKeys(true)
      setKeysError(null)
      try {
        const response = await getKeyList({
          limit: KEY_LIST_LIMIT,
          marker: marker || undefined,
        })
        if (requestId !== keysRequestRef.current) return false
        setKeys(response.keys ?? [])
        setUnreadableKeyIds(normalizeUnreadableKeyIds(response.unreadable_key_ids))
        setCurrentMarker(marker)
        setNextMarker(response.truncated ? (response.next_marker ?? null) : null)
        return true
      } catch (error) {
        if (requestId !== keysRequestRef.current) return false
        const description = (error as Error).message || t("Failed to fetch KMS keys")
        setUnreadableKeyIds([])
        setKeysError(description)
        if (notifyOnError) {
          message.error(description)
        }
        return false
      } finally {
        if (requestId === keysRequestRef.current) setLoadingKeys(false)
      }
    },
    [canListKeys, getKeyList, message, t],
  )

  const reconcileMutationState = React.useCallback(
    async (showUncertainResult = false) => {
      try {
        const latestStatus = canControlKms ? await loadStatus(false) : null
        if (canListKeys && (!latestStatus || getStatusKind(latestStatus) === "Running")) {
          const keysSynced = await loadKeys(currentMarker, false)
          if (!keysSynced) {
            message.warning(t("Failed to fetch KMS keys"))
            return false
          }
        }
        if (showUncertainResult) {
          message.warning(t("The operation result is uncertain. Current status has been refreshed."))
        }
        return true
      } catch (refreshError) {
        message.warning((refreshError as Error).message || t("Failed to load KMS status"))
        return false
      }
    },
    [canControlKms, canListKeys, currentMarker, loadKeys, loadStatus, message, t],
  )

  const loadInitialStatus = React.useEffectEvent(() => {
    loadStatus(true).catch((error) => {
      message.error((error as Error).message || t("Failed to load KMS status"))
    })
  })

  React.useEffect(() => {
    if (!canControlKms || !hasFetchedPolicy) {
      statusRequestRef.current++
      setStatus(null)
      setStatusError(null)
      setLoadingStatus(canControlKms && !hasFetchedPolicy)
      return
    }
    loadInitialStatus()
  }, [canControlKms, getKMSStatus, hasFetchedPolicy])

  React.useEffect(() => {
    if (!showKeys) {
      keysRequestRef.current++
      setLoadingKeys(false)
      setKeysError(null)
      setKeys([])
      setUnreadableKeyIds([])
      setCurrentMarker("")
      setPreviousMarkers([])
      setNextMarker(null)
      return
    }
    setPreviousMarkers([])
    loadKeys("", false).catch(() => undefined)
  }, [showKeys, loadKeys])

  // The capability matrix is only served while KMS is running, and only by
  // newer servers. Absence means "unknown": no positioning badge, no rekey UI.
  // status?.backend_type is a dependency because a reconfigure can swap the
  // backend (and its capabilities) without ever leaving the Running state.
  const runningBackendType = isRunning ? status?.backend_type : null
  React.useEffect(() => {
    if (!isRunning) {
      setCapabilities(null)
      return
    }
    let cancelled = false
    getDetailedStatus()
      .then((detailedStatus) => {
        if (!cancelled) setCapabilities(detailedStatus.capabilities ?? null)
      })
      .catch(() => {
        if (!cancelled) setCapabilities(null)
      })
    return () => {
      cancelled = true
    }
  }, [getDetailedStatus, isRunning, runningBackendType])

  React.useEffect(() => {
    if (configFormErrorField && ADVANCED_CONFIG_FIELDS.has(configFormErrorField)) {
      advancedSettingsRef.current?.setAttribute("open", "")
    }
    if (configFormErrorField && TLS_CONFIG_FIELDS.has(configFormErrorField)) {
      advancedTlsRef.current?.setAttribute("open", "")
    }
  }, [configFormErrorField])

  React.useEffect(() => {
    selectedKeyIdRef.current = selectedKeyId
    keyImpactRequestRef.current += 1
    setKeyImpact(null)
    setKeyImpactKey(null)
    setKeyImpactError(null)
    setKeyImpactMissing(false)
    setLoadingKeyImpact(false)
    setDescriptionInput("")
    setTagKeyInput("")
    setTagValueInput("")
    setTagValidationError(null)
    setKeyMetadataError(null)
    keyDetailsRef.current = null
    setKeyDetails(null)
    setKeyDetailsEtag(undefined)
    setKeyDetailsError(null)
  }, [selectedKeyId])

  React.useEffect(() => {
    setDescriptionInput(keyDetails?.description ?? "")
  }, [keyDetails?.description, keyDetails?.key_id])

  React.useEffect(() => {
    const requestId = ++keyDetailsRequestRef.current
    if (!selectedKeyId) {
      setLoadingKeyDetails(false)
      keyDetailsRef.current = null
      setKeyDetails(null)
      setKeyDetailsEtag(undefined)
      setKeyDetailsError(null)
      return
    }

    setLoadingKeyDetails(true)
    setKeyDetailsError(null)
    getKeyDetails(selectedKeyId)
      .then((response) => {
        if (requestId !== keyDetailsRequestRef.current) return
        const nextDetails = response.key_metadata ?? null
        keyDetailsRef.current = nextDetails
        setKeyDetails(nextDetails)
        setKeyDetailsEtag(response.etag)
      })
      .catch((error) => {
        if (requestId !== keyDetailsRequestRef.current) return
        if (!keyDetailsRef.current) {
          setKeyDetails(null)
          setKeyDetailsEtag(undefined)
        }
        const description = (error as Error).message || t("Failed to load key details")
        setKeyDetailsError(description)
        message.error(description)
      })
      .finally(() => {
        if (requestId === keyDetailsRequestRef.current) setLoadingKeyDetails(false)
      })
  }, [getKeyDetails, keyDetailsReloadVersion, message, selectedKeyId, t])

  const getKmsStatusText = React.useCallback(() => {
    if (statusError) return t("Unavailable")
    if (statusKind === "Running") {
      return status?.healthy === false ? t("Running (Unhealthy)") : t("Running")
    }
    if (statusKind === "Configured") return t("Configured")
    if (statusKind === "Error") return t("Error")
    return t("Not Configured")
  }, [status?.healthy, statusError, statusKind, t])

  const getKmsStatusDescription = React.useCallback(() => {
    if (statusError) return t("Failed to load KMS status")
    if (statusKind === "Running") {
      if (status?.healthy == null) return t("Running")
      return status?.healthy ? t("KMS server is running and healthy") : t("KMS server is running but unhealthy")
    }
    if (statusKind === "Configured") return t("KMS server is configured but not running")
    if (statusKind === "Error") return t("KMS server has errors")
    return t("KMS server is not configured")
  }, [status?.healthy, statusError, statusKind, t])

  const updateFormState = <K extends keyof ConfigFormState>(key: K, value: ConfigFormState[K]) => {
    setFormState((current) => ({ ...current, [key]: value }))
    setConfigFormError((current) => (current && configFormErrorField === key ? null : current))
    setConfigFormErrorField((current) => (current === key ? null : current))
  }

  const isConfigDirty = React.useMemo(
    () => JSON.stringify(formState) !== JSON.stringify(baselineFormState),
    [baselineFormState, formState],
  )

  const resetFormToCurrentStatus = () => {
    const nextFormState = buildFormStateFromStatus(status)
    setFormState(nextFormState)
    setBaselineFormState(nextFormState)
    setConfigFormError(null)
    setConfigFormErrorField(null)
    setConfigBaselineConflict(null)
  }

  const discardConfigChangesAndNavigate = () => {
    const navigation = pendingNavigation
    if (!navigation || mutationInFlight) {
      if (mutationInFlight)
        message.warning(t("An operation is still in progress. Wait for it to finish before leaving this page."))
      return
    }
    allowNavigationRef.current = true
    setPendingNavigation(null)
    if (navigation.historyDelta) {
      window.history.go(navigation.historyDelta)
    } else if (navigation.destination) {
      window.location.assign(navigation.destination)
    }
  }

  React.useEffect(() => {
    if (!isConfigDirty) return

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (allowNavigationRef.current) return
      event.preventDefault()
      event.returnValue = ""
    }
    const handleDocumentNavigation = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return
      }
      const link = (event.target as Element | null)?.closest("a[href]")
      if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute("download")) return

      const destination = new URL(link.href)
      if (
        destination.origin !== window.location.origin ||
        (destination.pathname === window.location.pathname && destination.search === window.location.search)
      ) {
        return
      }

      event.preventDefault()
      event.stopImmediatePropagation()
      setPendingNavigation({ destination: destination.href })
    }
    const previousHistoryState = window.history.state
    const guardState = { ...(previousHistoryState ?? {}), __kmsDirtyGuard: true }
    window.history.pushState(guardState, "", window.location.href)
    const handlePopState = () => {
      if (allowNavigationRef.current) return
      window.history.go(1)
      setPendingNavigation({ historyDelta: -2 })
    }

    window.addEventListener("beforeunload", handleBeforeUnload)
    window.addEventListener("popstate", handlePopState)
    document.addEventListener("click", handleDocumentNavigation, true)
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload)
      window.removeEventListener("popstate", handlePopState)
      document.removeEventListener("click", handleDocumentNavigation, true)
      if (window.history.state?.__kmsDirtyGuard) {
        window.history.replaceState(previousHistoryState, "", window.location.href)
      }
    }
  }, [isConfigDirty])

  const buildConfigPayload = React.useCallback(
    (
      overrideDefaultKeyId?: string,
      sourceFormState: ConfigFormState = formState,
      sourceHasStoredVaultCredentials = hasStoredVaultCredentials,
    ): { payload?: KmsConfigPayload; error?: string; field?: string } => {
      const values = sourceFormState
      const defaultKeyId = (overrideDefaultKeyId ?? values.defaultKeyId).trim()
      const timeoutSeconds = parseOptionalInteger(values.timeoutSeconds)
      const retryAttempts = parseOptionalInteger(values.retryAttempts)
      const maxCachedKeys = parseOptionalInteger(values.maxCachedKeys)
      const cacheTtlSeconds = parseOptionalInteger(values.cacheTtlSeconds)

      if (values.backendType === "unsupported") {
        return {
          error: t(
            "This KMS backend is not supported by this Console version. Upgrade Console before reconfiguring KMS.",
          ),
          field: "kmsBackend",
        }
      }

      if (values.backendType === "local") {
        if (!values.keyDir.trim()) {
          return { error: t("Please enter an absolute local key directory path"), field: "keyDir" }
        }
        const filePermissions = parseOptionalInteger(values.filePermissions)
        if (filePermissions != null && !isSafeLocalFilePermissions(filePermissions)) {
          return {
            error: t("Local KMS key files must use owner-only permissions such as 384 for 0o600."),
            field: "filePermissions",
          }
        }
        return {
          payload: {
            backend_type: "Local",
            key_dir: values.keyDir.trim(),
            file_permissions:
              localKmsConfigured && !hasStoredLocalFilePermissions ? undefined : (filePermissions ?? 384),
            allow_insecure_dev_defaults: !hasStoredLocalMasterKey,
            default_key_id: defaultKeyId || undefined,
            timeout_seconds: timeoutSeconds ?? 30,
            retry_attempts: retryAttempts ?? 3,
            enable_cache: values.enableCache,
            max_cached_keys: values.enableCache ? (maxCachedKeys ?? 1000) : undefined,
            cache_ttl_seconds: values.enableCache ? (cacheTtlSeconds ?? 3600) : undefined,
          },
        }
      }

      if (values.backendType === "static") {
        if (!values.secretKey.trim()) {
          return {
            error: t("Please enter the static KMS secret key (base64-encoded 32-byte AES-256 key)."),
            field: "secretKey",
          }
        }
        return {
          payload: {
            backend_type: "Static",
            key_id: values.defaultKeyId.trim() || values.staticKeyId || "static-key",
            secret_key: values.secretKey.trim(),
            default_key_id: defaultKeyId || undefined,
            timeout_seconds: timeoutSeconds ?? 30,
            retry_attempts: retryAttempts ?? 3,
            enable_cache: values.enableCache,
            max_cached_keys: values.enableCache ? (maxCachedKeys ?? 1000) : undefined,
            cache_ttl_seconds: values.enableCache ? (cacheTtlSeconds ?? 3600) : undefined,
          },
        }
      }

      if (values.backendType === "aws") {
        const region = values.awsRegion.trim()
        if (!region) {
          return { error: t("Please enter the AWS region"), field: "kmsAwsRegion" }
        }
        const endpointUrl = values.awsEndpointUrl.trim()
        if (endpointUrl && !/^https?:\/\/\S+$/i.test(endpointUrl)) {
          return { error: t("Endpoint must start with http:// or https://"), field: "kmsAwsEndpointUrl" }
        }
        return {
          payload: {
            backend_type: "AWS",
            region,
            ...(endpointUrl ? { endpoint_url: endpointUrl } : {}),
            // The server refuses a plaintext endpoint unless insecure development
            // defaults are allowed, so the warning in the form is what unlocks it.
            ...(endpointUrl.toLowerCase().startsWith("http://") ? { allow_insecure_dev_defaults: true } : {}),
            default_key_id: defaultKeyId || undefined,
            timeout_seconds: timeoutSeconds ?? 30,
            retry_attempts: retryAttempts ?? 3,
            enable_cache: values.enableCache,
            max_cached_keys: values.enableCache ? (maxCachedKeys ?? 1000) : undefined,
            cache_ttl_seconds: values.enableCache ? (cacheTtlSeconds ?? 3600) : undefined,
          },
        }
      }

      if (!values.address.trim()) {
        return { error: t("Please enter Vault server address"), field: "vaultAddress" }
      }
      if (!values.vaultToken.trim() && !sourceHasStoredVaultCredentials) {
        return { error: t("Please enter Vault token"), field: "vaultToken" }
      }
      if (!values.mountPath.trim()) {
        return { error: t("Please enter Vault transit mount path"), field: "transitMountPath" }
      }
      const caCertPath = values.caCertPath.trim()
      const clientCertPath = values.clientCertPath.trim()
      const clientKeyPath = values.clientKeyPath.trim()
      if (Boolean(clientCertPath) !== Boolean(clientKeyPath)) {
        return {
          error: t("The mTLS client certificate and private key paths must be provided together."),
          field: clientCertPath ? "clientKeyPath" : "clientCertPath",
        }
      }

      return {
        payload: {
          backend_type: values.backendType === "vault-kv2" ? "VaultKV2" : "VaultTransit",
          address: values.address.trim(),
          auth_method: {
            Token: {
              token: values.vaultToken.trim(),
            },
          },
          namespace: values.namespace.trim() || null,
          mount_path: values.mountPath.trim(),
          ...(values.backendType === "vault-kv2"
            ? {
                kv_mount: values.kvMount.trim() || null,
                key_path_prefix: values.keyPathPrefix.trim() || null,
              }
            : {}),
          skip_tls_verify: values.skipTlsVerify,
          // Older servers reject unknown fields, so blank TLS inputs must be
          // omitted from the payload entirely instead of sent as empty values.
          ...(caCertPath ? { ca_cert_path: caCertPath } : {}),
          ...(clientCertPath ? { client_cert_path: clientCertPath, client_key_path: clientKeyPath } : {}),
          default_key_id: defaultKeyId || undefined,
          timeout_seconds: timeoutSeconds ?? 30,
          retry_attempts: retryAttempts ?? 3,
          enable_cache: values.enableCache,
          max_cached_keys: values.enableCache ? (maxCachedKeys ?? 1000) : undefined,
          cache_ttl_seconds: values.enableCache ? (cacheTtlSeconds ?? 3600) : undefined,
        },
      }
    },
    [
      formState,
      hasStoredLocalFilePermissions,
      hasStoredLocalMasterKey,
      hasStoredVaultCredentials,
      localKmsConfigured,
      t,
    ],
  )

  const submitConfiguration = React.useCallback(
    async (
      overrideDefaultKeyId?: string,
      source: "manual" | "defaultKey" = "manual",
      sourceFormState?: ConfigFormState,
    ) => {
      if (statusError || loadingStatus) {
        if (source === "manual") message.error(t("Failed to load KMS status"))
        return false
      }
      if (!configurationReadable) return false
      if (configBaselineConflict) {
        setConfigFormError(configBaselineConflict)
        setConfigFormErrorField(null)
        if (source === "manual") message.error(configBaselineConflict)
        return false
      }
      const nestedCreateMutation = source === "defaultKey" && mutationRef.current === "create-key"
      const ownsMutation = nestedCreateMutation || beginMutation("kms-config")
      if (!ownsMutation) return false

      const { payload, error, field } = buildConfigPayload(overrideDefaultKeyId, sourceFormState)
      if (!payload) {
        setConfigFormError(error || t("Failed to save KMS configuration"))
        setConfigFormErrorField(field ?? null)
        if (source === "manual") {
          message.error(error || t("Failed to save KMS configuration"))
        }
        if (source === "manual" && field) document.getElementById(field)?.focus()
        if (!nestedCreateMutation) endMutation("kms-config")
        return false
      }

      setSubmittingConfig(true)
      setConfigFormError(null)
      setConfigFormErrorField(null)
      try {
        if (!(await checkAction("kms:Configure"))) throw new Error(t("Access Denied"))
        const response = statusKind === "NotConfigured" ? await configureKMS(payload) : await reconfigureKMS(payload)

        if (response.success) {
          if (source === "manual") {
            message.success(
              statusKind === "NotConfigured"
                ? t("KMS configuration saved successfully")
                : t("KMS configuration updated successfully"),
            )
          } else {
            message.success(t("Default SSE key updated successfully"))
          }
          try {
            await loadStatus(true)
          } catch (refreshError) {
            message.warning((refreshError as Error).message || t("Failed to load KMS status"))
          }
          return true
        }

        try {
          await loadStatus(false)
        } catch (refreshError) {
          message.warning((refreshError as Error).message || t("Failed to load KMS status"))
        }
        message.error(response.message || t("Failed to save KMS configuration"))
        return false
      } catch (error) {
        try {
          await loadStatus(false)
        } catch (refreshError) {
          message.warning((refreshError as Error).message || t("Failed to load KMS status"))
        }
        message.error((error as Error).message || t("Failed to save KMS configuration"))
        return false
      } finally {
        setFormState((current) => ({ ...current, vaultToken: "" }))
        setSubmittingConfig(false)
        if (!nestedCreateMutation) endMutation("kms-config")
      }
    },
    [
      beginMutation,
      checkAction,
      buildConfigPayload,
      configBaselineConflict,
      configurationReadable,
      configureKMS,
      endMutation,
      loadStatus,
      loadingStatus,
      message,
      mutationRef,
      reconfigureKMS,
      statusError,
      statusKind,
      t,
    ],
  )

  const handleRefresh = async () => {
    if (activeMutation || loadingStatus) return
    setRefreshingStatus(true)
    try {
      await loadStatus(false)
      message.success(t("Status refreshed successfully"))
    } catch (error) {
      message.error((error as Error).message || t("Failed to refresh status"))
    } finally {
      setRefreshingStatus(false)
    }
  }

  const handleClearCache = async () => {
    if (loadingStatus || !beginMutation("clear-cache")) return
    setClearingCache(true)
    try {
      if (!(await checkAction("kms:ClearCache"))) throw new Error(t("Access Denied"))
      const result = await clearCache()
      if (result?.success || result?.status === "success") {
        message.success(t("Cache cleared successfully"))
      } else {
        message.warning(result?.message || t("Cache clear completed with warnings"))
      }
    } catch (error) {
      message.error((error as Error).message || t("Failed to clear cache"))
    } finally {
      setClearingCache(false)
      endMutation("clear-cache")
    }
  }

  const handleReloadKMS = async () => {
    if (!canControlKms || loadingStatus || !beginMutation("reload-kms")) return
    setReloadingKMS(true)
    try {
      let allowed = false
      try {
        allowed = await checkAction("kms:ServiceControl")
      } catch (error) {
        message.error((error as Error).message || t("Failed to reload KMS configuration"))
        return
      }
      if (!allowed) {
        message.error(t("Access Denied"))
        return
      }
      let result
      try {
        result = await reloadKMS()
      } catch (error) {
        message.error((error as Error).message || t("Failed to reload KMS configuration"))
        const status = (error as { status?: number })?.status
        await reconcileMutationState(status !== 401 && status !== 403)
        return
      }
      if (result?.success !== true) {
        message.error(result?.message || t("Failed to reload KMS configuration"))
        await reconcileMutationState()
        return
      }
      message.success(t("KMS configuration reloaded successfully"))
      const baseSuccessMessage = "Persisted KMS configuration reloaded successfully"
      if (result.message && result.message.replace(/\.$/, "") !== baseSuccessMessage) {
        message.warning(result.message)
      }
      try {
        const latestStatus = await loadStatus(false)
        if (canListKeys && (!latestStatus || getStatusKind(latestStatus) === "Running")) {
          setPreviousMarkers([])
          await loadKeys("", false)
        }
      } catch (refreshError) {
        message.warning((refreshError as Error).message || t("Failed to load KMS status"))
      }
    } finally {
      setReloadingKMS(false)
      endMutation("reload-kms")
    }
  }

  const tagValidationMessage = (error: KmsTagValidationError): string => {
    if (error.field === "key") {
      if (error.reason === "empty") return t("Tag key is required.")
      if (error.reason === "reserved") return t("The tag key 'name' is reserved.")
      if (error.reason === "control") return t("Tag key cannot contain control characters.")
      return t("Tag key must be 128 bytes or fewer.")
    }
    if (error.reason === "control") return t("Tag value cannot contain control characters.")
    return t("Tag value must be 256 bytes or fewer.")
  }

  const refreshKeyListForMetadata = async () => {
    if (!showKeys) return
    const synced = await loadKeys(currentMarker, false)
    if (!synced) message.warning(t("Failed to fetch KMS keys"))
  }

  const refreshKeyMetadata = async () => {
    setKeyDetailsReloadVersion((value) => value + 1)
    await refreshKeyListForMetadata()
  }

  const applyKeyMetadataResult = async (
    requestKeyId: string,
    response: { key_metadata?: KmsKeyMetadata | null; etag?: string },
  ) => {
    if (selectedKeyIdRef.current === requestKeyId) {
      applyKeyMetadataReceipt(response)
      await refreshKeyMetadata()
    } else {
      await refreshKeyListForMetadata()
    }
  }

  const refreshSelectedKeyDetails = () => {
    setKeyDetailsError(null)
    setKeyMetadataError(null)
    setKeyDetailsReloadVersion((value) => value + 1)
  }

  const applyKeyMetadataReceipt = (response: { key_metadata?: KmsKeyMetadata | null; etag?: string }) => {
    if (response.key_metadata) {
      keyDetailsRef.current = response.key_metadata
      setKeyDetails(response.key_metadata)
    }
    if (response.etag) setKeyDetailsEtag(response.etag)
  }

  const handleSaveKeyDescription = async () => {
    if (!selectedKeyId || !keyDetails || savingKeyMetadata) return
    const requestKeyId = selectedKeyId
    if (!isValidKmsDescription(descriptionInput)) {
      setKeyMetadataError(t("Description must be 8192 bytes or fewer."))
      document.getElementById("kms-key-edit-description")?.focus()
      return
    }
    if (!beginMutation("kms-key-metadata")) return
    setSavingKeyMetadata("description")
    setKeyMetadataError(null)
    try {
      if (!(await checkAction("kms:UpdateKeyDescription", { keyId: requestKeyId }))) {
        throw new Error(t("Access Denied"))
      }
      const response = await updateKeyDescription(requestKeyId, descriptionInput, keyDetailsEtag)
      if (response.success === false) {
        throw new Error(response.message || t("Failed to update key description"))
      }
      message.success(t("Key description updated"))
      await applyKeyMetadataResult(requestKeyId, response)
    } catch (error) {
      const description = (error as Error).message || t("Failed to update key description")
      if (selectedKeyIdRef.current === requestKeyId) setKeyMetadataError(description)
      message.error(description)
    } finally {
      setSavingKeyMetadata(null)
      endMutation("kms-key-metadata")
    }
  }

  const handleAddKeyTag = async () => {
    if (!selectedKeyId || !keyDetails || savingKeyMetadata) return
    const requestKeyId = selectedKeyId
    const validation = validateKmsTag(tagKeyInput, tagValueInput)
    setTagValidationError(validation)
    if (validation) {
      document.getElementById(validation.field === "key" ? "kms-key-tag-key" : "kms-key-tag-value")?.focus()
      return
    }
    if (!beginMutation("kms-key-metadata")) return
    setSavingKeyMetadata("tag")
    setKeyMetadataError(null)
    try {
      if (!(await checkAction("kms:TagResource", { keyId: requestKeyId }))) {
        throw new Error(t("Access Denied"))
      }
      const response = await addKeyTags(requestKeyId, { [tagKeyInput]: tagValueInput }, keyDetailsEtag)
      if (response.success === false) {
        throw new Error(response.message || t("Failed to add key tag"))
      }
      message.success(t("Key tag added"))
      if (selectedKeyIdRef.current === requestKeyId) {
        setTagKeyInput("")
        setTagValueInput("")
        setTagValidationError(null)
      }
      await applyKeyMetadataResult(requestKeyId, response)
    } catch (error) {
      const description = (error as Error).message || t("Failed to add key tag")
      if (selectedKeyIdRef.current === requestKeyId) setKeyMetadataError(description)
      message.error(description)
    } finally {
      setSavingKeyMetadata(null)
      endMutation("kms-key-metadata")
    }
  }

  const handleRemoveKeyTag = async (tagKey: string) => {
    if (!selectedKeyId || !keyDetails || savingKeyMetadata || !beginMutation("kms-key-metadata")) return
    const requestKeyId = selectedKeyId
    setSavingKeyMetadata(`untag:${tagKey}`)
    setKeyMetadataError(null)
    try {
      if (!(await checkAction("kms:UntagResource", { keyId: requestKeyId }))) {
        throw new Error(t("Access Denied"))
      }
      const response = await removeKeyTags(requestKeyId, [tagKey], keyDetailsEtag)
      if (response.success === false) {
        throw new Error(response.message || t("Failed to remove key tag"))
      }
      message.success(t("Key tag removed"))
      await applyKeyMetadataResult(requestKeyId, response)
    } catch (error) {
      const description = (error as Error).message || t("Failed to remove key tag")
      if (selectedKeyIdRef.current === requestKeyId) setKeyMetadataError(description)
      message.error(description)
    } finally {
      setSavingKeyMetadata(null)
      endMutation("kms-key-metadata")
    }
  }

  const handleStartKMS = async (force: boolean) => {
    if (statusError || loadingStatus || !beginMutation("start-kms")) return
    setStartingKMS(true)
    try {
      if (!(await checkAction("kms:ServiceControl"))) throw new Error(t("Access Denied"))
      const res = await startKMS(force ? { force: true } : {})
      if (res?.success) {
        message.success(force ? t("KMS service restarted successfully") : t("KMS service started successfully"))
        try {
          await loadStatus(false)
        } catch (refreshError) {
          message.warning((refreshError as Error).message || t("Failed to load KMS status"))
        }
      } else {
        message.error(
          (force ? t("Failed to restart KMS service") : t("Failed to start KMS service")) +
            ": " +
            (res?.message || t("Unknown")),
        )
        await reconcileMutationState()
      }
    } catch (error) {
      message.error((error as Error).message || t("Failed to start KMS service"))
      await reconcileMutationState(true)
    } finally {
      setStartingKMS(false)
      endMutation("start-kms")
    }
  }

  const handleStopKMS = async (etag?: string) => {
    if (statusError || loadingStatus || !beginMutation("stop-kms")) return
    setStoppingKMS(true)
    try {
      if (!(await checkAction("kms:ServiceControl"))) throw new Error(t("Access Denied"))
      const res = await stopKMS(etag)
      if (res?.success) {
        message.success(t("KMS service stopped successfully"))
        try {
          await loadStatus(false)
        } catch (refreshError) {
          message.warning((refreshError as Error).message || t("Failed to load KMS status"))
        }
      } else {
        message.error(t("Failed to stop KMS service") + ": " + (res?.message || t("Unknown")))
        await reconcileMutationState()
      }
    } catch (error) {
      message.error((error as Error).message || t("Failed to stop KMS service"))
      await reconcileMutationState(true)
    } finally {
      setStoppingKMS(false)
      endMutation("stop-kms")
    }
  }

  const requestStartKMS = () => {
    if (!canControlKms || statusError || loadingStatus || mutationLocked) return
    setPendingServiceAction({ action: isRunning ? "restart" : "start" })
  }

  const requestStopKMS = () => {
    if (!canControlKms || statusError || loadingStatus || mutationLocked) return
    setPendingServiceAction({ action: "stop", etag: status?.service_etag })
  }

  const confirmServiceAction = async () => {
    const action = pendingServiceAction
    if (!action) return
    setPendingServiceAction(null)
    if (action === "stop") {
      await handleStopKMS(serviceRequest?.etag)
    } else {
      await handleStartKMS(action === "restart")
    }
  }

  const finishKeyWrite = async (result: KmsKeyResult) => {
    setKeyRecovery(result.state === "UNCONFIRMED" || result.state === "FAILED" ? result : null)
    if (result.state === "UNCONFIRMED") return
    if (result.state === "CREATED") message.success(t("KMS key created successfully"))
    else if (canControlKms) {
      try {
        const current = await loadStatus(false)
        if (result.state === "APPLIED") {
          if (current.config_etag === result.configEtag && current.config_summary?.default_key_id === result.keyId)
            message.success(t("Default SSE key updated successfully"))
          else
            message.warning(
              t("KMS configuration changed on the server. Reset the form to the current status before saving."),
            )
        }
      } catch (error) {
        message.warning((error as Error).message || t("Failed to load KMS status"))
      }
    }
    if (canListKeys && !(await loadKeys(currentMarker, false))) message.warning(t("Failed to fetch KMS keys"))
  }

  const handleKeyRecovery = async () => {
    if (!keyRecovery || !beginMutation("recover-key")) return
    try {
      if (!(await checkAction("kms:Configure"))) throw new Error(t("Access Denied"))
      if (keyRecovery.state === "UNCONFIRMED") await finishKeyWrite(await keyRecovery.check())
      else if (canSetCreatedKeyAsDefault && status?.config_etag)
        await finishKeyWrite(await keyRecovery.assign(status.config_etag))
    } catch (error) {
      message.error((error as Error).message || t("Save Failed"))
      await reconcileMutationState()
    } finally {
      endMutation("recover-key")
    }
  }

  const closeCreateKey = () => {
    setCreateKeyOpen(false)
    setCreateKeyName("")
    setCreateKeyDescription("")
    setCreateKeySetAsDefault(undefined)
  }

  const handleCreateKey = async () => {
    if (keyRecovery || (createKeySetAsDefault && !canSetCreatedKeyAsDefault)) return
    if (statusError || keysError || loadingKeys || loadingStatus || !beginMutation("create-key")) return
    setCreatingKey(true)
    try {
      if (!(await checkAction("kms:Configure"))) throw new Error(t("Access Denied"))
      const tags: Record<string, string> = { created_by: "console" }
      if (createKeyName.trim()) {
        tags.name = createKeyName.trim()
      }
      const result = await createKey(
        {
          key_usage: "EncryptDecrypt",
          description: createKeyDescription.trim() || undefined,
          tags,
        },
        createKeySetAsDefault,
      )
      if (result.state !== "LEGACY") {
        closeCreateKey()
        await finishKeyWrite(result)
        return
      }
      const { response } = result
      const createdKeyId = response.key_id ?? response.key_metadata?.key_id

      if (response.success === false) {
        message.error(response.message || t("Failed to create KMS key"))
        await reconcileMutationState()
        return
      }

      message.success(t("KMS key created successfully"))
      closeCreateKey()

      if (createKeySetAsDefault && createdKeyId && canSetCreatedKeyAsDefault) {
        const updated = await submitConfiguration(createdKeyId, "defaultKey", buildFormStateFromStatus(status))
        if (!updated) {
          const recoveryMessage = t(
            "Key created but could not update the default SSE key. The new key ID has been placed in the default key field so you can retry saving the configuration.",
          )
          setFormState((current) => ({ ...current, defaultKeyId: createdKeyId }))
          setConfigFormError(recoveryMessage)
          setConfigFormErrorField("defaultKeyId")
          message.warning(recoveryMessage)
        }
      }

      if (showKeys) {
        const keysSynced = await loadKeys(currentMarker, false)
        if (!keysSynced) message.warning(t("Failed to fetch KMS keys"))
      }
    } catch (error) {
      if (error instanceof KmsDefaultUnavailable) {
        setCreateKeySetAsDefault(undefined)
        message.warning(
          t(
            "This server cannot safely change the default key during creation. Create the key without changing the default.",
          ),
        )
        return
      }
      if (error instanceof KmsKeyCreationUnconfirmed) {
        message.warning(t("The KMS key may have been created. Check the key list before trying again."))
      } else {
        message.error((error as Error).message || t("Failed to create KMS key"))
      }
      closeCreateKey()
      await reconcileMutationState(error instanceof KmsKeyCreationUnconfirmed)
    } finally {
      setCreatingKey(false)
      endMutation("create-key")
    }
  }

  const handleConfirmKeyAction = async () => {
    if (!pendingKeyAction || pendingKeyAction.preparing) return
    if (!showKeys || loadingKeys || keysError || loadingStatus || !beginMutation("key-action")) return

    setProcessingKeyAction(true)
    try {
      const keyId = pendingKeyAction.key.key_id
      const action = pendingKeyAction.type
      if (
        staticKmsReadOnly ||
        (action === "rotate" && capabilities?.rotate === false) ||
        ((action === "disable" || action === "enable") && capabilities?.enable_disable === false) ||
        ((action === "scheduleDelete" || action === "cancelDeletion") && capabilities?.schedule_deletion === false) ||
        (action === "forceDelete" && capabilities?.physical_delete === false)
      )
        return
      if (!(await checkAction(KEY_ACTION_PERMISSIONS[action], { keyId }))) throw new Error(t("Access Denied"))

      // Only deletion has to spare the default SSE key; enable, disable and
      // rotate are safe for it.
      if (action === "scheduleDelete" || action === "forceDelete") {
        if (defaultKeyUnavailable) return
        const latestStatus = await loadStatus(false)
        if (
          !latestStatus?.config_summary ||
          latestStatus.config_summary.default_key_id === pendingKeyAction.key.key_id
        ) {
          message.error(t("Cannot delete the default SSE key. Choose another default key first."))
          return
        }
      }

      if (action !== "forceDelete" && pendingKeyAction.submit) {
        const result = await pendingKeyAction.submit()
        if (result.state === "SUCCEEDED") message.success(t(KEY_ACTION_SUCCESS_MESSAGES[action]))
        else {
          const state =
            result.state === "FAILED" ? t("Failed Status") : result.state === "RUNNING" ? t("Running") : t("Unknown")
          const notice = state + " · " + t("Operation ID") + " " + result.operation
          if (result.state === "FAILED") message.error(notice)
          else message.warning(notice)
        }
      } else if (action === "scheduleDelete") {
        const response = await deleteKey(keyId, {
          pending_window_in_days: DEFAULT_PENDING_DELETE_DAYS,
        })
        if (response.success === false) {
          message.error(response.message || t("Failed to schedule key deletion"))
          setPendingKeyAction(null)
          await reconcileMutationState()
          return
        }
        message.success(t("Key deletion scheduled successfully"))
      } else if (action === "forceDelete") {
        if (!isImmediateKeyDeletionConfirmed(keyId, confirmKeyId)) return
        const page = await getKeyList({ limit: KEY_LIST_LIMIT, marker: currentMarker || undefined })
        if (!page.keys?.some((item) => item.key_id === keyId && isKeyPendingDeletion(item.status))) {
          message.error(t("This key is no longer pending deletion. Refresh the key list."))
          setPendingKeyAction(null)
          await loadKeys(currentMarker, false)
          return
        }
        if (pendingKeyAction.submit) {
          await pendingKeyAction.submit(confirmKeyId)
        } else {
          const response = await forceDeleteKey(pendingKeyAction.key.key_id, confirmKeyId)
          if (response.success === false) {
            message.error(response.message || t("Failed to force delete key"))
            setPendingKeyAction(null)
            await reconcileMutationState()
            return
          }
        }
        message.success(t("Key deleted immediately"))
      } else if (action === "cancelDeletion") {
        const response = await cancelKeyDeletion(keyId)
        if (response.success === false) {
          message.error(response.message || t("Failed to cancel key deletion"))
          setPendingKeyAction(null)
          await reconcileMutationState()
          return
        }
        message.success(t("Key deletion canceled successfully"))
      } else if (action === "enable" || action === "disable" || action === "rotate") {
        const response =
          action === "enable"
            ? await enableKey(keyId)
            : action === "disable"
              ? await disableKey(keyId)
              : await rotateKey(keyId)
        if (response.success === false) {
          message.error(response.message || t("Failed to update key status"))
          setPendingKeyAction(null)
          await reconcileMutationState()
          return
        }
        message.success(t(KEY_ACTION_SUCCESS_MESSAGES[action]))
      }

      setPendingKeyAction(null)
      const keysSynced = await loadKeys(currentMarker, false)
      if (!keysSynced) message.warning(t("Failed to fetch KMS keys"))
    } catch (error) {
      message.error((error as Error).message || t("Failed to update key status"))
      setPendingKeyAction(null)
      await reconcileMutationState(true)
    } finally {
      setProcessingKeyAction(false)
      endMutation("key-action")
    }
  }

  const keyActionTitle =
    pendingKeyAction?.type === "forceDelete"
      ? t("Delete Key Immediately")
      : pendingKeyAction?.type === "cancelDeletion"
        ? t("Cancel Key Deletion")
        : pendingKeyAction?.type === "enable"
          ? t("Enable Key")
          : pendingKeyAction?.type === "disable"
            ? t("Disable Key")
            : pendingKeyAction?.type === "rotate"
              ? t("Rotate Key")
              : t("Schedule Key Deletion")

  const keyActionDescription =
    pendingKeyAction?.type === "forceDelete"
      ? t(
          "This permanently deletes the key now instead of waiting for its scheduled deletion date. Objects encrypted with it can never be decrypted again.",
        )
      : pendingKeyAction?.type === "cancelDeletion"
        ? t("This restores the key from the pending deletion state.")
        : pendingKeyAction?.type === "enable"
          ? t("This key can encrypt and decrypt again after it is enabled.")
          : pendingKeyAction?.type === "disable"
            ? t(
                "Requests that use this key will fail while it is disabled. Data already encrypted with it stays encrypted.",
              )
            : pendingKeyAction?.type === "rotate"
              ? t(
                  "The backend creates new key material for this key. New writes use the new version, and existing objects keep working until you rekey them.",
                )
              : t("This schedules the key for deletion using the default pending window.")
  const serviceActionDescription =
    pendingServiceAction === "stop"
      ? t("KMS will be stopped. SSE and key management will be unavailable until you start KMS again.")
      : t("Changing KMS service state may briefly interrupt SSE requests.")
  const isPendingDefaultKey =
    !statusUnavailable && pendingKeyAction?.key.key_id === status?.config_summary?.default_key_id

  const backendTypeLabels: Record<ConfigFormState["backendType"], string> = {
    unsupported: t("Unsupported KMS backend"),
    local: t("Local filesystem"),
    "vault-kv2": t("HashiCorp Vault KV2"),
    "vault-transit": t("HashiCorp Vault Transit Engine"),
    static: t("Static single-key (built-in, dev/testing only)"),
    aws: t("AWS KMS"),
  }
  const mutationLocked = Boolean(activeMutation || statusError || loadingStatus)
  const unsupportedKmsReadOnly = formState.backendType === "unsupported"
  const staticKmsReadOnly =
    hasConfiguration && (status?.backend_type === "Static" || formState.backendType === "static")
  const plaintextAwsEndpoint = formState.awsEndpointUrl.trim().toLowerCase().startsWith("http://")
  const formDisabled =
    !canConfigureKms ||
    mutationLocked ||
    loadingStatus ||
    submittingConfig ||
    Boolean(configBaselineConflict) ||
    Boolean(keyRecovery) ||
    unsupportedKmsReadOnly ||
    staticKmsReadOnly
  const mutationInFlight = Boolean(activeMutation || submittingConfig || creatingKey || processingKeyAction)
  const canSetCreatedKeyAsDefault =
    canConfigureKms &&
    isRunning &&
    configurationReadable &&
    status?.backend_type !== "Static" &&
    !isConfigDirty &&
    !configBaselineConflict
  const resetDisabled =
    mutationLocked || loadingStatus || submittingConfig || (!isConfigDirty && !configBaselineConflict)

  // Absent capabilities mean the server did not say, not that the backend cannot
  // do it, so an undefined flag keeps the action available.
  const keyVersion = (key: KmsKeyInfo) =>
    capabilities?.versioning === true && status?.backend_type !== "AWS" && key.version != null ? key.version : "—"

  const getKeyLifecycleActions = (key: KmsKeyInfo) => {
    const locked = Boolean(activeMutation) || loadingStatus || loadingKeys || Boolean(keysError) || staticKmsReadOnly
    const enableDisableSupported = capabilities?.enable_disable !== false
    return {
      enable: {
        visible: enableDisableSupported && isKeyDisabled(key.status),
        disabled: locked || !canAction("kms:EnableKey", { keyId: key.key_id }),
      },
      disable: {
        visible: enableDisableSupported && isKeyEnabled(key.status),
        disabled: locked || !canAction("kms:DisableKey", { keyId: key.key_id }),
      },
      rotate: {
        visible: capabilities?.rotate !== false && !isKeyPendingDeletion(key.status) && !isKeyDisabled(key.status),
        disabled: locked || !canAction("kms:RotateKey", { keyId: key.key_id }),
      },
    }
  }

  const selectedKeyDescribeAllowed = selectedKeyId ? canAction("kms:DescribeKey", { keyId: selectedKeyId }) : false
  const pendingDeleteDescribeState = pendingDeleteKeyId
    ? capabilityState("kms.describe", { keyId: pendingDeleteKeyId })
    : "denied"
  const pendingDeleteDescribeAllowed = pendingDeleteDescribeState === "allowed"
  const pendingDeleteDescribeDenied = pendingDeleteDescribeState === "denied"
  const pendingDeleteDescribeBlocked =
    Boolean(pendingDeleteKeyId) && !pendingDeleteDescribeAllowed && !pendingDeleteDescribeDenied
  const pendingDeleteImpactPending = Boolean(
    pendingDeleteDescribeAllowed && keyImpactKey !== pendingDeleteKeyId && !keyImpactError,
  )
  const metadataSupported = capabilities?.update_key_metadata !== false && !staticKmsReadOnly
  const metadataLocked = Boolean(activeMutation) || loadingStatus || savingKeyMetadata !== null
  const canEditSelectedDescription =
    Boolean(selectedKeyId) && metadataSupported && canAction("kms:UpdateKeyDescription", { keyId: selectedKeyId ?? "" })
  const canTagSelectedKey =
    Boolean(selectedKeyId) && metadataSupported && canAction("kms:TagResource", { keyId: selectedKeyId ?? "" })
  const canUntagSelectedKey =
    Boolean(selectedKeyId) && metadataSupported && canAction("kms:UntagResource", { keyId: selectedKeyId ?? "" })
  const kmsSummary = status?.config_summary
  const kmsBackendSummary = kmsSummary?.backend_summary
  const kmsBackupStatusKey =
    statusKind === "Running" || statusKind === "Configured"
      ? [
          statusKind,
          status?.backend_type ?? kmsSummary?.backend_type ?? "",
          status?.service_etag ?? "",
          status?.config_etag ?? "",
          kmsSummary?.default_key_id ?? "",
          kmsBackendSummary?.backend_type ?? "",
          kmsBackendSummary?.key_dir ?? "",
          kmsBackendSummary?.address ?? "",
          kmsBackendSummary?.key_id ?? "",
          kmsBackendSummary?.region ?? "",
          kmsBackendSummary?.endpoint_url ?? "",
        ].join(":")
      : statusKind
  const kmsRestoreConfigKey =
    statusKind === "Running" || statusKind === "Configured"
      ? JSON.stringify([
          status?.backend_type ?? kmsSummary?.backend_type ?? null,
          status?.config_etag ?? null,
          kmsSummary?.default_key_id ?? null,
          kmsSummary?.timeout_seconds ?? null,
          kmsSummary?.retry_attempts ?? null,
          kmsSummary?.enable_cache ?? null,
          kmsSummary?.max_cached_keys ?? null,
          kmsSummary?.cache_ttl_seconds ?? null,
          kmsSummary?.cache_summary?.enable_metrics ?? null,
          kmsSummary?.cache_summary?.enabled ?? null,
          kmsSummary?.cache_summary?.max_keys ?? null,
          kmsSummary?.cache_summary?.max_cached_keys ?? null,
          kmsSummary?.cache_summary?.cache_ttl_seconds ?? null,
          kmsSummary?.cache_summary?.ttl_seconds ?? null,
          kmsBackendSummary?.backend_type ?? null,
          kmsBackendSummary?.key_dir ?? null,
          kmsBackendSummary?.file_permissions ?? null,
          kmsBackendSummary?.has_master_key ?? null,
          kmsBackendSummary?.address ?? null,
          kmsBackendSummary?.auth_method_type ?? null,
          kmsBackendSummary?.has_stored_credentials ?? null,
          kmsBackendSummary?.namespace ?? null,
          kmsBackendSummary?.mount_path ?? null,
          kmsBackendSummary?.kv_mount ?? null,
          kmsBackendSummary?.key_path_prefix ?? null,
          kmsBackendSummary?.skip_tls_verify ?? null,
          kmsBackendSummary?.has_custom_ca ?? null,
          kmsBackendSummary?.has_client_identity ?? null,
          kmsBackendSummary?.key_id ?? null,
          kmsBackendSummary?.region ?? null,
          kmsBackendSummary?.endpoint_url ?? null,
        ])
      : statusKind

  return (
    <>
      <Page>
        <PageHeader
          description={
            <p className="text-muted-foreground">
              {t("Configure server-side encryption for your objects using external key management services.")}
            </p>
          }
        >
          <h1 className="text-2xl font-bold">{t("Encryption & Keys")}</h1>
        </PageHeader>

        <div className="grid items-start gap-8 lg:grid-cols-[13rem_minmax(0,1fr)]">
          <SectionNavigation
            items={[
              ...(canControlKms ? [{ href: "#kms-overview", label: t("KMS Status Overview") }] : []),
              ...(showKeys || showLookup ? [{ href: "#kms-keys", label: t("KMS Keys Management") }] : []),
              ...(canConfigureKms && (!canControlKms || configurationReadable)
                ? [{ href: "#kms-configuration", label: t("KMS Configuration") }]
                : []),
              ...(showRekey ? [{ href: "#kms-rekey", label: t("Rekey Existing Objects") }] : []),
              ...(canBackupKms || canRestoreKms ? [{ href: "#kms-backup", label: t("KMS Backup & Restore") }] : []),
            ]}
          />
          <div className="min-w-0 space-y-10">
            {statusError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Failed to load KMS status")}</AlertTitle>
                <AlertDescription>{statusError}</AlertDescription>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={handleRefresh}
                  disabled={Boolean(activeMutation) || loadingStatus}
                >
                  {t("Refresh")}
                </Button>
              </Alert>
            ) : null}
            <KmsPanel visible={canControlKms} id="kms-overview" className="configuration-panel scroll-mt-24">
              <CardHeader className="space-y-2">
                <div className="flex flex-wrap items-center gap-3">
                  <h2 className="text-base font-semibold sm:text-lg">{t("KMS Status Overview")}</h2>
                  <Badge variant={getStateBadgeVariant(statusBadgeValue)} className="text-sm uppercase">
                    {loadingStatus ? t("Loading…") : getKmsStatusText()}
                  </Badge>
                  {capabilities?.production_supported === false ? (
                    <Badge variant="destructive" className="text-sm">
                      {t("Development / testing backend — not supported for production")}
                    </Badge>
                  ) : null}
                </div>
                <CardDescription>{getKmsStatusDescription()}</CardDescription>
                {!statusError && status?.backend_type && (
                  <CardDescription>
                    {t("Backend")}: {status.backend_type}
                  </CardDescription>
                )}
              </CardHeader>
              <CardContent className="space-y-4">
                {!statusError ? (
                  <dl className="grid gap-4 bg-muted p-4 sm:grid-cols-2 xl:grid-cols-4">
                    <div className="space-y-1">
                      <dt className="text-xs text-muted-foreground">{t("Backend Type")}</dt>
                      <dd className="text-sm font-medium text-foreground">
                        {status?.backend_type ?? t("Not configured")}
                      </dd>
                    </div>
                    <div className="space-y-1">
                      <dt className="text-xs text-muted-foreground">{t("Status")}</dt>
                      <dd className="break-all text-sm font-medium text-foreground">
                        {loadingStatus ? t("Loading…") : getKmsStatusText()}
                      </dd>
                    </div>
                    <div className="space-y-1">
                      <dt className="text-xs text-muted-foreground">{t("Health")}</dt>
                      <dd className="text-sm font-medium text-foreground">
                        {status?.healthy == null ? t("Unknown") : status.healthy ? t("Healthy") : t("Unhealthy")}
                      </dd>
                    </div>
                    <div className="space-y-1">
                      <dt className="text-xs text-muted-foreground">{t("Default SSE Key")}</dt>
                      <dd className="break-all text-sm font-medium text-foreground">
                        {configurationReadable ? status?.config_summary?.default_key_id || t("Not set") : t("Unknown")}
                      </dd>
                    </div>
                  </dl>
                ) : null}

                {!statusError && statusKind === "Error" ? (
                  <Alert variant="destructive">
                    <AlertTitle>{t("KMS service has errors")}</AlertTitle>
                    <AlertDescription>
                      {typeof status?.status === "object" && status?.status && "Error" in status.status
                        ? status.status.Error
                        : t("KMS server status unknown")}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {statusKind === "Configured" && (
                  <Alert>
                    <AlertTitle>{t("KMS configured but not started")}</AlertTitle>
                    <AlertDescription>{t("Start KMS to make SSE and key management available.")}</AlertDescription>
                  </Alert>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={refreshingStatus || Boolean(activeMutation) || loadingStatus}
                    onClick={handleRefresh}
                  >
                    {refreshingStatus ? (
                      <Spinner className="size-4" />
                    ) : (
                      <RiRefreshLine className="size-4" aria-hidden />
                    )}
                    {t("Refresh")}
                  </Button>

                  {hasConfiguration && (
                    <Button
                      size="sm"
                      variant="default"
                      onClick={requestStartKMS}
                      disabled={!canControlKms || startingKMS || mutationLocked || loadingStatus}
                    >
                      {startingKMS ? <Spinner className="size-4" /> : null}
                      {isRunning ? t("Restart KMS") : t("Start KMS")}
                    </Button>
                  )}

                  {(hasConfiguration || (canControlKms && !statusError)) && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button size="sm" variant="outline">
                            {t("Advanced Actions")}
                          </Button>
                        }
                      />
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          disabled={!canControlKms || reloadingKMS || mutationLocked}
                          onClick={() => void handleReloadKMS()}
                        >
                          {reloadingKMS ? t("Reloading configuration…") : t("Reload Persisted Configuration")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          disabled={!canClearKmsCache || !isRunning || clearingCache || mutationLocked}
                          onClick={handleClearCache}
                        >
                          {clearingCache ? t("Clearing cache…") : t("Clear Cache")}
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          disabled={!canControlKms || !isRunning || stoppingKMS || mutationLocked}
                          onClick={requestStopKMS}
                          className="text-destructive focus:text-destructive"
                        >
                          {stoppingKMS ? t("Stopping KMS…") : t("Stop KMS")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </CardContent>
            </KmsPanel>

            {statusUnavailable && canClearKmsCache && (
              <Button
                type="button"
                variant="outline"
                disabled={clearingCache || Boolean(activeMutation)}
                onClick={handleClearCache}
              >
                {t("Clear Cache")}
              </Button>
            )}
            {showLookup && (
              <Card id="kms-keys" className="configuration-panel scroll-mt-24">
                <CardContent>
                  <ResourceLookup
                    id="kms-key-lookup"
                    label={t("KMS Key ID")}
                    onOpen={async (keyId) => {
                      if (!(await checkAction("kms:DescribeKey", { keyId }))) {
                        message.error(t("Access Denied"))
                        return
                      }
                      setSelectedKeyId(keyId)
                    }}
                  />
                </CardContent>
              </Card>
            )}
            {keyRecovery && canConfigureKms && (
              <Alert>
                <AlertTitle>
                  {keyRecovery.state === "UNCONFIRMED"
                    ? t(
                        "The KMS change could not be confirmed. Check the original request before making another change.",
                      )
                    : t("The key was created, but it was not set as the default.")}
                </AlertTitle>
                {keyRecovery.state === "FAILED" && (
                  <AlertDescription className="break-all">
                    <span>
                      {t("KMS Key ID")} · {keyRecovery.keyId}
                    </span>
                    {status?.config_summary?.default_key_id && (
                      <span>
                        {t("Default SSE Key")} · {status.config_summary.default_key_id}
                      </span>
                    )}
                  </AlertDescription>
                )}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleKeyRecovery}
                    disabled={
                      Boolean(activeMutation) ||
                      loadingStatus ||
                      (keyRecovery.state === "FAILED" && (!canSetCreatedKeyAsDefault || !status?.config_etag))
                    }
                  >
                    {keyRecovery.state === "UNCONFIRMED" ? t("Verify") : t("Set as default SSE key")}
                  </Button>
                  {keyRecovery.state === "FAILED" && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={Boolean(activeMutation)}
                      onClick={() => setKeyRecovery(null)}
                    >
                      {t("Close")}
                    </Button>
                  )}
                </div>
              </Alert>
            )}
            {!canListKeys && canConfigureKms && (isRunning || !canControlKms) && !staticKmsReadOnly && (
              <Button
                type="button"
                onClick={() => setCreateKeyOpen(true)}
                disabled={Boolean(activeMutation) || loadingStatus || Boolean(keyRecovery)}
              >
                <RiAddLine className="size-4" aria-hidden />
                {t("Create Key")}
              </Button>
            )}
            {showKeys && (
              <Card id="kms-keys" className="configuration-panel scroll-mt-24">
                <CardHeader className="gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <h2 className="text-base font-semibold sm:text-lg">{t("KMS Keys Management")}</h2>
                      <CardDescription>
                        {t("Create a new KMS key and optionally make it the default SSE key.")}
                      </CardDescription>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={loadingKeys || Boolean(activeMutation) || loadingStatus}
                        onClick={() => void loadKeys(currentMarker)}
                      >
                        {loadingKeys ? (
                          <Spinner className="size-4" />
                        ) : (
                          <RiRefreshLine className="size-4" aria-hidden />
                        )}
                        {t("Refresh")}
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => setCreateKeyOpen(true)}
                        disabled={
                          !canConfigureKms ||
                          Boolean(activeMutation) ||
                          loadingKeys ||
                          loadingStatus ||
                          Boolean(keysError) ||
                          Boolean(statusError) ||
                          Boolean(keyRecovery) ||
                          staticKmsReadOnly
                        }
                      >
                        <RiAddLine className="size-4" aria-hidden />
                        {t("Create Key")}
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <Alert>
                    <AlertTitle>{t("Two-stage key deletion")}</AlertTitle>
                    <AlertDescription>
                      {t(
                        "Schedule a deletion first; it can be canceled during the waiting period. Only a key in PendingDeletion can be deleted immediately, and the server must allow immediate deletion.",
                      )}
                    </AlertDescription>
                  </Alert>

                  {keysError ? (
                    <Alert variant="destructive">
                      <AlertTitle>{t("Failed to fetch KMS keys")}</AlertTitle>
                      <AlertDescription>{keysError}</AlertDescription>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="mt-3"
                        onClick={() => void loadKeys(currentMarker)}
                        disabled={loadingKeys || Boolean(activeMutation) || loadingStatus}
                      >
                        {t("Refresh")}
                      </Button>
                    </Alert>
                  ) : null}

                  {!loadingKeys && !keysError && unreadableKeyIds.length > 0 ? (
                    <UnreadableKmsKeys ids={unreadableKeyIds} />
                  ) : null}

                  {loadingKeys ? (
                    <div className="flex items-center justify-center border py-10">
                      <Spinner className="size-5" />
                    </div>
                  ) : keys.length === 0 && unreadableKeyIds.length === 0 && !keysError ? (
                    <div className="border border-dashed py-10 text-center text-sm text-muted-foreground">
                      {t("No KMS keys found")}
                    </div>
                  ) : keys.length > 0 && !keysError ? (
                    <>
                      <div className="space-y-3 md:hidden">
                        {keys.map((key) => {
                          const isDefaultKey =
                            !statusUnavailable && key.key_id === status?.config_summary?.default_key_id
                          const isPendingDeletion = isKeyPendingDeletion(key.status)
                          const keyLifecycle = getKeyLifecycleActions(key)
                          return (
                            <article key={key.key_id} className="space-y-4 border p-4">
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0">
                                  <h3 className="break-all text-sm font-medium">{getKeyDisplayName(key)}</h3>
                                  <p className="mt-1 break-all text-xs text-muted-foreground">{key.key_id}</p>
                                </div>
                                <Badge variant={getStateBadgeVariant(key.status)}>{key.status || "-"}</Badge>
                              </div>
                              {isDefaultKey ? (
                                <p className="text-xs font-medium text-primary">{t("Default SSE Key")}</p>
                              ) : null}
                              <dl className="grid grid-cols-2 gap-3 text-sm">
                                <div>
                                  <dt className="text-xs text-muted-foreground">{t("Version")}</dt>
                                  <dd>{keyVersion(key)}</dd>
                                </div>
                                <div>
                                  <dt className="text-xs text-muted-foreground">{t("Algorithm")}</dt>
                                  <dd>{key.algorithm || "-"}</dd>
                                </div>
                                <div>
                                  <dt className="text-xs text-muted-foreground">{t("Created")}</dt>
                                  <dd>{formatTimestamp(key.created_at)}</dd>
                                </div>
                              </dl>
                              <div className="flex flex-wrap gap-2">
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="min-h-11 flex-1 sm:flex-none"
                                  disabled={!canAction("kms:DescribeKey", { keyId: key.key_id })}
                                  onClick={() => setSelectedKeyId(key.key_id)}
                                >
                                  {t("View Details")}
                                </Button>
                                {keyLifecycle.enable.visible ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-11 flex-1 sm:flex-none"
                                    disabled={keyLifecycle.enable.disabled}
                                    onClick={() => setPendingKeyAction({ type: "enable", key })}
                                  >
                                    {t("Enable")}
                                  </Button>
                                ) : null}
                                {keyLifecycle.disable.visible ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-11 flex-1 sm:flex-none"
                                    disabled={keyLifecycle.disable.disabled}
                                    onClick={() => setPendingKeyAction({ type: "disable", key })}
                                  >
                                    {t("Disable")}
                                  </Button>
                                ) : null}
                                {keyLifecycle.rotate.visible ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-11 flex-1 sm:flex-none"
                                    disabled={keyLifecycle.rotate.disabled}
                                    onClick={() => setPendingKeyAction({ type: "rotate", key })}
                                  >
                                    {t("Rotate")}
                                  </Button>
                                ) : null}
                                {isPendingDeletion ? (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-11 flex-1 sm:flex-none"
                                    disabled={
                                      !canAction("kms:DeleteKey", { keyId: key.key_id }) ||
                                      capabilities?.schedule_deletion === false ||
                                      Boolean(activeMutation) ||
                                      loadingStatus ||
                                      Boolean(keysError)
                                    }
                                    onClick={() => setPendingKeyAction({ type: "cancelDeletion", key })}
                                  >
                                    {t("Cancel Deletion")}
                                  </Button>
                                ) : (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    className="min-h-11 flex-1 sm:flex-none"
                                    disabled={
                                      !canAction("kms:DeleteKey", { keyId: key.key_id }) ||
                                      defaultKeyUnavailable ||
                                      capabilities?.schedule_deletion === false ||
                                      isDefaultKey ||
                                      Boolean(activeMutation) ||
                                      loadingStatus ||
                                      Boolean(keysError) ||
                                      staticKmsReadOnly
                                    }
                                    onClick={() => setPendingKeyAction({ type: "scheduleDelete", key })}
                                  >
                                    {t("Schedule Deletion")}
                                  </Button>
                                )}
                                {isPendingDeletion ? (
                                  <Button
                                    type="button"
                                    variant="destructive"
                                    className="min-h-11 flex-1 sm:flex-none"
                                    disabled={
                                      !canAction("kms:DeleteKey", { keyId: key.key_id }) ||
                                      defaultKeyUnavailable ||
                                      capabilities?.physical_delete === false ||
                                      isDefaultKey ||
                                      Boolean(activeMutation) ||
                                      loadingStatus ||
                                      Boolean(keysError) ||
                                      staticKmsReadOnly
                                    }
                                    onClick={() => setPendingKeyAction({ type: "forceDelete", key })}
                                  >
                                    {t("Delete Immediately")}
                                  </Button>
                                ) : null}
                              </div>
                            </article>
                          )
                        })}
                      </div>
                      <div className="hidden overflow-x-auto md:block">
                        <Table className="min-w-[52rem]">
                          <TableCaption className="sr-only">{t("KMS Keys Management")}</TableCaption>
                          <TableHeader>
                            <TableRow>
                              <TableHead scope="col">{t("Name")}</TableHead>
                              <TableHead scope="col">{t("KMS Key ID")}</TableHead>
                              <TableHead scope="col">{t("Status")}</TableHead>
                              <TableHead scope="col">{t("Version")}</TableHead>
                              <TableHead scope="col">{t("Algorithm")}</TableHead>
                              <TableHead scope="col">{t("Usage")}</TableHead>
                              <TableHead scope="col">{t("Created")}</TableHead>
                              <TableHead scope="col" className="sticky end-0 z-20 border-s bg-card text-end">
                                {t("Actions")}
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {keys.map((key) => {
                              const isPendingDeletion = isKeyPendingDeletion(key.status)
                              const isDefaultKey =
                                !statusUnavailable && key.key_id === status?.config_summary?.default_key_id
                              const keyLifecycle = getKeyLifecycleActions(key)
                              return (
                                <TableRow key={key.key_id} className="group">
                                  <TableCell className="font-medium">{getKeyDisplayName(key)}</TableCell>
                                  <TableCell className="max-w-[220px] truncate" title={key.key_id}>
                                    {key.key_id}
                                  </TableCell>
                                  <TableCell>
                                    <Badge variant={getStateBadgeVariant(key.status)}>{key.status || "-"}</Badge>
                                  </TableCell>
                                  <TableCell>{keyVersion(key)}</TableCell>
                                  <TableCell>{key.algorithm || "-"}</TableCell>
                                  <TableCell>{key.usage || "-"}</TableCell>
                                  <TableCell>{formatTimestamp(key.created_at)}</TableCell>
                                  <TableCell className="sticky end-0 z-10 border-s bg-card group-hover:bg-muted/50">
                                    <div className="flex justify-end">
                                      <DropdownMenu>
                                        <DropdownMenuTrigger
                                          render={
                                            <Button
                                              size="sm"
                                              variant="outline"
                                              aria-label={`${t("Actions")}: ${getKeyDisplayName(key)}`}
                                            >
                                              {t("Actions")}
                                            </Button>
                                          }
                                        />
                                        <DropdownMenuContent align="end">
                                          <DropdownMenuItem
                                            disabled={!canAction("kms:DescribeKey", { keyId: key.key_id })}
                                            onClick={() => setSelectedKeyId(key.key_id)}
                                          >
                                            {t("View Details")}
                                          </DropdownMenuItem>
                                          {keyLifecycle.enable.visible ? (
                                            <DropdownMenuItem
                                              onClick={() => setPendingKeyAction({ type: "enable", key })}
                                              disabled={keyLifecycle.enable.disabled}
                                            >
                                              {t("Enable")}
                                            </DropdownMenuItem>
                                          ) : null}
                                          {keyLifecycle.disable.visible ? (
                                            <DropdownMenuItem
                                              onClick={() => setPendingKeyAction({ type: "disable", key })}
                                              disabled={keyLifecycle.disable.disabled}
                                            >
                                              {t("Disable")}
                                            </DropdownMenuItem>
                                          ) : null}
                                          {keyLifecycle.rotate.visible ? (
                                            <DropdownMenuItem
                                              onClick={() => setPendingKeyAction({ type: "rotate", key })}
                                              disabled={keyLifecycle.rotate.disabled}
                                            >
                                              {t("Rotate")}
                                            </DropdownMenuItem>
                                          ) : null}
                                          {!isPendingDeletion && (
                                            <DropdownMenuItem
                                              onClick={() => setPendingKeyAction({ type: "scheduleDelete", key })}
                                              disabled={
                                                !canAction("kms:DeleteKey", { keyId: key.key_id }) ||
                                                defaultKeyUnavailable ||
                                                capabilities?.schedule_deletion === false ||
                                                isDefaultKey ||
                                                Boolean(activeMutation) ||
                                                loadingStatus ||
                                                Boolean(keysError) ||
                                                staticKmsReadOnly
                                              }
                                            >
                                              {t("Schedule Deletion")}
                                            </DropdownMenuItem>
                                          )}
                                          {isPendingDeletion && (
                                            <>
                                              <DropdownMenuItem
                                                onClick={() => setPendingKeyAction({ type: "cancelDeletion", key })}
                                                disabled={
                                                  !canAction("kms:DeleteKey", { keyId: key.key_id }) ||
                                                  capabilities?.schedule_deletion === false ||
                                                  Boolean(activeMutation) ||
                                                  loadingStatus ||
                                                  Boolean(keysError)
                                                }
                                              >
                                                {t("Cancel Deletion")}
                                              </DropdownMenuItem>
                                              <DropdownMenuSeparator />
                                              <DropdownMenuItem
                                                onClick={() => setPendingKeyAction({ type: "forceDelete", key })}
                                                disabled={
                                                  !canAction("kms:DeleteKey", { keyId: key.key_id }) ||
                                                  defaultKeyUnavailable ||
                                                  capabilities?.physical_delete === false ||
                                                  isDefaultKey ||
                                                  Boolean(activeMutation) ||
                                                  loadingStatus ||
                                                  Boolean(keysError) ||
                                                  staticKmsReadOnly
                                                }
                                                className="text-destructive focus:text-destructive"
                                              >
                                                {t("Delete Immediately")}
                                              </DropdownMenuItem>
                                            </>
                                          )}
                                        </DropdownMenuContent>
                                      </DropdownMenu>
                                    </div>
                                  </TableCell>
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    </>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      {t("Showing up to {count} keys per page", { count: KEY_LIST_LIMIT })}
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          previousMarkers.length === 0 ||
                          loadingKeys ||
                          Boolean(activeMutation) ||
                          loadingStatus ||
                          Boolean(keysError)
                        }
                        onClick={() => {
                          const previousMarker = previousMarkers[previousMarkers.length - 1] ?? ""
                          setPreviousMarkers((current) => current.slice(0, -1))
                          void loadKeys(previousMarker)
                        }}
                      >
                        <RiArrowLeftSLine className="size-4" aria-hidden />
                        {t("Previous")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={
                          !nextMarker || loadingKeys || Boolean(activeMutation) || loadingStatus || Boolean(keysError)
                        }
                        onClick={() => {
                          if (!nextMarker) return
                          setPreviousMarkers((current) => [...current, currentMarker])
                          void loadKeys(nextMarker)
                        }}
                      >
                        {t("Next")}
                        <RiArrowRightSLine className="size-4" aria-hidden />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {canConfigureKms && !canControlKms && <KmsConfigurationSummary />}
            <KmsPanel
              visible={canConfigureKms && canControlKms && configurationReadable}
              id="kms-configuration"
              className="configuration-panel scroll-mt-24"
            >
              <CardHeader>
                <h2 className="text-base font-semibold sm:text-lg">{t("KMS Configuration")}</h2>
                <CardDescription>{t("Configure the KMS backend, cache policy, and default SSE key.")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                {configFormError ? (
                  <Alert variant="destructive" role="alert">
                    <AlertTitle>{t("Please fix the form errors before saving")}</AlertTitle>
                    <AlertDescription id="kms-config-error">{configFormError}</AlertDescription>
                  </Alert>
                ) : null}
                {configBaselineConflict ? (
                  <Alert variant="destructive" role="alert">
                    <AlertTitle>{t("KMS configuration changed")}</AlertTitle>
                    <AlertDescription>{configBaselineConflict}</AlertDescription>
                  </Alert>
                ) : null}
                {formState.backendType === "local" ? (
                  <Alert>
                    <AlertTitle>{t("Warning")}</AlertTitle>
                    <AlertDescription>
                      {localKmsConfigured
                        ? t(
                            "Local KMS is intended for evaluation only. The key directory and file permissions are locked after configuration; changing or rotating the local master key is not supported.",
                          )
                        : t(
                            "Local KMS is intended for evaluation only. Keys created without a server-managed master key are stored using plaintext development mode. Do not use this backend for production data.",
                          )}
                    </AlertDescription>
                  </Alert>
                ) : null}
                {unsupportedKmsReadOnly ? (
                  <Alert variant="destructive">
                    <AlertTitle>{t("Unsupported KMS backend")}</AlertTitle>
                    <AlertDescription>
                      {t(
                        "This KMS backend is not supported by this Console version. Upgrade Console before reconfiguring KMS.",
                      )}
                    </AlertDescription>
                  </Alert>
                ) : null}
                <form
                  className="space-y-6"
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault()
                    void submitConfiguration()
                  }}
                >
                  <fieldset className="space-y-4 border-t pt-4">
                    <legend className="pe-2 text-sm font-semibold">{t("Backend and default key")}</legend>
                    <FieldGroup className="grid gap-4 lg:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor="kmsBackend">{t("KMS Backend")}</FieldLabel>
                        <FieldContent>
                          <Select
                            value={formState.backendType}
                            onValueChange={(value) =>
                              updateFormState("backendType", value as ConfigFormState["backendType"])
                            }
                            disabled={formDisabled || localKmsConfigured}
                          >
                            <SelectTrigger id="kmsBackend" className="w-full" aria-label={t("KMS Backend")}>
                              <SelectValue placeholder={t("Select backend type")}>
                                {backendTypeLabels[formState.backendType] ?? null}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              <SelectGroup>
                                {formState.backendType === "unsupported" ? (
                                  <SelectItem value="unsupported" disabled>
                                    {t("Unsupported KMS backend")}
                                  </SelectItem>
                                ) : null}
                                <SelectItem value="local">{t("Local filesystem (dev/testing only)")}</SelectItem>
                                <SelectItem value="vault-kv2">{t("HashiCorp Vault KV2")}</SelectItem>
                                <SelectItem value="vault-transit">{t("HashiCorp Vault Transit Engine")}</SelectItem>
                                <SelectItem value="static">
                                  {t("Static single-key (built-in, dev/testing only)")}
                                </SelectItem>
                                <SelectItem value="aws">{t("AWS KMS")}</SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        </FieldContent>
                        <FieldDescription>{t("Choose the backend used by SSE/KMS.")}</FieldDescription>
                      </Field>

                      <Field>
                        <FieldLabel htmlFor="defaultKeyId">{t("Default SSE Key")}</FieldLabel>
                        <FieldContent>
                          <Input
                            id="defaultKeyId"
                            name="defaultKeyId"
                            value={formState.defaultKeyId}
                            onChange={(event) => updateFormState("defaultKeyId", event.target.value)}
                            autoComplete="off"
                            placeholder={t("Enter the default SSE key ID")}
                            spellCheck={false}
                            disabled={formDisabled}
                          />
                        </FieldContent>
                        <FieldDescription>
                          {t("This key is used as the platform default SSE key for SSE-KMS and SSE-S3.")}
                        </FieldDescription>
                      </Field>
                    </FieldGroup>
                  </fieldset>

                  <fieldset className="space-y-4 border-t pt-4">
                    <legend className="pe-2 text-sm font-semibold">
                      {formState.backendType === "local"
                        ? t("Local filesystem")
                        : formState.backendType === "unsupported"
                          ? t("Unsupported KMS backend")
                          : formState.backendType === "static"
                            ? t("Static key configuration")
                            : formState.backendType === "aws"
                              ? t("AWS KMS configuration")
                              : t("Vault connection")}
                    </legend>
                    {formState.backendType === "unsupported" ? (
                      <Alert variant="destructive">
                        <AlertTitle>{t("Unsupported KMS backend")}</AlertTitle>
                        <AlertDescription>
                          {t("Console cannot safely edit a newer or unknown KMS backend type.")}
                        </AlertDescription>
                      </Alert>
                    ) : formState.backendType === "static" ? (
                      <FieldGroup className="grid gap-4 lg:grid-cols-2">
                        <Field>
                          <FieldLabel htmlFor="secretKey">{t("Secret Key")}</FieldLabel>
                          <FieldContent>
                            <Input
                              id="secretKey"
                              name="secretKey"
                              type="password"
                              value={formState.secretKey}
                              onChange={(event) => updateFormState("secretKey", event.target.value)}
                              autoComplete="off"
                              placeholder={t("Base64-encoded 32-byte AES-256 key")}
                              spellCheck={false}
                              disabled={formDisabled}
                              required
                              aria-required="true"
                              aria-invalid={configFormErrorField === "secretKey"}
                              aria-describedby={configFormErrorField === "secretKey" ? "kms-config-error" : undefined}
                            />
                          </FieldContent>
                          <FieldDescription>
                            {t("The base64-encoded 32-byte AES-256 key used to derive data encryption keys.")}
                          </FieldDescription>
                        </Field>
                      </FieldGroup>
                    ) : formState.backendType === "aws" ? (
                      <>
                        <FieldGroup className="grid gap-4 lg:grid-cols-2">
                          <Field>
                            <FieldLabel htmlFor="kmsAwsRegion">{t("Region")}</FieldLabel>
                            <FieldContent>
                              <Input
                                id="kmsAwsRegion"
                                name="kmsAwsRegion"
                                value={formState.awsRegion}
                                onChange={(event) => updateFormState("awsRegion", event.target.value)}
                                autoComplete="off"
                                placeholder="us-east-1"
                                spellCheck={false}
                                disabled={formDisabled}
                                required
                                aria-required="true"
                                aria-invalid={configFormErrorField === "kmsAwsRegion"}
                                aria-describedby={
                                  configFormErrorField === "kmsAwsRegion" ? "kms-config-error" : undefined
                                }
                              />
                            </FieldContent>
                            <FieldDescription>
                              {t("AWS region used for KMS requests, for example us-east-1.")}
                            </FieldDescription>
                          </Field>
                          <Field>
                            <FieldLabel htmlFor="kmsAwsEndpointUrl">{t("Endpoint")}</FieldLabel>
                            <FieldContent>
                              <Input
                                id="kmsAwsEndpointUrl"
                                name="kmsAwsEndpointUrl"
                                value={formState.awsEndpointUrl}
                                onChange={(event) => updateFormState("awsEndpointUrl", event.target.value)}
                                autoComplete="off"
                                placeholder="https://kms.us-east-1.amazonaws.com"
                                spellCheck={false}
                                disabled={formDisabled}
                                aria-invalid={configFormErrorField === "kmsAwsEndpointUrl"}
                                aria-describedby={
                                  configFormErrorField === "kmsAwsEndpointUrl" ? "kms-config-error" : undefined
                                }
                              />
                            </FieldContent>
                            <FieldDescription>
                              {t("Optional custom endpoint. Leave blank to use the regional AWS endpoint.")}
                            </FieldDescription>
                          </Field>
                        </FieldGroup>
                        {plaintextAwsEndpoint ? (
                          <Alert variant="destructive">
                            <AlertTitle>{t("Warning")}</AlertTitle>
                            <AlertDescription>
                              {t("Plaintext endpoints are for development only. Use an HTTPS endpoint in production.")}
                            </AlertDescription>
                          </Alert>
                        ) : null}
                        <FieldDescription>
                          {t(
                            "AWS credentials are resolved by the server's AWS provider chain and are never stored by the console.",
                          )}
                        </FieldDescription>
                      </>
                    ) : formState.backendType === "local" ? (
                      <FieldGroup className="grid gap-4 lg:grid-cols-2">
                        <Field>
                          <FieldLabel htmlFor="keyDir">{t("Local Key Directory")}</FieldLabel>
                          <FieldContent>
                            <Input
                              id="keyDir"
                              name="keyDir"
                              value={formState.keyDir}
                              onChange={(event) => updateFormState("keyDir", event.target.value)}
                              autoComplete="off"
                              placeholder={t("Enter an absolute path such as D:/data/kms-keys")}
                              spellCheck={false}
                              disabled={formDisabled || localKmsConfigured}
                              required
                              aria-required="true"
                              aria-invalid={configFormErrorField === "keyDir"}
                              aria-describedby={configFormErrorField === "keyDir" ? "kms-config-error" : undefined}
                            />
                          </FieldContent>
                          <FieldDescription>
                            {t("The directory must be an absolute path on the server.")}
                          </FieldDescription>
                        </Field>

                        <Field>
                          <FieldLabel htmlFor="filePermissions">{t("File Permissions")}</FieldLabel>
                          <FieldContent>
                            <Input
                              id="filePermissions"
                              name="filePermissions"
                              type="number"
                              inputMode="numeric"
                              min={0}
                              autoComplete="off"
                              value={formState.filePermissions}
                              onChange={(event) => updateFormState("filePermissions", event.target.value)}
                              placeholder="384"
                              disabled={formDisabled || localKmsConfigured}
                            />
                          </FieldContent>
                          <FieldDescription>{t("Use decimal values such as 384 for 0o600.")}</FieldDescription>
                        </Field>
                      </FieldGroup>
                    ) : (
                      <div className="space-y-4">
                        <Alert>
                          <AlertTitle>{t("Vault token authentication only")}</AlertTitle>
                          <AlertDescription>
                            {t("Vault AppRole is not supported in the first version of this console.")}
                          </AlertDescription>
                        </Alert>

                        <FieldGroup className="grid gap-4 lg:grid-cols-2">
                          <Field>
                            <FieldLabel htmlFor="vaultAddress">{t("Vault Server Address")}</FieldLabel>
                            <FieldContent>
                              <Input
                                id="vaultAddress"
                                name="vaultAddress"
                                type="url"
                                value={formState.address}
                                onChange={(event) => updateFormState("address", event.target.value)}
                                autoComplete="off"
                                placeholder="http://127.0.0.1:8200"
                                spellCheck={false}
                                disabled={formDisabled}
                                required
                                aria-required="true"
                                aria-invalid={configFormErrorField === "vaultAddress"}
                                aria-describedby={
                                  configFormErrorField === "vaultAddress" ? "kms-config-error" : undefined
                                }
                              />
                            </FieldContent>
                          </Field>

                          <Field>
                            <FieldLabel htmlFor="vaultToken">{t("Vault Token")}</FieldLabel>
                            <FieldContent>
                              <Input
                                id="vaultToken"
                                name="vaultToken"
                                type="password"
                                value={formState.vaultToken}
                                onChange={(event) => updateFormState("vaultToken", event.target.value)}
                                placeholder={
                                  hasStoredVaultCredentials
                                    ? t("Stored token is hidden. Enter a new token only to replace it.")
                                    : t("Enter your Vault authentication token")
                                }
                                autoComplete="off"
                                spellCheck={false}
                                disabled={formDisabled}
                                required={!hasStoredVaultCredentials}
                                aria-required={!hasStoredVaultCredentials ? "true" : "false"}
                                aria-invalid={configFormErrorField === "vaultToken"}
                                aria-describedby={
                                  configFormErrorField === "vaultToken" ? "kms-config-error" : undefined
                                }
                              />
                            </FieldContent>
                            <FieldDescription>
                              {hasStoredVaultCredentials
                                ? t("Leave blank to keep the stored Vault token.")
                                : t("Required: Vault authentication token")}
                            </FieldDescription>
                          </Field>
                        </FieldGroup>

                        <FieldGroup className="grid gap-4 lg:grid-cols-2">
                          <Field>
                            <FieldLabel htmlFor="vaultNamespace">{t("Vault Namespace")}</FieldLabel>
                            <FieldContent>
                              <Input
                                id="vaultNamespace"
                                name="vaultNamespace"
                                value={formState.namespace}
                                onChange={(event) => updateFormState("namespace", event.target.value)}
                                autoComplete="off"
                                placeholder={t("Optional Vault namespace")}
                                disabled={formDisabled}
                                spellCheck={false}
                              />
                            </FieldContent>
                          </Field>

                          <Field>
                            <FieldLabel htmlFor="transitMountPath">{t("Transit Mount Path")}</FieldLabel>
                            <FieldContent>
                              <Input
                                id="transitMountPath"
                                name="transitMountPath"
                                value={formState.mountPath}
                                onChange={(event) => updateFormState("mountPath", event.target.value)}
                                autoComplete="off"
                                placeholder="transit"
                                disabled={formDisabled}
                                required
                                aria-required="true"
                                aria-invalid={configFormErrorField === "transitMountPath"}
                                aria-describedby={
                                  configFormErrorField === "transitMountPath" ? "kms-config-error" : undefined
                                }
                                spellCheck={false}
                              />
                            </FieldContent>
                          </Field>

                          {formState.backendType === "vault-kv2" && (
                            <>
                              <Field>
                                <FieldLabel htmlFor="kvMount">{t("KV Mount")}</FieldLabel>
                                <FieldContent>
                                  <Input
                                    id="kvMount"
                                    name="kvMount"
                                    value={formState.kvMount}
                                    onChange={(event) => updateFormState("kvMount", event.target.value)}
                                    autoComplete="off"
                                    placeholder="secret"
                                    disabled={formDisabled}
                                    spellCheck={false}
                                  />
                                </FieldContent>
                              </Field>

                              <Field>
                                <FieldLabel htmlFor="keyPathPrefix">{t("Key Path Prefix")}</FieldLabel>
                                <FieldContent>
                                  <Input
                                    id="keyPathPrefix"
                                    name="keyPathPrefix"
                                    value={formState.keyPathPrefix}
                                    onChange={(event) => updateFormState("keyPathPrefix", event.target.value)}
                                    autoComplete="off"
                                    placeholder="rustfs/kms/keys"
                                    disabled={formDisabled}
                                    spellCheck={false}
                                  />
                                </FieldContent>
                              </Field>
                            </>
                          )}
                        </FieldGroup>

                        <div className="flex items-center gap-3 py-2">
                          <Checkbox
                            name="skipTlsVerify"
                            checked={formState.skipTlsVerify}
                            onCheckedChange={(checked) => updateFormState("skipTlsVerify", checked === true)}
                            id="skipTlsVerify"
                            disabled={formDisabled}
                          />
                          <label htmlFor="skipTlsVerify" className="text-sm">
                            {t("Skip TLS verification")}
                          </label>
                        </div>

                        <details ref={advancedTlsRef} className="space-y-4">
                          <summary className="cursor-pointer text-sm font-semibold">
                            {t("Advanced TLS")}
                            <span className="ml-2 font-normal text-muted-foreground">
                              {t("Custom CA")} · {t("mTLS client identity")}
                            </span>
                          </summary>

                          {hasStoredCustomCa || hasStoredClientIdentity ? (
                            <Alert>
                              <AlertTitle>
                                {[
                                  hasStoredCustomCa ? t("Custom CA: configured") : null,
                                  hasStoredClientIdentity ? t("mTLS client identity: configured") : null,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </AlertTitle>
                              <AlertDescription>
                                {t(
                                  "Stored TLS paths are never displayed. Re-enter the paths to keep them; saving with blank fields removes the stored TLS settings.",
                                )}
                              </AlertDescription>
                            </Alert>
                          ) : null}

                          <FieldGroup className="grid gap-4 lg:grid-cols-2">
                            <Field>
                              <FieldLabel htmlFor="caCertPath">{t("CA Certificate Path")}</FieldLabel>
                              <FieldContent>
                                <Input
                                  id="caCertPath"
                                  name="caCertPath"
                                  value={formState.caCertPath}
                                  onChange={(event) => updateFormState("caCertPath", event.target.value)}
                                  autoComplete="off"
                                  placeholder="/etc/rustfs/certs/vault-ca.pem"
                                  spellCheck={false}
                                  disabled={formDisabled}
                                  aria-invalid={configFormErrorField === "caCertPath"}
                                  aria-describedby={
                                    configFormErrorField === "caCertPath" ? "kms-config-error" : undefined
                                  }
                                />
                              </FieldContent>
                              <FieldDescription>
                                {t("PEM CA bundle trusted for the Vault connection.")}
                              </FieldDescription>
                            </Field>

                            <Field>
                              <FieldLabel htmlFor="clientCertPath">{t("Client Certificate Path")}</FieldLabel>
                              <FieldContent>
                                <Input
                                  id="clientCertPath"
                                  name="clientCertPath"
                                  value={formState.clientCertPath}
                                  onChange={(event) => updateFormState("clientCertPath", event.target.value)}
                                  autoComplete="off"
                                  placeholder="/etc/rustfs/certs/vault-client.pem"
                                  spellCheck={false}
                                  disabled={formDisabled}
                                  aria-invalid={configFormErrorField === "clientCertPath"}
                                  aria-describedby={
                                    configFormErrorField === "clientCertPath" ? "kms-config-error" : undefined
                                  }
                                />
                              </FieldContent>
                              <FieldDescription>
                                {t("PEM client certificate presented to Vault for mTLS.")}
                              </FieldDescription>
                            </Field>

                            <Field>
                              <FieldLabel htmlFor="clientKeyPath">{t("Client Key Path")}</FieldLabel>
                              <FieldContent>
                                <Input
                                  id="clientKeyPath"
                                  name="clientKeyPath"
                                  value={formState.clientKeyPath}
                                  onChange={(event) => updateFormState("clientKeyPath", event.target.value)}
                                  autoComplete="off"
                                  placeholder="/etc/rustfs/certs/vault-client.key"
                                  spellCheck={false}
                                  disabled={formDisabled}
                                  aria-invalid={configFormErrorField === "clientKeyPath"}
                                  aria-describedby={
                                    configFormErrorField === "clientKeyPath" ? "kms-config-error" : undefined
                                  }
                                />
                              </FieldContent>
                              <FieldDescription>
                                {t("PEM private key matching the client certificate.")}
                              </FieldDescription>
                            </Field>
                          </FieldGroup>
                          <p className="text-xs text-muted-foreground">
                            {t(
                              "Paths refer to PEM files on the RustFS server node. In a multi-node cluster the same path must exist on every node.",
                            )}
                          </p>
                        </details>
                      </div>
                    )}
                  </fieldset>

                  <details ref={advancedSettingsRef} className="space-y-4 border-t pt-4">
                    <summary className="cursor-pointer text-sm font-semibold">
                      {t("Advanced Settings")}
                      <span className="ml-2 font-normal text-muted-foreground">
                        {t("Reliability")} · {t("KMS Cache")}
                      </span>
                    </summary>

                    <div className="space-y-4">
                      <fieldset className="space-y-4">
                        <legend className="text-sm font-semibold">{t("Reliability")}</legend>
                        <FieldGroup className="grid gap-4 lg:grid-cols-3">
                          <Field>
                            <FieldLabel htmlFor="timeoutSeconds">{t("Timeout (seconds)")}</FieldLabel>
                            <FieldContent>
                              <Input
                                id="timeoutSeconds"
                                name="timeoutSeconds"
                                type="number"
                                inputMode="numeric"
                                min={1}
                                autoComplete="off"
                                value={formState.timeoutSeconds}
                                onChange={(event) => updateFormState("timeoutSeconds", event.target.value)}
                                disabled={formDisabled}
                              />
                            </FieldContent>
                          </Field>

                          <Field>
                            <FieldLabel htmlFor="retryAttempts">{t("Retry Attempts")}</FieldLabel>
                            <FieldContent>
                              <Input
                                id="retryAttempts"
                                name="retryAttempts"
                                type="number"
                                inputMode="numeric"
                                min={0}
                                autoComplete="off"
                                value={formState.retryAttempts}
                                onChange={(event) => updateFormState("retryAttempts", event.target.value)}
                                disabled={formDisabled}
                              />
                            </FieldContent>
                          </Field>
                        </FieldGroup>
                      </fieldset>

                      <fieldset className="space-y-4 border-t pt-4">
                        <legend className="pe-2 text-sm font-semibold">{t("KMS Cache")}</legend>
                        <div className="flex items-center gap-3">
                          <Checkbox
                            name="enableCache"
                            checked={formState.enableCache}
                            onCheckedChange={(checked) => updateFormState("enableCache", checked === true)}
                            id="enableCache"
                            disabled={formDisabled}
                          />
                          <label htmlFor="enableCache" className="text-sm font-medium">
                            {t("Enable KMS Cache")}
                          </label>
                        </div>

                        {formState.enableCache && (
                          <FieldGroup className="grid gap-4 lg:grid-cols-2">
                            <Field>
                              <FieldLabel htmlFor="maxCachedKeys">{t("Max Cached Keys")}</FieldLabel>
                              <FieldContent>
                                <Input
                                  id="maxCachedKeys"
                                  name="maxCachedKeys"
                                  type="number"
                                  inputMode="numeric"
                                  min={1}
                                  autoComplete="off"
                                  value={formState.maxCachedKeys}
                                  onChange={(event) => updateFormState("maxCachedKeys", event.target.value)}
                                  disabled={formDisabled}
                                />
                              </FieldContent>
                            </Field>

                            <Field>
                              <FieldLabel htmlFor="cacheTtlSeconds">{t("Cache TTL (seconds)")}</FieldLabel>
                              <FieldContent>
                                <Input
                                  id="cacheTtlSeconds"
                                  name="cacheTtlSeconds"
                                  type="number"
                                  inputMode="numeric"
                                  min={1}
                                  autoComplete="off"
                                  value={formState.cacheTtlSeconds}
                                  onChange={(event) => updateFormState("cacheTtlSeconds", event.target.value)}
                                  disabled={formDisabled}
                                />
                              </FieldContent>
                            </Field>
                          </FieldGroup>
                        )}
                      </fieldset>
                    </div>
                  </details>

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button type="button" variant="outline" onClick={resetFormToCurrentStatus} disabled={resetDisabled}>
                      {t("Reset to Current Status")}
                    </Button>
                    <Button type="submit" disabled={formDisabled || !isConfigDirty}>
                      {submittingConfig ? <Spinner className="size-4" /> : null}
                      {statusKind === "NotConfigured" ? t("Save Configuration") : t("Reconfigure KMS")}
                    </Button>
                  </div>
                </form>
              </CardContent>
            </KmsPanel>

            {canRekey && statusUnavailable ? (
              <section id="kms-rekey" className="scroll-mt-24">
                <RekeyCard />
              </section>
            ) : null}
            {isRunning && capabilities ? (
              <section id="kms-rekey" className="scroll-mt-24">
                <RekeyCard rewrapSupported={capabilities.rewrap === true} />
              </section>
            ) : null}
            {canBackupKms || canRestoreKms ? (
              <section id="kms-backup" className="scroll-mt-24">
                <KmsBackupRestoreCard statusKey={kmsBackupStatusKey} configKey={kmsRestoreConfigKey} />
              </section>
            ) : null}
          </div>
        </div>
      </Page>

      <Dialog
        open={createKeyOpen}
        disablePointerDismissal={creatingKey}
        onOpenChange={(open) => {
          if (!open && creatingKey) return
          if (open) setCreateKeyOpen(true)
          else closeCreateKey()
        }}
      >
        <DialogContent className="max-h-[min(90dvh,42rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("Create New Key")}</DialogTitle>
            <DialogDescription>
              {t("Create a new KMS key and optionally make it the default SSE key.")}
            </DialogDescription>
          </DialogHeader>

          <DialogBody className="min-h-0 space-y-4 overflow-y-auto overscroll-contain" aria-busy={creatingKey}>
            <Field>
              <FieldLabel htmlFor="kms-key-name">{t("Key Name")}</FieldLabel>
              <FieldContent>
                <Input
                  id="kms-key-name"
                  name="kms-key-name"
                  value={createKeyName}
                  onChange={(event) => setCreateKeyName(event.target.value)}
                  autoComplete="off"
                  placeholder={t("Optional display name for the key")}
                  spellCheck={false}
                  disabled={creatingKey || Boolean(activeMutation)}
                />
              </FieldContent>
            </Field>

            <Field>
              <FieldLabel htmlFor="kms-key-description">{t("Description")}</FieldLabel>
              <FieldContent>
                <Input
                  id="kms-key-description"
                  name="kms-key-description"
                  value={createKeyDescription}
                  onChange={(event) => setCreateKeyDescription(event.target.value)}
                  autoComplete="off"
                  placeholder={t("Describe the purpose of this key")}
                  disabled={creatingKey || Boolean(activeMutation)}
                />
              </FieldContent>
            </Field>

            <div className="flex items-start gap-3 border p-3">
              <Checkbox
                name="setAsDefaultKey"
                checked={Boolean(createKeySetAsDefault)}
                onCheckedChange={(checked) =>
                  setCreateKeySetAsDefault(checked === true ? { etag: status?.config_etag } : undefined)
                }
                id="setAsDefaultKey"
                disabled={creatingKey || Boolean(activeMutation) || !canSetCreatedKeyAsDefault}
              />
              <label htmlFor="setAsDefaultKey" className="space-y-1 text-sm">
                <span className="block font-medium">{t("Set as default SSE key")}</span>
                <span className="block text-xs text-muted-foreground">
                  {isConfigDirty
                    ? t("Save or discard KMS configuration changes before setting a newly created default key.")
                    : status?.backend_type === "Local"
                      ? t("This will update the current KMS configuration after key creation.")
                      : t("This will update the current KMS configuration after key creation.")}
                </span>
              </label>
            </div>
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setCreateKeyOpen(false)}
              disabled={creatingKey || Boolean(activeMutation)}
            >
              {t("Cancel")}
            </Button>
            <Button
              type="button"
              onClick={handleCreateKey}
              disabled={
                !canConfigureKms || creatingKey || Boolean(activeMutation) || Boolean(statusError) || Boolean(keysError)
              }
            >
              {creatingKey ? <Spinner className="size-4" /> : null}
              {t("Create Key")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Drawer open={!!selectedKeyId} onOpenChange={(open) => !open && setSelectedKeyId(null)} swipeDirection="right">
        <DrawerContent className="h-dvh overflow-hidden data-[swipe-direction=right]:w-[92vw] data-[swipe-direction=right]:sm:max-w-xl">
          <DrawerHeader className="relative shrink-0 border-b pe-14">
            <DrawerTitle>{t("KMS Key Details")}</DrawerTitle>
            <DrawerDescription className="break-all">{selectedKeyId || ""}</DrawerDescription>
            <DrawerClose
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute end-3 top-3"
                  aria-label={t("Close")}
                />
              }
            >
              <RiCloseLine className="size-4" aria-hidden />
            </DrawerClose>
          </DrawerHeader>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
            {loadingKeyDetails && !keyDetails ? (
              <div className="flex items-center justify-center py-10" role="status">
                <Spinner className="size-5" />
              </div>
            ) : !keyDetails && keyDetailsError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Failed to load key details")}</AlertTitle>
                <AlertDescription>{keyDetailsError}</AlertDescription>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  disabled={loadingKeyDetails}
                  onClick={refreshSelectedKeyDetails}
                >
                  {t("Refresh")}
                </Button>
              </Alert>
            ) : !keyDetails ? (
              <div className="border border-dashed py-10 text-center text-sm text-muted-foreground">
                {t("No key details available")}
              </div>
            ) : (
              <>
                {keyDetailsError ? (
                  <Alert variant="destructive">
                    <AlertTitle>{t("Failed to load key details")}</AlertTitle>
                    <AlertDescription>{keyDetailsError}</AlertDescription>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={loadingKeyDetails}
                      onClick={refreshSelectedKeyDetails}
                    >
                      {t("Refresh")}
                    </Button>
                  </Alert>
                ) : null}
                <dl className="grid gap-x-6 sm:grid-cols-2">
                  <div className="border-b py-3">
                    <dt className="text-xs text-muted-foreground">{t("Name")}</dt>
                    <dd className="break-words text-sm font-medium">{getKeyDisplayName(keyDetails)}</dd>
                  </div>
                  <div className="border-b py-3">
                    <dt className="text-xs text-muted-foreground">{t("State")}</dt>
                    <dd className="pt-1">
                      <Badge variant={getStateBadgeVariant(keyDetails.key_state)}>{keyDetails.key_state || "-"}</Badge>
                    </dd>
                  </div>
                  <div className="border-b py-3">
                    <dt className="text-xs text-muted-foreground">{t("KMS Key ID")}</dt>
                    <dd className="break-all text-sm font-medium">{keyDetails.key_id}</dd>
                  </div>
                  <div className="border-b py-3">
                    <dt className="text-xs text-muted-foreground">{t("Usage")}</dt>
                    <dd className="text-sm font-medium">{keyDetails.key_usage || "-"}</dd>
                  </div>
                  <div className="border-b py-3">
                    <dt className="text-xs text-muted-foreground">{t("Creation Date")}</dt>
                    <dd className="text-sm font-medium">{formatTimestamp(keyDetails.creation_date)}</dd>
                  </div>
                  <div className="border-b py-3">
                    <dt className="text-xs text-muted-foreground">{t("Deletion Date")}</dt>
                    <dd className="text-sm font-medium">{formatTimestamp(keyDetails.deletion_date)}</dd>
                  </div>
                  <div className="border-b py-3">
                    <dt className="text-xs text-muted-foreground">{t("Origin")}</dt>
                    <dd className="text-sm font-medium">{keyDetails.origin || "-"}</dd>
                  </div>
                  <div className="border-b py-3">
                    <dt className="text-xs text-muted-foreground">{t("Key Manager")}</dt>
                    <dd className="text-sm font-medium">{keyDetails.key_manager || "-"}</dd>
                  </div>
                </dl>

                <div className="space-y-2 border-t pt-4">
                  <p className="text-xs text-muted-foreground">{t("Description")}</p>
                  {canEditSelectedDescription ? (
                    <>
                      <Field>
                        <FieldLabel htmlFor="kms-key-edit-description" className="sr-only">
                          {t("Description")}
                        </FieldLabel>
                        <FieldContent>
                          <Textarea
                            id="kms-key-edit-description"
                            name="kms-key-edit-description"
                            value={descriptionInput}
                            onChange={(event) => {
                              setDescriptionInput(event.target.value)
                              setKeyMetadataError(null)
                            }}
                            rows={3}
                            autoComplete="off"
                            disabled={metadataLocked}
                            aria-invalid={!isValidKmsDescription(descriptionInput)}
                            aria-describedby="kms-key-description-help"
                          />
                        </FieldContent>
                        <FieldDescription
                          id="kms-key-description-help"
                          role={!isValidKmsDescription(descriptionInput) ? "alert" : undefined}
                          className={!isValidKmsDescription(descriptionInput) ? "text-destructive" : undefined}
                        >
                          {isValidKmsDescription(descriptionInput)
                            ? t("An empty description clears the stored value.")
                            : t("Description must be 8192 bytes or fewer.")}
                        </FieldDescription>
                      </Field>
                      <div className="flex justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={
                            metadataLocked ||
                            !isValidKmsDescription(descriptionInput) ||
                            descriptionInput === (keyDetails.description ?? "")
                          }
                          onClick={() => void handleSaveKeyDescription()}
                        >
                          {savingKeyMetadata === "description" ? <Spinner className="size-4" /> : null}
                          {t("Save Description")}
                        </Button>
                      </div>
                    </>
                  ) : keyDetails.description ? (
                    <p className="break-words text-sm">{keyDetails.description}</p>
                  ) : (
                    <p className="text-sm text-muted-foreground">{t("No description")}</p>
                  )}
                </div>

                {keyMetadataError ? (
                  <Alert variant="destructive">
                    <AlertTitle>{t("Failed to update key metadata")}</AlertTitle>
                    <AlertDescription>{keyMetadataError}</AlertDescription>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-3"
                      disabled={loadingKeyDetails}
                      onClick={refreshSelectedKeyDetails}
                    >
                      {t("Refresh")}
                    </Button>
                  </Alert>
                ) : null}

                <div className="space-y-3 border-t pt-4">
                  <p className="text-xs text-muted-foreground">{t("Tags")}</p>
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(keyDetails.tags ?? {}).length > 0 ? (
                      Object.entries(keyDetails.tags ?? {}).map(([key, value]) => (
                        <div key={key} className="flex max-w-full items-center gap-1">
                          <Badge variant="outline" className="h-auto max-w-full whitespace-normal break-all text-start">
                            {key}: {value}
                          </Badge>
                          {canUntagSelectedKey && !isReservedKmsTagKey(key) ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="min-h-11 min-w-11 shrink-0 sm:min-h-0 sm:min-w-0 sm:size-7"
                              aria-label={`${t("Remove tag")} ${key}`}
                              disabled={metadataLocked}
                              onClick={() => void handleRemoveKeyTag(key)}
                            >
                              {savingKeyMetadata === `untag:${key}` ? (
                                <Spinner className="size-4" />
                              ) : (
                                <RiCloseLine className="size-4" aria-hidden />
                              )}
                            </Button>
                          ) : null}
                        </div>
                      ))
                    ) : (
                      <span className="text-sm text-muted-foreground">{t("No tags")}</span>
                    )}
                  </div>
                  {canTagSelectedKey ? (
                    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
                      <Field>
                        <FieldLabel htmlFor="kms-key-tag-key">{t("Tag key")}</FieldLabel>
                        <FieldContent>
                          <Input
                            id="kms-key-tag-key"
                            name="kms-key-tag-key"
                            value={tagKeyInput}
                            onChange={(event) => {
                              setTagKeyInput(event.target.value)
                              setTagValidationError(null)
                              setKeyMetadataError(null)
                            }}
                            autoComplete="off"
                            spellCheck={false}
                            disabled={metadataLocked}
                            aria-invalid={tagValidationError?.field === "key"}
                            aria-describedby={tagValidationError?.field === "key" ? "kms-key-tag-key-error" : undefined}
                          />
                        </FieldContent>
                        {tagValidationError?.field === "key" ? (
                          <FieldDescription id="kms-key-tag-key-error" role="alert" className="text-destructive">
                            {tagValidationMessage(tagValidationError)}
                          </FieldDescription>
                        ) : null}
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="kms-key-tag-value">{t("Tag value")}</FieldLabel>
                        <FieldContent>
                          <Input
                            id="kms-key-tag-value"
                            name="kms-key-tag-value"
                            value={tagValueInput}
                            onChange={(event) => {
                              setTagValueInput(event.target.value)
                              setTagValidationError(null)
                              setKeyMetadataError(null)
                            }}
                            autoComplete="off"
                            spellCheck={false}
                            disabled={metadataLocked}
                            aria-invalid={tagValidationError?.field === "value"}
                            aria-describedby={
                              tagValidationError?.field === "value" ? "kms-key-tag-value-error" : undefined
                            }
                          />
                        </FieldContent>
                        {tagValidationError?.field === "value" ? (
                          <FieldDescription id="kms-key-tag-value-error" role="alert" className="text-destructive">
                            {tagValidationMessage(tagValidationError)}
                          </FieldDescription>
                        ) : null}
                      </Field>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={metadataLocked || !tagKeyInput.trim()}
                        onClick={() => void handleAddKeyTag()}
                      >
                        {savingKeyMetadata === "tag" ? <Spinner className="size-4" /> : null}
                        {t("Add Tag")}
                      </Button>
                    </div>
                  ) : null}
                </div>

                <div className="border-t pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">{t("Configuration Impact")}</p>
                    {selectedKeyDescribeAllowed ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loadingKeyImpact || !selectedKeyId}
                        onClick={() => {
                          if (selectedKeyId) void loadKeyImpact(selectedKeyId)
                        }}
                      >
                        {loadingKeyImpact ? <Spinner className="size-4" /> : null}
                        {t("Check Impact")}
                      </Button>
                    ) : null}
                  </div>
                  {selectedKeyId && keyImpactKey === selectedKeyId ? (
                    <div className="mt-2">
                      <KeyImpactReport
                        impact={keyImpact}
                        loading={loadingKeyImpact}
                        error={keyImpactError}
                        onRetry={() => void loadKeyImpact(selectedKeyId)}
                        hideTitle
                      />
                    </div>
                  ) : null}
                </div>
              </>
            )}
          </div>
        </DrawerContent>
      </Drawer>

      <AlertDialog
        open={!!pendingServiceAction}
        onOpenChange={(open) => {
          if (!open && !startingKMS && !stoppingKMS) setPendingServiceAction(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingServiceAction === "stop"
                ? t("Stop KMS")
                : pendingServiceAction === "restart"
                  ? t("Restart KMS")
                  : t("Start KMS")}
            </AlertDialogTitle>
            <AlertDialogDescription>{serviceActionDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={startingKMS || stoppingKMS}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmServiceAction}
              disabled={!canControlKms || startingKMS || stoppingKMS || Boolean(activeMutation) || Boolean(statusError)}
              className={pendingServiceAction === "stop" ? DANGER_BUTTON_CLASS : undefined}
            >
              {startingKMS || stoppingKMS ? <Spinner className="size-4" /> : null}
              {pendingServiceAction === "stop" ? t("Stop KMS") : t("Confirm")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!pendingNavigation} onOpenChange={(open) => !open && setPendingNavigation(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Discard Changes")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("You have unsaved KMS changes. Do you want to discard them?")}
              {mutationInFlight ? (
                <span className="mt-2 block">
                  {t("An operation is still in progress. Wait for it to finish before leaving this page.")}
                </span>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={discardConfigChangesAndNavigate}
              disabled={mutationInFlight}
              className={DANGER_BUTTON_CLASS}
            >
              {t("Discard")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={!!pendingKeyAction}
        onOpenChange={(open) => {
          if (!open && !processingKeyAction) setPendingKeyAction(null)
        }}
      >
        <AlertDialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{keyActionTitle}</AlertDialogTitle>
            <AlertDialogDescription>
              <span className="block">{keyActionDescription}</span>
              <span className="mt-2 block break-all font-medium">
                {t("KMS Key ID")}: <span dir="ltr">{pendingKeyAction?.key.key_id}</span>
              </span>
              {isPendingDefaultKey &&
              (pendingKeyAction?.type === "scheduleDelete" || pendingKeyAction?.type === "forceDelete") ? (
                <span className="mt-2 block font-medium text-destructive">
                  {t("Cannot delete the default SSE key. Choose another default key first.")}
                </span>
              ) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto pe-1">
            {pendingKeyAction &&
            (pendingKeyAction.type === "scheduleDelete" || pendingKeyAction.type === "forceDelete") ? (
              <div className="space-y-2">
                {pendingDeleteDescribeAllowed ? (
                  <KeyImpactReport
                    impact={keyImpact}
                    loading={loadingKeyImpact || pendingDeleteImpactPending}
                    error={keyImpactError}
                    onRetry={() => void loadKeyImpact(pendingKeyAction.key.key_id)}
                  />
                ) : pendingDeleteDescribeDenied ? (
                  <p className="text-xs text-muted-foreground">
                    {t("DescribeKey permission is required to display configuration impact before deletion.")}
                  </p>
                ) : (
                  <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
                    <Spinner className="size-4" />
                    {t("Checking configuration references…")}
                  </div>
                )}
              </div>
            ) : null}
            {pendingKeyAction?.type === "forceDelete" ? (
              <Field>
                <FieldLabel htmlFor="confirmKeyId">{t("Type the KMS key ID to confirm")}</FieldLabel>
                <FieldContent>
                  <Input
                    id="confirmKeyId"
                    name="confirmKeyId"
                    value={confirmKeyId}
                    onChange={(event) => setConfirmKeyId(event.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    dir="ltr"
                    disabled={processingKeyAction}
                  />
                </FieldContent>
              </Field>
            ) : null}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={processingKeyAction}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmKeyAction}
              disabled={
                !pendingKeyAction ||
                pendingKeyAction.preparing ||
                !canAction(pendingKeyAction ? KEY_ACTION_PERMISSIONS[pendingKeyAction.type] : "kms:DeleteKey", {
                  keyId: pendingKeyAction?.key.key_id,
                }) ||
                processingKeyAction ||
                Boolean(activeMutation) ||
                !showKeys ||
                Boolean(
                  (pendingKeyAction?.type === "scheduleDelete" || pendingKeyAction?.type === "forceDelete") &&
                  defaultKeyUnavailable,
                ) ||
                Boolean(
                  pendingKeyAction?.type === "forceDelete" &&
                  !isImmediateKeyDeletionConfirmed(pendingKeyAction.key.key_id, confirmKeyId),
                ) ||
                Boolean(
                  isPendingDefaultKey &&
                  (pendingKeyAction?.type === "scheduleDelete" || pendingKeyAction?.type === "forceDelete"),
                ) ||
                Boolean(
                  pendingKeyAction &&
                  (pendingKeyAction.type === "scheduleDelete" || pendingKeyAction.type === "forceDelete") &&
                  (pendingDeleteDescribeBlocked ||
                    pendingDeleteImpactPending ||
                    loadingKeyImpact ||
                    Boolean(keyImpactError && !keyImpactMissing)),
                )
              }
              className={pendingKeyAction?.type === "forceDelete" ? DANGER_BUTTON_CLASS : undefined}
            >
              {processingKeyAction ? <Spinner className="size-4" /> : null}
              {pendingKeyAction?.type === "cancelDeletion"
                ? t("Restore Key")
                : pendingKeyAction?.type === "forceDelete"
                  ? t("Delete Key Immediately")
                  : pendingKeyAction?.type === "enable"
                    ? t("Enable Key")
                    : pendingKeyAction?.type === "disable"
                      ? t("Disable Key")
                      : pendingKeyAction?.type === "rotate"
                        ? t("Rotate Key")
                        : t("Schedule Key Deletion")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
