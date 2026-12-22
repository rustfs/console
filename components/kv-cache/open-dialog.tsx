"use client"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogDescription,
  DialogFooter,
} from "@/components/dialog"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { validCacheBucket, kvErrorCode } from "@/lib/kv-cache/workspace"
import { invalidateBucketsCache } from "@/hooks/use-bucket"
import { usePermissions } from "@/hooks/use-permissions"
import type { KvClient } from "@/lib/kv-cache/client"
import { useOperationSignal } from "./use-operation"

export function OpenDialog({
  client,
  create,
  close,
  select,
}: {
  client: KvClient
  create: boolean
  close: () => void
  select: (name: string) => void
}) {
  const { t } = useTranslation()
  const [value, setValue] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const { checkAction } = usePermissions()
  const getSignal = useOperationSignal()
  const submit = async () => {
    const signal = getSignal()
    if (busy || !signal || signal.aborted) return
    const bucket = value.trim()
    if (!validCacheBucket(bucket)) {
      setError(t("kvCache.invalid"))
      return
    }
    if (!create) {
      select(bucket)
      return
    }
    setError("")
    setBusy(true)
    try {
      if (!(await checkAction("s3:CreateBucket", { bucket, authType: "REST-HEADER" }))) {
        setError(t("kvCache.forbidden"))
        return
      }
      if (signal.aborted) return
      await client.create(bucket)
      invalidateBucketsCache()
      if (!signal.aborted) select(bucket)
    } catch (e) {
      const code = kvErrorCode(e)
      setError(["AccessDenied", "403"].includes(code) ? t("kvCache.forbidden") : t("kvCache.createError", { code }))
    } finally {
      setBusy(false)
    }
  }
  const title = create ? t("kvCache.create") : t("Open by name")
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{create ? t("kvCache.createHint") : t("kvCache.directHint")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id="kv-bucket"
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <label className="grid gap-2 text-sm">
              {t("kvCache.name")}
              <Input
                required
                dir="ltr"
                autoComplete="off"
                placeholder="inference-cache"
                value={value}
                disabled={busy}
                onChange={(e) => {
                  setValue(e.target.value)
                  setError("")
                }}
              />
            </label>
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            {t("Cancel")}
          </Button>
          <Button type="submit" form="kv-bucket" disabled={busy || !value.trim()}>
            {busy && <Spinner />}
            {title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
