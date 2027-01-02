"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Dialog,
  DialogBody,
  DialogSection,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { useMessage } from "@/lib/feedback/message"
import { useAdmin } from "@/contexts/api-context"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { useS3ExpressActions, useS3ExpressCapabilities } from "@/hooks/use-s3-express"
import { getOptionalBucketNameError } from "@/lib/bucket-name"
import {
  buildDirectoryBucketName,
  DIRECTORY_BUCKET_MAX_LENGTH,
  getDirectoryBucketBaseNameError,
  isValidZoneId,
  type BucketKind,
  type S3ExpressCapabilities,
} from "@/lib/s3-express"
import { parseQuotaForm, type QuotaUnit } from "@/lib/bucket-quota-display"
import type { BucketProvisioner, BucketSetupResult } from "@/lib/admin-bucket-setup"
import { cn } from "@/lib/utils"

interface BucketNewFormProps {
  show: boolean
  onShowChange: (show: boolean) => void
  defaultBucketKind?: BucketKind
  onCreated?: (created: { bucketName: string; bucketKind: BucketKind; zoneId?: string }) => void
  onProvisioned?: (bucket: string) => void
}

const CUSTOM_AZ_VALUE = "__custom__"

const retentionModeOptions = [
  { label: "COMPLIANCE", value: "COMPLIANCE" as const },
  { label: "GOVERNANCE", value: "GOVERNANCE" as const },
]

const retentionUnitOptions = [
  { labelKey: "Day", value: "day" as const },
  { labelKey: "Year", value: "year" as const },
]

export function BucketNewForm({
  show,
  onShowChange,
  defaultBucketKind = "general",
  onCreated,
  onProvisioned,
}: BucketNewFormProps) {
  const { t } = useTranslation()
  const router = useRouter()
  const message = useMessage()
  const { getBucketProvisioner } = useAdmin()
  const { canCapability } = usePermissions()
  const expressState = useS3ExpressCapabilities() as
    | { capabilities?: S3ExpressCapabilities; isLoading?: boolean }
    | null
    | undefined
  const expressActions = useS3ExpressActions() as ReturnType<typeof useS3ExpressActions> | null | undefined
  const expressCapabilities =
    expressState && "capabilities" in expressState ? (expressState.capabilities ?? null) : null
  const canCreateDirectoryBuckets = Boolean(expressCapabilities?.canCreateDirectoryBuckets)
  const clusterZones = React.useMemo(() => expressCapabilities?.zones ?? [], [expressCapabilities?.zones])
  const availableZones = React.useMemo(() => clusterZones.filter((z) => z.available), [clusterZones])

  const [bucketKind, setBucketKind] = React.useState<BucketKind>(defaultBucketKind)
  const [selectedZone, setSelectedZone] = React.useState("")
  const [customZoneId, setCustomZoneId] = React.useState("")
  const [objectKey, setObjectKey] = React.useState("")
  const [version, setVersion] = React.useState(false)
  const [objectLock, setObjectLock] = React.useState(false)
  const [retentionEnabled, setRetentionEnabled] = React.useState(false)
  const [retentionMode, setRetentionMode] = React.useState<"COMPLIANCE" | "GOVERNANCE">("COMPLIANCE")
  const [retentionPeriod, setRetentionPeriod] = React.useState("180")
  const [retentionUnit, setRetentionUnit] = React.useState<"day" | "year">("day")
  const [quotaEnabled, setQuotaEnabled] = React.useState(false)
  const [quotaSize, setQuotaSize] = React.useState("1")
  const [quotaUnit, setQuotaUnit] = React.useState<QuotaUnit>("GiB")
  const submitting = React.useRef(false)
  const [offer, setOffer] = React.useState<{
    source: typeof getBucketProvisioner
    provision?: BucketProvisioner
    failed?: boolean
  }>()
  const [progress, setProgress] = React.useState<
    Exclude<BucketSetupResult, { state: "SUCCEEDED" }> & { source: typeof getBucketProvisioner }
  >()
  const current = offer?.source === getBucketProvisioner ? offer : undefined
  const provision = current?.provision

  React.useEffect(() => {
    if (!show) return
    let active = true
    getBucketProvisioner().then(
      (value) => {
        if (active) setOffer({ source: getBucketProvisioner, provision: value })
      },
      () => {
        if (active) setOffer({ source: getBucketProvisioner, failed: true })
      },
    )
    return () => {
      active = false
    }
  }, [show, getBucketProvisioner])

  const [creating, setCreating] = React.useState(false)
  const [submitError, setSubmitError] = React.useState("")

  const isDirectoryMode = bucketKind === "directory"

  React.useEffect(() => {
    if (show) {
      setBucketKind(defaultBucketKind === "directory" && canCreateDirectoryBuckets ? "directory" : "general")
    }
  }, [show, defaultBucketKind, canCreateDirectoryBuckets])

  React.useEffect(() => {
    if (!canCreateDirectoryBuckets && bucketKind === "directory") {
      setBucketKind("general")
    }
  }, [canCreateDirectoryBuckets, bucketKind])

  React.useEffect(() => {
    if (!isDirectoryMode) return
    if (!selectedZone) {
      const firstAvailable = availableZones[0]?.zoneId
      if (firstAvailable) {
        setSelectedZone(firstAvailable)
      }
    }
  }, [availableZones, isDirectoryMode, selectedZone])

  const isCustomZoneMode = !selectedZone || selectedZone === CUSTOM_AZ_VALUE
  const effectiveZoneId = (isCustomZoneMode ? customZoneId : selectedZone).trim()
  const selectedZoneMeta = clusterZones.find((z) => z.zoneId === effectiveZoneId)
  const isSelectedZoneUnavailable = Boolean(selectedZoneMeta && !selectedZoneMeta.available)

  const trimmedInputName = objectKey.trim()
  const directoryPreviewName =
    isDirectoryMode && trimmedInputName && effectiveZoneId
      ? buildDirectoryBucketName(trimmedInputName, effectiveZoneId)
      : ""
  const trimmedBucketName = isDirectoryMode ? directoryPreviewName : trimmedInputName

  const nameError = isDirectoryMode
    ? trimmedInputName || effectiveZoneId
      ? getDirectoryBucketBaseNameError(objectKey, effectiveZoneId)
      : null
    : getOptionalBucketNameError(objectKey)

  const zoneError =
    isDirectoryMode && isCustomZoneMode && customZoneId.trim() && !isValidZoneId(customZoneId)
      ? "Invalid Availability Zone ID"
      : isDirectoryMode && isSelectedZoneUnavailable
        ? "Selected Availability Zone has no available storage pools"
        : null

  const hasValidBucketName = isDirectoryMode
    ? Boolean(trimmedInputName && effectiveZoneId && !nameError && !zoneError && canCreateDirectoryBuckets)
    : Boolean(trimmedBucketName && !nameError)

  const retention = !isDirectoryMode && objectLock && retentionEnabled
  const validRetention =
    !retention ||
    (/^[1-9][0-9]{0,4}$/.test(retentionPeriod) && Number(retentionPeriod) <= (retentionUnit === "day" ? 36500 : 100))
  let quotaBytes: string | undefined
  if (!isDirectoryMode && quotaEnabled) {
    try {
      quotaBytes = parseQuotaForm(quotaSize, quotaUnit).toString()
    } catch {
      quotaBytes = undefined
    }
  }
  const locked = creating || (!isDirectoryMode && !!progress)
  const resume = !isDirectoryMode && progress && "next" in progress ? progress.next : undefined
  const bucketContext = hasValidBucketName ? { bucket: trimmedBucketName } : {}
  const canCreateBucket = hasValidBucketName && (isDirectoryMode || canCapability("bucket.create", bucketContext))
  const canEditVersioning = show && !isDirectoryMode && canCapability("bucket.versioning.edit", bucketContext)
  const canEditObjectLock = show && !isDirectoryMode && canCapability("bucket.objectLock.edit", bucketContext)
  const canEditQuota = show && !isDirectoryMode && canCapability("bucket.quota.edit", bucketContext)
  const canCreateLocked = canEditObjectLock && canEditVersioning
  const deniedOption =
    !isDirectoryMode &&
    ((version && !canEditVersioning) || (objectLock && !canEditObjectLock) || (quotaEnabled && !canEditQuota))
  const ready = isDirectoryMode
    ? Boolean(expressActions?.createDirectoryBucket)
    : current && !current.failed && !!provision
  const disabled =
    creating ||
    !ready ||
    (!isDirectoryMode && progress
      ? !resume || !provision || progress.source !== getBucketProvisioner
      : !canCreateBucket || deniedOption || !validRetention || (!isDirectoryMode && quotaEnabled && !quotaBytes))

  useCapabilityChecks(
    show && hasValidBucketName && !isDirectoryMode
      ? [
          { capability: "bucket.create", context: bucketContext },
          { capability: "bucket.versioning.edit", context: bucketContext },
          { capability: "bucket.objectLock.edit", context: bucketContext },
          ...(provision ? [{ capability: "bucket.quota.edit" as const, context: bucketContext }] : []),
        ]
      : [],
  )

  const resetForm = () => {
    setBucketKind(defaultBucketKind === "directory" && canCreateDirectoryBuckets ? "directory" : "general")
    setSelectedZone("")
    setCustomZoneId("")
    setObjectKey("")
    setVersion(false)
    setObjectLock(false)
    setRetentionEnabled(false)
    setRetentionMode("COMPLIANCE")
    setRetentionPeriod("180")
    setRetentionUnit("day")
    setQuotaEnabled(false)
    setQuotaSize("1")
    setQuotaUnit("GiB")
    setSubmitError("")
    setProgress(undefined)
    setOffer(undefined)
  }

  const closeModal = () => {
    onShowChange(false)
    resetForm()
  }

  const handleCreateBucket = async () => {
    if (submitting.current || disabled) return
    submitting.current = true
    setCreating(true)
    setSubmitError("")
    const bucket = trimmedBucketName
    try {
      if (isDirectoryMode) {
        if (!canCreateDirectoryBuckets || !expressActions?.createDirectoryBucket) {
          throw new Error(t("S3 Express One Zone is disabled or unavailable on this cluster"))
        }
        await expressActions.createDirectoryBucket({
          bucket,
          zoneId: effectiveZoneId,
        })
        message.success(t("Create Success"))
        closeModal()
        if (onCreated) {
          onCreated({ bucketName: bucket, bucketKind: "directory", zoneId: effectiveZoneId })
        } else {
          router.push(`/s3-express?bucket=${encodeURIComponent(bucket)}`)
        }
        return
      }

      if (!provision) return
      // ProvisionBucket reauthorizes the bucket and every requested option atomically.
      let result: BucketSetupResult
      let reading = progress?.state === "PENDING"
      try {
        result = resume
          ? await resume()
          : await provision({
              bucket,
              versioning: version,
              objectLock,
              ...(retention && {
                retention: {
                  mode: retentionMode,
                  ...(retentionUnit === "day" ? { days: Number(retentionPeriod) } : { years: Number(retentionPeriod) }),
                },
              }),
              ...(quotaBytes && { quota: { limitBytes: quotaBytes } }),
            })
        if (result.state === "PENDING" && !reading) {
          setProgress({ ...result, source: getBucketProvisioner })
          reading = true
          result = await result.next()
        }
      } catch (error) {
        const status = (error as { status?: number })?.status
        if (reading) {
          message.error(status === 403 ? t("Access Denied") : t("Failed to refresh status"))
          return
        }
        result = { state: "FAILED", status }
      }
      if (result.state !== "SUCCEEDED") {
        setProgress({ ...result, source: getBucketProvisioner })
        return
      }
      onProvisioned?.(bucket)
      message.success(t("Create Success"))
      closeModal()
      onCreated?.({ bucketName: bucket, bucketKind: "general" })
    } catch (error: unknown) {
      const errorMsg = (error as Error)?.message || t("Create Failed")
      setSubmitError(errorMsg)
      message.error(errorMsg)
    } finally {
      submitting.current = false
      setCreating(false)
    }
  }

  const action =
    !isDirectoryMode && progress?.state === "PARTIAL"
      ? t("Resume")
      : !isDirectoryMode && progress?.state === "UNCONFIRMED"
        ? t("Retry original request")
        : !isDirectoryMode && progress?.state === "PENDING"
          ? t("Refresh Status")
          : t("Create")
  const setupNotice = () => {
    if (isDirectoryMode) return undefined
    if (current?.failed) return t("API request failed")
    if (current && !provision) return t("Create Bucket") + " · " + t("Unavailable")
    switch (progress?.state) {
      case "FAILED":
        if (progress.status === 403) return t("Access Denied")
        if (progress.status === 409)
          return t("Bucket setup conflicts with the current bucket. Check the bucket and its settings.")
        return progress.status
          ? t("Create Failed")
          : t("Bucket creation could not be confirmed. Check the bucket list before trying again.")
      case "PARTIAL":
        return t("Bucket created. Some settings are incomplete.")
      case "UNCONFIRMED":
        return t("Bucket setup is unconfirmed. Retrying the original request may apply it.")
      case "PENDING":
        return t("in progress")
    }
  }
  const notice = setupNotice()
  return (
    <Dialog open={show} onOpenChange={(open) => !open && !creating && closeModal()} disablePointerDismissal>
      <DialogContent
        className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-3xl"
        showCloseButton={false}
      >
        <DialogHeader>
          <DialogTitle>{t("Create Bucket")}</DialogTitle>
          {notice && (
            <Alert>
              <AlertTitle>{notice}</AlertTitle>
              {progress?.state === "PARTIAL" && (
                <AlertDescription>
                  <Link
                    className="break-all underline"
                    href={`/browser?bucket=${encodeURIComponent(trimmedBucketName)}`}
                  >
                    {trimmedBucketName}
                  </Link>
                  {progress.failed
                    .map((step) =>
                      step === "RELOAD"
                        ? t("Bucket metadata reload")
                        : step === "QUOTA"
                          ? t("Bucket Quota")
                          : step === "RETENTION"
                            ? t("Retention")
                            : t("Version"),
                    )
                    .join(", ")}
                </AlertDescription>
              )}
            </Alert>
          )}
        </DialogHeader>

        <DialogBody className="min-h-0 space-y-6 overflow-y-auto overflow-x-hidden">
          {submitError ? (
            <Alert variant="destructive" role="alert">
              <AlertTitle>{t("Create Failed")}</AlertTitle>
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          ) : null}

          <DialogSection title={t("Bucket Type")}>
            <Field>
              <FieldLabel>{t("Bucket Type")}</FieldLabel>
              <FieldContent>
                <RadioGroup
                  value={bucketKind}
                  onValueChange={(value) => {
                    const nextKind = value as BucketKind
                    if (nextKind === "directory" && !canCreateDirectoryBuckets) return
                    setBucketKind(nextKind)
                    setSubmitError("")
                    if (nextKind === "directory") {
                      setVersion(false)
                      setObjectLock(false)
                      setRetentionEnabled(false)
                      setQuotaEnabled(false)
                    }
                  }}
                  className="grid gap-3 sm:grid-cols-2"
                  aria-label={t("Bucket Type")}
                >
                  <label
                    htmlFor="bucket-type-general"
                    className={cn(
                      "flex cursor-pointer items-start gap-3 border p-3 transition-colors",
                      bucketKind === "general" ? "border-primary bg-muted/30" : "border-border/60",
                    )}
                  >
                    <RadioGroupItem id="bucket-type-general" value="general" className="mt-0.5" />
                    <span className="min-w-0 space-y-1">
                      <span className="block text-sm font-medium">{t("General Purpose")}</span>
                      <span className="block text-xs text-muted-foreground">
                        {t("Standard bucket supporting versioning, object lock, replication, and tiering.")}
                      </span>
                    </span>
                  </label>

                  <label
                    htmlFor="bucket-type-directory"
                    aria-disabled={!canCreateDirectoryBuckets}
                    className={cn(
                      "flex items-start gap-3 border p-3 transition-colors",
                      canCreateDirectoryBuckets ? "cursor-pointer" : "cursor-not-allowed opacity-60",
                      bucketKind === "directory" ? "border-primary bg-muted/30" : "border-border/60",
                    )}
                  >
                    <RadioGroupItem
                      id="bucket-type-directory"
                      value="directory"
                      disabled={!canCreateDirectoryBuckets}
                      className="mt-0.5"
                    />
                    <span className="min-w-0 space-y-1">
                      <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                        <span>{t("Directory Bucket (S3 Express One Zone)")}</span>
                        {!canCreateDirectoryBuckets ? (
                          <Badge variant="outline" className="text-[11px]">
                            {t("Unavailable")}
                          </Badge>
                        ) : null}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {t("Single-AZ high-performance bucket with native append and zero-copy rename.")}
                      </span>
                    </span>
                  </label>
                </RadioGroup>
              </FieldContent>
              {!canCreateDirectoryBuckets ? (
                <FieldDescription>
                  {t("S3 Express One Zone is disabled or unavailable on this cluster")}
                  {expressCapabilities?.reason ? ` (${t(expressCapabilities.reason)})` : ""}
                </FieldDescription>
              ) : null}
            </Field>
          </DialogSection>

          <DialogSection title={t("Identity")}>
            {isDirectoryMode ? (
              <Field>
                <FieldLabel htmlFor="bucket-availability-zone">{t("Availability Zone")}</FieldLabel>
                <FieldContent className="space-y-2">
                  <Select
                    value={selectedZone || CUSTOM_AZ_VALUE}
                    onValueChange={(value) => setSelectedZone(value ?? CUSTOM_AZ_VALUE)}
                  >
                    <SelectTrigger id="bucket-availability-zone" className="w-full" aria-label={t("Availability Zone")}>
                      <SelectValue placeholder={t("Select Availability Zone")}>
                        {isCustomZoneMode ? t("Custom Availability Zone") : selectedZone}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {clusterZones.map((zone) => (
                        <SelectItem key={zone.zoneId} value={zone.zoneId} disabled={!zone.available}>
                          <span className="flex items-center gap-2">
                            <span className="font-mono">{zone.zoneId}</span>
                            {zone.poolIds.length > 0 ? (
                              <span className="text-xs text-muted-foreground">
                                ({t("Pools")}: {zone.poolIds.join(", ")})
                              </span>
                            ) : null}
                            {!zone.available ? (
                              <span className="text-xs text-destructive">({t("Unavailable")})</span>
                            ) : null}
                          </span>
                        </SelectItem>
                      ))}
                      <SelectItem value={CUSTOM_AZ_VALUE}>{t("Custom Availability Zone")}</SelectItem>
                    </SelectContent>
                  </Select>

                  {isCustomZoneMode ? (
                    <Input
                      id="bucket-custom-az"
                      name="bucket-custom-az"
                      value={customZoneId}
                      onChange={(e) => setCustomZoneId(e.target.value)}
                      placeholder="use1-az4"
                      autoComplete="off"
                      spellCheck={false}
                      dir="ltr"
                      aria-label={t("Custom Availability Zone ID")}
                      aria-invalid={Boolean(zoneError)}
                    />
                  ) : null}
                </FieldContent>
                <FieldDescription>
                  {t(
                    "Directory buckets are bound to a single Availability Zone with SingleAvailabilityZone redundancy.",
                  )}
                </FieldDescription>
                <FieldError id="bucket-az-error">{zoneError ? t(zoneError) : undefined}</FieldError>
              </Field>
            ) : null}

            <Field>
              <FieldLabel htmlFor="bucket-name">
                {isDirectoryMode ? t("Bucket Base Name") : t("Please enter name")}
              </FieldLabel>
              <FieldContent>
                <Input
                  id="bucket-name"
                  name="bucket-name"
                  value={objectKey}
                  disabled={locked}
                  onChange={(e) => setObjectKey(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                  placeholder={isDirectoryMode ? "my-express-bucket" : undefined}
                  className={cn("w-full", nameError && "border-destructive focus-visible:ring-destructive")}
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={nameError ? "bucket-name-error" : undefined}
                />
              </FieldContent>
              {isDirectoryMode ? (
                <FieldDescription>
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      {t("Full Directory Bucket Name")}:{" "}
                      <code className="font-mono text-foreground">
                        <bdi dir="ltr">{directoryPreviewName || `<base>--${effectiveZoneId || "<az-id>"}--x-s3`}</bdi>
                      </code>
                    </span>
                    <span className="tabular-nums text-xs">
                      {directoryPreviewName.length} / {DIRECTORY_BUCKET_MAX_LENGTH}
                    </span>
                  </span>
                </FieldDescription>
              ) : null}
              <FieldError id="bucket-name-error">{nameError ? t(nameError) : undefined}</FieldError>
            </Field>
          </DialogSection>

          <DialogSection title={t("Security")}>
            {isDirectoryMode ? (
              <Alert>
                <AlertTitle>{t("Directory Bucket Capabilities")}</AlertTitle>
                <AlertDescription>
                  {t(
                    "Directory buckets do not support Versioning, Object Lock, ACLs, or Bucket Replication. Server-side encryption defaults to SSE-S3 and can be configured in Bucket Settings.",
                  )}
                </AlertDescription>
              </Alert>
            ) : (
              <>
                <Field orientation="horizontal" className="items-center justify-between">
                  <FieldLabel htmlFor="bucket-new-version">{t("Version")}</FieldLabel>
                  <FieldContent className="flex-none">
                    <Switch
                      id="bucket-new-version"
                      aria-describedby="bucket-new-version-description"
                      checked={version}
                      onCheckedChange={(checked) => {
                        setVersion(checked)
                        if (!checked) setObjectLock(false)
                      }}
                      disabled={locked || objectLock || !provision || !canEditVersioning}
                    />
                  </FieldContent>
                </Field>
                <FieldDescription id="bucket-new-version-description">
                  {t(
                    "Once enabled, versioning cannot be disabled or reset to an unconfigured state. It can only be suspended. Existing versions are preserved.",
                  )}
                </FieldDescription>
                <Field orientation="horizontal" className="items-center justify-between">
                  <FieldLabel htmlFor="bucket-new-object-lock">{t("Object Lock")}</FieldLabel>
                  <FieldContent className="flex-none">
                    <Switch
                      id="bucket-new-object-lock"
                      aria-describedby="bucket-new-object-lock-description"
                      checked={objectLock}
                      onCheckedChange={(checked) => {
                        setObjectLock(checked)
                        if (checked) setVersion(checked)
                      }}
                      disabled={locked || !ready || !canCreateLocked}
                    />
                  </FieldContent>
                </Field>
                <FieldDescription id="bucket-new-object-lock-description">
                  {t("Object Lock cannot be disabled after bucket creation and automatically enables versioning.")}
                </FieldDescription>
                {objectLock && provision && (
                  <fieldset className="space-y-4 border-t pt-5">
                    <legend className="sr-only">{t("Object Lock")}</legend>
                    <Field orientation="horizontal" className="items-center justify-between">
                      <FieldLabel htmlFor="bucket-new-retention">{t("Retention")}</FieldLabel>
                      <FieldContent className="flex-none">
                        <Switch
                          id="bucket-new-retention"
                          disabled={locked}
                          checked={retentionEnabled}
                          onCheckedChange={setRetentionEnabled}
                        />
                      </FieldContent>
                    </Field>

                    {retentionEnabled && (
                      <div className="space-y-4">
                        <Field>
                          <FieldLabel>{t("Retention Mode")}</FieldLabel>
                          <FieldContent>
                            <RadioGroup
                              disabled={locked}
                              value={retentionMode}
                              onValueChange={(v) => setRetentionMode(v as "COMPLIANCE" | "GOVERNANCE")}
                              className="grid gap-2 sm:grid-cols-2"
                              aria-label={t("Retention Mode")}
                            >
                              {retentionModeOptions.map((option) => (
                                <label
                                  key={option.value}
                                  htmlFor={`bucket-new-retention-mode-${option.value.toLowerCase()}`}
                                  className="flex cursor-pointer items-center gap-2 px-3 py-2 has-[[data-checked]]:bg-background has-[[data-checked]]:text-primary"
                                >
                                  <RadioGroupItem
                                    id={`bucket-new-retention-mode-${option.value.toLowerCase()}`}
                                    value={option.value}
                                    className="mt-0.5"
                                  />
                                  <span className="text-sm font-medium">{t(option.label)}</span>
                                </label>
                              ))}
                            </RadioGroup>
                          </FieldContent>
                        </Field>

                        <Field>
                          <FieldLabel>{t("Validity")}</FieldLabel>
                          <FieldContent>
                            <div className="flex flex-col gap-2 sm:flex-row">
                              <Input
                                name="bucket-retention-period"
                                disabled={locked}
                                min="1"
                                max={retentionUnit === "day" ? 36500 : 100}
                                aria-invalid={!validRetention}
                                value={retentionPeriod}
                                onChange={(e) => setRetentionPeriod(e.target.value)}
                                type="number"
                                inputMode="numeric"
                                aria-label={t("Validity")}
                                className="sm:w-32"
                              />
                              <RadioGroup
                                disabled={locked}
                                value={retentionUnit}
                                onValueChange={(v) => setRetentionUnit(v as "day" | "year")}
                                className="grid gap-2 sm:grid-cols-2"
                                aria-label={t("Retention Unit")}
                              >
                                {retentionUnitOptions.map((option) => (
                                  <label
                                    key={option.value}
                                    htmlFor={`bucket-new-retention-unit-${option.value}`}
                                    className="flex cursor-pointer items-center gap-2 px-3 py-2 has-[[data-checked]]:bg-background has-[[data-checked]]:text-primary"
                                  >
                                    <RadioGroupItem
                                      id={`bucket-new-retention-unit-${option.value}`}
                                      value={option.value}
                                      className="mt-0.5"
                                    />
                                    <span className="text-sm font-medium">{t(option.labelKey)}</span>
                                  </label>
                                ))}
                              </RadioGroup>
                            </div>
                            {!validRetention && (
                              <FieldError>{t("Enter 1 to 36500 days or 1 to 100 years.")}</FieldError>
                            )}
                          </FieldContent>
                        </Field>

                        <Alert>
                          <AlertTitle>{t("Warning")}</AlertTitle>
                          <AlertDescription>
                            {t(
                              "Retention protects object versions from deletion during the configured period. It does not automatically delete them when the period ends, and lifecycle expiration cannot delete protected versions early. Use a lifecycle expiration rule to remove object versions after retention expires.",
                            )}
                          </AlertDescription>
                        </Alert>
                      </div>
                    )}
                  </fieldset>
                )}
              </>
            )}
          </DialogSection>

          {!isDirectoryMode ? (
            <DialogSection title={t("Bucket Quota")}>
              <Field orientation="horizontal" className="items-center justify-between">
                <FieldLabel htmlFor="bucket-new-quota">{t("Bucket Quota")}</FieldLabel>
                <FieldContent className="flex-none">
                  <Switch
                    id="bucket-new-quota"
                    checked={quotaEnabled}
                    onCheckedChange={setQuotaEnabled}
                    disabled={locked || !provision || !canEditQuota}
                  />
                </FieldContent>
              </Field>
              {quotaEnabled && (
                <fieldset className="space-y-4">
                  <legend className="sr-only">{t("Bucket Quota")}</legend>
                  <Field>
                    <FieldLabel>{t("Quota Size")}</FieldLabel>
                    <FieldContent>
                      <div className="flex flex-col gap-2 sm:flex-row">
                        <Input
                          name="bucket-quota-size"
                          disabled={locked}
                          aria-invalid={!quotaBytes}
                          value={quotaSize}
                          onChange={(e) => setQuotaSize(e.target.value)}
                          type="number"
                          inputMode="numeric"
                          aria-label={t("Quota Size")}
                          className="sm:w-32"
                        />
                        <RadioGroup
                          disabled={locked}
                          value={quotaUnit}
                          onValueChange={(v) => setQuotaUnit(v as QuotaUnit)}
                          className="grid grid-cols-2 gap-1 bg-muted/40 p-1 sm:grid-cols-4"
                          aria-label={t("Quota Unit")}
                        >
                          {["MiB", "GiB", "TiB", "PiB"].map((unit) => (
                            <label
                              key={unit}
                              htmlFor={`bucket-new-quota-unit-${unit.toLowerCase()}`}
                              className="flex cursor-pointer items-center gap-2 px-3 py-2 has-[[data-checked]]:bg-background has-[[data-checked]]:text-primary"
                            >
                              <RadioGroupItem
                                id={`bucket-new-quota-unit-${unit.toLowerCase()}`}
                                value={unit}
                                className="mt-0.5"
                              />
                              <span className="text-sm font-medium">{unit}</span>
                            </label>
                          ))}
                        </RadioGroup>
                      </div>
                      {!quotaBytes && <FieldError>{t("Enter a valid positive quota.")}</FieldError>}
                    </FieldContent>
                  </Field>
                </fieldset>
              )}
            </DialogSection>
          ) : null}
        </DialogBody>

        <DialogFooter>
          <Button variant="outline" disabled={creating} onClick={closeModal}>
            {!isDirectoryMode && progress ? t("Close") : t("Cancel")}
          </Button>
          {(isDirectoryMode || !progress || resume) && (
            <Button variant="default" disabled={disabled} onClick={handleCreateBucket}>
              {creating ? (
                <span className="flex items-center gap-2">
                  <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                  {action}
                </span>
              ) : (
                action
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
