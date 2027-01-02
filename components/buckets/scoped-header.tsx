"use client"

import type { ReactNode } from "react"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import { RiArrowLeftLine } from "@remixicon/react"
import { PageHeader } from "@/components/page-header"
import { BucketAddressActions } from "@/components/buckets/address-actions"
import { BucketNavigation } from "@/components/buckets/navigation"
import { usePermissions } from "@/hooks/use-permissions"
import { getBucketEntryRoute } from "@/lib/bucket-navigation"

export function BucketScopedHeader({
  title,
  bucketName,
  href,
  actions,
  isDirectoryBucket = false,
  zoneId,
}: {
  title: string
  bucketName: string
  href: string
  actions?: ReactNode
  isDirectoryBucket?: boolean
  zoneId?: string
}) {
  const { t } = useTranslation()
  const { canAccessPath } = usePermissions()
  const picker =
    (href === "/buckets" || href === "/replication" || href === "/on-demand-migration") && canAccessPath(href)
  return (
    <ResourceScopedHeader
      name={bucketName}
      nameActions={<BucketAddressActions bucketName={bucketName} />}
      description={
        isDirectoryBucket ? (
          <span className="inline-flex flex-wrap items-center gap-2">
            <span>{title}</span>
            <span className="inline-flex items-center border bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-secondary-foreground">
              {t("Directory")}
            </span>
            {zoneId ? (
              <span className="inline-flex items-center border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                <bdi dir="ltr">{zoneId}</bdi>
              </span>
            ) : null}
          </span>
        ) : (
          title
        )
      }
      href={
        isDirectoryBucket && canAccessPath("/s3-express")
          ? "/s3-express"
          : picker
            ? href
            : (getBucketEntryRoute(canAccessPath) ?? href)
      }
      backLabel={isDirectoryBucket ? t("S3 Express") : picker ? t("Change bucket") : t("S3 Buckets")}
      actions={actions}
    >
      <BucketNavigation bucketName={bucketName} isDirectoryBucket={isDirectoryBucket} />
    </ResourceScopedHeader>
  )
}

export function ResourceScopedHeader({
  name,
  nameActions,
  description,
  href,
  backLabel,
  actions,
  children,
}: {
  name: string
  nameActions?: ReactNode
  description: ReactNode
  href?: string
  backLabel: string
  actions?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <PageHeader
        description={description}
        actions={
          <>
            {href && (
              <Link
                href={href}
                className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring sm:min-h-9"
              >
                <RiArrowLeftLine className="size-4 rtl:rotate-180" aria-hidden />
                {backLabel}
              </Link>
            )}
            {actions}
          </>
        }
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="break-all">{name}</h1>
          {nameActions}
        </div>
      </PageHeader>
      {children}
    </div>
  )
}
