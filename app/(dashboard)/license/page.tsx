"use client"

import { useTranslation } from "react-i18next"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { LicenseArticle } from "@/components/license/article"
import { SupportPeriod } from "@/components/license/support-period"

export default function LicensePage() {
  const { t } = useTranslation()
  return (
    <Page>
      <PageHeader
        description={t(
          "This page shows the last support period you imported. Expiry does not affect storage access, features or capacity.",
        )}
      >
        <h1 className="text-2xl font-bold">{t("License")}</h1>
      </PageHeader>
      <SupportPeriod />
      <LicenseArticle />
    </Page>
  )
}
