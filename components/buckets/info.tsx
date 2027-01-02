"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useAdmin } from "@/contexts/api-context"
import {
  formatQuotaUsageDisplay,
  parseQuotaForm,
  quotaFormValue,
  quotaUnits,
  type QuotaUnit,
} from "@/lib/bucket-quota-display"
import { UnconfirmedQuotaWrite, type BucketQuota } from "@/lib/admin-client"
import type {
  BucketEncryptionRevision,
  BucketEncryptionWrite,
  BucketPolicyRevision,
  BucketTagRevision,
} from "@/lib/admin-bucket-settings"
import { validTags } from "@/lib/kv-cache/settings"
import { SectionNavigation } from "@/components/section-navigation"
import * as React from "react"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiArrowRightSLine, RiCloseLine, RiEdit2Line } from "@remixicon/react"
import { BucketSettingsRouteContext } from "@/hooks/use-bucket-settings-route"
import { settingsRouteVisible } from "@/lib/bucket-navigation"
import { usePermissions } from "@/hooks/use-permissions"
import { capabilityCheckGroups, capabilityDecision, type ConsoleCapability } from "@/lib/permission-capabilities"
import { useSSE } from "@/hooks/use-sse"
import { useBucketKind, useS3ExpressActions, useS3ExpressSession } from "@/hooks/use-s3-express"
import { BucketSettingRow, BucketSettingsSection } from "@/components/buckets/settings-layout"
import { BucketAccessPointsTab } from "@/components/buckets/access-points-tab"
import { BucketInventoryMetricsTab } from "@/components/buckets/inventory-metrics-tab"
import { BucketTagsTab } from "@/components/buckets/tags-tab"
import { OnDemandMigrationSettingsRow } from "@/components/on-demand-migration/settings-row"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Switch } from "@/components/ui/switch"
import { Spinner } from "@/components/ui/spinner"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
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
import { useMessage } from "@/lib/feedback/message"
import { detectBucketPolicy, setBucketPolicy, type BucketPolicyType } from "@/lib/bucket-policy"
import { isMissingBucketConfiguration, type BucketConfigurationKind } from "@/lib/bucket-configuration"
import { stringifyBucketCorsConfig, validateBucketCorsJson, type BucketCorsConfiguration } from "@/lib/bucket-cors"
import { buildModuleBucketPath } from "@/lib/module-bucket-route"
import { cn } from "@/lib/utils"

interface BucketInfoProps {
  bucketName: string
}

interface Tag {
  Key: string
  Value: string
}

type BucketSettingKey = "policy" | "encryption" | "cors" | "tagging" | "objectLock" | "versioning" | "quota"
type BucketMutation = "policy" | "encryption" | "cors" | "tagging" | "versioning" | "quota" | "retention"

const UNAVAILABLE = Symbol("unavailable")

type LockConfigurationView = {
  ObjectLockConfiguration?: {
    ObjectLockEnabled?: string
    Rule?: { DefaultRetention?: { Mode?: string; Days?: number; Years?: number } }
  }
}

function bucketPolicyType(policy: string | null, bucket: string): BucketPolicyType | "custom" {
  if (!policy) return "private"
  try {
    const parsed = JSON.parse(policy) as { Statement?: Parameters<typeof detectBucketPolicy>[0] }
    const detected = detectBucketPolicy(parsed.Statement ?? [], bucket, "")
    return detected === "none" ? "custom" : detected
  } catch {
    return "custom"
  }
}

function parseEncryptionLabel(
  enc?: {
    ServerSideEncryptionConfiguration?: {
      Rules?: Array<{ ApplyServerSideEncryptionByDefault?: { SSEAlgorithm?: string } }>
    }
  } | null,
): string {
  if (!enc?.ServerSideEncryptionConfiguration?.Rules?.length) return "-"
  const rule = enc.ServerSideEncryptionConfiguration.Rules[0]
  return rule?.ApplyServerSideEncryptionByDefault?.SSEAlgorithm ?? "-"
}

export function BucketInfo({ bucketName }: BucketInfoProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const {
    getBucketQuotaConfig,
    saveBucketQuota,
    getBucketTagSettings,
    saveBucketTags,
    getBucketCorsSettings,
    saveBucketCors,
    getBucketEncryptionSettings,
    saveBucketEncryption,
    getBucketPolicySettings,
    saveBucketPolicy,
    getBucketObjectLockSettings,
    saveBucketObjectLock,
    getBucketVersioningSettings,
    saveBucketVersioning,
  } = useAdmin()
  const { getBucketSettings } = useAdmin()
  const { canCapability, fetchUserPolicy, canAction, hasFetchedPolicy, permissionServiceStatus, quotaEditMode } =
    usePermissions()
  const { getKeyList } = useSSE()
  const kindInfo = useBucketKind(bucketName) as
    | { isDirectoryBucket?: boolean; zoneId?: string; bucketArn?: string }
    | null
    | undefined
  const isDirectoryBucket = Boolean(kindInfo?.isDirectoryBucket)
  const directoryZoneId = kindInfo?.zoneId
  const directoryBucketArn = kindInfo?.bucketArn
  const expressActions = useS3ExpressActions() as ReturnType<typeof useS3ExpressActions> | null | undefined
  const expressActionsRef = React.useRef(expressActions)
  React.useLayoutEffect(() => {
    expressActionsRef.current = expressActions
  }, [expressActions])
  const expressSessionHook = useS3ExpressSession(bucketName) as
    | {
        session?: {
          mode: "ReadWrite" | "ReadOnly"
          accessKeyIdPrefix: string
          expiration?: string
          remainingSeconds: number
          isExpired: boolean
        } | null
        loading?: boolean
        error?: string | null
        inspectSession?: (mode?: "ReadWrite" | "ReadOnly") => Promise<unknown>
      }
    | null
    | undefined
  const route = React.useContext(BucketSettingsRouteContext)
  const page = route?.bucket === bucketName && route.reader === getBucketSettings ? route : undefined
  const bucketContext = React.useMemo(() => ({ bucket: bucketName }), [bucketName])
  const [loaded, setLoaded] = React.useState<{
    bucket: string
    reader: typeof getBucketSettings
    quotaReadDenied: boolean
    allowedActions?: string[]
  }>()
  const currentSettings = loaded?.bucket === bucketName && loaded.reader === getBucketSettings ? loaded : undefined
  const actions = currentSettings?.allowedActions
  function canEdit(capability: ConsoleCapability) {
    if (!currentSettings) return false
    if (actions === undefined) return canCapability(capability, bucketContext)
    return (
      capabilityDecision(capabilityCheckGroups(capability, bucketContext), ({ action }) => ({
        decision: actions.includes(action) ? "allowed" : "denied",
      })) === "allowed"
    )
  }
  const [policyRevision, setPolicyRevision] = React.useState<BucketPolicyRevision>()
  const policyWritable = Boolean(policyRevision)
  const canPutBucketPolicy = policyWritable && canEdit("bucket.policy.put")
  const canDeleteBucketPolicy = policyWritable && canEdit("bucket.policy.delete")
  const canEditBucketPolicy = canPutBucketPolicy || canDeleteBucketPolicy
  const [encryptionRevision, setEncryptionRevision] = React.useState<BucketEncryptionRevision>()
  const canEditEncryption = Boolean(encryptionRevision) && canEdit("bucket.encryption.edit")
  const [corsEtag, setCorsEtag] = React.useState<string>()
  const corsWritable = corsEtag !== undefined
  const canPutCors = corsWritable && canEdit("bucket.cors.edit")
  const canDeleteCors =
    Boolean(currentSettings) &&
    corsWritable &&
    (actions?.includes("s3:DeleteBucketCors") ?? canAction("s3:DeleteBucketCors", bucketContext))
  const canEditCors = canPutCors || canDeleteCors
  const supportsChecks = permissionServiceStatus !== "unsupported"
  const [tagRevision, setTagRevision] = React.useState<BucketTagRevision>()
  const canEditTags = Boolean(tagRevision) && canEdit("bucket.tag.edit")
  const [versioningEtag, setVersioningEtag] = React.useState<string>()
  const canEditVersioning = Boolean(versioningEtag) && canEdit("bucket.versioning.edit")
  const [objectLockEtag, setObjectLockEtag] = React.useState<string>()
  const canEditObjectLock = Boolean(objectLockEtag) && canEdit("bucket.objectLock.edit")

  const [policy, setPolicy] = React.useState<string | null>(null)
  const [policyType, setPolicyType] = React.useState<BucketPolicyType | "custom">("private")
  const [encryption, setEncryption] = React.useState<Record<string, unknown> | null>(null)
  const [corsConfig, setCorsConfig] = React.useState<BucketCorsConfiguration | null>(null)
  const [tags, setTags] = React.useState<Tag[]>([])
  const [objectLock, setObjectLock] = React.useState<boolean | null>(null)
  const [versioning, setVersioning] = React.useState<string | null>(null)
  const [quotaInfo, setQuotaInfo] = React.useState<BucketQuota | null>(null)
  const [retentionMode, setRetentionMode] = React.useState<string | null>(null)
  const [retentionPeriod, setRetentionPeriod] = React.useState<number | null>(null)
  const [retentionUnit, setRetentionUnit] = React.useState<string | null>(null)
  const applyObjectLock = React.useCallback((value: LockConfigurationView | null) => {
    const configuration = value?.ObjectLockConfiguration
    const enabled = configuration?.ObjectLockEnabled === "Enabled"
    const rule = enabled ? configuration?.Rule?.DefaultRetention : undefined
    setObjectLock(enabled)
    setRetentionMode(rule?.Mode ?? null)
    setRetentionPeriod(rule?.Days ?? rule?.Years ?? null)
    setRetentionUnit(rule?.Years ? "Years" : rule?.Days ? "Days" : null)
  }, [])
  const [loading, setLoading] = React.useState(true)
  const [readErrors, setReadErrors] = React.useState<Partial<Record<BucketSettingKey, string>>>({})
  const canEditQuota =
    quotaEditMode === "v5" && (!readErrors.quota || currentSettings?.quotaReadDenied) && canEdit("bucket.quota.edit")
  const [pendingVersioning, setPendingVersioning] = React.useState<{
    bucket: string
    save: typeof saveBucketVersioning
    etag?: string
    enabled: boolean
  }>()
  const versioningEditCurrent =
    pendingVersioning?.bucket === bucketName &&
    pendingVersioning.save === saveBucketVersioning &&
    !!pendingVersioning.etag
  const [versioningError, setVersioningError] = React.useState("")
  const versioningSwitchRef = React.useRef<HTMLButtonElement | null>(null)
  const [mutation, setMutation] = React.useState<BucketMutation | null>(null)
  const requestVersionRef = React.useRef(0)
  const requestRef = React.useRef<AbortController | null>(null)
  const mutationRef = React.useRef<BucketMutation | null>(null)

  const beginMutation = (next: BucketMutation) => {
    if (loading || mutationRef.current) return false
    if (
      next === "quota"
        ? !canEditQuota
        : (next === "tagging"
            ? !canEditTags
            : next === "cors"
              ? !canEditCors
              : next === "encryption"
                ? !canEditEncryption
                : next === "policy"
                  ? !canEditBucketPolicy
                  : next === "retention"
                    ? !canEditObjectLock
                    : !canEditVersioning) || readErrors[next === "retention" ? "objectLock" : next]
    )
      return false
    mutationRef.current = next
    setMutation(next)
    return true
  }

  const finishMutation = React.useCallback(() => {
    mutationRef.current = null
    setMutation(null)
  }, [])

  const [showPolicyModal, setShowPolicyModal] = React.useState(false)
  const [policyEdit, setPolicyEdit] = React.useState<{
    bucket: string
    save: typeof saveBucketPolicy
    revision?: BucketPolicyRevision
  }>()
  const [policyReview, setPolicyReview] = React.useState("")
  const policyEditCurrent =
    policyEdit?.bucket === bucketName && policyEdit.save === saveBucketPolicy && !!policyEdit.revision
  const [policyFormPolicy, setPolicyFormPolicy] = React.useState<BucketPolicyType | "custom">("private")
  const [policyFormContent, setPolicyFormContent] = React.useState("{}")
  const [policyFormError, setPolicyFormError] = React.useState("")

  const [showEncryptModal, setShowEncryptModal] = React.useState(false)
  const [encryptionEdit, setEncryptionEdit] = React.useState<{
    bucket: string
    save: typeof saveBucketEncryption
    revision?: BucketEncryptionRevision
  }>()
  const [encryptionReview, setEncryptionReview] = React.useState("")
  const encryptionEditCurrent =
    encryptionEdit?.bucket === bucketName && encryptionEdit.save === saveBucketEncryption && !!encryptionEdit.revision
  const [encryptFormType, setEncryptFormType] = React.useState("disabled")
  const [encryptFormKmsKeyId, setEncryptFormKmsKeyId] = React.useState("")
  const [kmsKeyOptions, setKmsKeyOptions] = React.useState<{ label: string; value: string }[]>([])
  const [kmsKeyLoading, setKmsKeyLoading] = React.useState(false)
  const [kmsKeyError, setKmsKeyError] = React.useState("")
  const [kmsReloadVersion, setKmsReloadVersion] = React.useState(0)

  const [showCorsModal, setShowCorsModal] = React.useState(false)
  const [corsEdit, setCorsEdit] = React.useState<{ bucket: string; save: typeof saveBucketCors; etag?: string }>()
  const [corsReview, setCorsReview] = React.useState("")
  const corsEditCurrent = corsEdit?.bucket === bucketName && corsEdit.save === saveBucketCors && !!corsEdit.etag
  const [corsFormEnabled, setCorsFormEnabled] = React.useState(false)
  const [corsFormContent, setCorsFormContent] = React.useState(stringifyBucketCorsConfig())

  const [showTagModal, setShowTagModal] = React.useState(false)
  const [tagFormKey, setTagFormKey] = React.useState("")
  const [tagFormValue, setTagFormValue] = React.useState("")
  const [editingTagIndex, setEditingTagIndex] = React.useState(-1)
  const [tagEdit, setTagEdit] = React.useState<{
    bucket: string
    save: typeof saveBucketTags
    revision?: BucketTagRevision
    tags: Tag[]
  }>()
  const [tagReview, setTagReview] = React.useState("")
  const tagEditCurrent = tagEdit?.bucket === bucketName && tagEdit.save === saveBucketTags && !!tagEdit.revision

  const [showQuotaModal, setShowQuotaModal] = React.useState(false)
  const [quotaEdit, setQuotaEdit] = React.useState<{ bucket: string; save: typeof saveBucketQuota; etag: string }>()
  const quotaEditCurrent =
    quotaEdit?.bucket === bucketName && quotaEdit.save === saveBucketQuota && quotaEditMode === "v5"
  const [quotaReview, setQuotaReview] = React.useState<{
    text: string
    current?: BucketQuota
    retry?: UnconfirmedQuotaWrite["retry"]
  }>()
  const retryQuota = quotaReview?.retry
  const quotaInputsLocked = Boolean(retryQuota) || mutation === "quota"
  const [quotaReloadUnconfirmed, setQuotaReloadUnconfirmed] = React.useState(false)
  const [quotaFormEnabled, setQuotaFormEnabled] = React.useState(false)
  const [quotaFormSize, setQuotaFormSize] = React.useState("1")
  const [quotaFormUnit, setQuotaFormUnit] = React.useState<QuotaUnit>("GiB")
  const [quotaFormError, setQuotaFormError] = React.useState("")

  const [showRetentionModal, setShowRetentionModal] = React.useState(false)
  const [retentionEdit, setRetentionEdit] = React.useState<{
    bucket: string
    save: typeof saveBucketObjectLock
    etag?: string
  }>()
  const retentionEditCurrent =
    retentionEdit?.bucket === bucketName && retentionEdit.save === saveBucketObjectLock && !!retentionEdit.etag
  const [retentionReview, setRetentionReview] = React.useState("")
  const [retentionFormMode, setRetentionFormMode] = React.useState("GOVERNANCE")
  const [retentionFormUnit, setRetentionFormUnit] = React.useState("Days")
  const [retentionPeriodInput, setRetentionPeriodInput] = React.useState("")
  const [retentionFormError, setRetentionFormError] = React.useState("")
  const [deleteTagIndex, setDeleteTagIndex] = React.useState<number | null>(null)

  const corsValidation = React.useMemo(
    () => (corsFormEnabled ? validateBucketCorsJson(corsFormContent) : { config: null, error: null }),
    [corsFormContent, corsFormEnabled],
  )

  const fetchData = React.useCallback(async () => {
    if (!bucketName) return
    const requestVersion = ++requestVersionRef.current
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    setLoading(true)
    try {
      const activeExpressActions = expressActionsRef.current
      if (isDirectoryBucket && activeExpressActions?.getBucketPolicy && activeExpressActions?.getBucketEncryption) {
        const [pRes, eRes] = await Promise.allSettled([
          activeExpressActions.getBucketPolicy(bucketName),
          activeExpressActions.getBucketEncryption(bucketName),
        ])
        if (requestVersion !== requestVersionRef.current) return
        setTagRevision(undefined)
        setPolicyRevision({ etag: '"express"' })
        setCorsEtag(undefined)
        setEncryptionRevision({ etag: '"express"', config: null })
        setObjectLockEtag(undefined)
        setVersioningEtag(undefined)
        const nextErrors: Partial<Record<BucketSettingKey, string>> = {}
        if (pRes.status === "fulfilled") {
          const policyStr = pRes.value?.Policy ?? null
          setPolicy(policyStr)
          setPolicyType(bucketPolicyType(policyStr, bucketName))
        } else if (isMissingBucketConfiguration(pRes.reason, "policy")) {
          setPolicy(null)
          setPolicyType("private")
        } else {
          nextErrors.policy =
            (pRes.reason as { status?: number })?.status === 403
              ? t("Access Denied")
              : t("Unable to load this setting. Refresh before making changes.")
        }
        if (eRes.status === "fulfilled") {
          setEncryption(eRes.value as unknown as Record<string, unknown>)
        } else if (isMissingBucketConfiguration(eRes.reason, "encryption")) {
          setEncryption(null)
        } else {
          nextErrors.encryption =
            (eRes.reason as { status?: number })?.status === 403
              ? t("Access Denied")
              : t("Unable to load this setting. Refresh before making changes.")
        }
        setReadErrors(nextErrors)
        setLoaded({ bucket: bucketName, reader: getBucketSettings, quotaReadDenied: false })
        return
      }
      const settings = page?.settings ?? (await getBucketSettings(bucketName, "all", controller.signal))
      if (requestVersion !== requestVersionRef.current) return
      if (settings?.view !== "all") throw new Error("Incomplete bucket settings")
      setTagRevision(settings?.tagRevision)
      setPolicyRevision(settings?.policyRevision)
      setCorsEtag(settings?.corsEtag)
      setEncryptionRevision(settings?.encryptionRevision)
      setObjectLockEtag(settings?.objectLockEtag)
      setVersioningEtag(settings?.versioningEtag)
      const results = [
        settings.policy,
        settings.encryption,
        settings.cors,
        settings.tags,
        settings.objectLock,
        settings.versioning,
        settings.quota,
      ]

      const nextErrors: Partial<Record<BucketSettingKey, string>> = {}
      const readSetting = <T,>(
        result: PromiseSettledResult<unknown>,
        key: BucketSettingKey,
        kind: BucketConfigurationKind | null,
        missingValue: T,
      ): T | typeof UNAVAILABLE => {
        if (result.status === "fulfilled" && result.value !== undefined) return result.value as T
        if (result.status === "rejected" && kind && isMissingBucketConfiguration(result.reason, kind)) {
          return missingValue
        }
        nextErrors[key] =
          result.status === "rejected" && result.reason?.status === 403
            ? t("Access Denied")
            : t("Unable to load this setting. Refresh before making changes.")
        return UNAVAILABLE
      }

      const p = readSetting<Record<string, unknown> | null>(results[0], "policy", "policy", null)
      const e = readSetting<Record<string, unknown> | null>(results[1], "encryption", "encryption", null)
      const corsResp = readSetting<BucketCorsConfiguration | null>(results[2], "cors", "cors", null)
      const tagResp = readSetting<{ TagSet?: Array<{ Key?: string; Value?: string }> } | null>(
        results[3],
        "tagging",
        "tagging",
        null,
      )
      const lockResp = readSetting<LockConfigurationView | null>(results[4], "objectLock", "objectLock", null)
      const verResp = readSetting<{ Status?: string } | null>(results[5], "versioning", null, null)
      const quotaResult = results[6]
      const quotaResp = readSetting<BucketQuota | null>(quotaResult, "quota", null, null)

      if (p !== UNAVAILABLE) {
        const policyStr = (p as { Policy?: string } | null)?.Policy ?? null
        setPolicy(policyStr)
        setPolicyType(bucketPolicyType(policyStr, bucketName))
      }

      if (e !== UNAVAILABLE) setEncryption(e)
      if (corsResp !== UNAVAILABLE) {
        setCorsConfig((corsResp?.CORSRules?.length ?? 0) > 0 ? corsResp : null)
      }
      if (tagResp !== UNAVAILABLE) {
        setTags(
          tagResp?.TagSet?.map((x) => ({
            Key: x.Key ?? "",
            Value: x.Value ?? "",
          })) ?? [],
        )
      }

      if (lockResp !== UNAVAILABLE) applyObjectLock(lockResp)

      if (verResp !== UNAVAILABLE) setVersioning(verResp?.Status ?? null)
      if (quotaResp !== UNAVAILABLE) setQuotaInfo(quotaResp)
      setReadErrors(nextErrors)
      setLoaded({
        bucket: bucketName,
        reader: getBucketSettings,
        allowedActions: settings?.allowedActions,
        quotaReadDenied: quotaResult.status === "rejected" && quotaResult.reason?.status === 403,
      })
    } catch (error) {
      if (requestVersion !== requestVersionRef.current) return
      setTagRevision(undefined)
      setPolicyRevision(undefined)
      setCorsEtag(undefined)
      setEncryptionRevision(undefined)
      setObjectLockEtag(undefined)
      setVersioningEtag(undefined)
      const accessDenied = (error as { status?: number })?.status === 403
      const reason = accessDenied
        ? t("Access Denied")
        : t("Unable to load this setting. Refresh before making changes.")
      setReadErrors({
        policy: reason,
        encryption: reason,
        cors: reason,
        tagging: reason,
        objectLock: reason,
        versioning: reason,
        quota: reason,
      })
      setLoaded({ bucket: bucketName, reader: getBucketSettings, quotaReadDenied: accessDenied })
    } finally {
      if (requestVersion === requestVersionRef.current) setLoading(false)
    }
  }, [applyObjectLock, page, bucketName, getBucketSettings, isDirectoryBucket, t])

  // Consume the route response once. Reapplying it when an unrelated reader
  // changes would roll a successful edit back to the initial revision.
  // The initial policy load invalidates pending permission checks. Start individual reads after that reset.
  const source = page ?? (!supportsChecks || hasFetchedPolicy ? fetchData : null)
  const initialize = React.useEffectEvent(() => void fetchData())
  React.useEffect(() => {
    setShowPolicyModal(false)
    setPolicyEdit(undefined)
    setPolicyReview("")
    setShowEncryptModal(false)
    setEncryptionEdit(undefined)
    setEncryptionReview("")
    setShowCorsModal(false)
    setCorsEdit(undefined)
    setCorsReview("")
    setShowTagModal(false)
    setTagEdit(undefined)
    setTagReview("")
    setShowQuotaModal(false)
    setQuotaEdit(undefined)
    setQuotaReview(undefined)
    setQuotaReloadUnconfirmed(false)
    setShowRetentionModal(false)
    setRetentionEdit(undefined)
    setRetentionReview("")
    setDeleteTagIndex(null)
    setPendingVersioning(undefined)
    setVersioningError("")
    mutationRef.current = null
    setMutation(null)
    if (source) initialize()
    return () => {
      requestVersionRef.current += 1
      requestRef.current?.abort()
    }
  }, [source])

  const openPolicyModal = () => {
    if (!canEditBucketPolicy || readErrors.policy || loading || mutation) return
    setPolicyEdit({ bucket: bucketName, save: saveBucketPolicy, revision: policyRevision })
    setPolicyReview("")
    setPolicyFormPolicy(policyType)
    setPolicyFormContent(policy ?? "{}")
    setPolicyFormError("")
    setShowPolicyModal(true)
  }

  const updatePolicySection = (current: Awaited<ReturnType<typeof getBucketPolicySettings>> | undefined) => {
    const readable = current && "revision" in current
    const text = readable ? current.policy || null : null
    setPolicy(text)
    setPolicyType(bucketPolicyType(text, bucketName))
    setPolicyRevision(readable ? current.revision : undefined)
    setReadErrors((errors) => ({
      ...errors,
      policy: readable
        ? undefined
        : current?.state === "PERMISSION_DENIED"
          ? t("Access Denied")
          : t("Unable to load this setting. Refresh before making changes."),
    }))
  }

  const replacePolicy = async (revision: BucketPolicyRevision, next: string | null, signal?: AbortSignal) => {
    try {
      const saved = await saveBucketPolicy(bucketName, revision, next, signal)
      if (signal?.aborted) return false
      if (saved.state !== "UNAVAILABLE") {
        updatePolicySection(saved)
        return true
      }
    } catch (error) {
      if (signal?.aborted) return false
      const status = (error as { status?: number })?.status
      if (status === 400 || status === 403) throw error
      if (status === 409) setPolicyReview(t("Configuration changed. Refresh and try again."))
    }
    setPolicyReview((text) => text || t("Unable to load this setting. Refresh before making changes."))
    const current = await getBucketPolicySettings(bucketName, Boolean(revision.bindingEtag), signal).catch(
      () => undefined,
    )
    if (!signal?.aborted) updatePolicySection(current)
    return false
  }

  const submitPolicy = async () => {
    if (!policyEditCurrent || !policyEdit || policyReview) return
    if (policyFormPolicy === "custom") {
      try {
        const parsed = JSON.parse(policyFormContent) as unknown
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error()
      } catch {
        setPolicyFormError(t("Policy format is invalid. Please check the JSON syntax."))
        document.getElementById("bucket-policy-content")?.focus()
        return
      }
    }
    setPolicyFormError("")
    if (!beginMutation("policy")) return
    const signal = requestRef.current?.signal
    try {
      if (!policyEdit.revision) return
      if (policyFormPolicy === "private" && !canDeleteBucketPolicy) {
        message.error(t("Edit Failed"))
        return
      }
      if (policyFormPolicy !== "private" && !canPutBucketPolicy) {
        message.error(t("Edit Failed"))
        return
      }

      if (signal?.aborted) return
      const next =
        policyFormPolicy === "private"
          ? null
          : policyFormPolicy === "custom"
            ? policyFormContent
            : JSON.stringify({
                Version: "2012-10-17",
                Statement: setBucketPolicy([], policyFormPolicy, bucketName, ""),
              })
      const activeExpressActions = expressActionsRef.current
      if (isDirectoryBucket && activeExpressActions?.putBucketPolicy && activeExpressActions?.deleteBucketPolicy) {
        if (next === null) {
          await activeExpressActions.deleteBucketPolicy(bucketName)
        } else {
          await activeExpressActions.putBucketPolicy(bucketName, next)
        }
        if (signal?.aborted) return
        setPolicy(next)
        setPolicyType(bucketPolicyType(next, bucketName))
        message.success(t("Edit Success"))
        setShowPolicyModal(false)
        return
      }
      if (!(await replacePolicy(policyEdit.revision, next, signal))) return
      if (signal?.aborted) return
      message.success(t("Edit Success"))
      setShowPolicyModal(false)
    } catch (err) {
      if (!signal?.aborted) message.error(`${t("Edit Failed")}: ${(err as Error).message}`)
      return
    } finally {
      if (!signal?.aborted) finishMutation()
    }
    await fetchUserPolicy()
  }

  const openEncryptModal = () => {
    if (!canEditEncryption || readErrors.encryption || loading || mutation) return
    setEncryptionEdit({ bucket: bucketName, save: saveBucketEncryption, revision: encryptionRevision })
    setEncryptionReview("")
    setKmsKeyError("")
    setKmsKeyOptions([])
    const enc = encryption as {
      ServerSideEncryptionConfiguration?: {
        Rules?: Array<{
          ApplyServerSideEncryptionByDefault?: { SSEAlgorithm?: string; KMSMasterKeyID?: string }
        }>
      }
    }
    const rule = enc?.ServerSideEncryptionConfiguration?.Rules?.[0]?.ApplyServerSideEncryptionByDefault
    if (rule?.SSEAlgorithm === "aws:kms") {
      setEncryptFormType("SSE-KMS")
      setEncryptFormKmsKeyId(rule.KMSMasterKeyID ?? "")
    } else if (rule?.SSEAlgorithm === "AES256" || isDirectoryBucket) {
      setEncryptFormType("SSE-S3")
      setEncryptFormKmsKeyId("")
    } else {
      setEncryptFormType("disabled")
      setEncryptFormKmsKeyId("")
    }
    setShowEncryptModal(true)
  }

  React.useEffect(() => {
    if (!showEncryptModal || encryptFormType !== "SSE-KMS") return

    let cancelled = false
    setKmsKeyLoading(true)
    setKmsKeyError("")
    getKeyList()
      .then((keys) => {
        if (cancelled) return
        const list =
          (keys as { keys?: Array<{ key_id?: string; tags?: { name?: string }; description?: string }> })?.keys ?? []
        setKmsKeyOptions(
          list.map((k) => ({
            label: k.tags?.name ?? k.description ?? `Key-${(k.key_id ?? "").slice(0, 24)}`,
            value: k.key_id ?? "",
          })),
        )
      })
      .catch(() => {
        if (!cancelled) {
          setKmsKeyOptions([])
          setKmsKeyError(t("Failed to load key list"))
        }
      })
      .finally(() => {
        if (!cancelled) setKmsKeyLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [showEncryptModal, encryptFormType, getKeyList, kmsReloadVersion, t])

  const updateEncryptionSection = (current: Awaited<ReturnType<typeof getBucketEncryptionSettings>> | undefined) => {
    const readable = current && "etag" in current
    setEncryption(readable ? current.config : null)
    setEncryptionRevision(
      readable && (current.state === "NOT_CONFIGURED" || current.writable)
        ? { etag: current.etag, config: current.writable ?? null }
        : undefined,
    )
    setReadErrors((errors) => ({
      ...errors,
      encryption: readable
        ? undefined
        : current?.state === "PERMISSION_DENIED"
          ? t("Access Denied")
          : t("Unable to load this setting. Refresh before making changes."),
    }))
  }

  const replaceEncryption = async (etag: string, config: BucketEncryptionWrite | null, signal?: AbortSignal) => {
    try {
      const saved = await saveBucketEncryption(bucketName, etag, config, signal)
      if (signal?.aborted) return false
      if (saved.state !== "UNAVAILABLE") {
        updateEncryptionSection(saved)
        return true
      }
    } catch (error) {
      if (signal?.aborted) return false
      const status = (error as { status?: number })?.status
      if (status === 400 || status === 403) throw error
      if (status === 409) setEncryptionReview(t("Configuration changed. Refresh and try again."))
    }
    setEncryptionReview((text) => text || t("Unable to load this setting. Refresh before making changes."))
    const current = await getBucketEncryptionSettings(bucketName, signal).catch(() => undefined)
    if (!signal?.aborted) updateEncryptionSection(current)
    return false
  }

  const submitEncrypt = async () => {
    if (!encryptionEditCurrent || !encryptionEdit || encryptionReview || !encryptFormType) return
    if (encryptFormType === "SSE-KMS" && (kmsKeyLoading || kmsKeyError)) return
    if (!beginMutation("encryption")) return
    const signal = requestRef.current?.signal
    try {
      if (!encryptionEdit.revision) return
      if (signal?.aborted) return
      if (encryptFormType === "SSE-KMS" && !encryptFormKmsKeyId) {
        message.error(t("Please select a KMS key for SSE-KMS encryption"))
        return
      }
      const activeExpressActions = expressActionsRef.current
      if (
        isDirectoryBucket &&
        activeExpressActions?.putBucketEncryption &&
        activeExpressActions?.deleteBucketEncryption
      ) {
        if (encryptFormType === "disabled") {
          await activeExpressActions.deleteBucketEncryption(bucketName)
        } else if (encryptFormType === "SSE-KMS") {
          await activeExpressActions.putBucketEncryption(bucketName, {
            Rules: [
              {
                ApplyServerSideEncryptionByDefault: {
                  SSEAlgorithm: "aws:kms",
                  KMSMasterKeyID: encryptFormKmsKeyId,
                },
                BucketKeyEnabled: true,
              },
            ],
          })
        } else {
          await activeExpressActions.putBucketEncryption(bucketName, {
            Rules: [{ ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } }],
          })
        }
        if (signal?.aborted) return
        message.success(t("Edit Success"))
        setShowEncryptModal(false)
        await fetchData()
        return
      }
      const sseAlgorithm = encryptFormType === "SSE-KMS" ? "aws:kms" : "AES256"
      const kmsMasterKeyId = sseAlgorithm === "aws:kms" ? encryptFormKmsKeyId : undefined
      const [first, ...otherRules] = encryptionEdit.revision.config?.rules ?? []
      const config: BucketEncryptionWrite | null =
        encryptFormType === "disabled"
          ? null
          : {
              rules: [{ ...first, sseAlgorithm, kmsMasterKeyId }, ...otherRules],
            }
      if (!(await replaceEncryption(encryptionEdit.revision.etag, config, signal))) return
      if (signal?.aborted) return
      message.success(t("Edit Success"))
      setShowEncryptModal(false)
    } catch (err) {
      if (!signal?.aborted) message.error(`${t("Edit Failed")}: ${(err as Error).message}`)
      return
    } finally {
      if (!signal?.aborted) finishMutation()
    }
  }

  const openCorsModal = () => {
    if (!canEditCors || readErrors.cors || loading || mutation) return
    setCorsEdit({ bucket: bucketName, save: saveBucketCors, etag: corsEtag })
    setCorsReview("")
    setCorsFormEnabled(Boolean(corsConfig?.CORSRules?.length))
    setCorsFormContent(stringifyBucketCorsConfig(corsConfig))
    setShowCorsModal(true)
  }

  const updateCorsSection = (current: Awaited<ReturnType<typeof getBucketCorsSettings>> | undefined) => {
    const readable = current && "etag" in current
    setCorsConfig(readable ? current.config : null)
    setCorsEtag(readable ? current.etag : undefined)
    setReadErrors((errors) => ({
      ...errors,
      cors: readable
        ? undefined
        : current?.state === "PERMISSION_DENIED"
          ? t("Access Denied")
          : t("Unable to load this setting. Refresh before making changes."),
    }))
  }

  const replaceCors = async (etag: string, next: BucketCorsConfiguration | null, signal?: AbortSignal) => {
    try {
      const saved = await saveBucketCors(bucketName, etag, next, signal)
      if (signal?.aborted) return false
      if (saved.state !== "UNAVAILABLE") {
        updateCorsSection(saved)
        return true
      }
    } catch (error) {
      if (signal?.aborted) return false
      const status = (error as { status?: number })?.status
      if (status === 400 || status === 403) throw error
      if (status === 409) setCorsReview(t("Configuration changed. Refresh and try again."))
    }
    setCorsReview((text) => text || t("Unable to load this setting. Refresh before making changes."))
    const current = await getBucketCorsSettings(bucketName, signal).catch(() => undefined)
    if (!signal?.aborted) updateCorsSection(current)
    return false
  }

  const submitCors = async () => {
    if (!corsEditCurrent || !corsEdit || corsReview) return
    if (corsFormEnabled ? !canPutCors : !canDeleteCors || !corsConfig?.CORSRules?.length) return
    if (corsFormEnabled && (corsValidation.error || !corsValidation.config)) {
      message.error(corsValidation.error ?? t("Invalid CORS configuration"))
      return
    }
    if (!beginMutation("cors")) return
    const signal = requestRef.current?.signal
    try {
      if (!corsEdit.etag) return
      if (signal?.aborted) return
      const next = corsFormEnabled ? corsValidation.config : null
      if (!(await replaceCors(corsEdit.etag, next, signal))) return
      if (signal?.aborted) return
      message.success(t("Edit Success"))
      setShowCorsModal(false)
    } catch (err) {
      if (!signal?.aborted) message.error(`${t("Edit Failed")}: ${(err as Error).message}`)
      return
    } finally {
      if (!signal?.aborted) finishMutation()
    }
  }

  const startTagEdit = () => {
    if (!canEditTags || readErrors.tagging || loading || mutation) return
    setTagEdit({ bucket: bucketName, save: saveBucketTags, revision: tagRevision, tags })
    setTagReview("")
    return true
  }

  const openTagModal = (index = -1) => {
    if (!startTagEdit()) return
    setEditingTagIndex(index)
    if (index >= 0 && tags[index]) {
      setTagFormKey(tags[index].Key)
      setTagFormValue(tags[index].Value)
    } else {
      setTagFormKey("")
      setTagFormValue("")
    }
    setShowTagModal(true)
  }

  const updateTagSection = (current: Awaited<ReturnType<typeof getBucketTagSettings>> | undefined) => {
    setTags(current && "revision" in current ? current.tags : [])
    setTagRevision(current && "revision" in current ? current.revision : undefined)
    setReadErrors((errors) => ({
      ...errors,
      tagging:
        current && "revision" in current
          ? undefined
          : current?.state === "PERMISSION_DENIED"
            ? t("Access Denied")
            : t("Unable to load this setting. Refresh before making changes."),
    }))
  }

  const replaceTags = async (revision: BucketTagRevision, next: Tag[]) => {
    if (!validTags(next)) throw new Error(t("kvCache.invalidTags"))
    const signal = requestRef.current?.signal
    try {
      const saved = await saveBucketTags(bucketName, revision, next, signal)
      if (signal?.aborted) return false
      if (saved.state !== "UNAVAILABLE") {
        updateTagSection(saved)
        return true
      }
    } catch (error) {
      if (signal?.aborted) return false
      const status = (error as { status?: number })?.status
      if (status === 400 || status === 403) throw error
      if (status === 409) setTagReview(t("kvCache.changed"))
    }
    setTagReview((text) => text || t("Unable to load this setting. Refresh before making changes."))
    const current = await getBucketTagSettings(bucketName, revision.bindingEtag !== undefined, signal).catch(
      () => undefined,
    )
    if (!signal?.aborted) updateTagSection(current)
    return false
  }

  const submitTag = async () => {
    if (!canEditTags || !tagEditCurrent || !tagEdit || tagReview) return
    if (!tagFormKey.trim() || !tagFormValue.trim()) {
      message.error(t("Please fill in complete tag information"))
      return
    }
    if (!beginMutation("tagging")) return
    try {
      if (!tagEdit.revision) return
      const latest = tagEdit.tags
      const nextKey = tagFormKey.trim()
      const nextValue = tagFormValue.trim()
      const editingTag = editingTagIndex >= 0 ? tagEdit.tags[editingTagIndex] : null

      if (editingTag) {
        const matches = latest.filter((item) => item.Key === editingTag.Key)
        if (matches.length !== 1) throw new Error(t("Configuration changed. Refresh and try again."))
        if (nextKey !== editingTag.Key && latest.some((item) => item.Key === nextKey)) {
          throw new Error(t("Tag key already exists"))
        }
      } else if (latest.some((item) => item.Key === nextKey)) {
        throw new Error(t("Tag key already exists"))
      }

      const next = editingTag
        ? latest.map((item) => (item.Key === editingTag.Key ? { Key: nextKey, Value: nextValue } : item))
        : [...latest, { Key: nextKey, Value: nextValue }]
      if (!(await replaceTags(tagEdit.revision, next))) return
      message.success(t("Tag Update Success"))
      setShowTagModal(false)
    } catch (err) {
      message.error(`${t("Tag Update Failed")}: ${(err as Error).message}`)
    } finally {
      finishMutation()
    }
  }

  const confirmDeleteTag = async () => {
    if (!canEditTags || !tagEditCurrent || !tagEdit || tagReview || deleteTagIndex === null) return
    if (!beginMutation("tagging")) return
    try {
      if (!tagEdit.revision) return
      const target = tagEdit.tags[deleteTagIndex]
      if (!target) throw new Error(t("Configuration changed. Refresh and try again."))
      const latest = tagEdit.tags
      const matches = latest.filter((item) => item.Key === target.Key)
      if (matches.length !== 1) throw new Error(t("Configuration changed. Refresh and try again."))
      const next = latest.filter((item) => item.Key !== target.Key)
      if (!(await replaceTags(tagEdit.revision, next))) return
      message.success(t("Tag Update Success"))
      setDeleteTagIndex(null)
    } catch (err) {
      message.error(t("Tag Delete Failed", { error: (err as Error).message }))
    } finally {
      finishMutation()
    }
  }

  const versioningDisabled =
    !canEditVersioning ||
    Boolean(readErrors.versioning || readErrors.objectLock) ||
    Boolean(objectLock) ||
    loading ||
    mutation !== null

  const handleVersionToggle = (enabled: boolean) => {
    if (versioningDisabled || enabled === (versioning === "Enabled")) return
    setVersioningError("")
    setPendingVersioning({ bucket: bucketName, save: saveBucketVersioning, etag: versioningEtag, enabled })
  }

  const applyVersioningSection = (current: Awaited<ReturnType<typeof getBucketVersioningSettings>> | undefined) => {
    setVersioning(current?.state === "AVAILABLE" ? current.versioning.Status : null)
    setVersioningEtag(current && "etag" in current ? current.etag : undefined)
    setReadErrors((errors) => ({
      ...errors,
      versioning:
        current?.state === "AVAILABLE" || current?.state === "NOT_CONFIGURED"
          ? undefined
          : current?.state === "PERMISSION_DENIED"
            ? t("Access Denied")
            : t("Unable to load this setting. Refresh before making changes."),
    }))
  }

  const confirmVersioning = async () => {
    if (
      !pendingVersioning ||
      !versioningEditCurrent ||
      versioningDisabled ||
      (pendingVersioning.etag && versioningError)
    )
      return
    if (!beginMutation("versioning")) return
    const requestVersion = requestVersionRef.current
    const signal = requestRef.current?.signal
    const { enabled, etag } = pendingVersioning
    let attempted = false
    setVersioningError("")
    try {
      if (!etag) return
      if (requestVersion !== requestVersionRef.current) return
      attempted = true
      const saved = await saveBucketVersioning(bucketName, etag, enabled ? "ENABLED" : "SUSPENDED", signal)
      if (requestVersion !== requestVersionRef.current) return
      if (saved.state === "UNAVAILABLE") throw new Error("Could not confirm saved versioning settings")
      applyVersioningSection(saved)
      setPendingVersioning(undefined)
      message.success(t("Edit Success"))
    } catch (err) {
      if (requestVersion !== requestVersionRef.current) return
      const error = err as Error & { status?: number; reason?: string }
      const conflict = error.status === 409 && error.reason === "ETAG_MISMATCH"
      if (attempted && (conflict || !error.status || error.status >= 500)) {
        setVersioningError(
          t(
            conflict
              ? "Configuration changed. Refresh and try again."
              : "Unable to load this setting. Refresh before making changes.",
          ),
        )
        const current = await getBucketVersioningSettings(bucketName, signal).catch(() => undefined)
        if (requestVersion === requestVersionRef.current) applyVersioningSection(current)
      } else setVersioningError(`${t("Edit Failed")}: ${error.message}`)
    } finally {
      if (requestVersion === requestVersionRef.current) finishMutation()
    }
  }

  const openQuotaModal = async () => {
    if (!canEditQuota || loading || mutationRef.current) return
    let current = quotaInfo
    if (!current?.etag || readErrors.quota) {
      if (!beginMutation("quota")) return
      const requestVersion = requestVersionRef.current
      try {
        current = await getBucketQuotaConfig(bucketName)
        if (requestVersion !== requestVersionRef.current) return
      } catch {
        if (requestVersion === requestVersionRef.current)
          message.error(t("Unable to load this setting. Refresh before making changes."))
        return
      } finally {
        if (requestVersion === requestVersionRef.current) finishMutation()
      }
    }
    if (!current?.etag) return
    const form = quotaFormValue(current?.quota)
    setQuotaFormError("")
    setQuotaReview(undefined)
    setQuotaEdit({ bucket: bucketName, save: saveBucketQuota, etag: current.etag })
    setQuotaFormEnabled(current?.quota != null && current.quota > 0)
    setQuotaFormSize(form.size)
    setQuotaFormUnit(form.unit)
    setShowQuotaModal(true)
  }

  const closeQuotaModal = () => {
    setShowQuotaModal(false)
    setQuotaReview(undefined)
  }

  const submitQuota = async () => {
    if (!canEditQuota || (quotaReview && !retryQuota) || !quotaEditCurrent || !quotaEdit) return
    let limit: bigint | null = null
    try {
      if (!retryQuota && quotaFormEnabled) limit = parseQuotaForm(quotaFormSize, quotaFormUnit)
    } catch {
      setQuotaFormError(t("Enter a valid positive quota."))
      document.getElementById("bucket-quota-size")?.focus()
      return
    }
    setQuotaFormError("")
    if (!beginMutation("quota")) return
    const requestVersion = requestVersionRef.current
    try {
      const result = retryQuota ? await retryQuota() : await saveBucketQuota(bucketName, quotaEdit.etag, limit)
      if (requestVersion !== requestVersionRef.current) return
      // The original receipt can predate a subsequent write, including an update in another session.
      const current = retryQuota ? await getBucketQuotaConfig(bucketName).catch(() => undefined) : result.quota
      if (requestVersion !== requestVersionRef.current) return
      setQuotaInfo(current ?? null)
      const matches = current?.etag === result.quota.etag && current.quota === result.quota.quota
      setQuotaReloadUnconfirmed(matches && result.reloadState !== "COMPLETE")
      if (!current) {
        setReadErrors((errors) => ({
          ...errors,
          quota: t("Unable to load this setting. Refresh before making changes."),
        }))
        setQuotaReview({ text: t("The original change was saved. Refresh to check the current quota.") })
        return
      }
      setReadErrors((errors) => ({ ...errors, quota: undefined }))
      if (!matches) {
        setQuotaReview({ text: t("The original change was saved. The quota has since changed."), current })
        return
      }
      if (requestVersion !== requestVersionRef.current) return
      message.success(t("Edit Success"))
      closeQuotaModal()
    } catch (err) {
      if (requestVersion !== requestVersionRef.current) return
      const error = err as Error & { status?: number; reason?: string }
      const conflict = error.status === 409 && error.reason === "ETAG_MISMATCH"
      const reused = error.status === 409 && error.reason === "REQUEST_ID_REUSED"
      if (conflict || reused || !error.status || error.status >= 500) {
        const current = await getBucketQuotaConfig(bucketName).catch(() => undefined)
        if (requestVersion !== requestVersionRef.current) return
        if (current) {
          setQuotaInfo(current)
          setReadErrors((errors) => ({ ...errors, quota: undefined }))
        }
        const retry = err instanceof UnconfirmedQuotaWrite ? err.retry : undefined
        let text = t("Could not confirm the quota change. Reopen the form before saving.")
        if (retry)
          text = t("The quota change is unconfirmed. Retrying the original request may apply it if it was not saved.")
        else if (conflict) text = t("Quota changed while you were editing. Reopen the form before saving.")
        else if (reused)
          text = t("This request ID was used for a different quota change. Reopen the form before saving.")
        setQuotaReview({ text, current, retry })
      } else if (retryQuota) {
        setQuotaReview({
          text:
            error.status === 403
              ? t("Access Denied")
              : t("Could not confirm the quota change. Reopen the form before saving."),
        })
      } else message.error(`${t("Edit Failed")}: ${error.message}`)
    } finally {
      if (requestVersion === requestVersionRef.current) finishMutation()
    }
  }

  const openRetentionModal = () => {
    if (!canEditObjectLock || readErrors.objectLock || loading || mutation) return
    if (!objectLock) {
      message.error(t("Object lock is not enabled, cannot set retention"))
      return
    }
    setRetentionFormMode(retentionMode ?? "GOVERNANCE")
    setRetentionFormUnit(retentionUnit ?? "Days")
    setRetentionPeriodInput(retentionPeriod != null ? String(retentionPeriod) : "")
    setRetentionFormError("")
    setRetentionReview("")
    setRetentionEdit({ bucket: bucketName, save: saveBucketObjectLock, etag: objectLockEtag })
    setShowRetentionModal(true)
  }

  const updateRetentionSection = (current: Awaited<ReturnType<typeof getBucketObjectLockSettings>> | undefined) => {
    const available = current?.state === "AVAILABLE"
    applyObjectLock(available ? current.configuration : null)
    setObjectLockEtag(available ? current.etag : undefined)
    setReadErrors((errors) => ({
      ...errors,
      objectLock:
        available || current?.state === "NOT_CONFIGURED"
          ? undefined
          : current?.state === "PERMISSION_DENIED"
            ? t("Access Denied")
            : t("Unable to load this setting. Refresh before making changes."),
    }))
  }

  const submitRetention = async () => {
    if (!canEditObjectLock || !retentionEditCurrent || !retentionEdit || retentionReview) return
    const mode = retentionFormMode
    const unit = retentionFormUnit
    const period = Number(retentionPeriodInput)
    if (
      (mode !== "GOVERNANCE" && mode !== "COMPLIANCE") ||
      !Number.isSafeInteger(period) ||
      period <= 0 ||
      period > (unit === "Days" ? 36500 : 100)
    ) {
      setRetentionFormError(t("Please fill in complete retention information"))
      document.getElementById("bucket-retention-period")?.focus()
      return
    }
    setRetentionFormError("")
    if (!beginMutation("retention")) return
    const requestVersion = requestVersionRef.current
    const signal = requestRef.current?.signal
    let v5WriteAttempted = false
    try {
      if (!retentionEdit.etag) return
      if (requestVersion !== requestVersionRef.current) return
      const days = unit === "Days" ? period : undefined
      const years = unit === "Years" ? period : undefined
      const { etag } = retentionEdit
      v5WriteAttempted = true
      const saved = await saveBucketObjectLock(bucketName, etag, { mode, days, years }, signal)
      if (requestVersion !== requestVersionRef.current) return
      if (saved.state === "UNAVAILABLE") throw new Error("Could not confirm saved Object Lock settings")
      updateRetentionSection(saved)
      if (requestVersion !== requestVersionRef.current) return
      message.success(t("Edit Success"))
      setShowRetentionModal(false)
    } catch (err) {
      if (requestVersion !== requestVersionRef.current) return
      const error = err as Error & { status?: number; reason?: string }
      const conflict = error.status === 409 && error.reason === "ETAG_MISMATCH"
      const reused = error.status === 409 && error.reason === "REQUEST_ID_REUSED"
      if (v5WriteAttempted && (conflict || reused || !error.status || error.status >= 500)) {
        setRetentionReview(
          t(
            conflict
              ? "Configuration changed. Refresh and try again."
              : "Unable to load this setting. Refresh before making changes.",
          ),
        )
        const current = await getBucketObjectLockSettings(bucketName, signal).catch(() => undefined)
        if (requestVersion === requestVersionRef.current) updateRetentionSection(current)
      } else message.error(`${t("Edit Failed")}: ${error.message}`)
    } finally {
      if (requestVersion === requestVersionRef.current) finishMutation()
    }
  }

  const policyLabel =
    policyType === "custom"
      ? t("Custom")
      : policyType === "public"
        ? t("Public")
        : policyType === "private"
          ? t("Private")
          : policyType

  const encryptionLabel = parseEncryptionLabel(encryption as Parameters<typeof parseEncryptionLabel>[0])
  const boundKmsKeyId =
    (
      encryption as {
        ServerSideEncryptionConfiguration?: {
          Rules?: Array<{ ApplyServerSideEncryptionByDefault?: { SSEAlgorithm?: string; KMSMasterKeyID?: string } }>
        }
      } | null
    )?.ServerSideEncryptionConfiguration?.Rules?.[0]?.ApplyServerSideEncryptionByDefault?.KMSMasterKeyID ?? ""
  const isDirectoryKmsLocked = isDirectoryBucket && encryptionLabel === "aws:kms" && Boolean(boundKmsKeyId)
  const corsRules = corsConfig?.CORSRules ?? []
  const corsMethods = Array.from(new Set(corsRules.flatMap((rule) => rule.AllowedMethods ?? [])))
  const corsOrigins = Array.from(new Set(corsRules.flatMap((rule) => rule.AllowedOrigins ?? [])))
  const readErrorProps = (key: BucketSettingKey) =>
    readErrors[key]
      ? {
          error: readErrors[key],
          errorTitle: t("Configuration unavailable"),
          retryLabel: t("Refresh"),
          onRetry: loading ? undefined : (page?.retry ?? fetchData),
        }
      : {}
  const showAutomation =
    isDirectoryBucket ||
    !page ||
    ["/events", "/lifecycle", "/replication", "/on-demand-migration"].some((route) =>
      settingsRouteVisible(page.settings, route),
    )
  const settingsNav = [
    { href: "#access-sharing", label: t("Access & Sharing") },
    ...(isDirectoryBucket ? [{ href: "#access-points", label: t("Access Points") }] : []),
    { href: "#data-protection", label: t("Data Protection") },
    ...(isDirectoryBucket
      ? [
          { href: "#express-tags", label: t("Resource Tags") },
          { href: "#inventory-metrics", label: t("Inventory & Metrics") },
          { href: "#automation", label: t("Automation") },
        ]
      : [
          { href: "#capacity-metadata", label: t("Capacity & Metadata") },
          ...(showAutomation ? [{ href: "#automation", label: t("Automation") }] : []),
        ]),
  ]

  const policyLabels: Partial<Record<BucketPolicyType | "custom", string>> = {
    public: t("Public"),
    private: t("Private"),
    custom: t("Custom"),
  }
  const encryptionTypeLabels: Record<string, string> = {
    disabled: t("Disabled"),
    "SSE-KMS": "SSE-KMS",
    "SSE-S3": "SSE-S3",
  }

  if (!currentSettings) {
    return (
      <div className="flex items-center justify-center py-16" role="status" aria-live="polite">
        <Spinner className="size-8 text-muted-foreground" aria-label={t("Loading")} />
      </div>
    )
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
      <SectionNavigation items={settingsNav} />

      <div className="min-w-0 max-w-5xl space-y-8" aria-busy={loading || mutation !== null}>
        {!canEditTags && <p className="text-sm text-muted-foreground">{t("Read-only settings")}</p>}
        <BucketSettingsSection
          id="access-sharing"
          title={t("Access & Sharing")}
          description={t("Control who can access this bucket and which browser origins are allowed.")}
        >
          {isDirectoryBucket ? (
            <BucketSettingRow
              title={t("S3 Express Session Status")}
              description={t(
                "Inspect ephemeral directory session access without exposing raw session tokens or secret keys.",
              )}
              status={
                expressSessionHook?.session
                  ? `${expressSessionHook.session.mode} (${expressSessionHook.session.remainingSeconds}s)`
                  : t("Directory")
              }
              statusVariant={expressSessionHook?.session ? "secondary" : "outline"}
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={Boolean(expressSessionHook?.loading)}
                    onClick={() => void expressSessionHook?.inspectSession?.("ReadOnly")}
                  >
                    {t("Inspect ReadOnly Session")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={Boolean(expressSessionHook?.loading)}
                    onClick={() => void expressSessionHook?.inspectSession?.("ReadWrite")}
                  >
                    {t("Inspect ReadWrite Session")}
                  </Button>
                </div>
              }
            >
              <dl className="grid gap-x-6 gap-y-2 pt-1 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">{t("Availability Zone")}</dt>
                  <dd className="font-mono">
                    <bdi dir="ltr">{directoryZoneId || "-"}</bdi>
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("Data Redundancy")}</dt>
                  <dd>SingleAvailabilityZone</dd>
                </div>
                {directoryBucketArn ? (
                  <div className="sm:col-span-2">
                    <dt className="text-muted-foreground">{t("Bucket ARN")}</dt>
                    <dd className="break-all font-mono text-xs">
                      <bdi dir="ltr">{directoryBucketArn}</bdi>
                    </dd>
                  </div>
                ) : null}
                {expressSessionHook?.session ? (
                  <div className="sm:col-span-2">
                    <dt className="text-muted-foreground">{t("Active Session")}</dt>
                    <dd className="flex flex-wrap items-center gap-2 text-xs">
                      <Badge variant="secondary">{expressSessionHook.session.mode}</Badge>
                      <span className="font-mono">{expressSessionHook.session.accessKeyIdPrefix}</span>
                      {expressSessionHook.session.expiration ? (
                        <span className="text-muted-foreground">{expressSessionHook.session.expiration}</span>
                      ) : null}
                    </dd>
                  </div>
                ) : null}
              </dl>
              {expressSessionHook?.error ? (
                <p role="alert" className="text-xs text-destructive">
                  {t(expressSessionHook.error)}
                </p>
              ) : null}
            </BucketSettingRow>
          ) : null}
          <BucketSettingRow
            title={t("Access Policy")}
            description={t("Controls anonymous and authenticated access to objects in this bucket.")}
            status={readErrors.policy ? t("Unavailable") : policyLabel}
            statusVariant={readErrors.policy ? "destructive" : policyType === "public" ? "destructive" : "outline"}
            action={
              canEditBucketPolicy ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={openPolicyModal}
                  disabled={Boolean(readErrors.policy) || loading || mutation !== null}
                  aria-label={`${t("Edit")} ${t("Access Policy")}`}
                >
                  <RiEdit2Line className="size-4" aria-hidden />
                  {t("Edit")}
                </Button>
              ) : null
            }
            {...readErrorProps("policy")}
          />
          {!isDirectoryBucket ? (
            <BucketSettingRow
              title={t("Bucket CORS")}
              description={t("Controls which web origins can send cross-origin requests to this bucket.")}
              status={readErrors.cors ? t("Unavailable") : corsRules.length > 0 ? t("Configured") : t("Not configured")}
              statusVariant={readErrors.cors ? "destructive" : corsRules.length > 0 ? "secondary" : "outline"}
              action={
                canEditCors ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={openCorsModal}
                    disabled={Boolean(readErrors.cors) || loading || mutation !== null}
                    aria-label={`${t("Edit")} ${t("Bucket CORS")}`}
                  >
                    <RiEdit2Line className="size-4" aria-hidden />
                    {t("Edit")}
                  </Button>
                ) : null
              }
              {...readErrorProps("cors")}
            >
              {!readErrors.cors && corsRules.length > 0 ? (
                <dl className="grid gap-x-6 gap-y-2 pt-1 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">{t("CORS Rules")}</dt>
                    <dd className="tabular-nums">{corsRules.length}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("Allowed Methods")}</dt>
                    <dd>{corsMethods.join(", ") || "-"}</dd>
                  </div>
                  <div className="sm:col-span-2">
                    <dt className="text-muted-foreground">{t("Allowed Origins")}</dt>
                    <dd className="break-all">{corsOrigins.slice(0, 2).join(", ") || "-"}</dd>
                  </div>
                </dl>
              ) : null}
            </BucketSettingRow>
          ) : null}
        </BucketSettingsSection>

        {isDirectoryBucket ? (
          <BucketSettingsSection
            id="access-points"
            title={t("Access Points")}
            description={t("Create and configure S3 Express access points with prefix scopes and policies.")}
          >
            <BucketAccessPointsTab bucketName={bucketName} zoneId={directoryZoneId} bucketArn={directoryBucketArn} />
          </BucketSettingsSection>
        ) : null}

        <BucketSettingsSection
          id="data-protection"
          title={t("Data Protection")}
          description={t("Manage encryption, versioning, object lock, and default retention.")}
        >
          <BucketSettingRow
            title={t("Encryption")}
            description={
              isDirectoryBucket
                ? t(
                    "Directory buckets default to SSE-S3 and support a single immutable symmetric SSE-KMS key for the bucket instance lifetime.",
                  )
                : t("Encrypts new objects at rest by default.")
            }
            status={
              readErrors.encryption
                ? t("Unavailable")
                : encryptionLabel === "-"
                  ? isDirectoryBucket
                    ? "SSE-S3 (AES256)"
                    : t("Not configured")
                  : encryptionLabel
            }
            statusVariant={
              readErrors.encryption
                ? "destructive"
                : encryptionLabel === "-" && !isDirectoryBucket
                  ? "outline"
                  : "secondary"
            }
            action={
              canEditEncryption ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={openEncryptModal}
                  disabled={Boolean(readErrors.encryption) || loading || mutation !== null}
                  aria-label={`${t("Edit")} ${t("Encryption")}`}
                >
                  <RiEdit2Line className="size-4" aria-hidden />
                  {t("Edit")}
                </Button>
              ) : null
            }
            {...readErrorProps("encryption")}
          >
            {isDirectoryBucket && boundKmsKeyId ? (
              <p className="break-all text-xs text-muted-foreground">
                {t("Immutable SSE-KMS Key")}:{" "}
                <code className="font-mono">
                  <bdi dir="ltr">{boundKmsKeyId}</bdi>
                </code>
              </p>
            ) : null}
          </BucketSettingRow>
          {isDirectoryBucket ? (
            <div className="py-4">
              <Alert>
                <AlertTitle>{t("Unsupported Directory Bucket Features")}</AlertTitle>
                <AlertDescription>
                  {t(
                    "Versioning, Object Lock, ACLs, CORS, Events, and Bucket Replication are not supported on S3 Express One Zone Directory Buckets.",
                  )}
                </AlertDescription>
              </Alert>
            </div>
          ) : (
            <>
              <BucketSettingRow
                title={t("Versioning")}
                description={
                  (objectLock ?? false)
                    ? t("Versioning stays enabled while Object Lock is active.")
                    : t("Keep previous object versions and recover from overwrites or deletes.")
                }
                status={
                  readErrors.versioning
                    ? t("Unavailable")
                    : versioning === "Enabled"
                      ? t("Enabled")
                      : versioning === "Suspended"
                        ? t("Suspended")
                        : t("Not Configured")
                }
                statusVariant={
                  readErrors.versioning ? "destructive" : versioning === "Enabled" ? "secondary" : "outline"
                }
                action={
                  canEditVersioning ? (
                    <div className="flex min-h-9 items-center gap-2">
                      <Switch
                        id="bucket-info-versioning"
                        ref={versioningSwitchRef}
                        checked={versioning === "Enabled"}
                        disabled={versioningDisabled}
                        onCheckedChange={handleVersionToggle}
                        aria-label={t("Versioning")}
                        aria-describedby="bucket-info-versioning-description"
                      />
                      {mutation === "versioning" ? (
                        <Spinner className="size-4 text-muted-foreground" aria-label={t("Loading")} />
                      ) : null}
                    </div>
                  ) : null
                }
                {...readErrorProps("versioning")}
              >
                <span id="bucket-info-versioning-description" className="sr-only">
                  {(objectLock ?? false)
                    ? t("Versioning stays enabled while Object Lock is active.")
                    : t("Versioning can be suspended but existing versions are preserved.")}
                </span>
              </BucketSettingRow>
              <BucketSettingRow
                title={t("Object Lock")}
                description={t("Protects object versions from deletion during a retention period.")}
                status={readErrors.objectLock ? t("Unavailable") : objectLock ? t("Enabled") : t("Disabled")}
                statusVariant={readErrors.objectLock ? "destructive" : objectLock ? "secondary" : "outline"}
                {...readErrorProps("objectLock")}
              />
              <BucketSettingRow
                title={t("Retention")}
                description={
                  !objectLock && !readErrors.objectLock
                    ? t("Requires Object Lock")
                    : t("Sets the default retention mode and period for new object versions.")
                }
                status={readErrors.objectLock ? t("Unavailable") : retentionMode ? t("Enabled") : t("Not configured")}
                statusVariant={readErrors.objectLock ? "destructive" : retentionMode ? "secondary" : "outline"}
                action={
                  canEditObjectLock ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={openRetentionModal}
                      disabled={Boolean(readErrors.objectLock) || !objectLock || loading || mutation !== null}
                      aria-label={`${t("Edit")} ${t("Retention")}`}
                    >
                      <RiEdit2Line className="size-4" aria-hidden />
                      {t("Edit")}
                    </Button>
                  ) : null
                }
              >
                {!readErrors.objectLock && retentionMode ? (
                  <dl className="grid gap-x-6 gap-y-2 pt-1 text-sm sm:grid-cols-3">
                    <div>
                      <dt className="text-muted-foreground">{t("Retention Mode")}</dt>
                      <dd>{t(retentionMode)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Retention Period")}</dt>
                      <dd className="tabular-nums">{retentionPeriod ?? "-"}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">{t("Retention Unit")}</dt>
                      <dd>{retentionUnit ? t(retentionUnit) : "-"}</dd>
                    </div>
                  </dl>
                ) : null}
              </BucketSettingRow>
            </>
          )}
        </BucketSettingsSection>

        {isDirectoryBucket ? (
          <>
            <BucketSettingsSection
              id="express-tags"
              title={t("Resource Tags")}
              description={t("Manage S3 Control resource tags attached to this directory bucket ARN.")}
            >
              <BucketTagsTab bucketName={bucketName} bucketArn={directoryBucketArn} />
            </BucketSettingsSection>

            <BucketSettingsSection
              id="inventory-metrics"
              title={t("Inventory & Metrics")}
              description={t("Manage bucket inventory reports and S3 Express request metrics configurations.")}
            >
              <BucketInventoryMetricsTab bucketName={bucketName} isDirectoryBucket />
            </BucketSettingsSection>
          </>
        ) : (
          <BucketSettingsSection
            id="capacity-metadata"
            title={t("Capacity & Metadata")}
            description={t("Set a storage limit and organize this bucket with tags.")}
          >
            <BucketSettingRow
              title={t("Bucket Quota")}
              description={t("Limits the total data stored in this bucket.")}
              status={readErrors.quota ? t("Unavailable") : quotaInfo?.quota ? t("Enabled") : t("Disabled")}
              statusVariant={readErrors.quota ? "destructive" : quotaInfo?.quota ? "secondary" : "outline"}
              action={
                canEditQuota ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={openQuotaModal}
                    disabled={loading || mutation !== null}
                    aria-label={`${t("Edit")} ${t("Bucket Quota")}`}
                  >
                    <RiEdit2Line className="size-4" aria-hidden />
                    {t("Edit")}
                  </Button>
                ) : null
              }
              {...readErrorProps("quota")}
            >
              {quotaReloadUnconfirmed ? (
                <p className="text-sm text-muted-foreground" role="status">
                  {t("Quota saved. Reload on all nodes is still unconfirmed.")}
                </p>
              ) : null}
              {!readErrors.quota && quotaInfo && (quotaInfo.quota || quotaInfo.etag) ? (
                <dl className="grid gap-x-6 gap-y-2 pt-1 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-muted-foreground">{t("Quota Size")}</dt>
                    <dd className="tabular-nums" title={quotaInfo.quota?.toString()}>
                      {formatBytes(quotaInfo.quota)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("Usage")}</dt>
                    <dd className="tabular-nums" title={quotaInfo.size?.toString()}>
                      {quotaInfo.etag && quotaInfo.size === null
                        ? t("Not measured")
                        : formatQuotaUsageDisplay(quotaInfo.size, quotaInfo.quota, formatBytes)}
                    </dd>
                  </div>
                </dl>
              ) : null}
            </BucketSettingRow>
            <BucketSettingRow
              title={t("Tags")}
              description={t("Add key-value metadata for organization and automation.")}
              status={readErrors.tagging ? t("Unavailable") : tags.length > 0 ? t("Configured") : t("Not configured")}
              statusVariant={readErrors.tagging ? "destructive" : tags.length > 0 ? "secondary" : "outline"}
              action={
                canEditTags ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => openTagModal()}
                    disabled={Boolean(readErrors.tagging) || loading || mutation !== null}
                  >
                    <RiAddLine className="size-4" aria-hidden />
                    {t("Add Tag")}
                  </Button>
                ) : null
              }
              {...readErrorProps("tagging")}
            >
              {!readErrors.tagging && tags.length > 0 ? (
                <ul className="flex flex-wrap gap-2 pt-1" aria-label={t("Tags")}>
                  {tags.map((tag, index) => (
                    <li key={`${tag.Key}-${index}`} className="flex max-w-full items-center border bg-muted/40 text-xs">
                      {!tagRevision ? (
                        <span className="break-all px-3 py-2 text-sm">
                          {tag.Key}:{tag.Value}
                        </span>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="min-h-10 min-w-0 break-all px-3 text-start text-sm max-sm:min-h-11 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:no-underline"
                            onClick={() => openTagModal(index)}
                            disabled={!canEditTags || mutation !== null}
                            aria-label={`${t("Edit")} ${t("Tag")}: ${tag.Key}:${tag.Value}`}
                          >
                            {tag.Key}:{tag.Value}
                          </button>
                          <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => startTagEdit() && setDeleteTagIndex(index)}
                            disabled={!canEditTags || mutation !== null}
                            aria-label={`${t("Delete Tag")}: ${tag.Key}:${tag.Value}`}
                          >
                            <RiCloseLine className="size-4" aria-hidden />
                          </Button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              ) : !readErrors.tagging ? (
                <p className="text-sm text-muted-foreground">{t("No tags")}</p>
              ) : null}
            </BucketSettingRow>
          </BucketSettingsSection>
        )}

        {showAutomation && (
          <BucketSettingsSection
            id="automation"
            title={t("Automation")}
            description={t("Configure event delivery, object lifecycle, and replication rules.")}
          >
            {(isDirectoryBucket
              ? [
                  {
                    label: t("Lifecycle"),
                    description: t("Expire objects by days or abort incomplete multipart uploads."),
                    href: buildModuleBucketPath("/lifecycle", bucketName),
                  },
                ]
              : [
                  {
                    label: t("Events"),
                    description: t("Send notifications when objects change."),
                    href: buildModuleBucketPath("/events", bucketName),
                  },
                  {
                    label: t("Lifecycle"),
                    description: t("Transition or expire objects automatically."),
                    href: buildModuleBucketPath("/lifecycle", bucketName),
                  },
                  {
                    label: t("Bucket Replication"),
                    description: t("Copy objects to another bucket or site."),
                    href: buildModuleBucketPath("/replication", bucketName),
                  },
                ].filter((item) => !page || settingsRouteVisible(page.settings, item.href))
            ).map((item) => (
              <BucketSettingRow
                key={item.href}
                title={item.label}
                description={item.description}
                action={
                  <Button variant="outline" size="sm" nativeButton={false} render={<Link href={item.href} />}>
                    <span>{`${t("Open")} ${item.label}`}</span>
                    <RiArrowRightSLine className="size-4" aria-hidden />
                  </Button>
                }
              />
            ))}
            {!isDirectoryBucket ? (
              <OnDemandMigrationSettingsRow
                bucketName={bucketName}
                allowed={actions?.includes("admin:GetBucketOnDemandMigration")}
              />
            ) : null}
          </BucketSettingsSection>
        )}
      </div>

      {/* Policy Modal */}
      <Dialog
        open={showPolicyModal && policyEditCurrent}
        onOpenChange={(open) => !mutation && setShowPolicyModal(open)}
      >
        <DialogContent
          className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-xl"
          showCloseButton={!mutation}
        >
          <DialogHeader>
            <DialogTitle>{t("Set Policy")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            <Field>
              <FieldLabel htmlFor="bucket-policy-type">{t("Policy")}</FieldLabel>
              <FieldContent>
                <Select
                  value={policyFormPolicy}
                  onValueChange={(v) => {
                    setPolicyFormPolicy(v as BucketPolicyType | "custom")
                    setPolicyFormError("")
                  }}
                >
                  <SelectTrigger id="bucket-policy-type" className="w-full" aria-label={t("Policy")}>
                    <SelectValue placeholder={t("Please select policy")}>
                      {policyLabels[policyFormPolicy] ?? policyFormPolicy}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">{t("Public")}</SelectItem>
                    <SelectItem value="private">{t("Private")}</SelectItem>
                    <SelectItem value="custom">{t("Custom")}</SelectItem>
                  </SelectContent>
                </Select>
              </FieldContent>
              <FieldDescription>
                {policyFormPolicy === "public"
                  ? t("Public access can expose objects to anyone allowed by the policy. Review it before saving.")
                  : policyFormPolicy === "private"
                    ? t("Removes the bucket policy. IAM and credential-based access still apply.")
                    : t("Uses the JSON policy below. Invalid statements can block access.")}
              </FieldDescription>
            </Field>
            {policyFormPolicy === "public" ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Public")}</AlertTitle>
                <AlertDescription>
                  {t("Public access can expose objects to anyone allowed by the policy. Review it before saving.")}
                </AlertDescription>
              </Alert>
            ) : null}
            {policyFormPolicy === "custom" && (
              <Field>
                <FieldLabel htmlFor="bucket-policy-content">{t("Policy Content")}</FieldLabel>
                <FieldContent>
                  <div className="max-h-[60vh] overflow-y-auto border p-2">
                    <Textarea
                      id="bucket-policy-content"
                      name="bucket-policy-content"
                      value={policyFormContent}
                      onChange={(e) => {
                        setPolicyFormContent(e.target.value)
                        setPolicyFormError("")
                      }}
                      className="min-h-[200px] font-mono text-xs"
                      spellCheck={false}
                      aria-invalid={Boolean(policyFormError)}
                      aria-describedby={policyFormError ? "bucket-policy-error" : undefined}
                    />
                  </div>
                </FieldContent>
                <FieldError id="bucket-policy-error">{policyFormError || undefined}</FieldError>
              </Field>
            )}
            {policyReview ? <FieldDescription role="alert">{policyReview}</FieldDescription> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPolicyModal(false)} disabled={mutation === "policy"}>
              {t("Cancel")}
            </Button>
            <Button onClick={submitPolicy} disabled={mutation !== null || Boolean(policyReview)}>
              {mutation === "policy" ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {t("Save Policy")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Encryption Modal */}
      <Dialog
        open={showEncryptModal && encryptionEditCurrent}
        onOpenChange={(open) => !mutation && setShowEncryptModal(open)}
      >
        <DialogContent
          className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-md"
          showCloseButton={!mutation}
        >
          <DialogHeader>
            <DialogTitle>{t("Enable Storage Encryption")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            <Field>
              <FieldLabel htmlFor="bucket-encryption-type">{t("Encryption Type")}</FieldLabel>
              <FieldContent>
                <Select value={encryptFormType} onValueChange={(value) => setEncryptFormType(value ?? "")}>
                  <SelectTrigger id="bucket-encryption-type" className="w-full" aria-label={t("Encryption Type")}>
                    <SelectValue placeholder={t("Please select encryption type")}>
                      {encryptionTypeLabels[encryptFormType] ?? null}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {!isDirectoryBucket ? <SelectItem value="disabled">{t("Disabled")}</SelectItem> : null}
                    <SelectItem value="SSE-KMS">SSE-KMS</SelectItem>
                    <SelectItem value="SSE-S3">SSE-S3</SelectItem>
                  </SelectContent>
                </Select>
              </FieldContent>
              <FieldDescription>
                {encryptFormType === "disabled"
                  ? t("Future uploads to this bucket will not be encrypted by default.")
                  : encryptFormType === "SSE-KMS"
                    ? t("Uses the selected KMS key to encrypt new objects.")
                    : t("Uses server-managed keys to encrypt new objects.")}
              </FieldDescription>
            </Field>
            {encryptFormType === "disabled" ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Disabled")}</AlertTitle>
                <AlertDescription>
                  {t("Future uploads to this bucket will not be encrypted by default.")}
                </AlertDescription>
              </Alert>
            ) : null}
            {encryptFormType === "SSE-KMS" && (
              <>
                {isDirectoryBucket ? (
                  <Alert>
                    <AlertTitle>{t("Immutable SSE-KMS Key Binding")}</AlertTitle>
                    <AlertDescription>
                      {t(
                        "A Directory Bucket supports only a single symmetric customer-managed KMS key bound for the lifetime of the bucket instance. Deleting and re-enabling encryption cannot bind a different KMS key.",
                      )}
                    </AlertDescription>
                  </Alert>
                ) : null}
                <Field>
                  <FieldLabel htmlFor="bucket-encryption-kms-key">{t("KMS Key ID")}</FieldLabel>
                  <FieldContent>
                    <Select value={encryptFormKmsKeyId} onValueChange={(value) => setEncryptFormKmsKeyId(value ?? "")}>
                      <SelectTrigger
                        id="bucket-encryption-kms-key"
                        className="w-full"
                        aria-label={t("KMS Key ID")}
                        disabled={kmsKeyLoading || Boolean(kmsKeyError) || isDirectoryKmsLocked}
                      >
                        <SelectValue placeholder={t("Please select KMS key")}>
                          {encryptFormKmsKeyId
                            ? (kmsKeyOptions.find((opt) => opt.value === encryptFormKmsKeyId)?.label ??
                              encryptFormKmsKeyId)
                            : null}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent>
                        {kmsKeyOptions.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FieldContent>
                  {kmsKeyLoading ? <FieldDescription>{t("Loading")}</FieldDescription> : null}
                  {!kmsKeyLoading && !kmsKeyError && kmsKeyOptions.length === 0 ? (
                    <FieldDescription>{t("No Data")}</FieldDescription>
                  ) : null}
                  {kmsKeyError ? (
                    <Alert variant="destructive">
                      <AlertTitle>{t("Failed to load key list")}</AlertTitle>
                      <AlertDescription>{t("Refresh to try again.")}</AlertDescription>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="mt-2"
                        onClick={() => setKmsReloadVersion((value) => value + 1)}
                      >
                        {t("Refresh")}
                      </Button>
                    </Alert>
                  ) : null}
                </Field>
              </>
            )}
            {encryptionReview ? <FieldDescription role="alert">{encryptionReview}</FieldDescription> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowEncryptModal(false)} disabled={mutation === "encryption"}>
              {t("Cancel")}
            </Button>
            <Button
              onClick={submitEncrypt}
              disabled={
                mutation !== null ||
                Boolean(encryptionReview) ||
                (encryptFormType === "SSE-KMS" && (kmsKeyLoading || Boolean(kmsKeyError) || !encryptFormKmsKeyId))
              }
            >
              {mutation === "encryption" ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {t("Save Encryption")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* CORS Modal */}
      <Dialog open={showCorsModal && corsEditCurrent} onOpenChange={(open) => !mutation && setShowCorsModal(open)}>
        <DialogContent
          className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-2xl"
          showCloseButton={!mutation}
        >
          <DialogHeader>
            <DialogTitle>{t("Set Bucket CORS")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            <Field className="flex items-center justify-between">
              <FieldLabel htmlFor="bucket-info-cors-enabled">{t("Bucket CORS")}</FieldLabel>
              <FieldContent className="flex justify-end">
                <Switch id="bucket-info-cors-enabled" checked={corsFormEnabled} onCheckedChange={setCorsFormEnabled} />
              </FieldContent>
            </Field>
            {corsFormEnabled ? (
              <Field>
                <FieldLabel htmlFor="bucket-cors-content">{t("CORS Configuration")}</FieldLabel>
                <FieldContent>
                  <div className="max-h-[60vh] overflow-y-auto border p-2">
                    <Textarea
                      id="bucket-cors-content"
                      name="bucket-cors-content"
                      value={corsFormContent}
                      onChange={(e) => setCorsFormContent(e.target.value)}
                      className="min-h-[260px] font-mono text-xs"
                      spellCheck={false}
                      aria-invalid={Boolean(corsValidation.error)}
                      aria-describedby="bucket-cors-validation"
                    />
                  </div>
                </FieldContent>
                <FieldDescription>
                  {t('CORS JSON must be an array of rules or an object with a "CORSRules" array.')}
                </FieldDescription>
                {corsValidation.error ? (
                  <FieldDescription id="bucket-cors-validation" role="alert" className="text-destructive">
                    {corsValidation.error}
                  </FieldDescription>
                ) : (
                  <FieldDescription id="bucket-cors-validation">{t("CORS JSON validation passed")}</FieldDescription>
                )}
              </Field>
            ) : (
              <FieldDescription>
                {t("Disable Bucket CORS to remove the current cross-origin configuration.")}
              </FieldDescription>
            )}
            {corsReview ? <FieldDescription role="alert">{corsReview}</FieldDescription> : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCorsModal(false)} disabled={mutation === "cors"}>
              {t("Cancel")}
            </Button>
            <Button
              onClick={submitCors}
              disabled={
                mutation !== null ||
                Boolean(corsReview) ||
                (corsFormEnabled
                  ? !canPutCors || Boolean(corsValidation.error)
                  : !canDeleteCors || !corsConfig?.CORSRules?.length)
              }
            >
              {mutation === "cors" ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {t("Save CORS")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tag Modal */}
      <Dialog open={showTagModal && tagEditCurrent} onOpenChange={(open) => !mutation && setShowTagModal(open)}>
        <DialogContent
          className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-md"
          showCloseButton={!mutation}
        >
          <DialogHeader>
            <DialogTitle>{t("Set Tag")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {tagReview ? <FieldError role="alert">{tagReview}</FieldError> : null}
            <Field>
              <FieldLabel htmlFor="bucket-tag-key">{t("Tag Key")}</FieldLabel>
              <FieldContent>
                <Input
                  id="bucket-tag-key"
                  name="bucket-tag-key"
                  value={tagFormKey}
                  onChange={(e) => setTagFormKey(e.target.value)}
                  autoComplete="off"
                  placeholder={t("Tag Key Placeholder")}
                  spellCheck={false}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="bucket-tag-value">{t("Tag Value")}</FieldLabel>
              <FieldContent>
                <Input
                  id="bucket-tag-value"
                  name="bucket-tag-value"
                  value={tagFormValue}
                  onChange={(e) => setTagFormValue(e.target.value)}
                  autoComplete="off"
                  placeholder={t("Please enter tag value")}
                  spellCheck={false}
                />
              </FieldContent>
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowTagModal(false)} disabled={mutation === "tagging"}>
              {t("Cancel")}
            </Button>
            <Button
              onClick={submitTag}
              disabled={
                !canEditTags || mutation !== null || Boolean(tagReview) || !tagFormKey.trim() || !tagFormValue.trim()
              }
            >
              {mutation === "tagging" ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {editingTagIndex >= 0 ? t("Save Tag") : t("Add Tag")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Quota Modal */}
      <Dialog
        open={showQuotaModal && quotaEditCurrent}
        onOpenChange={(open) => !mutation && !open && closeQuotaModal()}
      >
        <DialogContent
          className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-md"
          showCloseButton={!mutation}
        >
          <DialogHeader>
            <DialogTitle>{t("Set Bucket Quota")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {quotaReview ? (
              <Alert variant="destructive">
                <AlertDescription>{quotaReview.text}</AlertDescription>
                {quotaReview.current ? (
                  <dl className="flex gap-2">
                    <dt>{t("Current")}</dt>
                    <dd className="min-w-0 break-all tabular-nums">
                      {quotaReview.current.quota === null ? t("Disabled") : `${quotaReview.current.quota} B`}
                    </dd>
                  </dl>
                ) : null}
              </Alert>
            ) : null}
            <Field className="flex items-center justify-between">
              <FieldLabel htmlFor="bucket-info-quota-enabled">{t("Bucket Quota")}</FieldLabel>
              <FieldContent className="flex justify-end">
                <Switch
                  id="bucket-info-quota-enabled"
                  checked={quotaFormEnabled}
                  disabled={quotaInputsLocked}
                  onCheckedChange={setQuotaFormEnabled}
                />
              </FieldContent>
            </Field>
            {quotaFormEnabled && (
              <div className="space-y-4 border-t pt-4">
                <Field>
                  <FieldLabel htmlFor="bucket-quota-size">{t("Quota Size")}</FieldLabel>
                  <FieldContent>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        id="bucket-quota-size"
                        name="bucket-quota-size"
                        inputMode="numeric"
                        pattern="[0-9]*"
                        aria-invalid={Boolean(quotaFormError)}
                        aria-describedby={quotaFormError ? "bucket-quota-error" : undefined}
                        value={quotaFormSize}
                        disabled={quotaInputsLocked}
                        onChange={(e) => {
                          setQuotaFormSize(e.target.value)
                          setQuotaFormError("")
                        }}
                        className="sm:w-32"
                      />
                      <RadioGroup
                        value={quotaFormUnit}
                        disabled={quotaInputsLocked}
                        onValueChange={(unit) => setQuotaFormUnit(unit as QuotaUnit)}
                        className="grid grid-cols-2 gap-2 sm:grid-cols-4"
                        aria-label={t("Quota Unit")}
                      >
                        {quotaUnits.map((u) => (
                          <label
                            key={u}
                            htmlFor={`bucket-info-quota-unit-${u.toLowerCase()}`}
                            className={cn("flex items-start gap-3 border border-border/50 p-3 cursor-pointer")}
                          >
                            <RadioGroupItem
                              id={`bucket-info-quota-unit-${u.toLowerCase()}`}
                              value={u}
                              className="mt-0.5"
                            />
                            <span className="text-sm font-medium">{u}</span>
                          </label>
                        ))}
                      </RadioGroup>
                    </div>
                  </FieldContent>
                  <FieldError id="bucket-quota-error">{quotaFormError || undefined}</FieldError>
                </Field>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={closeQuotaModal} disabled={mutation === "quota"}>
              {t("Cancel")}
            </Button>
            <Button
              key={retryQuota ? "retry" : "save"}
              onClick={submitQuota}
              disabled={!canEditQuota || mutation !== null || Boolean(quotaReview && !retryQuota)}
            >
              {mutation === "quota" ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {retryQuota ? t("Retry original request") : t("Save Quota")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Retention Modal */}
      <Dialog
        open={showRetentionModal && retentionEditCurrent}
        onOpenChange={(open) => !mutation && setShowRetentionModal(open)}
      >
        <DialogContent
          className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-md"
          showCloseButton={!mutation}
        >
          <DialogHeader>
            <DialogTitle>{t("Set Retention")}</DialogTitle>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            <Field>
              <FieldLabel>{t("Retention Mode")}</FieldLabel>
              <FieldContent>
                <RadioGroup
                  value={retentionFormMode}
                  onValueChange={setRetentionFormMode}
                  className="grid gap-2 sm:grid-cols-2"
                  aria-label={t("Retention Mode")}
                >
                  {[
                    {
                      value: "COMPLIANCE",
                      label: t("COMPLIANCE"),
                      description: t("Retention cannot be shortened or bypassed until it expires."),
                    },
                    {
                      value: "GOVERNANCE",
                      label: t("GOVERNANCE"),
                      description: t("Authorized users can bypass or shorten retention when necessary."),
                    },
                  ].map((opt) => (
                    <label
                      key={opt.value}
                      htmlFor={`bucket-info-retention-mode-${opt.value.toLowerCase()}`}
                      className="flex items-start gap-3 border border-border/50 p-3 cursor-pointer"
                    >
                      <RadioGroupItem
                        id={`bucket-info-retention-mode-${opt.value.toLowerCase()}`}
                        value={opt.value}
                        className="mt-0.5"
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">{opt.label}</span>
                        <span className="mt-1 block text-xs leading-4 text-muted-foreground">{opt.description}</span>
                      </span>
                    </label>
                  ))}
                </RadioGroup>
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel>{t("Retention Unit")}</FieldLabel>
              <FieldContent>
                <RadioGroup
                  value={retentionFormUnit}
                  onValueChange={setRetentionFormUnit}
                  className="grid gap-2 sm:grid-cols-2"
                  aria-label={t("Retention Unit")}
                >
                  {[
                    { value: "Days", label: t("DAYS") },
                    { value: "Years", label: t("YEARS") },
                  ].map((opt) => (
                    <label
                      key={opt.value}
                      htmlFor={`bucket-info-retention-unit-${opt.value.toLowerCase()}`}
                      className="flex items-start gap-3 border border-border/50 p-3 cursor-pointer"
                    >
                      <RadioGroupItem
                        id={`bucket-info-retention-unit-${opt.value.toLowerCase()}`}
                        value={opt.value}
                        className="mt-0.5"
                      />
                      <span className="text-sm font-medium">{opt.label}</span>
                    </label>
                  ))}
                </RadioGroup>
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="bucket-retention-period">{t("Retention Period")}</FieldLabel>
              <FieldContent>
                <Input
                  id="bucket-retention-period"
                  name="bucket-retention-period"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  aria-invalid={Boolean(retentionFormError)}
                  aria-describedby={retentionFormError ? "bucket-retention-error" : undefined}
                  value={retentionPeriodInput}
                  onChange={(e) => {
                    setRetentionPeriodInput(e.target.value)
                    setRetentionFormError("")
                  }}
                />
              </FieldContent>
              <FieldError id="bucket-retention-error">{retentionFormError || undefined}</FieldError>
            </Field>
            <Alert>
              <AlertTitle>{t("Warning")}</AlertTitle>
              <AlertDescription>
                <p>
                  {t(
                    "Retention protects object versions from deletion during the configured period. It does not automatically delete them when the period ends, and lifecycle expiration cannot delete protected versions early. Use a lifecycle expiration rule to remove object versions after retention expires.",
                  )}
                </p>
                <Link className="inline-block" href={buildModuleBucketPath("/lifecycle", bucketName)}>
                  {`${t("Open")} ${t("Lifecycle")}`}
                </Link>
              </AlertDescription>
            </Alert>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowRetentionModal(false)} disabled={mutation === "retention"}>
              {t("Cancel")}
            </Button>
            {retentionReview && (
              <p role="alert" className="text-destructive text-sm">
                {retentionReview}
              </p>
            )}
            <Button
              onClick={submitRetention}
              disabled={mutation !== null || !canEditObjectLock || !retentionPeriodInput || Boolean(retentionReview)}
            >
              {mutation === "retention" ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {t("Save Retention")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={Boolean(versioningEditCurrent)}
        onOpenChange={(open) => {
          if (!open && !mutationRef.current) setPendingVersioning(undefined)
        }}
      >
        <AlertDialogContent finalFocus={versioningSwitchRef} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingVersioning?.enabled ? t("Enable Versioning") : t("Suspend Versioning")}
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-3" render={<div />}>
              <p className="font-medium text-foreground [overflow-wrap:anywhere]">
                {pendingVersioning?.enabled
                  ? t("Enable versioning for bucket {bucket}?", { bucket: bucketName })
                  : t("Suspend versioning for bucket {bucket}?", { bucket: bucketName })}
              </p>
              <p>
                {pendingVersioning?.enabled
                  ? t(
                      "Once enabled, versioning cannot be disabled or reset to an unconfigured state. It can only be suspended. Existing versions are preserved.",
                    )
                  : t(
                      "Suspending versioning stops creating new versions for future writes. Existing version IDs are preserved, but future writes can overwrite objects with a null version ID.",
                    )}
              </p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          {versioningError ? (
            <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">
              {versioningError}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutation === "versioning"} className="min-h-11 sm:min-h-10">
              {t("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmVersioning}
              disabled={versioningDisabled || Boolean(pendingVersioning?.etag && versioningError)}
              className="min-h-11 sm:min-h-10"
            >
              {mutation === "versioning" ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {pendingVersioning?.enabled ? t("Enable Versioning") : t("Suspend Versioning")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Delete Tag Confirm */}
      <AlertDialog
        open={deleteTagIndex !== null && tagEditCurrent}
        onOpenChange={(open) => !open && !mutation && setDeleteTagIndex(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Warning")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Delete Tag Confirm")}
              {deleteTagIndex !== null && tagEdit?.tags[deleteTagIndex]
                ? ` ${tagEdit.tags[deleteTagIndex].Key}:${tagEdit.tags[deleteTagIndex].Value}`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {tagReview ? <FieldError role="alert">{tagReview}</FieldError> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mutation === "tagging"}>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={async (e) => {
                e.preventDefault()
                await confirmDeleteTag()
              }}
              disabled={!canEditTags || mutation !== null || Boolean(tagReview)}
            >
              {mutation === "tagging" ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {t("Delete Tag")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
