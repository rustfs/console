"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { useTranslation } from "react-i18next"
import { RiFolderOpenLine } from "@remixicon/react"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { tableBucketName } from "@/lib/table-catalog-paths"

export function OpenBucketDialog({ selected }: { selected: string }) {
  const { t } = useTranslation()
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const target = tableBucketName(name)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        variant="outline"
        onClick={() => {
          setName(selected)
          setOpen(true)
        }}
      >
        <RiFolderOpenLine aria-hidden />
        {t("Open by name")}
      </Button>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Open by name")}</DialogTitle>
          <DialogDescription>{t("Open an authorized table bucket without listing S3 buckets.")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id="open-table-bucket"
            onSubmit={(event) => {
              event.preventDefault()
              if (!target) return
              setOpen(false)
              router.push("/table-catalog?" + new URLSearchParams({ bucket: target }).toString())
            }}
          >
            <label className="grid gap-2 text-sm">
              {t("Table bucket name")}
              <Input
                required
                placeholder="analytics-lake"
                value={name}
                onChange={(event) => setName(event.target.value)}
                aria-invalid={Boolean(name && !target)}
              />
            </label>
            {name && !target && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {t("Invalid bucket name")}
              </p>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            {t("Cancel")}
          </Button>
          <Button type="submit" form="open-table-bucket" disabled={!target}>
            {t("Open")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
