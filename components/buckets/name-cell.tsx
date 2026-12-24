"use client"

import Link from "next/link"
import { useTranslation } from "react-i18next"
import { RiArchiveLine, RiFolder3Line } from "@remixicon/react"
import { Badge } from "@/components/ui/badge"
import type { BucketKind } from "@/lib/s3-express"

export interface BucketNameRow {
  Name: string
  BucketHref: string
  bucketKind?: BucketKind
  zoneId?: string
  legacyExpressSuffix?: boolean
}

export function BucketNameCell({ row }: { row: { original: BucketNameRow } }) {
  const { t } = useTranslation()
  const isDirectory = row.original.bucketKind === "directory"

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
      <Link
        href={row.original.BucketHref}
        className="flex min-w-0 max-w-full items-center gap-2 text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
      >
        {isDirectory ? (
          <RiFolder3Line className="size-4 shrink-0" aria-hidden />
        ) : (
          <RiArchiveLine className="size-4 shrink-0" aria-hidden />
        )}
        <span className="min-w-0 truncate">
          <bdi dir="ltr">{row.original.Name}</bdi>
        </span>
      </Link>
      {isDirectory ? (
        <span className="inline-flex shrink-0 flex-wrap items-center gap-1.5">
          <Badge variant="secondary" className="text-[11px]">
            {t("Directory")}
          </Badge>
          {row.original.zoneId ? (
            <Badge variant="outline" className="font-mono text-[11px]">
              <bdi dir="ltr">{row.original.zoneId}</bdi>
            </Badge>
          ) : null}
        </span>
      ) : row.original.legacyExpressSuffix ? (
        <Badge variant="outline" className="shrink-0 text-[11px]">
          {t("General Purpose")}
        </Badge>
      ) : null}
    </div>
  )
}
