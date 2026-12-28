"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiErrorWarningLine } from "@remixicon/react"
import { CopyButton } from "@/components/copy-button"
import { Badge } from "@/components/ui/badge"

interface UnreadableKmsKeysProps {
  ids: readonly string[]
}

export function UnreadableKmsKeys({ ids }: UnreadableKmsKeysProps) {
  const { t } = useTranslation()
  const headingId = React.useId()

  if (ids.length === 0) return null

  return (
    <section aria-labelledby={headingId} className="border-s-2 border-warning bg-warning/10 p-4">
      <div role="status" className="flex items-start gap-2.5">
        <RiErrorWarningLine className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
        <div className="min-w-0 space-y-1">
          <h3 id={headingId} className="text-sm font-semibold text-foreground">
            {t("Unreadable KMS keys ({count})", { count: ids.length })}
          </h3>
          <p className="text-xs/relaxed text-muted-foreground">
            {t(
              "These key records could not be read and have no available actions. Copy a key ID to investigate it in server logs or the KMS backend.",
            )}
          </p>
        </div>
      </div>

      <ul className="-mx-1 mt-3 max-h-80 divide-y divide-border overflow-y-auto px-1 py-1">
        {ids.map((id) => (
          <li key={id} className="flex items-start justify-between gap-3 py-2.5">
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5 sm:flex-row sm:items-center sm:gap-2">
              <Badge variant="outline" className="border-destructive/40 bg-background text-destructive">
                {t("Unreadable")}
              </Badge>
              <code dir="ltr" className="min-w-0 select-text break-all font-mono text-xs text-foreground">
                {id}
              </code>
            </div>
            <CopyButton value={id} iconOnly label={t("Copy {label}", { label: id })} />
          </li>
        ))}
      </ul>
    </section>
  )
}
