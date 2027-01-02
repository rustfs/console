"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import Image from "next/image"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { useEventTarget } from "@/hooks/use-event-target"
import type { TargetChanges } from "@/lib/admin-targets"
import type { TargetSummary } from "@/lib/event-target-api"
import {
  AUDIT_TARGET_TYPE_OPTIONS,
  AUDIT_TARGET_CONFIG_OPTIONS,
  AUDIT_TARGET_TYPE_MAPPING,
} from "@/lib/audit-target-config"
import {
  EVENT_TARGET_CONFIG_OPTIONS,
  EVENT_TARGET_TYPE_MAPPING,
  EVENT_TARGET_TYPE_OPTIONS,
  type EventTargetType,
} from "@/lib/events-target-config"
import { useMessage } from "@/lib/feedback/message"
import { buildRoute } from "@/lib/routes"
import { buildTargetKeyValues, getTargetNameError, isTargetSecret, targetErrorMessage } from "@/lib/target-form"

export interface TargetFormProps {
  changes?: TargetChanges
  editing?: TargetSummary
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
}

export function EventsTargetNewForm(props: TargetFormProps) {
  const { updateEventTarget } = useEventTarget()
  return <TargetForm {...props} saveLegacy={updateEventTarget} />
}

export function TargetForm({
  open,
  onOpenChange,
  onSuccess,
  changes,
  editing,
  saveLegacy,
  audit = false,
}: TargetFormProps & {
  audit?: boolean
  saveLegacy: ReturnType<typeof useEventTarget>["updateEventTarget"]
}) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:SetBucketTarget" }])
  const canManageAction = canAction("admin:SetBucketTarget")
  const types = audit ? AUDIT_TARGET_TYPE_OPTIONS : EVENT_TARGET_TYPE_OPTIONS
  const options = audit ? AUDIT_TARGET_CONFIG_OPTIONS : EVENT_TARGET_CONFIG_OPTIONS
  const mapping = audit ? AUDIT_TARGET_TYPE_MAPPING : EVENT_TARGET_TYPE_MAPPING
  const initialType = types.find((option) => option.value.toLowerCase() === editing?.service)?.value
  const prefix = audit ? "audit-" : ""
  const [clear, setClear] = React.useState<Record<string, boolean>>({})
  const [enabled, setEnabled] = React.useState(editing?.status === "enable")
  const [failure, setFailure] = React.useState("")

  const [type, setType] = React.useState<EventTargetType | "">(initialType ?? "")
  const [name, setName] = React.useState(editing?.account_id ?? "")
  const [config, setConfig] = React.useState<Record<string, string | number>>({})
  const [nameError, setNameError] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)

  const currentConfigOptions = type ? (options[type] ?? []) : []
  const selectedOption = types.find((o) => o.value === type)

  const resetForm = React.useCallback(() => {
    setType(initialType ?? "")
    setName(editing?.account_id ?? "")
    setClear({})
    setEnabled(editing?.status === "enable")
    setFailure("")
    setConfig({})
    setNameError("")
  }, [initialType, editing])

  React.useEffect(() => {
    if (open) {
      resetForm()
    }
  }, [open, resetForm])

  const validateNameFormat = (v: string): boolean => {
    const error = getTargetNameError(v, t)
    setNameError(error)
    return error === ""
  }

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value
    setName(v)
    validateNameFormat(v)
  }

  const values = buildTargetKeyValues(config)
  for (const [key, remove] of Object.entries(clear)) {
    if (remove) values.push({ key, value: "" })
  }
  const enabledChange = editing && enabled !== (editing.status === "enable") ? enabled : undefined
  const validateForm = () => {
    const currentNameError = editing ? "" : getTargetNameError(name, t)
    setNameError(currentNameError)
    if (!type) {
      message.error(audit ? t("Please select audit target type") : t("Please select event target type"))
      return false
    }
    if (currentNameError) {
      message.error(currentNameError)
      return false
    }
    if (values.some((field) => field.value === "***redacted***") || (!values.length && enabledChange === undefined)) {
      message.error(t("Please fill in at least one configuration item"))
      return false
    }
    return true
  }

  const handleSave = async () => {
    if (submitting || !validateForm()) return
    setFailure("")

    setSubmitting(true)
    try {
      if (!(await checkAction("admin:SetBucketTarget"))) return setFailure(t("Access Denied"))
      if (!type) return
      if (editing) {
        if (!changes?.update) throw new Error("Target revision unavailable")
        await changes.update(editing, values, enabledChange)
      } else if (changes) {
        if (!changes.create) throw new Error("Target creation unavailable")
        await changes.create(type.toLowerCase(), name, values)
      } else {
        await saveLegacy(mapping[type], name, { key_values: values })
      }
      message.success(
        editing
          ? t("Save Success")
          : audit
            ? t("Audit target created successfully")
            : t("Event Target created successfully"),
      )
      onSuccess?.()
      onOpenChange(false)
      resetForm()
    } catch (error) {
      const fallback = editing
        ? t("Save Failed")
        : audit
          ? t("Failed to create audit target")
          : t("Failed to create event target")
      setFailure(targetErrorMessage(error, fallback, t))
    } finally {
      setSubmitting(false)
    }
  }

  const handleCancel = () => {
    if (submitting) return
    onOpenChange(false)
    resetForm()
  }

  return (
    <Dialog
      open={open}
      disablePointerDismissal={submitting}
      onOpenChange={(nextOpen) => {
        if (!submitting) onOpenChange(nextOpen)
      }}
    >
      <DialogContent className="max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing
              ? t("Edit")
              : audit
                ? type
                  ? t("Add {type} Audit Target", { type })
                  : t("Add Audit Target")
                : type
                  ? t("Add {type} Destination", { type })
                  : t("Add Event Destination")}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="min-h-0 space-y-6 overflow-y-auto" aria-busy={submitting}>
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {failure}
            </p>
          )}
          {!type ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {types.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  onClick={() => setType(option.value)}
                  className="cursor-pointer border border-border/70 text-start transition hover:border-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
                >
                  <div className="flex items-center gap-3 p-4">
                    <Image
                      src={buildRoute(option.icon)}
                      alt=""
                      width={40}
                      height={40}
                      className="size-10 shrink-0 object-contain"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-base font-semibold" title={t(option.labelKey)}>
                        {t(option.labelKey)}
                      </p>
                      <p className="break-words text-sm text-muted-foreground">{t(option.descKey)}</p>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-4">
              <button
                type="button"
                disabled={!!editing || submitting}
                onClick={() => {
                  setType("")
                  setConfig({})
                  setFailure("")
                }}
                className="flex w-full cursor-pointer items-center gap-3 border p-4 text-start transition hover:border-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
              >
                {selectedOption && (
                  <Image
                    src={buildRoute(selectedOption.icon)}
                    alt=""
                    width={40}
                    height={40}
                    className="size-10 shrink-0 object-contain"
                  />
                )}
                <div className="flex min-w-0 flex-col">
                  <span className="text-sm text-muted-foreground">{t("Selected Type")}</span>
                  <span className="truncate text-base font-semibold" title={type}>
                    {type}
                  </span>
                </div>
              </button>

              <div className="grid gap-4">
                <Field>
                  <FieldLabel htmlFor={prefix + "target-name"}>
                    {t("Name")} {!editing && "(A-Z,0-9,_)"}
                  </FieldLabel>
                  <FieldContent>
                    <Input
                      id={prefix + "target-name"}
                      name={prefix + "target-name"}
                      disabled={!!editing || submitting}
                      value={name}
                      onChange={handleNameChange}
                      placeholder={t("Please enter name")}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </FieldContent>
                  {nameError && <FieldDescription className="text-destructive">{nameError}</FieldDescription>}
                </Field>

                {editing && (
                  <>
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name={prefix + "enabled"}
                        checked={enabled}
                        onChange={(e) => setEnabled(e.target.checked)}
                        disabled={submitting}
                      />
                      {t("Enabled")}
                    </label>
                    <FieldDescription>{t("Leave blank to keep the current credentials.")}</FieldDescription>
                  </>
                )}
                {currentConfigOptions.map((cfg) => (
                  <Field key={cfg.name}>
                    <FieldLabel htmlFor={`${prefix}config-${cfg.name}`}>{t(cfg.label)}</FieldLabel>
                    <FieldContent>
                      <Input
                        id={`${prefix}config-${cfg.name}`}
                        name={`${prefix}config-${cfg.name}`}
                        value={String(config[cfg.name] ?? "")}
                        onChange={(e) => setConfig({ ...config, [cfg.name]: e.target.value })}
                        type={isTargetSecret(cfg.name) ? "password" : "text"}
                        inputMode={cfg.type === "number" ? "numeric" : undefined}
                        disabled={submitting || clear[cfg.name]}
                        autoComplete="off"
                        placeholder={`${t("Please enter")} ${t(cfg.label).toLowerCase()}`}
                        spellCheck={false}
                      />
                      {editing && isTargetSecret(cfg.name) && (
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            name={prefix + "remove-" + cfg.name}
                            disabled={submitting}
                            checked={!!clear[cfg.name]}
                            onChange={(event) => {
                              setClear({ ...clear, [cfg.name]: event.target.checked })
                              setConfig({ ...config, [cfg.name]: "" })
                            }}
                          />
                          {t("Remove")} {t(cfg.label)}
                        </label>
                      )}
                    </FieldContent>
                  </Field>
                ))}
              </div>
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={handleCancel} disabled={submitting}>
            {t("Cancel")}
          </Button>
          <Button onClick={handleSave} disabled={!canManageAction || !type || submitting}>
            {submitting ? t("Saving…") : t("Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
