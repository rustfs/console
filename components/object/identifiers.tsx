"use client"

import { useTranslation } from "react-i18next"
import { S3IdentifierList } from "@/components/s3-identifier-list"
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
    <S3IdentifierList
      rows={rows}
      description={location.url ? t("Direct URL access follows the bucket policy.") : undefined}
    />
  )
}
