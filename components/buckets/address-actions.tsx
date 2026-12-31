"use client"

import { useTranslation } from "react-i18next"
import { RiArrowDownSLine, RiFileCopyLine, RiInformationLine } from "@remixicon/react"
import { BucketIdentifiers, useBucketIdentifiers } from "@/components/buckets/identifiers"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { copyToClipboard } from "@/lib/clipboard"
import { useMessage } from "@/lib/feedback/message"

export function BucketAddressActions({ bucketName, managementOnly }: { bucketName: string; managementOnly?: boolean }) {
  const { t } = useTranslation()
  const message = useMessage()
  const identifiers = useBucketIdentifiers(bucketName, managementOnly)
  if (!identifiers) return null

  async function copy(value: string) {
    try {
      await copyToClipboard(value)
      message.success(t("Copy Success"))
    } catch {
      message.error(t("Copy Failed"))
    }
  }

  return (
    <div key={bucketName} className="flex min-w-0 flex-wrap items-center gap-1">
      <Dialog>
        <DialogTrigger render={<Button variant="ghost" size="sm" />}>
          <RiInformationLine aria-hidden />
          {t("View info")}
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("Bucket information")}</DialogTitle>
            <DialogDescription className="break-all font-mono" dir="ltr">
              {bucketName}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <BucketIdentifiers bucketName={bucketName} managementOnly={managementOnly} />
          </DialogBody>
        </DialogContent>
      </Dialog>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="sm" />}>
          <RiFileCopyLine aria-hidden />
          {t("Copy address")}
          <RiArrowDownSLine aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-max min-w-40 max-w-[calc(100vw-2rem)]">
          {identifiers.rows.map(({ label, value }) => (
            <DropdownMenuItem key={label} className="max-sm:min-h-11" onClick={() => copy(value)}>
              {t("Copy {label}", { label })}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
