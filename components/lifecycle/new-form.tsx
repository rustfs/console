"use client"

import { useState, useEffect, useEffectEvent, useCallback, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBinLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { useBucket } from "@/hooks/use-bucket"
import { usePermissions } from "@/hooks/use-permissions"
import { useTiers, type TierRow } from "@/hooks/use-tiers"
import { useMessage } from "@/lib/feedback/message"
import { randomUUID } from "@/lib/functions"
import { isMissingBucketConfiguration } from "@/lib/bucket-configuration"
import type { BucketLifecycleRead } from "@/lib/admin-client"
import { newStandardAdminRule } from "@/lib/admin-lifecycle"
import type { SaveBucketLifecycleRuleRequest } from "@/lib/admin-v5-contract"
import type { LifecycleRule } from "@/lib/lifecycle-display"
import {
  getHourlyLifecycleError,
  isPositiveLifecycleHours,
  MAX_LIFECYCLE_HOURS,
  type HourlyLifecycleConfiguration,
} from "@/lib/hourly-lifecycle"
import {
  buildCurrentVersionExpirationRules,
  buildLifecycleFilter,
  buildNoncurrentVersionExpirationRule,
  findIncompleteLifecycleTag,
  getBucketVersioningMode,
  hasCompleteLifecycleTags,
  isValidLifecycleDays,
  MAX_LIFECYCLE_RULES,
  type BucketVersioningMode,
} from "@/lib/bucket-lifecycle"

interface LifecycleNewFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bucketName: string | null
  standardAvailable: boolean
  hourlyConfig: HourlyLifecycleConfiguration | null
  adminLifecycle?: BucketLifecycleRead
  saveRule?: (body: SaveBucketLifecycleRuleRequest) => Promise<void>
  onSuccess?: () => void
}

interface Tag {
  key: string
  value: string
}

export function LifecycleNewForm({
  open,
  onOpenChange,
  bucketName,
  standardAvailable,
  hourlyConfig,
  adminLifecycle,
  saveRule,
  onSuccess,
}: LifecycleNewFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const {
    putBucketLifecycleConfiguration,
    getBucketVersioning,
    getBucketLifecycleConfiguration,
    putBucketHourlyLifecycle,
  } = useBucket()
  const { checkCapability } = usePermissions()
  const { listTiers } = useTiers()

  const [activeTab, setActiveTab] = useState<"expire" | "transition">("expire")
  const [versionType, setVersionType] = useState("current")
  const [days, setDays] = useState<number | "">(1)
  const [hours, setHours] = useState(1)
  const [expirationUnit, setExpirationUnit] = useState<"days" | "hours">("days")
  const [storageType, setStorageType] = useState("")
  const [prefix, setPrefix] = useState("")
  const [expiredDeleteMark, setExpiredDeleteMark] = useState(false)
  const [tags, setTags] = useState<Tag[]>([{ key: "", value: "" }])
  const [tiers, setTiers] = useState<Array<{ label: string; value: string; type: string }>>([])
  const [tierPageToken, setTierPageToken] = useState<string>()
  const tierReadVersion = useRef(0)
  const [tiersLoading, setTiersLoading] = useState(false)
  const [tiersError, setTiersError] = useState("")
  const [tiersReloadVersion, setTiersReloadVersion] = useState(0)
  const [versioningMode, setVersioningMode] = useState<BucketVersioningMode>("unversioned")
  const [versioningLoading, setVersioningLoading] = useState(false)
  const [versioningError, setVersioningError] = useState("")
  const [versioningReloadVersion, setVersioningReloadVersion] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [saveError, setSaveError] = useState("")
  const [fieldErrors, setFieldErrors] = useState<{
    days?: string
    storageType?: string
    tags?: string
    deleteMarker?: string
  }>({})

  const hasVersionHistory = versioningMode !== "unversioned"
  const hourlyExpiration = activeTab === "expire" && versionType === "current" && expirationUnit === "hours"
  const sourceAvailable = hourlyExpiration ? !!hourlyConfig : standardAvailable
  const waitingForVersioning = !hourlyExpiration && (versioningLoading || Boolean(versioningError))

  const versionOptions = useMemo(
    () => [
      { label: t("Current Version"), value: "current" },
      { label: t("Non-current Version"), value: "non-current" },
    ],
    [t],
  )

  const loadTiers = useCallback(async () => {
    const read = ++tierReadVersion.current
    setTierPageToken(undefined)
    if (adminLifecycle) {
      const rows = new Map(
        [...adminLifecycle.tiers, ...adminLifecycle.referencedTiers].map(({ name, provider }) => [
          name,
          { label: name, value: name, type: provider },
        ]),
      )
      setTiers([...rows.values()])
      setTierPageToken(adminLifecycle.nextTiers ? adminLifecycle.nextTierPageToken : undefined)
      setTiersLoading(false)
      setTiersError(adminLifecycle.sections.tiers.state === "AVAILABLE" ? "" : t("Unable to load storage tiers."))
      return
    }
    setTiersLoading(true)
    setTiersError("")
    try {
      const res = await listTiers({ suppress403Redirect: true })
      if (res && read === tierReadVersion.current) {
        const tierOptions = res.map((item: TierRow) => {
          const config = item[item.type] as { name?: string } | undefined
          return {
            label: config?.name ?? "",
            value: config?.name ?? "",
            type: item.type,
          }
        })
        setTiers(tierOptions)
      }
    } catch {
      if (read !== tierReadVersion.current) return
      setTiers([])
      setTiersError(t("Unable to load storage tiers."))
    } finally {
      if (read === tierReadVersion.current) setTiersLoading(false)
    }
  }, [adminLifecycle, listTiers, t])

  const loadMoreTiers = async () => {
    if (!adminLifecycle?.nextTiers || !tierPageToken || tiersLoading) return
    const read = ++tierReadVersion.current
    setTiersLoading(true)
    try {
      const page = await adminLifecycle.nextTiers(tierPageToken)
      if (read !== tierReadVersion.current) return
      setTiers((current) => {
        const rows = new Map(current.map((row) => [row.value, row]))
        for (const { name, provider } of page.tiers) rows.set(name, { label: name, value: name, type: provider })
        return [...rows.values()]
      })
      setTierPageToken(page.nextPageToken)
    } catch {
      if (read === tierReadVersion.current) setTiersError(t("Unable to load storage tiers."))
    } finally {
      if (read === tierReadVersion.current) setTiersLoading(false)
    }
  }

  const loadVersioningStatus = useCallback(async () => {
    if (!bucketName) {
      setVersioningMode("unversioned")
      return
    }
    if (adminLifecycle) {
      const state = adminLifecycle.sections.versioning.state
      const status =
        adminLifecycle.versioning === "ENABLED"
          ? "Enabled"
          : adminLifecycle.versioning === "SUSPENDED"
            ? "Suspended"
            : undefined
      setVersioningMode(getBucketVersioningMode(status))
      setVersioningLoading(false)
      setVersioningError(
        state === "AVAILABLE" || state === "NOT_CONFIGURED" ? "" : t("Unable to load versioning status."),
      )
      return
    }
    setVersioningLoading(true)
    setVersioningError("")
    try {
      const resp = await getBucketVersioning(bucketName)
      setVersioningMode(getBucketVersioningMode(resp.Status))
    } catch {
      setVersioningMode("unversioned")
      setVersioningError(t("Unable to load versioning status."))
    } finally {
      setVersioningLoading(false)
    }
  }, [adminLifecycle, bucketName, getBucketVersioning, t])

  useEffect(() => {
    if (open && standardAvailable) void loadVersioningStatus()
  }, [open, standardAvailable, loadVersioningStatus, versioningReloadVersion])

  useEffect(() => {
    if (open && standardAvailable && activeTab === "transition") void loadTiers()
    return () => {
      tierReadVersion.current += 1
    }
  }, [open, standardAvailable, activeTab, loadTiers, tiersReloadVersion])

  useEffect(() => {
    if (!hasVersionHistory) {
      setVersionType("current")
      setExpiredDeleteMark(false)
    }
  }, [hasVersionHistory])

  const resetForm = useEffectEvent(() => {
    setActiveTab("expire")
    setVersionType("current")
    setDays(1)
    setHours(1)
    setExpirationUnit(standardAvailable ? "days" : "hours")
    setStorageType("")
    setPrefix("")
    setExpiredDeleteMark(false)
    setTags([{ key: "", value: "" }])
    setSaveError("")
    setFieldErrors({})
  })

  const selectedTierType = tiers.find((tier) => tier.value === storageType)?.type

  useEffect(() => {
    if (open) resetForm()
  }, [open])

  const addTag = () => {
    setTags((prev) => [...prev, { key: "", value: "" }])
  }

  const removeTag = (index: number) => {
    if (tags.length === 1) return
    setTags((prev) => prev.filter((_, i) => i !== index))
    setFieldErrors((current) => ({ ...current, tags: undefined, deleteMarker: undefined }))
  }

  const updateTag = (index: number, field: "key" | "value", value: string) => {
    setTags((prev) => prev.map((tag, i) => (i === index ? { ...tag, [field]: value } : tag)))
    setFieldErrors((current) => ({ ...current, tags: undefined, deleteMarker: undefined }))
  }

  const validate = () => {
    const errors: typeof fieldErrors = {}
    if (hourlyExpiration && !isPositiveLifecycleHours(hours)) {
      errors.days = t("Enter a whole number of hours from 1 to {max}.", { max: MAX_LIFECYCLE_HOURS })
    } else if (
      !hourlyExpiration &&
      !isValidLifecycleDays({
        tab: activeTab,
        versionType,
        days,
        expiredDeleteMark,
      })
    ) {
      errors.days = t("Please enter valid days")
    }
    if (activeTab === "transition" && !storageType) {
      errors.storageType = t("Please select storage type")
    }

    const incompleteTagIndex = findIncompleteLifecycleTag(tags)
    if (incompleteTagIndex >= 0) {
      errors.tags = tags[incompleteTagIndex].key.trim() ? t("Please enter tag value") : t("Please enter key name")
    }
    if (!hourlyExpiration && activeTab === "expire" && expiredDeleteMark && hasCompleteLifecycleTags(tags)) {
      errors.deleteMarker = `${t("Delete Marker Handling")}: ${t("Tags")} ${t("Unsupported")}`
    } else if (
      saveRule &&
      !hourlyExpiration &&
      activeTab === "expire" &&
      versionType === "current" &&
      expiredDeleteMark &&
      typeof days === "number" &&
      days > 0
    ) {
      errors.deleteMarker = t("Save current version expiration and delete marker cleanup as separate rules.")
    }

    setFieldErrors(errors)
    const firstErrorId = errors.days
      ? activeTab === "transition"
        ? "lifecycle-transition-days"
        : "lifecycle-expire-days"
      : errors.storageType
        ? "lifecycle-storage-type"
        : errors.tags && incompleteTagIndex >= 0
          ? tags[incompleteTagIndex].key.trim()
            ? `lifecycle-${activeTab}-tag-value-${incompleteTagIndex}`
            : `lifecycle-${activeTab}-tag-key-${incompleteTagIndex}`
          : errors.deleteMarker
            ? "lifecycle-expired-delete-marker"
            : null
    if (firstErrorId) {
      const field = document.getElementById(firstErrorId)
      let disclosure = field?.closest("details")
      while (disclosure) {
        disclosure.open = true
        disclosure = disclosure.parentElement?.closest("details")
      }
      field?.focus()
    }
    return !firstErrorId
  }

  const handleSave = async () => {
    if (submitting || !sourceAvailable) return
    if (waitingForVersioning || (activeTab === "transition" && (tiersLoading || tiersError))) return
    if (!validate()) return
    if (!bucketName) {
      message.error(t("Bucket name is required"))
      return
    }
    setSubmitting(true)
    setSaveError("")
    let resultUncertain = false
    try {
      if (hourlyExpiration) {
        if (!hourlyConfig) throw new Error(t("Hourly lifecycle rules unavailable"))
        if (hourlyConfig.rules.length >= MAX_LIFECYCLE_RULES) {
          throw new Error(t("Lifecycle configuration cannot contain more than 1000 rules."))
        }
        const completeTags = tags.filter((tag) => tag.key.trim() && tag.value.trim())
        const rule = {
          id: `${randomUUID()}-expiration`,
          status: "Enabled" as const,
          hours,
          filter: { ...(prefix ? { prefix } : {}), ...(completeTags.length > 0 ? { tags: completeTags } : {}) },
        }
        if (saveRule) {
          const etag = adminLifecycle?.sections.hourly.etag
          if (!etag) throw new Error(t("Configuration changed. Refresh and try again."))
          resultUncertain = true
          await saveRule({ kind: "HOURLY", intent: "CREATE", etag, rule })
        } else {
          if (!(await checkCapability("bucket.lifecycle.edit", { bucket: bucketName })))
            throw new Error(t("Permission required"))
          await putBucketHourlyLifecycle(bucketName, hourlyConfig.revision, [...hourlyConfig.rules, rule])
        }
      } else {
        const filter = buildLifecycleFilter(prefix, tags)
        const baseId = randomUUID()
        const baseRule: LifecycleRule = {
          ID: baseId,
          Status: "Enabled",
          Filter: filter,
        }

        const daysValue = days === "" ? 0 : Number(days)
        let newRules: LifecycleRule[]

        if (activeTab === "expire") {
          if (versionType === "non-current") {
            newRules = [buildNoncurrentVersionExpirationRule(baseId, daysValue, filter, expiredDeleteMark)]
          } else {
            newRules = buildCurrentVersionExpirationRules(baseId, daysValue, filter, expiredDeleteMark)
          }
        } else {
          if (versionType === "non-current") {
            baseRule.NoncurrentVersionTransitions = [{ NoncurrentDays: daysValue, StorageClass: storageType }]
          } else {
            baseRule.Transitions = [{ Days: daysValue, StorageClass: storageType }]
          }
          newRules = [baseRule]
        }

        if (saveRule) {
          const etag = adminLifecycle?.sections.standard.etag
          if (!etag) throw new Error(t("Configuration changed. Refresh and try again."))
          const [rule] = newRules
          if (newRules.length !== 1 || !rule) throw new Error(t("Failed to create rule"))
          resultUncertain = true
          await saveRule({ kind: "STANDARD", intent: "CREATE", etag, rule: newStandardAdminRule(rule) })
        } else {
          let currentConfig: { Rules?: unknown[] } | null = null
          try {
            currentConfig = await getBucketLifecycleConfiguration(bucketName)
          } catch (error) {
            if (!isMissingBucketConfiguration(error, "lifecycle")) throw error
          }
          const existingRules = currentConfig?.Rules ?? []
          if (existingRules.length + newRules.length > MAX_LIFECYCLE_RULES) {
            throw new Error(t("Lifecycle configuration cannot contain more than 1000 rules."))
          }
          const payload = { Rules: [...existingRules, ...newRules] }

          if (!(await checkCapability("bucket.lifecycle.edit", { bucket: bucketName })))
            throw new Error(t("Permission required"))
          await putBucketLifecycleConfiguration(bucketName, payload)
        }
      }
      message.success(t("Create Success"))
      if (!saveRule) onSuccess?.()
      onOpenChange(false)
    } catch (error) {
      const rejected = error as Error & { status?: number; reason?: string }
      const hourlyError = hourlyExpiration && !saveRule ? getHourlyLifecycleError(error) : "failed"
      let errorMessage = (error as Error).message || t("Failed to create rule")
      if (saveRule) {
        const conflict = rejected.status === 409 && rejected.reason === "ETAG_MISMATCH"
        errorMessage = t(
          conflict
            ? "Configuration changed. Refresh and try again."
            : rejected.status === 403
              ? "Permission required"
              : "Failed to create rule",
        )
        if (resultUncertain && (conflict || !rejected.status || rejected.status >= 500)) onSuccess?.()
      } else if (hourlyError === "conflict") {
        errorMessage = t("Configuration changed. Refresh and try again.")
        onSuccess?.()
      } else if (hourlyError === "unconfirmed") {
        errorMessage = t("This operation may have taken effect. Refresh its status without submitting it again.")
      } else if (hourlyError === "forbidden") {
        errorMessage = t("Permission required")
      } else if (hourlyError === "unavailable" || hourlyError === "unsupported") {
        errorMessage = t("Hourly lifecycle rules unavailable")
      }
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
      <DialogContent className="max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t("Add Lifecycle Rule")}</DialogTitle>
          <DialogDescription className="font-mono break-all">{bucketName}</DialogDescription>
        </DialogHeader>

        <form
          className="contents"
          noValidate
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
            {standardAvailable && versioningError ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Unable to load versioning status.")}</AlertTitle>
                <AlertDescription>{t("Refresh to try again.")}</AlertDescription>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    if (adminLifecycle) onSuccess?.()
                    else setVersioningReloadVersion((value) => value + 1)
                  }}
                >
                  {t("Refresh")}
                </Button>
              </Alert>
            ) : null}
            {tiersError && activeTab === "transition" ? (
              <Alert variant="destructive">
                <AlertTitle>{t("Unable to load storage tiers.")}</AlertTitle>
                <AlertDescription>{t("Refresh to try again.")}</AlertDescription>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    if (adminLifecycle) onSuccess?.()
                    else setTiersReloadVersion((value) => value + 1)
                  }}
                >
                  {t("Refresh")}
                </Button>
              </Alert>
            ) : null}
            <Tabs
              value={activeTab}
              onValueChange={(v) => setActiveTab(v as "expire" | "transition")}
              className="flex flex-col gap-4"
            >
              <TabsList className="justify-start overflow-x-auto overflow-y-hidden">
                <TabsTrigger value="expire">{t("Expiration")}</TabsTrigger>
                <TabsTrigger value="transition" disabled={!standardAvailable}>
                  {t("Transition")}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="expire" className="mt-0 space-y-6">
                <div className="space-y-4">
                  {standardAvailable && hasVersionHistory && (
                    <Field>
                      <FieldLabel>{t("Object Version")}</FieldLabel>
                      <FieldContent>
                        <Select value={versionType} onValueChange={(value) => setVersionType(value ?? "")}>
                          <SelectTrigger className="w-full" aria-label={t("Object Version")}>
                            <SelectValue>
                              {versionOptions.find((opt) => opt.value === versionType)?.label ?? null}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {versionOptions.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </FieldContent>
                    </Field>
                  )}

                  <Field>
                    <FieldLabel>{t("Time Cycle")}</FieldLabel>
                    <FieldDescription>{t("Set the time cycle for the rule")}</FieldDescription>
                    <FieldContent>
                      <div className="flex items-center gap-3">
                        <Input
                          id="lifecycle-expire-days"
                          name="lifecycle-expire-days"
                          type="number"
                          inputMode="numeric"
                          min={
                            !hourlyExpiration &&
                            activeTab === "expire" &&
                            versionType === "current" &&
                            expiredDeleteMark
                              ? 0
                              : 1
                          }
                          max={hourlyExpiration ? MAX_LIFECYCLE_HOURS : undefined}
                          aria-label={t(hourlyExpiration ? "Hours" : "Days")}
                          aria-invalid={Boolean(fieldErrors.days)}
                          aria-describedby={fieldErrors.days ? "lifecycle-expire-days-error" : undefined}
                          value={hourlyExpiration ? hours : days}
                          onChange={(e) => {
                            const raw = e.target.value.trim()
                            if (hourlyExpiration) setHours(Number(raw))
                            else setDays(raw === "" ? "" : Number(raw))
                            setFieldErrors((current) => ({ ...current, days: undefined }))
                          }}
                          className="w-32"
                          placeholder={t(hourlyExpiration ? "Hours" : "Days")}
                        />
                        {versionType === "current" && (hourlyConfig || hourlyExpiration) ? (
                          <Select
                            value={expirationUnit}
                            onValueChange={(value) => {
                              if (value !== "days" && value !== "hours") return
                              setExpirationUnit(value)
                              setFieldErrors((current) => ({ ...current, days: undefined, deleteMarker: undefined }))
                            }}
                          >
                            <SelectTrigger className="min-w-24" aria-label={t("Expiration unit")}>
                              <SelectValue>{t(hourlyExpiration ? "Hours" : "Days")}</SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="days" disabled={!standardAvailable}>
                                {t("Days")}
                              </SelectItem>
                              <SelectItem value="hours" disabled={!hourlyConfig}>
                                {t("Hours")}
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        ) : (
                          <span className="text-sm text-muted-foreground">{t("Days After")}</span>
                        )}
                      </div>
                    </FieldContent>
                    <FieldError id="lifecycle-expire-days-error">{fieldErrors.days}</FieldError>
                  </Field>
                </div>

                <details className="space-y-4">
                  <summary className="cursor-pointer text-sm font-medium text-primary">
                    {t("More Configurations")}
                  </summary>
                  <div className="mt-4 space-y-4">
                    <Field>
                      <FieldLabel htmlFor="lifecycle-expire-prefix">{t("Prefix")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="lifecycle-expire-prefix"
                          name="lifecycle-expire-prefix"
                          value={prefix}
                          onChange={(e) => setPrefix(e.target.value)}
                          autoComplete="off"
                          placeholder={t("Please enter prefix")}
                          spellCheck={false}
                        />
                      </FieldContent>
                    </Field>

                    <div className="space-y-3" aria-invalid={Boolean(fieldErrors.tags)}>
                      <div className="flex items-center justify-between">
                        <FieldLabel className="text-sm font-medium">{t("Tags")}</FieldLabel>
                        <Button type="button" variant="outline" size="sm" onClick={addTag} disabled={submitting}>
                          <RiAddLine className="size-4" aria-hidden />
                          {t("Add Tag")}
                        </Button>
                      </div>
                      {tags.length > 0 && (
                        <div className="space-y-3">
                          {tags.map((tag, index) => (
                            <div key={index} className="grid gap-2 md:grid-cols-2 md:items-center md:gap-4">
                              <Input
                                id={`lifecycle-expire-tag-key-${index}`}
                                name={`lifecycle-expire-tag-key-${index}`}
                                value={tag.key}
                                onChange={(e) => updateTag(index, "key", e.target.value)}
                                aria-label={`${t("Tag Name")} ${index + 1}`}
                                aria-invalid={
                                  Boolean(fieldErrors.tags) && Boolean(tag.key.trim()) !== Boolean(tag.value.trim())
                                }
                                aria-describedby={fieldErrors.tags ? "lifecycle-expire-tags-error" : undefined}
                                autoComplete="off"
                                placeholder={t("Tag Name")}
                                spellCheck={false}
                              />
                              <div className="flex items-center gap-2">
                                <Input
                                  id={`lifecycle-expire-tag-value-${index}`}
                                  name={`lifecycle-expire-tag-value-${index}`}
                                  value={tag.value}
                                  onChange={(e) => updateTag(index, "value", e.target.value)}
                                  aria-label={`${t("Tag Value")} ${index + 1}`}
                                  aria-invalid={
                                    Boolean(fieldErrors.tags) && Boolean(tag.key.trim()) !== Boolean(tag.value.trim())
                                  }
                                  aria-describedby={fieldErrors.tags ? "lifecycle-expire-tags-error" : undefined}
                                  autoComplete="off"
                                  placeholder={t("Tag Value")}
                                  className="flex-1"
                                  spellCheck={false}
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  className="text-destructive"
                                  disabled={tags.length === 1 || submitting}
                                  aria-label={`${t("Delete")} ${t("Tag Name")} ${index + 1}`}
                                  onClick={() => removeTag(index)}
                                >
                                  <RiDeleteBinLine className="size-4" aria-hidden />
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      <FieldError id="lifecycle-expire-tags-error">{fieldErrors.tags}</FieldError>
                    </div>
                  </div>
                </details>

                {hasVersionHistory && !hourlyExpiration && (
                  <details>
                    <summary className="cursor-pointer text-sm font-medium text-primary">
                      {t("Advanced Settings")}
                    </summary>
                    <Field className="mt-4">
                      <label
                        htmlFor="lifecycle-expired-delete-marker"
                        className="flex cursor-pointer items-start gap-3"
                      >
                        <Checkbox
                          id="lifecycle-expired-delete-marker"
                          name="lifecycle-expired-delete-marker"
                          checked={expiredDeleteMark}
                          aria-invalid={Boolean(fieldErrors.deleteMarker)}
                          aria-describedby={
                            fieldErrors.deleteMarker
                              ? "lifecycle-expired-delete-marker-description lifecycle-expired-delete-marker-error"
                              : "lifecycle-expired-delete-marker-description"
                          }
                          onCheckedChange={(checked) => {
                            setExpiredDeleteMark(checked === true)
                            setFieldErrors((current) => ({ ...current, deleteMarker: undefined }))
                          }}
                          className="mt-1"
                        />
                        <span>
                          <span className="block text-sm font-medium">{t("Delete Marker Handling")}</span>
                          <FieldDescription id="lifecycle-expired-delete-marker-description">
                            {t("If no versions remain, delete references to this object")}
                          </FieldDescription>
                        </span>
                      </label>
                      <FieldError id="lifecycle-expired-delete-marker-error">{fieldErrors.deleteMarker}</FieldError>
                    </Field>
                  </details>
                )}

                {hasVersionHistory && versionType === "current" ? (
                  <Alert>
                    <AlertTitle>{t("Warning")}</AlertTitle>
                    <AlertDescription>
                      {t(
                        "Current version expiration creates a delete marker. Configure non-current version expiration to permanently remove object data.",
                      )}
                    </AlertDescription>
                  </Alert>
                ) : null}

                {!hourlyExpiration &&
                activeTab === "expire" &&
                versionType === "current" &&
                expiredDeleteMark &&
                typeof days === "number" &&
                days >= 1 ? (
                  <p className="text-sm text-muted-foreground">{t("2 lifecycle rules will be created.")}</p>
                ) : null}
              </TabsContent>

              <TabsContent value="transition" className="mt-0 space-y-6">
                <div className="space-y-4">
                  {standardAvailable && hasVersionHistory && (
                    <Field>
                      <FieldLabel>{t("Object Version")}</FieldLabel>
                      <FieldContent>
                        <Select value={versionType} onValueChange={(value) => setVersionType(value ?? "")}>
                          <SelectTrigger className="w-full" aria-label={t("Object Version")}>
                            <SelectValue>
                              {versionOptions.find((opt) => opt.value === versionType)?.label ?? null}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectContent>
                            {versionOptions.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </FieldContent>
                    </Field>
                  )}

                  <Field>
                    <FieldLabel>{t("Time Cycle")}</FieldLabel>
                    <FieldContent>
                      <div className="flex items-center gap-3">
                        <Input
                          id="lifecycle-transition-days"
                          name="lifecycle-transition-days"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          aria-label={t("Days")}
                          aria-invalid={Boolean(fieldErrors.days)}
                          aria-describedby={fieldErrors.days ? "lifecycle-transition-days-error" : undefined}
                          value={days}
                          onChange={(e) => {
                            const raw = e.target.value.trim()
                            setDays(raw === "" ? "" : Number(raw))
                            setFieldErrors((current) => ({ ...current, days: undefined }))
                          }}
                          className="w-32"
                          placeholder={t("Days")}
                        />
                        <span className="text-sm text-muted-foreground">{t("Days After")}</span>
                      </div>
                    </FieldContent>
                    <FieldError id="lifecycle-transition-days-error">{fieldErrors.days}</FieldError>
                  </Field>

                  <Field>
                    <FieldLabel>{t("Storage Type")}</FieldLabel>
                    <FieldContent>
                      <Select
                        value={storageType}
                        onValueChange={(value) => {
                          setStorageType(value ?? "")
                          setFieldErrors((current) => ({ ...current, storageType: undefined }))
                        }}
                      >
                        <SelectTrigger
                          id="lifecycle-storage-type"
                          className="w-full"
                          aria-label={t("Storage Type")}
                          aria-invalid={Boolean(fieldErrors.storageType)}
                          aria-describedby={fieldErrors.storageType ? "lifecycle-storage-type-error" : undefined}
                          disabled={tiersLoading || Boolean(tiersError)}
                        >
                          <SelectValue placeholder={t("Please select storage type")} />
                        </SelectTrigger>
                        <SelectContent>
                          {tiers.map((tier) => (
                            <SelectItem key={tier.value} value={tier.value}>
                              {tier.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </FieldContent>
                    {tiersLoading ? <FieldDescription>{t("Loading")}</FieldDescription> : null}
                    {tierPageToken && !tiersError ? (
                      <Button type="button" variant="outline" size="sm" onClick={loadMoreTiers} disabled={tiersLoading}>
                        {t("Load more")}
                      </Button>
                    ) : null}
                    <FieldError id="lifecycle-storage-type-error">{fieldErrors.storageType}</FieldError>
                  </Field>
                  {selectedTierType === "wasabi" ? (
                    <Alert>
                      <AlertTitle>{t("Wasabi lifecycle requirements")}</AlertTitle>
                      <AlertDescription>
                        <ul className="list-disc ps-4">
                          <li>{t("The remote Wasabi bucket must never have had Versioning enabled.")}</li>
                          <li>{t("Compliance or Object Lock retention may prevent deletion.")}</li>
                          <li>{t("Early expiry may still incur minimum storage duration charges.")}</li>
                        </ul>
                      </AlertDescription>
                    </Alert>
                  ) : null}
                </div>

                <details className="space-y-4">
                  <summary className="cursor-pointer text-sm font-medium text-primary">
                    {t("More Configurations")}
                  </summary>
                  <div className="mt-4 space-y-4">
                    <Field>
                      <FieldLabel htmlFor="lifecycle-transition-prefix">{t("Prefix")}</FieldLabel>
                      <FieldContent>
                        <Input
                          id="lifecycle-transition-prefix"
                          name="lifecycle-transition-prefix"
                          value={prefix}
                          onChange={(e) => setPrefix(e.target.value)}
                          autoComplete="off"
                          placeholder={t("Please enter prefix")}
                          spellCheck={false}
                        />
                      </FieldContent>
                    </Field>

                    <div className="space-y-3" aria-invalid={Boolean(fieldErrors.tags)}>
                      <div className="flex items-center justify-between">
                        <FieldLabel className="text-sm font-medium">{t("Tags")}</FieldLabel>
                        <Button type="button" variant="outline" size="sm" onClick={addTag} disabled={submitting}>
                          <RiAddLine className="size-4" aria-hidden />
                          {t("Add Tag")}
                        </Button>
                      </div>
                      {tags.length > 0 && (
                        <div className="space-y-3">
                          {tags.map((tag, index) => (
                            <div key={index} className="grid gap-2 border p-3 md:grid-cols-2 md:items-center md:gap-4">
                              <Input
                                id={`lifecycle-transition-tag-key-${index}`}
                                name={`lifecycle-transition-tag-key-${index}`}
                                value={tag.key}
                                onChange={(e) => updateTag(index, "key", e.target.value)}
                                aria-label={`${t("Tag Name")} ${index + 1}`}
                                aria-invalid={
                                  Boolean(fieldErrors.tags) && Boolean(tag.key.trim()) !== Boolean(tag.value.trim())
                                }
                                aria-describedby={fieldErrors.tags ? "lifecycle-transition-tags-error" : undefined}
                                autoComplete="off"
                                placeholder={t("Tag Name")}
                                spellCheck={false}
                              />
                              <div className="flex items-center gap-2">
                                <Input
                                  id={`lifecycle-transition-tag-value-${index}`}
                                  name={`lifecycle-transition-tag-value-${index}`}
                                  value={tag.value}
                                  onChange={(e) => updateTag(index, "value", e.target.value)}
                                  aria-label={`${t("Tag Value")} ${index + 1}`}
                                  aria-invalid={
                                    Boolean(fieldErrors.tags) && Boolean(tag.key.trim()) !== Boolean(tag.value.trim())
                                  }
                                  aria-describedby={fieldErrors.tags ? "lifecycle-transition-tags-error" : undefined}
                                  autoComplete="off"
                                  placeholder={t("Tag Value")}
                                  className="flex-1"
                                  spellCheck={false}
                                />
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-sm"
                                  className="text-destructive"
                                  disabled={tags.length === 1 || submitting}
                                  aria-label={`${t("Delete")} ${t("Tag Name")} ${index + 1}`}
                                  onClick={() => removeTag(index)}
                                >
                                  <RiDeleteBinLine className="size-4" aria-hidden />
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                      <FieldError id="lifecycle-transition-tags-error">{fieldErrors.tags}</FieldError>
                    </div>
                  </div>
                </details>
              </TabsContent>
            </Tabs>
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
            <Button
              type="submit"
              className="w-full sm:w-auto"
              disabled={
                submitting ||
                waitingForVersioning ||
                !sourceAvailable ||
                (activeTab === "transition" && (tiersLoading || Boolean(tiersError)))
              }
            >
              {submitting ? t("Saving…") : t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
