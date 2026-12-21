"use client"

import { useEffect } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { Page } from "@/components/page"
import { BucketInfo } from "@/components/buckets/info"
import { BucketList } from "@/components/buckets/list"
import { BucketScopedHeader } from "@/components/buckets/scoped-header"
import { useBucketKind } from "@/hooks/use-s3-express"
import { isValidAccessPointAlias } from "@/lib/s3-express"

export default function BucketSettingsPage() {
  const { t } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()

  const bucketName = searchParams.get("bucket") ?? ""
  const { isDirectoryBucket, zoneId } = useBucketKind(bucketName)
  const isAccessPointAlias = Boolean(bucketName && isValidAccessPointAlias(bucketName))

  useEffect(() => {
    if (!bucketName) return
    if (isDirectoryBucket || isAccessPointAlias) {
      router.replace(`/s3-express?bucket=${encodeURIComponent(bucketName)}&tab=properties`)
    }
  }, [bucketName, isDirectoryBucket, isAccessPointAlias, router])

  if (!bucketName) {
    return (
      <Page>
        <BucketList
          title={<h1 className="text-2xl font-bold">{t("Bucket Settings")}</h1>}
          emptyDescription={t("Create a bucket to start storing objects.")}
          getBucketHref={(name) => `/buckets?bucket=${encodeURIComponent(name)}`}
        />
      </Page>
    )
  }

  return (
    <Page>
      <BucketScopedHeader
        title={t("Bucket Settings")}
        bucketName={bucketName}
        href="/browser"
        isDirectoryBucket={isDirectoryBucket}
        zoneId={zoneId}
      />

      <BucketInfo key={bucketName} bucketName={bucketName} />
    </Page>
  )
}
