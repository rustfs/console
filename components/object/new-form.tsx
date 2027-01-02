"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/dialog"
import { useObject } from "@/hooks/use-object"
import { useMessage } from "@/lib/feedback/message"
interface ObjectNewFormProps {
  show: boolean
  onShowChange: (show: boolean) => void
  bucketName: string
  bucketEtag?: string
  prefix: string
  asPrefix?: boolean
  onCreateObject?: (fullKey: string, kind: "FILE" | "FOLDER") => Promise<void>
  onSuccess?: () => void
}

export function ObjectNewForm({
  show,
  onShowChange,
  bucketName,
  bucketEtag,
  prefix,
  asPrefix = false,
  onCreateObject,
  onSuccess,
}: ObjectNewFormProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const objectApi = useObject(bucketName)
  const [busy, setBusy] = React.useState(false)
  const [objectKey, setObjectKey] = React.useState("")

  const displayType = asPrefix ? t("New Folder") : t("New File")

  const handlePutObject = async () => {
    if (busy || !objectKey.trim()) return
    const fullKey = prefix + objectKey + (asPrefix && !objectKey.endsWith("/") ? "/" : "")
    setBusy(true)
    try {
      if (onCreateObject) {
        await onCreateObject(fullKey, asPrefix ? "FOLDER" : "FILE")
      } else {
        await objectApi.createEmptyObject(fullKey, asPrefix ? "FOLDER" : "FILE", bucketEtag)
      }
      onShowChange(false)
      setObjectKey("")
      message.success(t("Create Success"))
      onSuccess?.()
    } catch (err) {
      message.error((err as Error)?.message ?? t("Create Failed"))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={show} onOpenChange={onShowChange} disablePointerDismissal>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("New Form", { type: displayType })}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4">
          <Input
            name="object-key"
            value={objectKey}
            onChange={(e) => setObjectKey(e.target.value)}
            aria-label={t("Name Placeholder", { type: displayType })}
            placeholder={t("Name Placeholder", { type: displayType })}
            autoComplete="off"
            spellCheck={false}
          />
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onShowChange(false)}>
            {t("Close")}
          </Button>
          <Button variant="default" disabled={busy || !objectKey.trim()} onClick={handlePutObject}>
            {t("Create")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
