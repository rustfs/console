"use client"

import { useTranslation } from "react-i18next"
import { Alert, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"

export function IamActionsError({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <Alert variant="destructive" className="flex flex-wrap items-center justify-between gap-2">
      <AlertTitle>{t("Failed to get data")}</AlertTitle>
      <Button type="button" size="sm" variant="outline" onClick={onRetry}>
        {t("Retry")}
      </Button>
    </Alert>
  )
}
