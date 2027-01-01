"use client"

import * as React from "react"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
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
import { useBucket } from "@/hooks/use-bucket"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { getOptionalBucketNameError } from "@/lib/bucket-name"
import { parseQuotaForm, type QuotaUnit } from "@/lib/bucket-quota-display"
import type { BucketProvisioner, BucketSetupResult } from "@/lib/admin-bucket-setup"
import { cn } from "@/lib/utils"

interface BucketNewFormProps {
  show: boolean
  onShowChange: (show: boolean) => void
  onProvisioned?: (bucket: string) => void
  onLegacyChange?: () => void
  managementOnly?: boolean
}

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
  onProvisioned,
  onLegacyChange,
  managementOnly = false,
}: BucketNewFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { createBucket, getBucketProvisioner } = useBucket()
  const { canCapability, mayCapability, checkCapability } = usePermissions()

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

  const trimmedBucketName = objectKey.trim()
  const nameError = getOptionalBucketNameError(objectKey)
  const hasValidBucketName = !!trimmedBucketName && !nameError
  const retention = objectLock && retentionEnabled
  const validRetention =
    !retention ||
    (/^[1-9][0-9]{0,4}$/.test(retentionPeriod) && Number(retentionPeriod) <= (retentionUnit === "day" ? 36500 : 100))
  let quotaBytes: string | undefined
  if (quotaEnabled) {
    try {
      quotaBytes = parseQuotaForm(quotaSize, quotaUnit).toString()
    } catch {
      quotaBytes = undefined
    }
  }
  const locked = creating || !!progress
  const resume = progress && "next" in progress ? progress.next : undefined
  const bucketContext = hasValidBucketName ? { bucket: trimmedBucketName } : {}
  // Bucket names are user input. On legacy servers the browser cannot
  // evaluate resource variables such as ${aws:userid}, so discoverability
  // uses the action-potential check and the actual CreateBucket request remains
  // the authorization boundary.
  const canCreateBucket =
    hasValidBucketName &&
    (provision ? canCapability("bucket.create", bucketContext) : mayCapability("bucket.create", bucketContext))
  const canEditVersioning = show && canCapability("bucket.versioning.edit", bucketContext)
  const canEditObjectLock = show && canCapability("bucket.objectLock.edit", bucketContext)
  const canEditQuota = show && canCapability("bucket.quota.edit", bucketContext)
  const canCreateLocked = canEditObjectLock && canEditVersioning
  const unsupported = !provision && (version !== objectLock || quotaEnabled || retention)
  const deniedOption =
    (version && !canEditVersioning) || (objectLock && !canEditObjectLock) || (quotaEnabled && !canEditQuota)
  const ready = current && !current.failed && (!managementOnly || !!provision)
  const disabled =
    creating ||
    !ready ||
    (progress
      ? !resume || !provision || progress.source !== getBucketProvisioner
      : !canCreateBucket || deniedOption || !validRetention || (quotaEnabled && !quotaBytes) || unsupported)

  useCapabilityChecks(
    show && hasValidBucketName
      ? [
          { capability: "bucket.create", context: bucketContext },
          { capability: "bucket.versioning.edit", context: bucketContext },
          { capability: "bucket.objectLock.edit", context: bucketContext },
          ...(provision ? [{ capability: "bucket.quota.edit" as const, context: bucketContext }] : []),
        ]
      : [],
  )

  const resetForm = () => {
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
    const bucket = trimmedBucketName
    try {
      // ProvisionBucket reauthorizes the bucket and each selected option at the write boundary.
      if (!provision) {
        if (
          !(await checkCapability("bucket.create", { bucket })) ||
          (version && (!canEditVersioning || !(await checkCapability("bucket.versioning.edit", { bucket })))) ||
          (objectLock && (!canEditObjectLock || !(await checkCapability("bucket.objectLock.edit", { bucket })))) ||
          (quotaEnabled && (!canEditQuota || !(await checkCapability("bucket.quota.edit", { bucket }))))
        ) {
          message.error(t("Access Denied"))
          return
        }
      }

      if (provision) {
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
                    ...(retentionUnit === "day"
                      ? { days: Number(retentionPeriod) }
                      : { years: Number(retentionPeriod) }),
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
      } else {
        // Legacy setup writes only carry a name and could affect a different bucket after recreation.
        try {
          await createBucket({ Bucket: bucket, ObjectLockEnabledForBucket: objectLock })
        } catch (error) {
          const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
          if (status && status >= 400 && status < 500 && status !== 408) throw error
          message.warning(t("Bucket creation could not be confirmed. Check the bucket list before trying again."))
          onLegacyChange?.()
          closeModal()
          return
        }
        onLegacyChange?.()
      }

      message.success(t("Create Success"))
      closeModal()
    } catch (error: unknown) {
      message.error((error as Error)?.message || t("Create Failed"))
    } finally {
      submitting.current = false
      setCreating(false)
    }
  }

  const action =
    progress?.state === "PARTIAL"
      ? t("Resume")
      : progress?.state === "UNCONFIRMED"
        ? t("Retry original request")
        : progress?.state === "PENDING"
          ? t("Refresh Status")
          : t("Create")
  const setupNotice = () => {
    if (current?.failed) return t("API request failed")
    if (current && managementOnly && !provision) return t("Create Bucket") + " · " + t("Unavailable")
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
          <DialogSection title={t("Identity")}>
            <Field>
              <FieldLabel htmlFor="bucket-name">{t("Please enter name")}</FieldLabel>
              <FieldContent>
                <Input
                  id="bucket-name"
                  name="bucket-name"
                  value={objectKey}
                  disabled={locked}
                  onChange={(e) => setObjectKey(e.target.value)}
                  autoComplete="off"
                  className={cn("w-full", nameError && "border-destructive focus-visible:ring-destructive")}
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={nameError ? "bucket-name-error" : undefined}
                />
              </FieldContent>
              <FieldError id="bucket-name-error">{nameError ? t(nameError) : undefined}</FieldError>
            </Field>
          </DialogSection>
          <DialogSection title={t("Security")}>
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
                  disabled={locked || !provision || !canEditVersioning}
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
                    if (checked || !provision) setVersion(checked)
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
                        {!validRetention && <FieldError>{t("Enter 1 to 36500 days or 1 to 100 years.")}</FieldError>}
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
          </DialogSection>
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
            {ready && !provision && (
              <FieldDescription>
                {t("On this server, configure versioning, retention and quota in bucket settings after creation.")}
              </FieldDescription>
            )}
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
        </DialogBody>

        <DialogFooter>
          <Button variant="outline" disabled={creating} onClick={closeModal}>
            {progress ? t("Close") : t("Cancel")}
          </Button>
          {(!progress || resume) && (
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
