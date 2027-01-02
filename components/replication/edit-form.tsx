"use client"

import * as React from "react"
import { useState, useEffect, useCallback, useRef } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBinLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"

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

import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field"
import { usePermissions, useActionChecks } from "@/hooks/use-permissions"
import { useRuntimeCapabilities } from "@/hooks/use-runtime-capabilities"
import { useMessage } from "@/lib/feedback/message"

import { getReplicationDestinationBucket } from "@/lib/bucket-configuration"

import { replicationFilter, isSiteReplicationRule } from "@/lib/bucket-replication-rules"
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
  saveRule: SaveReplicationRule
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
  const {
    capabilities,
    discoveryDenied,
    isLoading: capabilitiesLoading,
    error: capabilitiesError,
  } = useRuntimeCapabilities()

  const [level, setLevel] = useState("1")
  const [adminEndpoint, setAdminEndpoint] = useState("")
  const [confirmSharedChange, setConfirmSharedChange] = useState(false)
  const [accessKey, setAccessKey] = useState("")
  const [secretKey, setSecretKey] = useState("")
  const [prefix, setPrefix] = useState("")
  const [tags, setTags] = useState<Tag[]>([{ key: "", value: "" }])
  const [existingObject, setExistingObject] = useState(true)
  const [expiredDeleteMark, setExpiredDeleteMark] = useState(true)
  const [replicateDelete, setReplicateDelete] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState("")
  const [fieldErrors, setFieldErrors] = useState<{
    adminEndpoint?: string
    accessKey?: string
    secretKey?: string
  }>({})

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
  const targetArn = v5TargetArn ?? (role || rule?.Destination?.Bucket)
  const [modifyTarget, setModifyTarget] = useState(false)
  const targetEditable = Boolean(
    target?.arn &&
    target.arn === targetArn &&
    canUpdateTarget &&
    target.etag &&
    requiredTargetFieldsSupported &&
    (discoveryDenied || capabilities?.replication.remoteTargets.status.state === "supported"),
  )
  const editingRepair = targetEditable && modifyTarget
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
    (modifyTarget && !targetEditable) ||
    submitting ||
    capabilitiesLoading ||
    !replicationFeaturesSupported ||
    !requiredBucketFieldsSupported ||
    !targetArn

  const resetFormFromRule = useCallback(() => {
    setLevel(String(rule?.Priority ?? ""))
    setAdminEndpoint(target?.adminEndpoint ?? "")
    setConfirmSharedChange(false)
    setAccessKey("")
    setSecretKey("")
    setPrefix(rule?.Filter?.Prefix ?? rule?.Filter?.And?.Prefix ?? "")
    setTags(ruleTags(rule))
    setExistingObject(rule?.ExistingObjectReplication?.Status === "Enabled")
    setExpiredDeleteMark(rule?.DeleteMarkerReplication?.Status === "Enabled")
    setReplicateDelete(rule?.DeleteReplication?.Status === "Enabled")
    setSubmitting(false)
    setSaveError("")
    setFieldErrors({})
  }, [rule, target])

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

  const validate = () => {
    const errors: typeof fieldErrors = {}
    if (editingRepair && adminOrigin === undefined)
      errors.adminEndpoint = t("Enter an HTTP or HTTPS origin without credentials, a path, a query, or a fragment.")
    if (needsCredentials && !accessKey) errors.accessKey = t("Please enter Access Key")
    if (needsCredentials && !secretKey) errors.secretKey = t("Please enter Secret Key")
    setFieldErrors(errors)
    const firstErrorId = errors.adminEndpoint
      ? "replication-edit-admin-endpoint"
      : errors.accessKey
        ? "replication-edit-access-key"
        : errors.secretKey
          ? "replication-edit-secret-key"
          : null
    if (firstErrorId) document.getElementById(firstErrorId)?.focus()
    return !firstErrorId
  }

  const handleSave = async () => {
    if (!canWriteReplication) return
    if (submitting || controlsLocked) return
    if (needsConfirmation || (editingRepair && !validate())) return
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
    try {
      if (
        !(await checkAction("s3:GetReplicationConfiguration", { bucket: bucketName })) ||
        !(await checkCapability("bucket.replication.edit", { bucket: bucketName }))
      )
        throw new Error(t("Permission required"))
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
            ? replicationRepairPatch(target, adminOrigin, { accessKey, secretKey }, sharedTarget && confirmSharedChange)
            : {}),
        },
      }
      attempt.current = replicationSaveAttempt(draft, attempt.current)
      const state = await saveRule(draft, attempt.current.id)
      if (state === "PARTIAL") message.warning(t("Rule saved locally. Some sites still need the update."))
      else message.success(t("Update Success"))
      onSuccess?.()
      onOpenChange(false)
    } catch (error) {
      const errorMessage =
        (error as { status?: number }).status === 409
          ? t("Configuration changed. Refresh and try again.")
          : (error as Error).message || t("Save failed")
      setSaveError(errorMessage)
      message.error(errorMessage)
    } finally {
      setSubmitting(false)
    }
  }

  const handleCancel = () => {
    if (submitting) return
    onOpenChange(false)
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
            <p className="break-all text-sm">
              {t("Destination Bucket")} · {getReplicationDestinationBucket(targetArn, target?.targetbucket)}
            </p>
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
                    changeRepairEndpoint(target?.adminEndpoint ?? "")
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
            {needsCredentials ? (
              <>
                <p className="text-sm text-muted-foreground">
                  {t("Re-enter the target credentials to change the management endpoint.")}
                </p>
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
                      min={0}
                      required={rule?.Priority !== undefined}
                      autoComplete="off"
                      value={level}
                      onChange={(e) => setLevel(e.target.value)}
                      disabled={controlsLocked || !canEditBucketField("Rule.Priority")}
                    />
                  </FieldContent>
                </Field>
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
              {submitting ? t("Saving…") : capabilitiesLoading ? t("Loading") : t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
