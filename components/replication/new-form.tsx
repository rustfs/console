"use client"

import * as React from "react"
import { useState, useCallback, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBinLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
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
import { getBytes, randomUUID } from "@/lib/functions"
import {
  getReplicationDestinationBucket,
  isMissingBucketConfiguration,
  normalizeReplicationRulesForRolelessConfig,
} from "@/lib/bucket-configuration"
import { buildBucketReplicationTlsPayload, type BucketReplicationTlsMode } from "@/lib/bucket-replication-tls"
import { replicationFilter, replicationTargetChoices, type TargetChoice } from "@/lib/bucket-replication-rules"
import { getRuntimeCapabilityFieldState } from "@/lib/runtime-capabilities"
import {
  replicationAdminOrigin,
  replicationRuleInput,
  replicationSaveAttempt,
  type SaveReplicationRule,
} from "@/lib/admin-replication"
import { RepairEndpointField } from "./repair-endpoint-field"
import type { EditableReplicationRule } from "./edit-form"

interface ReplicationNewFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bucketName: string | null
  choices: TargetChoice[]
  targetPagination?: React.ReactNode
  loadingTargets?: boolean
  targetsDenied?: boolean
  allowNewTarget: boolean
  saveRule?: SaveReplicationRule
  onSuccess?: () => void
}

interface Tag {
  key: string
  value: string
}

type ReplicationRulePayload = EditableReplicationRule & Record<string, unknown>

export function ReplicationNewForm({
  open,
  onOpenChange,
  bucketName,
  choices,
  targetPagination,
  loadingTargets = false,
  targetsDenied = false,
  allowNewTarget,
  saveRule,
  onSuccess,
}: ReplicationNewFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction, checkCapability } = usePermissions()
  useActionChecks([
    { action: "admin:GetBucketTarget", context: { bucket: bucketName ?? undefined } },
    { action: "admin:SetBucketTarget", context: { bucket: bucketName ?? undefined } },
    { action: "s3:GetReplicationConfiguration", context: { bucket: bucketName ?? undefined } },
    { action: "s3:PutReplicationConfiguration", context: { bucket: bucketName ?? undefined } },
  ])
  const [selectedArn, setSelectedArn] = useState("")
  const [savedArn, setSavedArn] = useState("")
  const [ruleId] = useState(() => randomUUID())
  const attempt = useRef<ReturnType<typeof replicationSaveAttempt>>(undefined)
  const editingTarget = allowNewTarget && !savedArn && !selectedArn
  const canCreateTarget =
    allowNewTarget &&
    canAction("admin:GetBucketTarget", { bucket: bucketName ?? undefined }) &&
    canAction("admin:SetBucketTarget", { bucket: bucketName ?? undefined })
  const choiceLabel = (option: TargetChoice) =>
    [getReplicationDestinationBucket(option.arn, option.targetbucket), option.endpoint || option.ruleId]
      .filter(Boolean)
      .join(" · ")
  const selectedChoice = choices.find((option) => option.arn === selectedArn)
  if (targetsDenied && selectedArn && !selectedChoice) setSelectedArn("")
  const canManageReplication =
    (Boolean(savedArn || selectedChoice) || (canCreateTarget && !selectedArn)) &&
    canAction("s3:GetReplicationConfiguration", { bucket: bucketName ?? undefined }) &&
    canAction("s3:PutReplicationConfiguration", { bucket: bucketName ?? undefined })
  const { setRemoteReplicationTarget, listRemoteReplicationTargets, putBucketReplication, getBucketReplication } =
    useBucket()
  const {
    capabilities,
    discoveryDenied,
    isLoading: capabilitiesLoading,
    error: capabilitiesError,
  } = useRuntimeCapabilities()

  const [level, setLevel] = useState("1")
  const [endpoint, setEndpoint] = useState("")
  const [adminEndpoint, setAdminEndpoint] = useState("")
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
      discoveryDenied || getRuntimeCapabilityFieldState(capabilities, "remoteTargets", fieldName) === "supported",
    [capabilities, discoveryDenied],
  )

  const canEditCurrentTagFilter =
    tags.length > 1 || prefix ? canEditBucketField("Rule.Filter.And") : canEditBucketField("Rule.Filter.Tag")
  const canAddTag = canEditBucketField("Rule.Filter.And")

  const bucketHistoricalFields = useMemo(
    () =>
      (capabilities?.replication.bucketReplication.fields ?? []).filter(
        (field) => field.state === "read_only_historical",
      ),
    [capabilities],
  )

  const remoteTargetUnsupportedFields = useMemo(
    () =>
      editingTarget
        ? (capabilities?.replication.remoteTargets.fields ?? []).filter(
            (field) => field.state === "unsupported" && field.name !== "healthCheckDuration",
          )
        : [],
    [capabilities, editingTarget],
  )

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
  const controlsLocked =
    !canManageReplication ||
    loadingTargets ||
    submitting ||
    capabilitiesLoading ||
    !replicationFeaturesSupported ||
    !requiredBucketFieldsSupported ||
    (editingTarget &&
      (!requiredTargetFieldsSupported ||
        (!discoveryDenied && capabilities?.replication.remoteTargets.status.state !== "supported")))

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

  const adminOrigin = saveRule ? replicationAdminOrigin(adminEndpoint) : ""
  const validate = () => {
    const errors: typeof fieldErrors = {}
    if (!endpoint) {
      errors.endpoint = t("Please enter endpoint")
    }
    if (adminOrigin === undefined)
      errors.adminEndpoint = t("Enter an HTTP or HTTPS origin without credentials, a path, a query, or a fragment.")
    if (!bucket) {
      errors.bucket = t("Please enter bucket")
    }
    if (!accessKey) errors.accessKey = t("Please enter Access Key")
    if (!secretKey) errors.secretKey = t("Please enter Secret Key")
    if (tls && tlsMode === "custom-ca" && !caCertPem.trim()) {
      errors.caCertPem = t("Custom CA certificate is required")
    }
    setFieldErrors(errors)
    const firstErrorId = errors.endpoint
      ? "replication-endpoint"
      : errors.bucket
        ? "replication-bucket"
        : errors.adminEndpoint
          ? "replication-admin-endpoint"
          : errors.accessKey
            ? "replication-access-key"
            : errors.secretKey
              ? "replication-secret-key"
              : errors.caCertPem
                ? "replication-ca-certificate"
                : null
    if (firstErrorId) document.getElementById(firstErrorId)?.focus()
    return !firstErrorId
  }

  const handleSave = async () => {
    if (submitting || controlsLocked || !canManageReplication) return
    if (editingTarget && !validate()) return
    if (!bucketName) {
      message.error(t("Bucket name is required"))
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
    let remoteTargetSaved = Boolean(savedArn)
    try {
      if (
        !(await checkAction("s3:GetReplicationConfiguration", { bucket: bucketName })) ||
        !(await checkCapability("bucket.replication.edit", { bucket: bucketName }))
      ) {
        throw new Error(t("Permission required"))
      }
      const newRule: ReplicationRulePayload = {
        ...(canEditBucketField("Rule.ID") ? { ID: ruleId } : {}),
        ...(canEditBucketField("Rule.Status") ? { Status: "Enabled" } : {}),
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
        ...(filter ? { Filter: filter } : {}),
      }
      if (saveRule) {
        if (!selectedArn && !canCreateTarget) throw new Error(t("Permission required"))
        const tlsConfig = buildBucketReplicationTlsPayload(tls, tlsMode, caCertPem)
        const draft = {
          intent: "CREATE" as const,
          rule: replicationRuleInput({ ...newRule, Destination: { StorageClass: "STANDARD" } }),
          destination: selectedArn
            ? { target: `buckets/${bucketName}/replicationTargets/${selectedArn}` }
            : {
                newTarget: {
                  source: {
                    provider: "S3" as const,
                    endpoint: `${tls ? "https" : "http"}://${endpoint}`,
                    bucket,
                    region,
                  },
                  credentials: { accessKey, secretKey },
                  options: {
                    ...tlsConfig,
                    ...(adminOrigin ? { adminEndpoint: adminOrigin } : {}),
                    path: "auto",
                    replicationSync: modeType === "sync",
                    bandwidthLimit: modeType === "async" ? Number(getBytes(String(bandwidth), unit, true)) || 0 : 0,
                  },
                },
              },
        }
        attempt.current = replicationSaveAttempt(draft, attempt.current)
        const state = await saveRule(draft, attempt.current.id)
        if (state === "PARTIAL") message.warning(t("Rule saved locally. Some sites still need the update."))
        else message.success(t("Create Success"))
        onSuccess?.()
        onOpenChange(false)
        return
      }
      let targetResponse = savedArn || selectedArn
      if (!targetResponse) {
        if (!canCreateTarget) throw new Error(t("Permission required"))
        const tlsConfig = buildBucketReplicationTlsPayload(tls, tlsMode, caCertPem)
        if (!(await checkAction("admin:GetBucketTarget", { bucket: bucketName })))
          throw new Error(t("Permission required"))
        const currentTargets = (await listRemoteReplicationTargets(bucketName)) as Record<string, unknown>[]
        const currentTarget = currentTargets.find(
          (target) => target.targetbucket === bucket && target.endpoint === endpoint && Boolean(target.secure) === tls,
        )
        if (currentTarget && currentTarget.arn)
          throw new Error(t("This destination already exists. Reuse its target to add a rule."))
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
        }

        if (modeType === "async") {
          config.bandwidth = Number(getBytes(String(bandwidth), unit, true)) || 0
        }
        try {
          await getBucketReplication(bucketName)
        } catch (error) {
          if (!isMissingBucketConfiguration(error, "replication")) {
            throw error
          }
        }

        if (!(await checkAction("admin:SetBucketTarget", { bucket: bucketName })))
          throw new Error(t("Permission required"))
        targetResponse = (await setRemoteReplicationTarget(bucketName, config)) as string
        if (typeof targetResponse !== "string" || !targetResponse) {
          throw new Error(t("Save failed"))
        }
        setSavedArn(targetResponse)
        setSecretKey("")
        remoteTargetSaved = true
      }

      if (canEditBucketField("Rule.Destination.Bucket"))
        newRule.Destination = { Bucket: targetResponse, StorageClass: "STANDARD" }
      if (!(await checkAction("s3:GetReplicationConfiguration", { bucket: bucketName })))
        throw new Error(t("Permission required"))
      let latestConfig: {
        ReplicationConfiguration?: { Role?: string; Rules?: ReplicationRulePayload[] }
      } | null = null
      try {
        latestConfig = (await getBucketReplication(bucketName)) as {
          ReplicationConfiguration?: { Role?: string; Rules?: ReplicationRulePayload[] }
        }
      } catch (error) {
        if (isMissingBucketConfiguration(error, "replication")) {
          latestConfig = null
        } else {
          throw error
        }
      }

      const existingRules = normalizeReplicationRulesForRolelessConfig(
        latestConfig?.ReplicationConfiguration?.Rules ?? [],
        latestConfig?.ReplicationConfiguration?.Role,
      )
      if (existingRules.some((rule) => rule.ID === ruleId)) {
        throw new Error(t("Configuration changed. Refresh and try again."))
      }
      if (selectedArn && !replicationTargetChoices(existingRules, []).some((option) => option.arn === selectedArn)) {
        if (!(await checkAction("admin:GetBucketTarget", { bucket: bucketName })))
          throw new Error(t("Permission required"))
        const targets = (await listRemoteReplicationTargets(bucketName)) as TargetChoice[]
        if (!replicationTargetChoices(existingRules, targets).some((option) => option.arn === selectedArn)) {
          throw new Error(t("Configuration changed. Refresh and try again."))
        }
      }
      const nextRules = [...existingRules, newRule]
      const payload = {
        Role: "",
        Rules: nextRules,
      }

      if (!(await checkCapability("bucket.replication.edit", { bucket: bucketName })))
        throw new Error(t("Permission required"))
      await putBucketReplication(bucketName, payload)
      remoteTargetSaved = false
      message.success(t("Create Success"))
      onSuccess?.()
      onOpenChange(false)
    } catch (error) {
      let errorMessage =
        saveRule && (error as { status?: number }).status === 409
          ? t("Configuration changed. Refresh and try again.")
          : (error as Error).message || t("Save failed")
      if (remoteTargetSaved) {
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
    if (savedArn) onSuccess?.()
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
          <DialogTitle>{t("Add Replication Rule")}</DialogTitle>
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
            {savedArn ? (
              <p className="break-all text-sm">
                {t("Destination Bucket")} · {getReplicationDestinationBucket(savedArn, bucket)}
              </p>
            ) : choices.length || targetPagination ? (
              <Field>
                <FieldLabel htmlFor="replication-choose-target">{t("Replication target")}</FieldLabel>
                <Select
                  value={selectedArn || (canCreateTarget ? "create" : null)}
                  onValueChange={(value) => setSelectedArn(value && value !== "create" ? value : "")}
                  disabled={submitting || loadingTargets || !choices.length}
                >
                  <SelectTrigger id="replication-choose-target" className="w-full">
                    <SelectValue placeholder={t("Reuse a target")}>
                      {selectedChoice ? choiceLabel(selectedChoice) : canCreateTarget ? t("Create a new target") : null}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {canCreateTarget ? <SelectItem value="create">{t("Create a new target")}</SelectItem> : null}
                    {choices.map((option) => (
                      <SelectItem key={option.arn} value={option.arn}>
                        {choiceLabel(option)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
            {!savedArn && targetPagination && <fieldset disabled={submitting}>{targetPagination}</fieldset>}
            {targetsDenied && !choices.length && (
              <p role="alert" className="text-sm text-destructive">
                {t("Access Denied")}
              </p>
            )}
            {editingTarget && canCreateTarget ? (
              <>
                <DialogSection title={t("Destination Bucket")}>
                  <div className="grid gap-5 md:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="replication-endpoint">{t(saveRule ? "S3 Endpoint" : "Endpoint")}</FieldLabel>
                      <FieldContent>
                        <div className="flex items-center gap-2">
                          <div className="flex h-10 items-center whitespace-nowrap border border-input bg-muted px-3 text-sm text-muted-foreground">
                            {tls ? "https://" : "http://"}
                          </div>
                          <Input
                            id="replication-endpoint"
                            name="replication-endpoint"
                            className="flex-1"
                            value={endpoint}
                            onChange={(e) => {
                              setEndpoint(e.target.value)
                              setFieldErrors((current) => ({ ...current, endpoint: undefined }))
                            }}
                            aria-invalid={Boolean(fieldErrors.endpoint)}
                            aria-describedby={fieldErrors.endpoint ? "replication-endpoint-error" : undefined}
                            autoComplete="off"
                            placeholder={t("Please enter endpoint")}
                            spellCheck={false}
                            disabled={controlsLocked || !canEditTargetField("endpoint")}
                          />
                        </div>
                      </FieldContent>
                      <FieldError id="replication-endpoint-error">{fieldErrors.endpoint}</FieldError>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="replication-bucket">{t("Bucket")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="replication-bucket"
                          name="replication-bucket"
                          value={bucket}
                          onChange={(e) => {
                            setBucket(e.target.value)
                            setFieldErrors((current) => ({ ...current, bucket: undefined }))
                          }}
                          aria-invalid={Boolean(fieldErrors.bucket)}
                          aria-describedby={fieldErrors.bucket ? "replication-bucket-error" : undefined}
                          autoComplete="off"
                          placeholder={t("Please enter bucket")}
                          spellCheck={false}
                          disabled={controlsLocked || !canEditTargetField("targetbucket")}
                        />
                      </FieldContent>
                      <FieldError id="replication-bucket-error">{fieldErrors.bucket}</FieldError>
                    </Field>
                    {saveRule ? (
                      <RepairEndpointField
                        id="replication-admin-endpoint"
                        value={adminEndpoint}
                        onChange={(value) => {
                          setAdminEndpoint(value)
                          setFieldErrors((current) => ({ ...current, adminEndpoint: undefined }))
                        }}
                        disabled={controlsLocked}
                        error={fieldErrors.adminEndpoint}
                      />
                    ) : null}
                    <Field>
                      <FieldLabel htmlFor="replication-region">{t("Region")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="replication-region"
                          name="replication-region"
                          value={region}
                          onChange={(e) => setRegion(e.target.value)}
                          autoComplete="off"
                          placeholder={t("Please enter region")}
                          spellCheck={false}
                          disabled={controlsLocked || !canEditTargetField("region")}
                        />
                      </FieldContent>
                    </Field>
                  </div>
                </DialogSection>
                <DialogSection title={t("Credentials")}>
                  <div className="grid gap-5 md:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="replication-access-key">{t("Access Key")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="replication-access-key"
                          name="replication-access-key"
                          value={accessKey}
                          onChange={(e) => {
                            setAccessKey(e.target.value)
                            setFieldErrors((current) => ({ ...current, accessKey: undefined }))
                          }}
                          aria-invalid={Boolean(fieldErrors.accessKey)}
                          aria-describedby={fieldErrors.accessKey ? "replication-access-key-error" : undefined}
                          placeholder={t("Please enter Access Key")}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={controlsLocked || !canEditTargetField("credentials.accessKey")}
                        />
                      </FieldContent>
                      <FieldError id="replication-access-key-error">{fieldErrors.accessKey}</FieldError>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="replication-secret-key">{t("Secret Key")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="replication-secret-key"
                          name="replication-secret-key"
                          type="password"
                          value={secretKey}
                          onChange={(e) => {
                            setSecretKey(e.target.value)
                            setFieldErrors((current) => ({ ...current, secretKey: undefined }))
                          }}
                          aria-invalid={Boolean(fieldErrors.secretKey)}
                          aria-describedby={fieldErrors.secretKey ? "replication-secret-key-error" : undefined}
                          placeholder={t("Please enter Secret Key")}
                          autoComplete="off"
                          spellCheck={false}
                          disabled={controlsLocked || !canEditTargetField("credentials.secretKey")}
                        />
                      </FieldContent>
                      <FieldError id="replication-secret-key-error">{fieldErrors.secretKey}</FieldError>
                    </Field>
                  </div>
                </DialogSection>
              </>
            ) : null}
            <DialogSection title={t("Configuration")}>
              <div className="grid gap-5 md:grid-cols-2">
                <Field>
                  <FieldLabel htmlFor="replication-priority">{t("Priority")}</FieldLabel>
                  <FieldContent>
                    <Input
                      id="replication-priority"
                      name="replication-priority"
                      type="number"
                      inputMode="numeric"
                      min={1}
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
                <FieldLabel htmlFor="replication-prefix">{t("Prefix")}</FieldLabel>
                <FieldContent>
                  <Input
                    id="replication-prefix"
                    name="replication-prefix"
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
                          id={`replication-tag-key-${index}`}
                          name={`replication-tag-key-${index}`}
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
                            id={`replication-tag-value-${index}`}
                            name={`replication-tag-value-${index}`}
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
                    <label htmlFor="replication-use-tls" className="text-sm font-medium">
                      {t("Use TLS")}
                    </label>
                    <p className="text-xs text-muted-foreground">
                      {t("Enable secure transport when connecting to endpoint.")}
                    </p>
                  </div>
                  <Switch
                    id="replication-use-tls"
                    name="replication-use-tls"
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
                      <FieldLabel htmlFor="replication-tls-verification">{t("TLS Verification")}</FieldLabel>
                      <FieldContent>
                        <Select
                          value={tlsMode}
                          onValueChange={(value) => {
                            if (value) setTlsMode(value as BucketReplicationTlsMode)
                            setFieldErrors((current) => ({ ...current, caCertPem: undefined }))
                          }}
                          disabled={controlsLocked || !canEditTargetField("skipTlsVerify")}
                        >
                          <SelectTrigger id="replication-tls-verification" className="w-full">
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
                        <FieldLabel htmlFor="replication-ca-certificate">{t("Custom CA certificate")}</FieldLabel>
                        <FieldContent>
                          <Textarea
                            id="replication-ca-certificate"
                            name="replication-ca-certificate"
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
                                ? "replication-ca-certificate-error"
                                : "replication-ca-certificate-description"
                            }
                            className="min-h-32 font-mono"
                            placeholder="-----BEGIN CERTIFICATE-----"
                            disabled={controlsLocked || !canEditTargetField("caCertPem")}
                            spellCheck={false}
                          />
                        </FieldContent>
                        <p id="replication-ca-certificate-description" className="text-xs text-muted-foreground">
                          {t("Paste the CA certificate in PEM format.")}
                        </p>
                        <FieldError id="replication-ca-certificate-error">{fieldErrors.caCertPem}</FieldError>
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
                  <label htmlFor="replication-existing-object" className="text-sm font-medium">
                    {t("Replicate Existing Objects")}
                  </label>
                  <p className="text-xs text-muted-foreground">
                    {t("Include objects that already exist in the source bucket.")}
                  </p>
                </div>
                <Switch
                  id="replication-existing-object"
                  name="replication-existing-object"
                  checked={existingObject}
                  onCheckedChange={setExistingObject}
                  disabled={controlsLocked || !canEditBucketField("Rule.ExistingObjectReplication.Status")}
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label htmlFor="replication-expired-delete-marker" className="text-sm font-medium">
                    {t("Replicate Delete Markers")}
                  </label>
                  <p className="text-xs text-muted-foreground">{t("Sync delete markers to destination bucket.")}</p>
                </div>
                <Switch
                  id="replication-expired-delete-marker"
                  name="replication-expired-delete-marker"
                  checked={expiredDeleteMark}
                  onCheckedChange={setExpiredDeleteMark}
                  disabled={controlsLocked || !canEditBucketField("Rule.DeleteMarkerReplication.Status")}
                />
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <label htmlFor="replication-delete" className="text-sm font-medium">
                    {t("Replicate Delete")}
                  </label>
                  <p className="text-xs text-muted-foreground">{t("Sync delete to destination bucket.")}</p>
                </div>
                <Switch
                  id="replication-delete"
                  name="replication-delete"
                  checked={replicateDelete}
                  onCheckedChange={setReplicateDelete}
                  disabled={controlsLocked || !canEditBucketField("Rule.DeleteReplication.Status")}
                />
              </div>
              {editingTarget && modeType === "async" && (
                <div className="space-y-3">
                  <Field>
                    <FieldLabel htmlFor="replication-bandwidth-limit">{t("Bandwidth Limit")}</FieldLabel>
                    <FieldContent>
                      <div className="flex items-center gap-2">
                        <Input
                          id="replication-bandwidth-limit"
                          name="replication-bandwidth-limit"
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
              {bucketHistoricalFields.length || remoteTargetUnsupportedFields.length ? (
                <fieldset className="space-y-3 border-t pt-4">
                  <legend className="text-sm font-medium">{t("Advanced Settings")}</legend>
                  <div className="grid gap-3 sm:grid-cols-2">
                    {bucketHistoricalFields.map((field) => (
                      <div key={field.name} className="space-y-1">
                        <p className="text-xs text-muted-foreground">{field.name}</p>
                        <p className="text-sm">
                          <span className="inline-flex items-center rounded-none border border-dashed px-2 py-1 text-xs text-muted-foreground">
                            {t("Read-only settings")}
                          </span>
                        </p>
                      </div>
                    ))}
                    {remoteTargetUnsupportedFields.map((field) => (
                      <div key={field.name} className="space-y-1">
                        <p className="text-xs text-muted-foreground">{field.name}</p>
                        <p className="text-sm">
                          <span className="inline-flex items-center rounded-none border border-dashed px-2 py-1 text-xs text-muted-foreground">
                            {t("Unsupported")}
                          </span>
                        </p>
                      </div>
                    ))}
                  </div>
                </fieldset>
              ) : null}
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
            <Button type="submit" className="w-full sm:w-auto" disabled={controlsLocked || !canManageReplication}>
              {submitting ? t("Saving…") : capabilitiesLoading ? t("Loading") : savedArn ? t("Retry rule") : t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
