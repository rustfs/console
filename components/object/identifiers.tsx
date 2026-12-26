"use client"

import { useTranslation } from "react-i18next"
import { CopyButton } from "@/components/copy-button"
import { useS3Location } from "@/hooks/use-s3-location"

export function ObjectIdentifiers({ bucketName, objectKey }: { bucketName: string; objectKey: string }) {
  const { t } = useTranslation()
  const location = useS3Location(bucketName, objectKey)

  if (!objectKey || !location) return null

  const rows = [
    { label: t("S3 URI"), value: location.s3Uri },
    { label: t("ARN"), value: location.arn },
    ...(location.url ? [{ label: t("Object URL"), value: location.url }] : []),
  ]

  return (
    <>
      {rows.map((row) => (
        <div key={row.label} className="flex min-w-0 items-center justify-between gap-3">
          <span className="font-medium text-muted-foreground">{row.label}</span>
          <span className="min-w-0 flex-1 truncate text-end font-mono text-xs" title={row.value}>
            {row.value}
          </span>
          <CopyButton value={row.value} iconOnly label={`${t("Copy")} ${row.label}`} />
        </div>
      ))}
      {location.url ? (
        <p className="text-xs text-muted-foreground">{t("Direct URL access follows the bucket policy.")}</p>
      ) : null}
    </>
  )
}
