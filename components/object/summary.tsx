"use client"

import { useTranslation } from "react-i18next"
import { CopyButton } from "@/components/copy-button"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { formatDateTimeWithOffset } from "@/lib/functions"
import { normalizeDateToIso } from "@/lib/safe-date"

export function ObjectSummary({ objectKey, object }: { objectKey: string; object: Record<string, unknown> }) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const size = object.ContentLength
  const contentType = String(object.ContentType ?? "-")
  const lastModified = normalizeDateToIso(object.LastModified as string | Date | undefined)

  return (
    <section className="min-w-0 space-y-3 text-sm">
      <h3 className="font-semibold">{t("Info")}</h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3 [&>dt]:text-muted-foreground [&>dd]:text-end">
        <dt>{t("Object Name")}</dt>
        <dd className="flex min-w-0 items-center justify-end gap-2">
          <bdi dir="ltr" className="min-w-0 break-all">
            {objectKey}
          </bdi>
          <CopyButton value={objectKey} iconOnly label={t("Copy {label}", { label: t("Object Name") })} />
        </dd>
        <dt>{t("Object Size")}</dt>
        <dd title={size?.toString()}>
          {formatBytes(typeof size === "number" || typeof size === "bigint" ? size : undefined, "-")}
        </dd>
        <dt>{t("Object Type")}</dt>
        <dd className="break-all" dir="ltr">
          {contentType}
        </dd>
        <dt>{t("Last Modified Time")}</dt>
        <dd>
          <time dateTime={lastModified || undefined} title={lastModified || undefined} dir="ltr">
            {formatDateTimeWithOffset(lastModified, "-")}
          </time>
        </dd>
      </dl>
    </section>
  )
}
