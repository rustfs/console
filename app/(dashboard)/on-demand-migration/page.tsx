"use client"

import { useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { BucketModulePicker } from "@/components/buckets/module-picker"
import { OnDemandMigrationManagement } from "@/components/on-demand-migration/management"
import { Page } from "@/components/page"
import { BucketScopedHeader } from "@/components/buckets/scoped-header"

export default function OnDemandMigrationPage() {
  const { t } = useTranslation()
  const searchParams = useSearchParams()
  const bucketName = searchParams.get("bucket") ?? ""

  if (!bucketName) {
    return (
      <Page>
        <BucketModulePicker route="/on-demand-migration" title={t("On-demand migration")} />
      </Page>
    )
  }

  return (
    <Page>
      <OnDemandMigrationManagement
        key={bucketName}
        bucketName={bucketName}
        renderHeader={(actions) => (
          <BucketScopedHeader
            title={t("On-demand migration")}
            bucketName={bucketName}
            href="/on-demand-migration"
            actions={actions}
          />
        )}
      />
    </Page>
  )
}
