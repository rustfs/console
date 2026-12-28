"use client"

import { useTranslation } from "react-i18next"
import { S3IdentifierList } from "@/components/s3-identifier-list"
import { useS3Location } from "@/hooks/use-s3-location"

interface ObjectIdentifiersProps {
  bucketName: string
  objectKey: string
  etag?: unknown
  canShare?: boolean
}

export function ObjectIdentifiers({ bucketName, objectKey, etag, canShare }: ObjectIdentifiersProps) {
  const { t } = useTranslation()
  const location = useS3Location(bucketName, objectKey)
  if (!objectKey || !location) return null

  const rows = [
    ...(location.url ? [{ label: t("Object URL"), value: location.url }] : []),
    { label: t("S3 URI"), value: location.s3Uri },
    { label: t("ARN"), value: location.arn },
    ...(typeof etag === "string" && etag ? [{ label: "ETag", value: etag }] : []),
  ]
  const description = [
    t("Copying the address does not grant access."),
    canShare && t("Use Share to create a temporary link for private files."),
  ]
    .filter(Boolean)
    .join(" ")

  return (
    <section className="min-w-0 space-y-3 text-sm">
      <h3 className="font-semibold">{t("Access addresses")}</h3>
      <S3IdentifierList rows={rows} description={location.url ? description : undefined} />
    </section>
  )
}
