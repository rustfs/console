"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Spinner } from "@/components/ui/spinner"
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { useMessage } from "@/lib/feedback/message"
import { isBuiltInPolicy } from "@/lib/user-policy"
import { policyWriteError, type PolicyWriter } from "@/lib/admin-policy-writes"
import { usePermissions } from "@/hooks/use-permissions"
import { S3_EXPRESS_POLICY_TEMPLATES, type S3ExpressPolicyTemplate } from "@/lib/s3-express"

export interface PolicyItem {
  name: string
  content: string | object
  readOnly?: boolean
  save?: PolicyWriter
}

interface PolicyFormProps {
  show: boolean
  onShowChange: (show: boolean) => void
  policy: PolicyItem | null
  onSaved: () => void
}

export function PolicyForm({ show, onShowChange, policy, onSaved }: PolicyFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()

  const [name, setName] = React.useState("")
  const [content, setContent] = React.useState("")
  const [errors, setErrors] = React.useState({ name: "", content: "" })
  const [submitting, setSubmitting] = React.useState(false)
  const isEditing = Boolean(policy?.name)
  const editTitle = isEditing ? t("Edit Policy") : t("New Policy")
  const readOnly =
    !policy?.save || policy.readOnly || !canAction("admin:CreatePolicy") || isBuiltInPolicy(policy?.name ?? "")

  React.useEffect(() => {
    if (show && policy) {
      setName(policy.name ?? "")
      if (typeof policy.content === "object") {
        setContent(JSON.stringify(policy.content, null, 2))
      } else {
        setContent(policy.content ? String(policy.content) : "{}")
      }
      setErrors({ name: "", content: "" })
    }
  }, [show, policy])

  const closeModal = () => {
    onShowChange(false)
    setSubmitting(false)
  }

  const handleOpenChange = (nextShow: boolean) => {
    if (!submitting || nextShow) {
      onShowChange(nextShow)
    }
  }

  const validate = () => {
    const newErrors = { name: "", content: "" }
    if (!name.trim()) {
      newErrors.name = t("Please enter policy name")
    } else if (isBuiltInPolicy(name.trim())) {
      newErrors.name = t("Built-in policies cannot be replaced.")
    }
    if (!content.trim()) {
      newErrors.content = t("Please enter policy content")
    } else {
      try {
        const parsed = JSON.parse(content)
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          newErrors.content = t("Policy must be a valid JSON object")
        } else if (parsed.Statement !== undefined && !Array.isArray(parsed.Statement)) {
          newErrors.content = t("Policy Statement must be an array")
        }
      } catch {
        newErrors.content = t("Policy format invalid")
      }
    }
    setErrors(newErrors)
    return !newErrors.name && !newErrors.content
  }

  const submitForm = async () => {
    if (readOnly || submitting) return
    if (!validate()) {
      message.error(t("Please fill in the correct format"))
      return
    }

    setSubmitting(true)
    try {
      if (!(await checkAction("admin:CreatePolicy"))) {
        message.error(t("Access Denied"))
        return
      }
      if (!policy?.save) return
      await policy.save(name.trim(), content)
      message.success(t("Saved"))
      closeModal()
      onSaved()
    } catch (error) {
      const msg = t(policyWriteError(error, "Save Failed"))
      setErrors((current) => ({ ...current, content: msg }))
      message.error(msg)
    } finally {
      setSubmitting(false)
    }
  }

  const applyTemplate = (template: S3ExpressPolicyTemplate) => {
    setContent(JSON.stringify(template.policy, null, 2))
    if (!isEditing && !name.trim()) {
      setName(template.id)
    }
    setErrors((current) => ({ ...current, content: "" }))
  }

  return (
    <Dialog open={show} onOpenChange={handleOpenChange} disablePointerDismissal={submitting}>
      <DialogContent
        className="max-h-[min(90dvh,52rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 sm:max-w-3xl"
        aria-busy={submitting}
      >
        <DialogHeader>
          <DialogTitle>{readOnly ? t("View Policy") : editTitle}</DialogTitle>
        </DialogHeader>

        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void submitForm()
          }}
        >
          <DialogBody className="flex min-h-0 flex-col gap-4 overflow-hidden">
            <Field>
              <FieldLabel htmlFor="policy-name">{t("Policy Name")}</FieldLabel>
              <FieldContent>
                <Input
                  id="policy-name"
                  name="policy-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  required
                  disabled={isEditing || submitting}
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? "policy-name-error" : undefined}
                />
              </FieldContent>
              <FieldError id="policy-name-error">{errors.name}</FieldError>
            </Field>

            <div className="space-y-2">
              <p className="text-xs font-medium text-muted-foreground">{t("S3 Express Policy Templates")}</p>
              <div className="flex flex-wrap gap-2">
                {S3_EXPRESS_POLICY_TEMPLATES.map((template) => (
                  <Button
                    key={template.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={submitting}
                    onClick={() => applyTemplate(template)}
                    title={t(template.descriptionKey)}
                  >
                    {t(template.labelKey)}
                  </Button>
                ))}
              </div>
            </div>

            <Field className="flex min-h-0 flex-1 flex-col">
              <FieldLabel htmlFor="policy-content">{t("Policy")}</FieldLabel>
              <FieldContent className="flex min-h-0 flex-1">
                <Textarea
                  id="policy-content"
                  name="policy-content"
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value)
                    if (errors.content) setErrors((current) => ({ ...current, content: "" }))
                  }}
                  className="min-h-[12rem] flex-1 resize-none overflow-y-auto font-mono text-xs"
                  spellCheck={false}
                  required
                  disabled={submitting}
                  readOnly={readOnly}
                  aria-invalid={Boolean(errors.content)}
                  aria-describedby={errors.content ? "policy-content-error" : undefined}
                />
              </FieldContent>
              <FieldError id="policy-content-error">{errors.content}</FieldError>
            </Field>
          </DialogBody>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              className="w-full sm:w-auto"
              onClick={closeModal}
              disabled={submitting}
            >
              {readOnly ? t("Close") : t("Cancel")}
            </Button>
            {!readOnly && (
              <Button type="submit" variant="default" className="w-full sm:w-auto" disabled={submitting}>
                {submitting ? (
                  <span className="flex items-center gap-2">
                    <Spinner className="size-4" />
                    {t("Save")}
                  </span>
                ) : (
                  t("Save")
                )}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
