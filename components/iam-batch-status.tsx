import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import type { useIamBatch } from "@/hooks/use-iam-batch"

export function IamBatchStatus({
  batch,
  onReconcile,
}: {
  batch: ReturnType<typeof useIamBatch>
  onReconcile?: () => void
}) {
  const { t } = useTranslation()
  if (!batch.name) return null
  const needsReload = batch.conflict || batch.unconfirmed
  const warning = batch.failed || needsReload
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <p
        role={warning ? "alert" : "status"}
        className={warning ? "text-sm text-destructive" : "text-sm text-muted-foreground"}
      >
        {batch.conflict
          ? t("Configuration changed. Refresh and try again.")
          : batch.unconfirmed
            ? t("Unconfirmed")
            : batch.failed
              ? t("Failed to refresh status")
              : t("in progress")}{" "}
        <span className="break-all font-mono text-xs">{batch.name}</span>
      </p>
      {!needsReload && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11 sm:min-h-0"
          onClick={() => void batch.refresh()}
          disabled={batch.busy}
        >
          {t("Refresh Status")}
        </Button>
      )}
      {warning && onReconcile && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11 sm:min-h-0"
          onClick={() => batch.reconcile(onReconcile)}
        >
          {needsReload ? t("Refresh") : t("Clear selection")}
        </Button>
      )}
    </div>
  )
}
