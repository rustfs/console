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
      <dl className="grid gap-2 text-sm">
        {rows.map((row) => (
          <div
            key={row.label}
            className="flex min-w-0 flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
          >
            <dt className="text-muted-foreground sm:max-w-[40%]">{row.label}</dt>
            <dd className="flex min-w-0 flex-1 items-center justify-between gap-2 sm:justify-end">
              <span
                className="min-w-0 wrap-anywhere text-balance font-mono text-xs leading-relaxed sm:text-end"
                title={row.value}
                dir="ltr"
              >
                {row.value}
              </span>
              <CopyButton value={row.value} iconOnly label={t("Copy {label}", { label: row.label })} />
            </dd>
          </div>
        ))}
      </dl>
      {description ? <p className="text-xs leading-relaxed text-muted-foreground">{description}</p> : null}
    </div>
  )
}
