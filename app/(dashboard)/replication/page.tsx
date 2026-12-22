"use client"

import { useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { Page } from "@/components/page"
import { BucketScopedHeader } from "@/components/buckets/scoped-header"
import { BucketModulePicker } from "@/components/buckets/module-picker"
import { BucketReplicationTab } from "@/components/buckets/replication-tab"

export default function ReplicationPage() {
  const { t } = useTranslation()
  const searchParams = useSearchParams()
  const bucketName = searchParams.get("bucket") ?? ""

  if (!bucketName) {
    return (
      <Page>
        <BucketModulePicker route="/replication" title={t("Bucket Replication")} />
      </Page>
    )
  }

  return (
    <Page>
      <BucketReplicationTab
        key={bucketName}
        bucketName={bucketName}
        hideTitle
        renderHeader={(actions) => (
          <BucketScopedHeader
            title={t("Bucket Replication")}
            bucketName={bucketName}
            href="/replication"
            actions={actions}
          />
        )}
      />
    </Page>
  )
}
