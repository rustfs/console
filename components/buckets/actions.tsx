"use client"

import { useState } from "react"
import { useTranslation } from "react-i18next"
import { RiDeleteBin5Line, RiMore2Line, RiSettings5Line } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu"
import { usePermissions } from "@/hooks/use-permissions"

// Opening the menu is the first user intent that needs this bucket's delete permission.
export function BucketActions({
  bucket,
  settings,
  remove,
}: {
  bucket: string
  settings: () => void
  remove?: () => void
}) {
  const { t } = useTranslation()
  const { canCapability, hasPendingChecks } = usePermissions()
  const [open, setOpen] = useState(false)
  const canDelete = remove && open && canCapability("bucket.delete", { bucket })
  return (
    <DropdownMenu onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={t("Actions") + ": " + bucket}>
            <RiMore2Line aria-hidden />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={settings}>
          <RiSettings5Line aria-hidden />
          {t("Settings")}
        </DropdownMenuItem>
        {canDelete ? (
          <DropdownMenuItem variant="destructive" onClick={remove}>
            <RiDeleteBin5Line aria-hidden />
            {t("Delete")}
          </DropdownMenuItem>
        ) : remove && open && hasPendingChecks() ? (
          <DropdownMenuItem disabled>{t("Loading")}</DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
