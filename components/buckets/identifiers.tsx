"use client"

import { useTranslation } from "react-i18next"
import { S3IdentifierList } from "@/components/s3-identifier-list"
import { useS3Location } from "@/hooks/use-s3-location"

export function useBucketIdentifiers(bucketName: string, managementOnly = false) {
  const { t } = useTranslation()
  const location = useS3Location(bucketName, undefined, managementOnly)
  if (!location) return null

  return {
    rows: [
      ...(location.url ? [{ label: t("Bucket API URL"), value: location.url }] : []),
      { label: t("S3 URI"), value: location.s3Uri },
      { label: t("ARN"), value: location.arn },
    ],
    description: location.url ? t("This S3 API address does not grant access or open the Console.") : undefined,
  }
}

export function BucketIdentifiers({ bucketName, managementOnly }: { bucketName: string; managementOnly?: boolean }) {
  const identifiers = useBucketIdentifiers(bucketName, managementOnly)
  return identifiers && <S3IdentifierList {...identifiers} />
}
