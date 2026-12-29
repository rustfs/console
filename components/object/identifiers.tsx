"use client"

import { useTranslation } from "react-i18next"
import { S3IdentifierList } from "@/components/s3-identifier-list"

interface ObjectIdentifiersProps {
  bucketName: string
  objectKey: string
  etag?: unknown
}

export function ObjectIdentifiers({ bucketName, objectKey, etag }: ObjectIdentifiersProps) {
  const { t } = useTranslation()
  if (!objectKey || !bucketName) return null

  const rows = [
    { label: t("S3 URI"), value: "s3://" + bucketName + "/" + objectKey },
    { label: t("ARN"), value: "arn:aws:s3:::" + bucketName + "/" + objectKey },
    ...(typeof etag === "string" && etag ? [{ label: "ETag", value: etag }] : []),
  ]
  return (
    <section className="min-w-0 space-y-3 text-sm">
      <h3 className="font-semibold">{t("Access addresses")}</h3>
      <S3IdentifierList rows={rows} />
    </section>
  )
}
