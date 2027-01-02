"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { Field, FieldContent, FieldLabel } from "@/components/ui/field"
import { Textarea } from "@/components/ui/textarea"
import { tierChangeMessage, TierChangeError, tierWriteUnconfirmed, type TierEditor } from "@/lib/admin-tier-changes"
import { useMessage } from "@/lib/feedback/message"

interface TiersChangeKeyProps {
  editor: TierEditor
  onClose: () => void
  onSuccess?: () => void
}

export function TiersChangeKey({ editor, onClose, onSuccess }: TiersChangeKeyProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([{ action: "admin:SetTier" }])
  const canManageAction = canAction("admin:SetTier")

  const [accessKey, setAccessKey] = React.useState("")
  const [secretKey, setSecretKey] = React.useState("")
  const [creds, setCreds] = React.useState("")
  const [unconfirmed, setUnconfirmed] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const submittingRef = React.useRef(false)

  const closeModal = () => {
    if (!submittingRef.current) onClose()
  }

  const submitForm = async () => {
    if (submittingRef.current || unconfirmed) return
    if (editor.json ? !creds.trim() : !accessKey || !secretKey) {
      message.error(t("Please fill in the correct format"))
      return
    }
    submittingRef.current = true
    setSubmitting(true)
    try {
      if (!(await checkAction("admin:SetTier"))) throw new Error(t("Access Denied"))
      await editor.save(editor.json ? { creds } : { accessKey, secretKey })
      message.success(t("Update Success"))
      onSuccess?.()
      onClose()
    } catch (error) {
      if (error instanceof TierChangeError && error.message === tierWriteUnconfirmed) setUnconfirmed(true)
      message.error(tierChangeMessage(error, "Update Failed", t))
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeModal()
      }}
      disablePointerDismissal={submitting}
    >
      <DialogContent className="sm:max-w-lg" aria-busy={submitting}>
        <DialogHeader>
          <DialogTitle>
            {t("Update Key")}：{editor.name}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {editor.json ? (
            <Field>
              <FieldLabel htmlFor="tier-change-credentials">{t("Credentials")} (JSON)</FieldLabel>
              <FieldContent>
                <Textarea
                  id="tier-change-credentials"
                  value={creds}
                  onChange={(event) => setCreds(event.target.value)}
                  placeholder={t("Please enter GCS credentials JSON")}
                  autoComplete="off"
                  spellCheck={false}
                  rows={6}
                  disabled={submitting}
                />
              </FieldContent>
            </Field>
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="tier-change-access-key">{t("Access Key")}</FieldLabel>
                <FieldContent>
                  <Input
                    id="tier-change-access-key"
                    name="tier-change-access-key"
                    value={accessKey}
                    onChange={(e) => setAccessKey(e.target.value)}
                    placeholder={t("Please enter Access Key")}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={submitting}
                  />
                </FieldContent>
              </Field>

              <Field>
                <FieldLabel htmlFor="tier-change-secret-key">{t("Secret Key")}</FieldLabel>
                <FieldContent>
                  <Input
                    id="tier-change-secret-key"
                    name="tier-change-secret-key"
                    value={secretKey}
                    onChange={(e) => setSecretKey(e.target.value)}
                    type="password"
                    placeholder={t("Please enter Secret Key")}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={submitting}
                  />
                </FieldContent>
              </Field>
            </>
          )}
          {unconfirmed && (
            <p role="alert" className="text-sm text-destructive">
              {t(tierWriteUnconfirmed)}
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={closeModal} disabled={submitting}>
            {t("Cancel")}
          </Button>
          <Button onClick={submitForm} disabled={!canManageAction || submitting || unconfirmed}>
            {t("Submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
