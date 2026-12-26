"use client"

import { useTranslation } from "react-i18next"
import { BucketSettingsSection } from "@/components/buckets/settings-layout"
import { S3IdentifierList } from "@/components/s3-identifier-list"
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
      description={location.url ? t("Direct URL access follows the bucket policy.") : undefined}
    >
      <S3IdentifierList rows={rows} className="py-5" />
    </BucketSettingsSection>
  )
}
