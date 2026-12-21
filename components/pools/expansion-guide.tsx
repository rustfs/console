import { useState } from "react"
import { RiBookOpenLine, RiDownload2Line } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { CopyButton } from "@/components/copy-button"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { download } from "@/lib/export-file"

export function OfflineGuide({ onPlan }: { onPlan?: () => void }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={<Button variant="outline" className="h-auto max-w-full whitespace-normal wrap-anywhere" />}
      >
        <RiBookOpenLine aria-hidden />
        {t("Offline expansion guide")}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Offline expansion guide")}</DialogTitle>
          <DialogDescription>{t("Plan downtime. The built-in Console stops with RustFS.")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <ol className="list-decimal space-y-4 ps-5 text-sm wrap-anywhere">
            <li>
              {t("Resolve errors and exit maintenance. Check the target and save RUSTFS_VOLUMES before shutdown.")}
            </li>
            <li>
              {t(
                "Back up the configuration, pause writes and stop all nodes. Update only RUSTFS_VOLUMES on every node, including new ones.",
              )}
            </li>
            <li>{t("Start all nodes together. Verify pools, disks and object reads before resuming writes.")}</li>
          </ol>
        </DialogBody>
        {onPlan && (
          <DialogFooter>
            <Button
              className="h-auto max-w-full whitespace-normal"
              onClick={() => {
                setOpen(false)
                onPlan()
              }}
            >
              {t("Plan offline expansion")}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function ConfigExport({ config }: { config: string }) {
  const { t } = useTranslation()
  return (
    <div className="min-w-0 space-y-2">
      <h3 className="text-sm font-medium">{t("Target RUSTFS_VOLUMES")}</h3>
      <pre dir="ltr" className="max-h-48 overflow-auto bg-muted p-3 text-xs whitespace-pre-wrap wrap-anywhere">
        {config}
      </pre>
      <div className="flex flex-wrap gap-2">
        <CopyButton value={config} />
        <Button variant="outline" onClick={() => download("rustfs-volumes.env", config + "\n")}>
          <RiDownload2Line aria-hidden />
          {t("Download")}
        </Button>
      </div>
    </div>
  )
}
