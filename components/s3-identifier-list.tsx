"use client"

import { useTranslation } from "react-i18next"
import { CopyButton } from "@/components/copy-button"
import { cn } from "@/lib/utils"

export interface S3IdentifierRow {
  label: string
  value: string
}

export function S3IdentifierList({
  rows,
  description,
  className,
}: {
  rows: S3IdentifierRow[]
  description?: string
  className?: string
}) {
  const { t } = useTranslation()

  if (!rows.length) return null

  return (
    <div className={cn("space-y-2", className)}>
      <dl className="grid gap-3 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="flex min-w-0 items-center justify-between gap-3">
            <dt className="shrink-0 font-medium text-muted-foreground">{row.label}</dt>
            <dd className="flex min-w-0 flex-1 items-center justify-end gap-2">
              <span className="min-w-0 truncate font-mono text-xs" title={row.value} dir="ltr">
                {row.value}
              </span>
              <CopyButton value={row.value} iconOnly label={t("Copy {label}", { label: row.label })} />
            </dd>
          </div>
        ))}
      </dl>
      {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
    </div>
  )
}
