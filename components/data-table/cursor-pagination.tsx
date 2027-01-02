"use client"

import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"

interface Props {
  page: number
  pending: boolean
  previous?: () => void
  next?: () => void
}

export function CursorPagination({ page, previous, next, pending }: Props) {
  const { t } = useTranslation()
  if (!previous && !next) return null
  return (
    <div className="flex flex-wrap items-center justify-end gap-3 py-3 text-sm">
      <Button type="button" size="sm" variant="outline" disabled={!previous || pending} onClick={previous}>
        {t("Previous")}
      </Button>
      <span aria-live="polite">{t("kvCache.entries.page", { page })}</span>
      <Button type="button" size="sm" variant="outline" disabled={!next || pending} onClick={next}>
        {t("Next")}
      </Button>
    </div>
  )
}
