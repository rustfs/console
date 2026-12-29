"use client"

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { RiArrowDownSLine, RiSave3Line, RiSpeedLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useMessage } from "@/lib/feedback/message"
import { formatStatusDuration } from "@/lib/performance-data"
import {
  MAX_SCANNER_WALKERS_PER_DISK,
  SCANNER_SPEED_PROFILES,
  reconcileScannerConfigDraft,
  scannerConfigDraft,
  scannerConfigEnvKey,
  scannerConfigFieldSource,
  scannerConfigUpdate,
  scannerErrorMessage,
  validateScannerConfigDraft,
  type ScannerConfigDraft,
  type ScannerConfigField,
  type ScannerConfigSnapshot,
  type ScannerConfigSource,
  type ScannerConfigUpdatePayload,
} from "@/lib/scanner"

const ADVANCED_FIELDS: ScannerConfigField[] = [
  "max_concurrent_set_scans",
  "max_concurrent_disk_scans",
  "walkers_per_disk",
  "disk_io_budget_iops",
  "disk_io_budget_bytes_per_sec",
]

function fieldId(field: ScannerConfigField) {
  return `scanner-field-${field}`
}

function fieldErrorId(field: ScannerConfigField) {
  return `${fieldId(field)}-error`
}

function fieldHelpId(field: ScannerConfigField) {
  return `${fieldId(field)}-help`
}

function fieldEnvId(field: ScannerConfigField) {
  return `${fieldId(field)}-env`
}

function sourceLabel(source: ScannerConfigSource, t: (key: string) => string) {
  if (source === "env") return t("Environment")
  if (source === "config" || source === "scanner_compat_config") return t("Configured")
  if (source === "default") return t("Default")
  return t("Unknown")
}

export function ScannerSpeedControls({
  config,
  saving,
  stale = false,
  onSave,
}: {
  config: ScannerConfigSnapshot
  saving: boolean
  stale?: boolean
  onSave: (update: ScannerConfigUpdatePayload) => Promise<ScannerConfigSnapshot>
}) {
  const { t, i18n } = useTranslation()
  const message = useMessage()
  const locale = i18n.resolvedLanguage
  const [draft, setDraft] = useState<ScannerConfigDraft>(() => scannerConfigDraft(config))
  const [serverError, setServerError] = useState<string | null>(null)
  const [submitted, setSubmitted] = useState(false)
  const advancedRef = useRef<HTMLDetailsElement>(null)
  const previousConfigRef = useRef(config)
  const draftRef = useRef(draft)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    draftRef.current = draft
  }, [draft])

  useEffect(() => {
    const next = reconcileScannerConfigDraft(previousConfigRef.current, config, draftRef.current)
    previousConfigRef.current = config
    setServerError(null)
    if (JSON.stringify(next) !== JSON.stringify(draftRef.current)) {
      draftRef.current = next
      setDraft(next)
    }
  }, [config])

  const validationErrors = useMemo(() => validateScannerConfigDraft(draft, config), [config, draft])
  const update = useMemo(() => scannerConfigUpdate(config, draft), [config, draft])
  const baseline = useMemo(() => scannerConfigDraft(config), [config])
  const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
  const disabled = !config.canUpdate || saving || stale
  const selectedProfile = SCANNER_SPEED_PROFILES.find((profile) => profile.id === draft.speed)
  const visibleErrors = submitted ? validationErrors : {}

  const change = <K extends keyof ScannerConfigDraft>(field: K, value: ScannerConfigDraft[K]) => {
    setDraft((current) => ({ ...current, [field]: value }))
    setServerError(null)
  }

  const focusField = (field: ScannerConfigField) => {
    if (field === "speed") {
      document.querySelector<HTMLElement>("#scanner-speed-group [data-slot='toggle-group-item']")?.focus()
      return
    }
    document.getElementById(fieldId(field))?.focus()
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitted(true)
    setServerError(null)
    const errors = validateScannerConfigDraft(draft, config)
    const invalidFields = Object.keys(errors) as ScannerConfigField[]
    if (invalidFields.length > 0) {
      if (
        advancedRef.current &&
        !advancedRef.current.open &&
        invalidFields.some((field) => ADVANCED_FIELDS.includes(field))
      ) {
        advancedRef.current.open = true
      }
      window.requestAnimationFrame(() => focusField(invalidFields[0]))
      return
    }
    if (disabled) return
    if (!update) {
      setDraft(scannerConfigDraft(config))
      setSubmitted(false)
      return
    }
    try {
      const saved = await onSave(update)
      if (!mountedRef.current) return
      const next = scannerConfigDraft(saved)
      draftRef.current = next
      previousConfigRef.current = saved
      setDraft(next)
      setSubmitted(false)
      message.success(t("Scanner settings saved"))
    } catch (error) {
      if (!mountedRef.current) return
      const message = scannerErrorMessage(error instanceof Error ? error.message : undefined, t)
      setServerError(message || t("Failed to save scanner settings"))
    }
  }

  const discard = () => {
    const next = scannerConfigDraft(config)
    draftRef.current = next
    setDraft(next)
    setSubmitted(false)
    setServerError(null)
  }

  const sourceBadge = (field: ScannerConfigField) => {
    const source = scannerConfigFieldSource(config, field)
    return <Badge variant={source === "env" ? "secondary" : "outline"}>{sourceLabel(source, t)}</Badge>
  }

  const envDescription = (field: ScannerConfigField) => {
    if (scannerConfigFieldSource(config, field) !== "env") return null
    return (
      <FieldDescription id={fieldEnvId(field)} className="wrap-anywhere">
        {t("Controlled by {envKey}", { envKey: scannerConfigEnvKey(config, field) })}
      </FieldDescription>
    )
  }

  const fieldError = (field: ScannerConfigField) => {
    const error = visibleErrors[field]
    return error ? <FieldError id={fieldErrorId(field)}>{t(error)}</FieldError> : null
  }

  const describedBy = (field: ScannerConfigField) =>
    [
      scannerConfigFieldSource(config, field) === "env" ? fieldEnvId(field) : undefined,
      fieldHelpId(field),
      visibleErrors[field] ? fieldErrorId(field) : undefined,
    ]
      .filter(Boolean)
      .join(" ")

  return (
    <section aria-labelledby="scanner-speed-heading" className="min-w-0 border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <RiSpeedLine aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <h2 id="scanner-speed-heading" className="text-base font-semibold">
          {t("Scanner speed")}
        </h2>
        {!config.canUpdate ? <Badge variant="outline">{t("Read-only")}</Badge> : null}
      </div>
      <p className="mt-2 max-w-prose text-sm text-muted-foreground">
        {t("Changes apply without restarting RustFS and are saved for this deployment.")}
      </p>

      {!config.canUpdate ? (
        <Alert className="mt-4">
          <AlertTitle>{t("Read-only")}</AlertTitle>
          <AlertDescription>{t("You do not have permission to update scanner settings.")}</AlertDescription>
        </Alert>
      ) : null}

      <form onSubmit={handleSubmit} noValidate className="mt-5 space-y-5">
        <Field data-invalid={visibleErrors.speed ? true : undefined}>
          <div className="flex flex-wrap items-center gap-2">
            <FieldLabel id="scanner-speed-label">{t("Speed profile")}</FieldLabel>
            {sourceBadge("speed")}
          </div>
          {envDescription("speed")}
          <ToggleGroup
            id="scanner-speed-group"
            variant="outline"
            className="flex-wrap"
            aria-labelledby="scanner-speed-label"
            aria-describedby={[describedBy("speed"), "scanner-speed-interval"].filter(Boolean).join(" ")}
            value={[draft.speed]}
            disabled={disabled || scannerConfigFieldSource(config, "speed") === "env"}
            onValueChange={([next]) => {
              if (next) change("speed", next)
            }}
          >
            {SCANNER_SPEED_PROFILES.map((profile) => (
              <ToggleGroupItem key={profile.id} value={profile.id} className="min-h-11 sm:min-h-0">
                {t(profile.labelKey)}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <FieldDescription id={fieldHelpId("speed")}>
            {t(selectedProfile?.descriptionKey ?? "Choose a scanner speed profile.")}
          </FieldDescription>
          <FieldDescription id="scanner-speed-interval">
            {t("Effective cycle interval: {interval}", {
              interval: formatStatusDuration(config.cycleIntervalSeconds.value, locale) ?? t("Unknown"),
            })}
          </FieldDescription>
          {fieldError("speed")}
        </Field>

        <details ref={advancedRef} className="group border-t pt-4">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
            <span>{t("Advanced settings")}</span>
            <RiArrowDownSLine
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
            />
          </summary>
          <div className="mt-4 grid gap-5 sm:grid-cols-2">
            <Field data-invalid={visibleErrors.disk_io_budget_iops ? true : undefined}>
              <div className="flex flex-wrap items-center gap-2">
                <FieldLabel htmlFor={fieldId("disk_io_budget_iops")}>{t("Disk IOPS budget")}</FieldLabel>
                {sourceBadge("disk_io_budget_iops")}
              </div>
              <Input
                id={fieldId("disk_io_budget_iops")}
                name="disk_io_budget_iops"
                value={draft.disk_io_budget_iops}
                onChange={(event) => change("disk_io_budget_iops", event.target.value)}
                disabled={disabled || scannerConfigFieldSource(config, "disk_io_budget_iops") === "env"}
                aria-invalid={visibleErrors.disk_io_budget_iops ? true : undefined}
                aria-describedby={describedBy("disk_io_budget_iops")}
                autoComplete="off"
                spellCheck={false}
                placeholder="auto"
              />
              {envDescription("disk_io_budget_iops")}
              <FieldDescription id={fieldHelpId("disk_io_budget_iops")}>
                {t("Use auto, off, or a non-negative integer for IOPS.")}
              </FieldDescription>
              {fieldError("disk_io_budget_iops")}
            </Field>

            <Field data-invalid={visibleErrors.disk_io_budget_bytes_per_sec ? true : undefined}>
              <div className="flex flex-wrap items-center gap-2">
                <FieldLabel htmlFor={fieldId("disk_io_budget_bytes_per_sec")}>{t("Disk bandwidth budget")}</FieldLabel>
                {sourceBadge("disk_io_budget_bytes_per_sec")}
              </div>
              <Input
                id={fieldId("disk_io_budget_bytes_per_sec")}
                name="disk_io_budget_bytes_per_sec"
                value={draft.disk_io_budget_bytes_per_sec}
                onChange={(event) => change("disk_io_budget_bytes_per_sec", event.target.value)}
                disabled={disabled || scannerConfigFieldSource(config, "disk_io_budget_bytes_per_sec") === "env"}
                aria-invalid={visibleErrors.disk_io_budget_bytes_per_sec ? true : undefined}
                aria-describedby={describedBy("disk_io_budget_bytes_per_sec")}
                autoComplete="off"
                spellCheck={false}
                placeholder="auto"
              />
              {envDescription("disk_io_budget_bytes_per_sec")}
              <FieldDescription id={fieldHelpId("disk_io_budget_bytes_per_sec")}>
                {t("Use auto, off, or a non-negative integer for bytes/s.")}
              </FieldDescription>
              {fieldError("disk_io_budget_bytes_per_sec")}
            </Field>

            <Field data-invalid={visibleErrors.max_concurrent_set_scans ? true : undefined}>
              <div className="flex flex-wrap items-center gap-2">
                <FieldLabel htmlFor={fieldId("max_concurrent_set_scans")}>{t("Concurrent set scans")}</FieldLabel>
                {sourceBadge("max_concurrent_set_scans")}
              </div>
              <Input
                id={fieldId("max_concurrent_set_scans")}
                name="max_concurrent_set_scans"
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                autoComplete="off"
                value={draft.max_concurrent_set_scans}
                onChange={(event) => change("max_concurrent_set_scans", event.target.value)}
                disabled={disabled || scannerConfigFieldSource(config, "max_concurrent_set_scans") === "env"}
                aria-invalid={visibleErrors.max_concurrent_set_scans ? true : undefined}
                aria-describedby={describedBy("max_concurrent_set_scans")}
              />
              {envDescription("max_concurrent_set_scans")}
              <FieldDescription id={fieldHelpId("max_concurrent_set_scans")}>
                {t("0 uses the topology default.")}
              </FieldDescription>
              {fieldError("max_concurrent_set_scans")}
            </Field>

            <Field data-invalid={visibleErrors.max_concurrent_disk_scans ? true : undefined}>
              <div className="flex flex-wrap items-center gap-2">
                <FieldLabel htmlFor={fieldId("max_concurrent_disk_scans")}>{t("Concurrent disk scans")}</FieldLabel>
                {sourceBadge("max_concurrent_disk_scans")}
              </div>
              <Input
                id={fieldId("max_concurrent_disk_scans")}
                name="max_concurrent_disk_scans"
                type="number"
                min={0}
                step={1}
                inputMode="numeric"
                autoComplete="off"
                value={draft.max_concurrent_disk_scans}
                onChange={(event) => change("max_concurrent_disk_scans", event.target.value)}
                disabled={disabled || scannerConfigFieldSource(config, "max_concurrent_disk_scans") === "env"}
                aria-invalid={visibleErrors.max_concurrent_disk_scans ? true : undefined}
                aria-describedby={describedBy("max_concurrent_disk_scans")}
              />
              {envDescription("max_concurrent_disk_scans")}
              <FieldDescription id={fieldHelpId("max_concurrent_disk_scans")}>
                {t("0 uses the walker-count-derived default.")}
              </FieldDescription>
              {fieldError("max_concurrent_disk_scans")}
            </Field>

            <Field data-invalid={visibleErrors.walkers_per_disk ? true : undefined}>
              <div className="flex flex-wrap items-center gap-2">
                <FieldLabel htmlFor={fieldId("walkers_per_disk")}>{t("Walkers per disk")}</FieldLabel>
                {sourceBadge("walkers_per_disk")}
              </div>
              <Input
                id={fieldId("walkers_per_disk")}
                name="walkers_per_disk"
                type="number"
                min={1}
                max={MAX_SCANNER_WALKERS_PER_DISK}
                step={1}
                inputMode="numeric"
                autoComplete="off"
                value={draft.walkers_per_disk}
                onChange={(event) => change("walkers_per_disk", event.target.value)}
                disabled={disabled || scannerConfigFieldSource(config, "walkers_per_disk") === "env"}
                aria-invalid={visibleErrors.walkers_per_disk ? true : undefined}
                aria-describedby={describedBy("walkers_per_disk")}
              />
              {envDescription("walkers_per_disk")}
              <FieldDescription id={fieldHelpId("walkers_per_disk")}>
                {t("1 to 16 walkers share each local disk's scanner budget.")}
              </FieldDescription>
              {fieldError("walkers_per_disk")}
            </Field>
          </div>
        </details>

        {serverError ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>{t("Failed to save scanner settings")}</AlertTitle>
            <AlertDescription>{serverError}</AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          <Button
            type="button"
            variant="outline"
            className="min-h-11 sm:min-h-0"
            onClick={discard}
            disabled={!dirty || saving}
          >
            {t("Discard changes")}
          </Button>
          <Button type="submit" className="min-h-11 sm:min-h-0" disabled={disabled || !dirty}>
            <RiSave3Line aria-hidden />
            {saving ? t("Saving…") : t("Save")}
          </Button>
        </div>
      </form>
    </section>
  )
}
