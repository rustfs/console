"use client"

import { useTranslation } from "react-i18next"
import { BucketSettingsSection } from "@/components/buckets/settings-layout"
import { CopyButton } from "@/components/copy-button"
import { useS3Location } from "@/hooks/use-s3-location"

export function BucketIdentifiers({ bucketName }: { bucketName: string }) {
  const { t } = useTranslation()
  const location = useS3Location(bucketName)

  if (!location) return null

  const rows = [
    ...(location.url ? [{ label: t("Bucket URL"), value: location.url }] : []),
    { label: t("S3 URI"), value: location.s3Uri },
    { label: t("ARN"), value: location.arn },
  ]

  return (
    <BucketSettingsSection
      id="bucket-identifiers"
      title={t("Bucket Identifiers")}
      description={t("Direct URL access follows the bucket policy.")}
    >
      <dl className="grid gap-3 py-5 text-sm">
        {rows.map((row) => (
          <div key={row.label} className="flex min-w-0 items-center justify-between gap-3">
            <dt className="shrink-0 font-medium text-muted-foreground">{row.label}</dt>
            <dd className="flex min-w-0 flex-1 items-center justify-end gap-2">
              <span className="min-w-0 truncate font-mono text-xs" title={row.value}>
                {row.value}
              </span>
              <CopyButton value={row.value} iconOnly label={`${t("Copy")} ${row.label}`} />
            </dd>
          </div>
        ))}
      </dl>
    </BucketSettingsSection>
  )
}
