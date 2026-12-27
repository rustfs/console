"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { isSecretKeyValid } from "@/lib/secret-key"
import { useMessage } from "@/lib/feedback/message"

export function RotateSecret({
  accessKey,
  rotate,
  onClose,
  onSuccess,
}: {
  accessKey: string
  rotate: (key: string) => Promise<void>
  onClose: () => void
  onSuccess: () => void
}) {
  const { t } = useTranslation()
  const message = useMessage()
  const [secret, setSecret] = React.useState("")
  const [confirm, setConfirm] = React.useState("")
  const [pending, setPending] = React.useState(false)
  const [error, setError] = React.useState("")
  const used = React.useRef(false)
  const submit = async () => {
    if (used.current) return
    if (!isSecretKeyValid(secret)) return setError(t("Secret Key must be at least 8 bytes"))
    if (secret !== confirm) return setError(t("The two passwords are inconsistent"))
    used.current = true
    setPending(true)
    try {
      await rotate(secret)
      message.success(t("Updated successfully"))
      onSuccess()
    } catch (error) {
      message.error((error as { status?: number })?.status === 403 ? t("Access Denied") : t("Update failed"))
    } finally {
      onClose()
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
      disablePointerDismissal={pending}
    >
      <DialogContent className="sm:max-w-md" aria-busy={pending}>
        <DialogHeader>
          <DialogTitle>{t("Change Secret Key")}</DialogTitle>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <DialogBody className="space-y-4">
            <p className="break-all font-mono text-sm">{accessKey}</p>
            <Field>
              <FieldLabel htmlFor="rotate-secret">{t("New Secret Key")}</FieldLabel>
              <FieldContent>
                <Input
                  id="rotate-secret"
                  type="password"
                  autoComplete="new-password"
                  value={secret}
                  required
                  disabled={pending}
                  onChange={(e) => {
                    setSecret(e.target.value)
                    setError("")
                  }}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="rotate-confirm">{t("Confirm New Secret Key")}</FieldLabel>
              <FieldContent>
                <Input
                  id="rotate-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirm}
                  required
                  disabled={pending}
                  onChange={(e) => {
                    setConfirm(e.target.value)
                    setError("")
                  }}
                  aria-invalid={!!error}
                  aria-describedby={error ? "rotate-error" : undefined}
                />
              </FieldContent>
              <FieldError id="rotate-error">{error}</FieldError>
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {t("Change Secret Key")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
