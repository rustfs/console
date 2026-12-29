"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { getBucketNameError } from "@/lib/bucket-name"
import { buildLocationPath } from "@/lib/bucket-path"

export function OpenLocation({ getBucketHref }: { getBucketHref?: (name: string) => string }) {
  const { t } = useTranslation()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [folderKey, setFolderKey] = useState(false)
  const [error, setError] = useState("")
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setFolderKey(false)
        setError("")
        setOpen(value)
      }}
    >
      <DialogTrigger render={<Button variant="outline" />}>{t("Open by name")}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{getBucketHref ? t("Open a known bucket") : t("Open a bucket or object")}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault()
            const fields = new FormData(event.currentTarget)
            const bucket = String(fields.get("bucket") ?? "").trim()
            const invalid = getBucketNameError(bucket)
            if (invalid) {
              setError(t(invalid))
              event.currentTarget.querySelector("input")?.focus()
              return
            }
            setOpen(false)
            router.push(
              getBucketHref?.(bucket) ??
                buildLocationPath(bucket, String(fields.get("key") ?? ""), fields.get("kind") === "object"),
            )
          }}
        >
          <label className="grid gap-2 text-sm">
            {t("Bucket Name")}
            <Input
              name="bucket"
              autoComplete="off"
              spellCheck={false}
              required
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "bucket-error" : undefined}
            />
            {error && (
              <span role="alert" id="bucket-error" className="text-destructive">
                {error}
              </span>
            )}
          </label>
          {!getBucketHref && (
            <label className="grid gap-2 text-sm">
              {t("Prefix or object key")}
              <Input
                name="key"
                onChange={(event) => setFolderKey(event.currentTarget.value.endsWith("/"))}
                placeholder="images/2026/"
                autoComplete="off"
                spellCheck={false}
              />
              <span className="text-xs text-muted-foreground">
                {t("End a folder path with /. Leave blank to open the bucket.")}
              </span>
            </label>
          )}
          {!getBucketHref && folderKey && (
            <label className="grid gap-2 text-sm">
              {t("Type")}
              <NativeSelect name="kind" defaultValue="prefix">
                <NativeSelectOption value="prefix">{t("Folder")}</NativeSelectOption>
                <NativeSelectOption value="object">{t("Object")}</NativeSelectOption>
              </NativeSelect>
            </label>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              {t("Cancel")}
            </Button>
            <Button type="submit">{t("Open")}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
