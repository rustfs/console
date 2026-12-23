"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import Image from "next/image"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { useAuditTarget } from "@/hooks/use-audit-target"
import {
  AUDIT_TARGET_CONFIG_OPTIONS,
  AUDIT_TARGET_TYPE_MAPPING,
  AUDIT_TARGET_TYPE_OPTIONS,
  type AuditTargetType,
} from "@/lib/audit-target-config"
import { useMessage } from "@/lib/feedback/message"
import { buildRoute } from "@/lib/routes"
import { buildTargetKeyValues, getTargetNameError } from "@/lib/target-form"

interface AuditTargetNewFormProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
}

export function AuditTargetNewForm({ open, onOpenChange, onSuccess }: AuditTargetNewFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:SetBucketTarget" }])
  const canManageAction = canAction("admin:SetBucketTarget")
  const { updateAuditTarget } = useAuditTarget()

  const [type, setType] = React.useState<AuditTargetType | "">("")
  const [name, setName] = React.useState("")
  const [config, setConfig] = React.useState<Record<string, string | number>>({})
  const [nameError, setNameError] = React.useState("")
  const [submitting, setSubmitting] = React.useState(false)

  const currentConfigOptions = type ? (AUDIT_TARGET_CONFIG_OPTIONS[type] ?? []) : []
  const selectedOption = AUDIT_TARGET_TYPE_OPTIONS.find((o) => o.value === type)

  const resetForm = React.useCallback(() => {
    setType("")
    setName("")
    setConfig({})
    setNameError("")
  }, [])

  React.useEffect(() => {
    if (open) {
      resetForm()
    }
  }, [open, resetForm])

  React.useEffect(() => {
    if (type && AUDIT_TARGET_CONFIG_OPTIONS[type]) {
      const nextConfig: Record<string, string | number> = {}
      AUDIT_TARGET_CONFIG_OPTIONS[type].forEach((item) => {
        nextConfig[item.name] = ""
      })
      setConfig(nextConfig)
    }
  }, [type])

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

  const validateForm = () => {
    const currentNameError = getTargetNameError(name, t)
    const isNameValid = validateNameFormat(name)
    if (!type) {
      message.error(t("Please select audit target type"))
      return false
    }
    if (!isNameValid) {
      message.error(currentNameError)
      return false
    }
    if (buildTargetKeyValues(config).length === 0) {
      message.error(t("Please fill in at least one configuration item"))
      return false
    }
    return true
  }

  const handleSave = async () => {
    if (!validateForm()) return

    setSubmitting(true)
    try {
      if (!(await checkAction("admin:SetBucketTarget"))) throw new Error(t("Access Denied"))
      if (!type) return
      const targetType = AUDIT_TARGET_TYPE_MAPPING[type]
      const keyValues = buildTargetKeyValues(config)
      await updateAuditTarget(targetType, name, { key_values: keyValues })
      message.success(t("Audit target created successfully"))
      onSuccess?.()
      onOpenChange(false)
      resetForm()
    } catch (error) {
      console.error(error)
      const msg = (error as Error)?.message || t("Failed to create audit target")
      message.error(msg)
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
          <DialogTitle>{type ? t("Add {type} Audit Target", { type }) : t("Add Audit Target")}</DialogTitle>
        </DialogHeader>
        <DialogBody className="min-h-0 space-y-6 overflow-y-auto" aria-busy={submitting}>
          {!type ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {AUDIT_TARGET_TYPE_OPTIONS.map((option) => (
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
                onClick={() => setType("")}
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
                  <FieldLabel htmlFor="audit-target-name">{t("Name")} (A-Z,0-9,_)</FieldLabel>
                  <FieldContent>
                    <Input
                      id="audit-target-name"
                      name="audit-target-name"
                      value={name}
                      onChange={handleNameChange}
                      placeholder={t("Please enter name")}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </FieldContent>
                  {nameError && <FieldDescription className="text-destructive">{nameError}</FieldDescription>}
                </Field>

                {currentConfigOptions.map((cfg) => (
                  <Field key={cfg.name}>
                    <FieldLabel htmlFor={`audit-config-${cfg.name}`}>{t(cfg.label)}</FieldLabel>
                    <FieldContent>
                      <Input
                        id={`audit-config-${cfg.name}`}
                        name={`audit-config-${cfg.name}`}
                        value={String(config[cfg.name] ?? "")}
                        onChange={(e) =>
                          setConfig((prev) => ({
                            ...prev,
                            [cfg.name]:
                              cfg.type === "number"
                                ? e.target.value === ""
                                  ? ""
                                  : Number(e.target.value) || 0
                                : e.target.value,
                          }))
                        }
                        type={cfg.type === "password" ? "password" : "text"}
                        autoComplete="off"
                        placeholder={`${t("Please enter")} ${t(cfg.label).toLowerCase()}`}
                        spellCheck={false}
                      />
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
