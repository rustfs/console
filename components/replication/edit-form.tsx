"use client"

import * as React from "react"
import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBinLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogBody,
  DialogSection,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field"
import { useBucket } from "@/hooks/use-bucket"
import { usePermissions, useActionChecks } from "@/hooks/use-permissions"
import { useRuntimeCapabilities } from "@/hooks/use-runtime-capabilities"
import { useMessage } from "@/lib/feedback/message"
import { getBytes } from "@/lib/functions"
import {
  getReplicationDestinationBucket,
  isMissingBucketConfiguration,
  normalizeReplicationRulesForRolelessConfig,
} from "@/lib/bucket-configuration"
import { buildBucketReplicationTlsPayload, type BucketReplicationTlsMode } from "@/lib/bucket-replication-tls"
import { bytesToBandwidth, remoteTargetBandwidthLimit } from "@/lib/bucket-replication-target"
import { replicationFilter, unchangedRuleIndex, isSiteReplicationRule } from "@/lib/bucket-replication-rules"
import { getRuntimeCapabilityFieldState } from "@/lib/runtime-capabilities"
import {
  replicationAdminOrigin,
  replicationRepairPatch,
  replicationRuleInput,
  replicationSaveAttempt,
  type SaveReplicationRule,
} from "@/lib/admin-replication"
import { RepairEndpointField } from "./repair-endpoint-field"

export interface RemoteReplicationTarget {
  arn?: string
  etag?: string
  endpoint?: string
  adminEndpoint?: string
  referenceCount?: number
  targetbucket?: string
  secure?: boolean
  region?: string
  replicationSync?: boolean
  // list-remote-targets uses madmin's `bandwidthlimit` (bytes/s) and encodes
  // `healthCheckDuration` as Go nanoseconds; older servers used the legacy
  // keys. Read both through lib/bucket-replication-target.
  bandwidthlimit?: number
  bandwidth_limit?: number
  healthCheckDuration?: number
  skipTlsVerify?: boolean
  caCertPem?: string
  credentials?: { accessKey?: string }
}

interface Tag {
  key: string
  value: string
}

export interface EditableReplicationRule {
  ID?: string
  Status?: string
  Priority?: number
  Prefix?: string
  Filter?: {
    Prefix?: string
    Tag?: { Key?: string; Value?: string }
    And?: { Prefix?: string; Tags?: { Key?: string; Value?: string }[] }
  }
  ExistingObjectReplication?: { Status?: string }
  DeleteMarkerReplication?: { Status?: string }
  DeleteReplication?: { Status?: string }
  Destination?: { Bucket?: string; StorageClass?: string }
}

interface ReplicationEditFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bucketName: string | null
  role: string
  sharedTarget: boolean
  rule: EditableReplicationRule | null
  target: RemoteReplicationTarget | null
  ruleId?: string
  v5TargetArn?: string
  canUpdateTarget?: boolean
  saveRule?: SaveReplicationRule
  onSuccess?: () => void
}

function ruleTags(rule: EditableReplicationRule | null): Tag[] {
  const andTags = rule?.Filter?.And?.Tags
  if (andTags?.length) {
    return andTags.map((tag) => ({ key: tag.Key ?? "", value: tag.Value ?? "" }))
  }
  const single = rule?.Filter?.Tag
  if (single?.Key) {
    return [{ key: single.Key, value: single.Value ?? "" }]
  }
  return [{ key: "", value: "" }]
}

export function ReplicationEditForm({
  open,
  onOpenChange,
  bucketName,
  role,
  sharedTarget,
  rule,
  target,
  ruleId,
  v5TargetArn,
  canUpdateTarget,
  saveRule,
  onSuccess,
}: ReplicationEditFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const attempt = useRef<ReturnType<typeof replicationSaveAttempt>>(undefined)
  const { canAction, checkAction, checkCapability } = usePermissions()
  useActionChecks([
    { action: "admin:GetBucketTarget", context: { bucket: bucketName ?? undefined } },
    { action: "s3:GetReplicationConfiguration", context: { bucket: bucketName ?? undefined } },
    { action: "admin:SetBucketTarget", context: { bucket: bucketName ?? undefined } },
    { action: "s3:PutReplicationConfiguration", context: { bucket: bucketName ?? undefined } },
  ])
  const canWriteReplication =
    canAction("s3:GetReplicationConfiguration", { bucket: bucketName ?? undefined }) &&
    canAction("s3:PutReplicationConfiguration", { bucket: bucketName ?? undefined })
  const { setRemoteReplicationTarget, putBucketReplication, getBucketReplication } = useBucket()
  const {
    capabilities,
    discoveryDenied,
    isLoading: capabilitiesLoading,
    error: capabilitiesError,
  } = useRuntimeCapabilities()

  const [level, setLevel] = useState("1")
  const [endpoint, setEndpoint] = useState("")
  const [adminEndpoint, setAdminEndpoint] = useState("")
  const [confirmSharedChange, setConfirmSharedChange] = useState(false)
  const [tls, setTls] = useState(false)
  const [tlsMode, setTlsMode] = useState<BucketReplicationTlsMode>("verify")
  const [caCertPem, setCaCertPem] = useState("")
  const [accessKey, setAccessKey] = useState("")
  const [secretKey, setSecretKey] = useState("")
  const [bucket, setBucket] = useState("")
  const [region, setRegion] = useState("us-east-1")
  const [modeType, setModeType] = useState("async")
  const [unit, setUnit] = useState("Gi")
  const [bandwidth, setBandwidth] = useState(100)
  const [prefix, setPrefix] = useState("")
  const [tags, setTags] = useState<Tag[]>([{ key: "", value: "" }])
  const [existingObject, setExistingObject] = useState(true)
  const [expiredDeleteMark, setExpiredDeleteMark] = useState(true)
  const [replicateDelete, setReplicateDelete] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState("")
  const [fieldErrors, setFieldErrors] = useState<{
    endpoint?: string
    adminEndpoint?: string
    bucket?: string
    accessKey?: string
    secretKey?: string
    caCertPem?: string
  }>({})

  const modeOptions = useMemo(
    () => [
      { label: t("Asynchronous"), value: "async" },
      { label: t("Synchronous"), value: "sync" },
    ],
    [t],
  )

  const unitOptions = useMemo(
    () => [
      { label: "KiB/s", value: "Ki" },
      { label: "MiB/s", value: "Mi" },
      { label: "GiB/s", value: "Gi" },
    ],
    [],
  )

  const canEditBucketField = useCallback(
    (fieldName: string) =>
      discoveryDenied || getRuntimeCapabilityFieldState(capabilities, "bucketReplication", fieldName) === "supported",
    [capabilities, discoveryDenied],
  )

  const canEditTargetField = useCallback(
    (fieldName: string) =>
      canAction("admin:SetBucketTarget", { bucket: bucketName ?? undefined }) &&
      (discoveryDenied || getRuntimeCapabilityFieldState(capabilities, "remoteTargets", fieldName) === "supported"),
    [capabilities, canAction, bucketName, discoveryDenied],
  )

  const canEditCurrentTagFilter =
    tags.length > 1 || prefix ? canEditBucketField("Rule.Filter.And") : canEditBucketField("Rule.Filter.Tag")
  const canAddTag = canEditBucketField("Rule.Filter.And")

  const replicationFeaturesSupported =
    discoveryDenied || capabilities?.replication.bucketReplication.status.state === "supported"
  const requiredBucketFieldsSupported = [
    "Role",
    "Rule.ID",
    "Rule.Status",
    "Rule.Priority",
    "Rule.Destination.Bucket",
  ].every(canEditBucketField)
  const requiredTargetFieldsSupported = [
    "sourcebucket",
    "endpoint",
    "credentials.accessKey",
    "credentials.secretKey",
    "targetbucket",
    "secure",
    "path",
    "api",
    "type",
    "region",
    "bandwidth",
    "replicationSync",
    "skipTlsVerify",
    "caCertPem",
  ].every(canEditTargetField)
  const [targetSaved, setTargetSaved] = useState(false)
  const targetArn = v5TargetArn ?? (role || rule?.Destination?.Bucket)
  const [modifyTarget, setModifyTarget] = useState(false)
  const targetEditable = Boolean(
    target?.arn &&
    target.arn === targetArn &&
    (!saveRule || (canUpdateTarget && target.etag)) &&
    !targetSaved &&
    requiredTargetFieldsSupported &&
    (discoveryDenied || capabilities?.replication.remoteTargets.status.state === "supported"),
  )
  const editingTarget = targetEditable && modifyTarget && !saveRule
  const editingRepair = targetEditable && modifyTarget && Boolean(saveRule)
  const adminOrigin = replicationAdminOrigin(adminEndpoint)
  const repairChanged = editingRepair && adminOrigin !== undefined && adminOrigin !== (target?.adminEndpoint ?? "")
  const needsCredentials = repairChanged && Boolean(adminOrigin)
  const needsConfirmation = repairChanged && sharedTarget && !confirmSharedChange
  const changeRepairEndpoint = (value: string) => {
    setAdminEndpoint(value)
    setConfirmSharedChange(false)
    setAccessKey("")
    setSecretKey("")
    setFieldErrors({})
  }
  const controlsLocked =
    !canWriteReplication ||
    (Boolean(saveRule) && modifyTarget && !targetEditable) ||
    submitting ||
    capabilitiesLoading ||
    !replicationFeaturesSupported ||
    !requiredBucketFieldsSupported ||
    !targetArn

  const resetFormFromRule = useCallback(() => {
    setLevel(String(rule?.Priority ?? (saveRule ? "" : 1)))
    setEndpoint(target?.endpoint ?? "")
    setAdminEndpoint(target?.adminEndpoint ?? "")
    setConfirmSharedChange(false)
    setTls(Boolean(target?.secure))
    setTlsMode(target?.skipTlsVerify ? "skip" : target?.caCertPem ? "custom-ca" : "verify")
    setCaCertPem(target?.caCertPem ?? "")
    setAccessKey(target?.credentials?.accessKey ?? "")
    setSecretKey("")
    setBucket(target?.targetbucket ?? "")
    setRegion(target?.region || "us-east-1")
    setModeType(target?.replicationSync ? "sync" : "async")
    // A stored 0 (unlimited bandwidth) is a real value; only
    // a target that reports no field at all falls back to the form defaults.
    const initial = bytesToBandwidth(remoteTargetBandwidthLimit(target))
    setBandwidth(initial.bandwidth)
    setUnit(initial.unit)
    setPrefix(rule?.Filter?.Prefix ?? rule?.Filter?.And?.Prefix ?? "")
    setTags(ruleTags(rule))
    setExistingObject(rule?.ExistingObjectReplication?.Status === "Enabled")
    setExpiredDeleteMark(rule?.DeleteMarkerReplication?.Status === "Enabled")
    setReplicateDelete(rule?.DeleteReplication?.Status === "Enabled")
    setSubmitting(false)
    setSaveError("")
    setFieldErrors({})
  }, [rule, target, saveRule])

  useEffect(() => {
    if (open) {
      resetFormFromRule()
    }
  }, [open, resetFormFromRule])

  const addTag = () => {
    setTags((prev) => [...prev, { key: "", value: "" }])
  }

  const removeTag = (index: number) => {
    if (tags.length === 1) return
    setTags((prev) => prev.filter((_, i) => i !== index))
  }

  const updateTag = (index: number, field: "key" | "value", value: string) => {
    setTags((prev) => prev.map((tag, i) => (i === index ? { ...tag, [field]: value } : tag)))
  }

  // Field-group change detection, mirroring the server's MinIO-style update ops:
  // only groups that actually changed are sent, and credentials are required
  // only when the connection group ("creds") is being replaced.
  const initialTlsMode: BucketReplicationTlsMode = target?.skipTlsVerify
    ? "skip"
    : target?.caCertPem
      ? "custom-ca"
      : "verify"
  const connectionChanged =
    endpoint !== (target?.endpoint ?? "") ||
    bucket !== (target?.targetbucket ?? "") ||
    tls !== Boolean(target?.secure) ||
    (tls && tlsMode !== initialTlsMode) ||
    (tls && tlsMode === "custom-ca" && caCertPem !== (target?.caCertPem ?? "")) ||
    accessKey !== (target?.credentials?.accessKey ?? "")
  const credsOp = connectionChanged || secretKey !== ""
  const syncOp = (modeType === "sync") !== Boolean(target?.replicationSync)
  const originalLimit = bytesToBandwidth(remoteTargetBandwidthLimit(target))
  const bandwidthOp =
    modeType === "async" &&
    (unit !== originalLimit.unit || bandwidth !== originalLimit.bandwidth) &&
    (Number(getBytes(String(bandwidth), unit, true)) || 0) !== (remoteTargetBandwidthLimit(target) ?? 0)

  const validate = () => {
    const errors: typeof fieldErrors = {}
    if (editingRepair && adminOrigin === undefined)
      errors.adminEndpoint = t("Enter an HTTP or HTTPS origin without credentials, a path, a query, or a fragment.")
    if (editingTarget && credsOp && !endpoint) errors.endpoint = t("Please enter endpoint")
    if (editingTarget && credsOp && !bucket) errors.bucket = t("Please enter bucket")
    if (((editingTarget && credsOp) || needsCredentials) && !accessKey) errors.accessKey = t("Please enter Access Key")
    if (((editingTarget && connectionChanged) || needsCredentials) && !secretKey)
      errors.secretKey = t("Please enter Secret Key")
    if (editingTarget && credsOp && tls && tlsMode === "custom-ca" && !caCertPem.trim()) {
      errors.caCertPem = t("Custom CA certificate is required")
    }
    setFieldErrors(errors)
    const firstErrorId = errors.adminEndpoint
      ? "replication-edit-admin-endpoint"
      : errors.endpoint
        ? "replication-edit-endpoint"
        : errors.bucket
          ? "replication-edit-bucket"
          : errors.accessKey
            ? "replication-edit-access-key"
            : errors.secretKey
              ? "replication-edit-secret-key"
              : errors.caCertPem
                ? "replication-edit-ca-certificate"
                : null
    if (firstErrorId) document.getElementById(firstErrorId)?.focus()
    return !firstErrorId
  }

  const handleSave = async () => {
    if (!canWriteReplication) return
    if (submitting || controlsLocked) return
    if (needsConfirmation || ((editingTarget || editingRepair) && !validate())) return
    if (!bucketName || !rule || !targetArn || isSiteReplicationRule(rule)) {
      message.error(t("Remote target not found for this rule. Refresh and try again."))
      return
    }
    const filter = replicationFilter(prefix, tags)
    if (
      tags.some((tag) => !tag.key && tag.value) ||
      (filter?.And && !canEditBucketField("Rule.Filter.And")) ||
      (filter?.Tag && !canEditBucketField("Rule.Filter.Tag")) ||
      (filter?.Prefix && !canEditBucketField("Rule.Filter.Prefix"))
    ) {
      setSaveError(t("Check the tag names and supported filters before saving."))
      return
    }
    setSubmitting(true)
    setSaveError("")
    let remoteTargetSaved = false
    try {
      if (
        !(await checkAction("s3:GetReplicationConfiguration", { bucket: bucketName })) ||
        !(await checkCapability("bucket.replication.edit", { bucket: bucketName }))
      )
        throw new Error(t("Permission required"))
      if (saveRule) {
        if (!ruleId) throw new Error(t("Configuration changed. Refresh and try again."))
        const draft = {
          intent: "UPDATE" as const,
          ruleId,
          rule: replicationRuleInput({
            ...rule,
            Priority: canEditBucketField("Rule.Priority") && level !== "" ? Number(level) : rule.Priority,
            Filter: filter,
            ExistingObjectReplication:
              existingObject || rule.ExistingObjectReplication
                ? { Status: existingObject ? "Enabled" : "Disabled" }
                : undefined,
            DeleteMarkerReplication:
              expiredDeleteMark || rule.DeleteMarkerReplication
                ? { Status: expiredDeleteMark ? "Enabled" : "Disabled" }
                : undefined,
            DeleteReplication:
              replicateDelete || rule.DeleteReplication
                ? { Status: replicateDelete ? "Enabled" : "Disabled" }
                : undefined,
          }),
          destination: {
            target: `buckets/${bucketName}/replicationTargets/${targetArn}`,
            ...(repairChanged && target
              ? replicationRepairPatch(
                  target,
                  adminOrigin,
                  { accessKey, secretKey },
                  sharedTarget && confirmSharedChange,
                )
              : {}),
          },
        }
        attempt.current = replicationSaveAttempt(draft, attempt.current)
        const state = await saveRule(draft, attempt.current.id)
        if (state === "PARTIAL") message.warning(t("Rule saved locally. Some sites still need the update."))
        else message.success(t("Update Success"))
        onSuccess?.()
        onOpenChange(false)
        return
      }
      if (editingTarget && target && (credsOp || syncOp || bandwidthOp)) {
        const tlsConfig = buildBucketReplicationTlsPayload(tls, tlsMode, caCertPem)
        const config: Record<string, unknown> = {
          sourcebucket: bucketName,
          endpoint,
          credentials: {
            accessKey,
            secretKey,
          },
          targetbucket: bucket,
          secure: tls,
          skipTlsVerify: tlsConfig.skipTlsVerify,
          caCertPem: tlsConfig.caCertPem,
          region,
          path: "auto",
          api: "s3v4",
          type: "replication",
          replicationSync: modeType === "sync",
          arn: targetArn,
          ...(canEditTargetField("healthCheckDuration") && target.healthCheckDuration !== undefined
            ? { healthCheckDuration: target.healthCheckDuration }
            : {}),
        }
        if (modeType === "async") {
          config.bandwidth = Number(getBytes(String(bandwidth), unit, true)) || 0
        }

        const targetOps = [
          ...(credsOp ? ["creds"] : []),
          ...(syncOp ? ["sync"] : []),
          ...(bandwidthOp ? ["bandwidth"] : []),
        ]

        if (
          !(await checkAction("admin:GetBucketTarget", { bucket: bucketName })) ||
          !(await checkAction("admin:SetBucketTarget", { bucket: bucketName }))
        )
          throw new Error(t("Permission required"))
        const snapshot = (await getBucketReplication(bucketName)).ReplicationConfiguration
        if (
          (snapshot?.Role?.trim() ?? "") !== role ||
          unchangedRuleIndex<EditableReplicationRule>(snapshot?.Rules ?? [], rule) < 0
        )
          throw new Error(t("Configuration changed. Refresh and try again."))
        await setRemoteReplicationTarget(bucketName, config, true, targetOps)
        remoteTargetSaved = true
        setTargetSaved(true)
        setSecretKey("")
      }

      const updatedRule: EditableReplicationRule = {
        ...rule,
        ...(rule.ID && canEditBucketField("Rule.ID") ? { ID: rule.ID } : {}),
        ...(canEditBucketField("Rule.Status") ? { Status: rule.Status ?? "Enabled" } : {}),
        ...(canEditBucketField("Rule.Priority") ? { Priority: parseInt(level) || 1 } : {}),
        ...(canEditBucketField("Rule.ExistingObjectReplication.Status")
          ? { ExistingObjectReplication: { Status: existingObject ? "Enabled" : "Disabled" } }
          : {}),
        ...(canEditBucketField("Rule.DeleteMarkerReplication.Status")
          ? { DeleteMarkerReplication: { Status: expiredDeleteMark ? "Enabled" : "Disabled" } }
          : {}),
        ...(canEditBucketField("Rule.DeleteReplication.Status")
          ? { DeleteReplication: { Status: replicateDelete ? "Enabled" : "Disabled" } }
          : {}),
        ...(canEditBucketField("Rule.Destination.Bucket")
          ? {
              Destination: {
                ...rule.Destination,
                Bucket: targetArn,
                StorageClass: rule.Destination?.StorageClass || "STANDARD",
              },
            }
          : {}),
      }

      if (filter) updatedRule.Filter = filter
      else delete updatedRule.Filter
      let latestConfig: {
        ReplicationConfiguration?: { Role?: string; Rules?: EditableReplicationRule[] }
      } | null = null
      try {
        latestConfig = (await getBucketReplication(bucketName)) as {
          ReplicationConfiguration?: { Role?: string; Rules?: EditableReplicationRule[] }
        }
      } catch (error) {
        if (!isMissingBucketConfiguration(error, "replication")) {
          throw error
        }
      }

      const existingRules = normalizeReplicationRulesForRolelessConfig(
        latestConfig?.ReplicationConfiguration?.Rules ?? [],
        latestConfig?.ReplicationConfiguration?.Role,
      ) as EditableReplicationRule[]
      const matchIndex = unchangedRuleIndex(latestConfig?.ReplicationConfiguration?.Rules ?? [], rule)
      if (matchIndex === -1 || (latestConfig?.ReplicationConfiguration?.Role?.trim() ?? "") !== role) {
        throw new Error(t("Configuration changed. Refresh and try again."))
      }
      const nextRules = [...existingRules]
      nextRules[matchIndex] = updatedRule

      if (!(await checkCapability("bucket.replication.edit", { bucket: bucketName })))
        throw new Error(t("Permission required"))
      await putBucketReplication(bucketName, {
        Role: "",
        Rules: nextRules,
      })
      remoteTargetSaved = false
      message.success(t("Update Success"))
      onSuccess?.()
      onOpenChange(false)
    } catch (error) {
      let errorMessage =
        saveRule && (error as { status?: number }).status === 409
          ? t("Configuration changed. Refresh and try again.")
          : (error as Error).message || t("Save failed")
      if (remoteTargetSaved || targetSaved) {
        errorMessage = `${errorMessage}. ${t("The target was saved. Retry the rule without creating another target.")}`
      }
      setSaveError(errorMessage)
      message.error(errorMessage)
    } finally {
      setSubmitting(false)
    }
  }

  const handleCancel = () => {
    if (submitting) return
    if (targetSaved) onSuccess?.()
    onOpenChange(false)
  }

  const tlsModeLabels: Record<BucketReplicationTlsMode, string> = {
    verify: t("Default certificate verification"),
    "custom-ca": t("Custom CA certificate"),
    skip: t("Skip TLS verification"),
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleCancel()
          return
        }
        onOpenChange(true)
      }}
      disablePointerDismissal
    >
      <DialogContent className="max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("Edit Replication Rule")}</DialogTitle>
          <DialogDescription className="font-mono break-all">{bucketName}</DialogDescription>
        </DialogHeader>

        <form
          className="contents"
          aria-busy={submitting}
          onSubmit={(event) => {
            event.preventDefault()
            void handleSave()
          }}
        >
          <DialogBody className="min-h-0 space-y-6 overflow-y-auto overscroll-contain">
            {saveError ? (
              <div role="alert" className="border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                {saveError}
              </div>
            ) : null}
            {capabilitiesError ? (
              <p role="alert" className="border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
                {capabilitiesError}
              </p>
            ) : null}
            {!editingTarget ? (
              <p className="break-all text-sm">
                {t("Destination Bucket")} · {getReplicationDestinationBucket(targetArn, target?.targetbucket)}
              </p>
            ) : null}
            {targetEditable ? (
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="replication-edit-target" className="text-sm font-medium">
                  {t("Also edit the replication target")}
                </label>
                <Switch
                  id="replication-edit-target"
                  checked={modifyTarget}
                  disabled={controlsLocked}
                  onCheckedChange={(checked) => {
                    setModifyTarget(checked)
                    if (saveRule) changeRepairEndpoint(target?.adminEndpoint ?? "")
                  }}
                />
              </div>
            ) : null}
            {editingRepair ? (
              <>
                <RepairEndpointField
                  id="replication-edit-admin-endpoint"
                  value={adminEndpoint}
                  onChange={changeRepairEndpoint}
                  disabled={controlsLocked}
                  error={fieldErrors.adminEndpoint}
                />
                {repairChanged && sharedTarget ? (
                  <label className="flex items-center gap-3 text-sm">
                    <Checkbox
                      id="replication-confirm-shared"
                      checked={confirmSharedChange}
                      disabled={controlsLocked}
                      onCheckedChange={setConfirmSharedChange}
                    />
                    {t("Changes affect every rule that uses this target.")}
                  </label>
                ) : null}
              </>
            ) : null}
            {editingTarget ? (
              <>
                {sharedTarget ? (
                  <p className="text-sm text-muted-foreground">
                    {t("Changes affect every rule that uses this target.")}
                  </p>
                ) : null}
                <DialogSection title={t("Destination Bucket")}>
                  <div className="grid gap-5 md:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="replication-edit-endpoint">{t("Endpoint")}</FieldLabel>
                      <FieldContent>
                        <div className="flex items-center gap-2">
                          <div className="flex h-10 items-center whitespace-nowrap border border-input bg-muted px-3 text-sm text-muted-foreground">
                            {tls ? "https://" : "http://"}
                          </div>
                          <Input
                            id="replication-edit-endpoint"
                            name="replication-edit-endpoint"
                            className="flex-1"
                            value={endpoint}
                            onChange={(e) => {
                              setEndpoint(e.target.value)
                              setFieldErrors((current) => ({ ...current, endpoint: undefined }))
                            }}
                            aria-invalid={Boolean(fieldErrors.endpoint)}
                            aria-describedby={fieldErrors.endpoint ? "replication-edit-endpoint-error" : undefined}
                            autoComplete="off"
                            placeholder={t("Please enter endpoint")}
                            spellCheck={false}
                            disabled={controlsLocked || !canEditTargetField("endpoint")}
                          />
                        </div>
                      </FieldContent>
                      <FieldError id="replication-edit-endpoint-error">{fieldErrors.endpoint}</FieldError>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="replication-edit-bucket">{t("Bucket")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="replication-edit-bucket"
                          name="replication-edit-bucket"
                          value={bucket}
                          onChange={(e) => {
                            setBucket(e.target.value)
                            setFieldErrors((current) => ({ ...current, bucket: undefined }))
                          }}
                          aria-invalid={Boolean(fieldErrors.bucket)}
                          aria-describedby={fieldErrors.bucket ? "replication-edit-bucket-error" : undefined}
                          autoComplete="off"
                          placeholder={t("Please enter bucket")}
                          spellCheck={false}
                          disabled={controlsLocked || !canEditTargetField("targetbucket")}
                        />
                      </FieldContent>
                      <FieldError id="replication-edit-bucket-error">{fieldErrors.bucket}</FieldError>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="replication-edit-region">{t("Region")}</FieldLabel>
                      <FieldContent>
                        {/* No region update group exists in the MinIO update contract,
                        so the stored region is shown read-only. */}
                        <Input
                          id="replication-edit-region"
                          name="replication-edit-region"
                          value={region}
                          onChange={(e) => setRegion(e.target.value)}
                          autoComplete="off"
                          placeholder={t("Please enter region")}
                          spellCheck={false}
                          disabled
                        />
                      </FieldContent>
                    </Field>
                  </div>
                </DialogSection>
              </>
            ) : null}
            {editingTarget || needsCredentials ? (
              <>
                {needsCredentials ? (
                  <p className="text-sm text-muted-foreground">
                    {t("Re-enter the target credentials to change the management endpoint.")}
                  </p>
                ) : null}
                <DialogSection title={t("Credentials")}>
                  <div className="grid gap-5 md:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="replication-edit-access-key">{t("Access Key")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="replication-edit-access-key"
                          name="replication-edit-access-key"
                          value={accessKey}
                          onChange={(e) => {
                            setAccessKey(e.target.value)
                            setFieldErrors((current) => ({ ...current, accessKey: undefined }))
                          }}
                          aria-invalid={Boolean(fieldErrors.accessKey)}
                          aria-describedby={fieldErrors.accessKey ? "replication-edit-access-key-error" : undefined}
                          placeholder={t("Please enter Access Key")}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={controlsLocked || !canEditTargetField("credentials.accessKey")}
                        />
                      </FieldContent>
                      <FieldError id="replication-edit-access-key-error">{fieldErrors.accessKey}</FieldError>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="replication-edit-secret-key">{t("Secret Key")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="replication-edit-secret-key"
                          name="replication-edit-secret-key"
                          type="password"
                          value={secretKey}
                          onChange={(e) => {
                            setSecretKey(e.target.value)
                            setFieldErrors((current) => ({ ...current, secretKey: undefined }))
                          }}
                          aria-invalid={Boolean(fieldErrors.secretKey)}
                          aria-describedby={
                            fieldErrors.secretKey
                              ? "replication-edit-secret-key-error"
                              : needsCredentials
                                ? undefined
                                : "replication-edit-secret-key-hint"
                          }
                          placeholder={t("Please enter Secret Key")}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={controlsLocked || !canEditTargetField("credentials.secretKey")}
                        />
                      </FieldContent>
                      {!needsCredentials ? (
                        <p id="replication-edit-secret-key-hint" className="text-xs text-muted-foreground">
                          {t("Leave blank to keep the current credentials.")}
                        </p>
                      ) : null}
                      <FieldError id="replication-edit-secret-key-error">{fieldErrors.secretKey}</FieldError>
                    </Field>
                  </div>
                </DialogSection>
              </>
            ) : null}
            <DialogSection title={t("Configuration")}>
              <div className="grid gap-5 md:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="replication-edit-priority">{t("Priority")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="replication-edit-priority"
                      name="replication-edit-priority"
                      type="number"
                      inputMode="numeric"
                      min={saveRule ? 0 : 1}
                      required={Boolean(saveRule && rule?.Priority !== undefined)}
                      autoComplete="off"
                      value={level}
                      onChange={(e) => setLevel(e.target.value)}
                      disabled={controlsLocked || !canEditBucketField("Rule.Priority")}
                    />
                  </FieldContent>
                </Field>
                {editingTarget ? (
                  <Field>
                    <FieldLabel>{t("Mode")}</FieldLabel>
                    <FieldContent>
                      <Select
                        value={modeType}
                        onValueChange={(value) => setModeType(value ?? "")}
                        disabled={controlsLocked || !canEditTargetField("replicationSync")}
                      >
                        <SelectTrigger className="w-full" aria-label={t("Mode")}>
                          <SelectValue>{modeOptions.find((opt) => opt.value === modeType)?.label ?? null}</SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {modeOptions.map((opt) => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FieldContent>
                  </Field>
                ) : null}
              </div>
              <Field>
                <FieldLabel htmlFor="replication-edit-prefix">{t("Prefix")}</FieldLabel>
                <FieldContent>
                  <Input
                    id="replication-edit-prefix"
                    name="replication-edit-prefix"
                    value={prefix}
                    onChange={(e) => setPrefix(e.target.value)}
                    autoComplete="off"
                    placeholder={t("Please enter prefix")}
                    spellCheck={false}
                    disabled={controlsLocked || !canEditBucketField("Rule.Filter.Prefix")}
                  />
                </FieldContent>
              </Field>
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <FieldLabel className="text-sm font-medium">{t("Tags")}</FieldLabel>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={addTag}
                    disabled={controlsLocked || !canAddTag}
                  >
                    <RiAddLine className="size-4" aria-hidden />
                    {t("Add Tag")}
                  </Button>
                </div>
                {tags.length > 0 && (
                  <div className="space-y-3">
                    {tags.map((tag, index) => (
                      <div key={index} className="grid gap-2 md:grid-cols-2 md:items-center md:gap-4">
                        <Input
                          id={`replication-edit-tag-key-${index}`}
                          name={`replication-edit-tag-key-${index}`}
                          aria-label={t("Tag Name")}
                          value={tag.key}
                          onChange={(e) => updateTag(index, "key", e.target.value)}
                          autoComplete="off"
                          placeholder={t("Tag Name")}
                          spellCheck={false}
                          disabled={controlsLocked || !canEditCurrentTagFilter}
                        />
                        <div className="flex items-center gap-2">
                          <Input
                            id={`replication-edit-tag-value-${index}`}
                            name={`replication-edit-tag-value-${index}`}
                            aria-label={t("Tag Value")}
                            value={tag.value}
                            onChange={(e) => updateTag(index, "value", e.target.value)}
                            autoComplete="off"
                            placeholder={t("Tag Value")}
                            className="flex-1"
                            spellCheck={false}
                            disabled={controlsLocked || !canEditCurrentTagFilter}
                          />
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="text-destructive"
                            aria-label={`${t("Delete")} ${t("Tag Name")} ${index + 1}`}
                            disabled={tags.length === 1 || controlsLocked || !canEditCurrentTagFilter}
                            onClick={() => removeTag(index)}
                          >
                            <RiDeleteBinLine className="size-4" aria-hidden />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </DialogSection>

            {editingTarget ? (
              <DialogSection title={t("Security")}>
                <div className="flex items-center justify-between">
                  <div>
                    <label htmlFor="replication-edit-use-tls" className="text-sm font-medium">
                      {t("Use TLS")}
                    </label>
                    <p className="text-xs text-muted-foreground">
                      {t("Enable secure transport when connecting to endpoint.")}
                    </p>
                  </div>
                  <Switch
                    id="replication-edit-use-tls"
                    name="replication-edit-use-tls"
                    checked={tls}
                    disabled={controlsLocked || !canEditTargetField("secure")}
                    onCheckedChange={(checked) => {
                      setTls(checked)
                      if (!checked) {
                        setTlsMode("verify")
                        setCaCertPem("")
                        setFieldErrors((current) => ({ ...current, caCertPem: undefined }))
                      }
                    }}
                  />
                </div>
                {tls ? (
                  <div className="space-y-3 border-s-2 border-border ps-4">
                    <Field>
                      <FieldLabel htmlFor="replication-edit-tls-verification">{t("TLS Verification")}</FieldLabel>
                      <FieldContent>
                        <Select
                          value={tlsMode}
                          onValueChange={(value) => {
                            if (value) setTlsMode(value as BucketReplicationTlsMode)
                            setFieldErrors((current) => ({ ...current, caCertPem: undefined }))
                          }}
                          disabled={controlsLocked || !canEditTargetField("skipTlsVerify")}
                        >
                          <SelectTrigger id="replication-edit-tls-verification" className="w-full">
                            <SelectValue>{tlsModeLabels[tlsMode]}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="verify">{t("Default certificate verification")}</SelectItem>
                            <SelectItem value="custom-ca">{t("Custom CA certificate")}</SelectItem>
                            <SelectItem value="skip">{t("Skip TLS verification")}</SelectItem>
                          </SelectContent>
                        </Select>
                      </FieldContent>
                    </Field>

                    {tlsMode === "custom-ca" ? (
                      <Field>
                        <FieldLabel htmlFor="replication-edit-ca-certificate">{t("Custom CA certificate")}</FieldLabel>
                        <FieldContent>
                          <Textarea
                            id="replication-edit-ca-certificate"
                            name="replication-edit-ca-certificate"
                            value={caCertPem}
                            onChange={(event) => {
                              setCaCertPem(event.target.value)
                              if (event.target.value.trim()) {
                                setFieldErrors((current) => ({ ...current, caCertPem: undefined }))
                              }
                            }}
                            aria-invalid={Boolean(fieldErrors.caCertPem)}
                            aria-describedby={
                              fieldErrors.caCertPem
                                ? "replication-edit-ca-certificate-error"
                                : "replication-edit-ca-certificate-description"
                            }
                            className="min-h-32 font-mono"
                            placeholder="-----BEGIN CERTIFICATE-----"
                            disabled={controlsLocked || !canEditTargetField("caCertPem")}
                            spellCheck={false}
                          />
                        </FieldContent>
                        <p id="replication-edit-ca-certificate-description" className="text-xs text-muted-foreground">
                          {t("Paste the CA certificate in PEM format.")}
                        </p>
                        <FieldError id="replication-edit-ca-certificate-error">{fieldErrors.caCertPem}</FieldError>
                      </Field>
                    ) : null}

                    {tlsMode === "skip" ? (
                      <p
                        role="alert"
                        className="border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive"
                      >
                        {t("Certificate verification is disabled. Only use this for trusted networks.")}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </DialogSection>
            ) : null}
            <DialogSection title={t("Replication")}>
              <div className="flex items-center justify-between">
                <div>
                  <label htmlFor="replication-edit-existing-object" className="text-sm font-medium">
                    {t("Replicate Existing Objects")}
                  </label>
                  <p className="text-xs text-muted-foreground">
                    {t("Include objects that already exist in the source bucket.")}
                  </p>
                </div>
                <Switch
                  id="replication-edit-existing-object"
                  name="replication-edit-existing-object"
                  checked={existingObject}
                  onCheckedChange={setExistingObject}
                  disabled={controlsLocked || !canEditBucketField("Rule.ExistingObjectReplication.Status")}
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label htmlFor="replication-edit-expired-delete-marker" className="text-sm font-medium">
                    {t("Replicate Delete Markers")}
                  </label>
                  <p className="text-xs text-muted-foreground">{t("Sync delete markers to destination bucket.")}</p>
                </div>
                <Switch
                  id="replication-edit-expired-delete-marker"
                  name="replication-edit-expired-delete-marker"
                  checked={expiredDeleteMark}
                  onCheckedChange={setExpiredDeleteMark}
                  disabled={controlsLocked || !canEditBucketField("Rule.DeleteMarkerReplication.Status")}
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label htmlFor="replication-edit-delete" className="text-sm font-medium">
                    {t("Replicate Delete")}
                  </label>
                  <p className="text-xs text-muted-foreground">{t("Sync delete to destination bucket.")}</p>
                </div>
                <Switch
                  id="replication-edit-delete"
                  name="replication-edit-delete"
                  checked={replicateDelete}
                  onCheckedChange={setReplicateDelete}
                  disabled={controlsLocked || !canEditBucketField("Rule.DeleteReplication.Status")}
                />
              </div>
              {editingTarget && modeType === "async" && (
                <div className="space-y-3">
                  <Field>
                    <FieldLabel htmlFor="replication-edit-bandwidth-limit">{t("Bandwidth Limit")}</FieldLabel>
                    <FieldContent>
                      <div className="flex items-center gap-2">
                        <Input
                          id="replication-edit-bandwidth-limit"
                          name="replication-edit-bandwidth-limit"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          autoComplete="off"
                          value={bandwidth}
                          onChange={(e) => setBandwidth(Number(e.target.value))}
                          className="w-32"
                          disabled={controlsLocked || !canEditTargetField("bandwidth")}
                        />
                        <Select
                          value={unit}
                          onValueChange={(value) => setUnit(value ?? "")}
                          disabled={controlsLocked || !canEditTargetField("bandwidth")}
                        >
                          <SelectTrigger className="w-28" aria-label={t("Bandwidth Unit")}>
                            <SelectValue>{unitOptions.find((opt) => opt.value === unit)?.label ?? null}</SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {unitOptions.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </FieldContent>
                  </Field>
                </div>
              )}
            </DialogSection>
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={handleCancel}
              disabled={submitting}
            >
              {t("Cancel")}
            </Button>
            <Button type="submit" className="w-full sm:w-auto" disabled={controlsLocked || needsConfirmation}>
              {submitting
                ? t("Saving…")
                : capabilitiesLoading
                  ? t("Loading")
                  : targetSaved
                    ? t("Retry rule")
                    : t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
