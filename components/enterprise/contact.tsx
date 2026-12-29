"use client"

import { RiMailLine } from "@remixicon/react"
import { useTranslation } from "react-i18next"
import { CopyButton } from "@/components/copy-button"
import { SUPPORT_EMAIL } from "@/lib/enterprise-support"

export function SupportContact({ showEmailLink = true }: { showEmailLink?: boolean }) {
  const { t } = useTranslation()
  const address = (
    <>
      <RiMailLine className="size-4 shrink-0" aria-hidden />
      <bdi className="wrap-anywhere">{SUPPORT_EMAIL}</bdi>
    </>
  )
  return (
    <div className="flex max-w-full items-center gap-2 text-sm">
      {showEmailLink ? (
        <a
          className="inline-flex min-h-10 min-w-0 items-center gap-2 text-link hover:underline"
          href={`mailto:${SUPPORT_EMAIL}`}
        >
          {address}
        </a>
      ) : (
        address
      )}
      <CopyButton iconOnly value={SUPPORT_EMAIL} label={t("Copy email address")} />
    </div>
  )
}
