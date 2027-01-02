"use client"

import { OpenLocation } from "@/components/buckets/open-location"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { SearchInput } from "@/components/search-input"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { useBucketPage } from "@/hooks/use-bucket-page"
import { BucketPages } from "@/components/buckets/pages"
import type { BucketRow } from "@/lib/admin-listings"
import { usePermissions } from "@/hooks/use-permissions"
import { Spinner } from "@/components/ui/spinner"
import { formatDateTime, formatInteger } from "@/lib/functions"
import { getAccountBucketDisplayUsage } from "@/lib/account-bucket-usage"
import { BucketNameCell, type BucketNameRow } from "@/components/buckets/name-cell"
import type { ColumnDef } from "@tanstack/react-table"

export type BucketListRow = BucketRow

type BucketListViewRow = BucketListRow &
  BucketNameRow & { InitialUsage?: boolean; EstimatedUsage?: boolean; ObservedAt?: number }

interface BucketListProps {
  title: React.ReactNode
  emptyDescription: string
  getBucketHref: (bucketName: string) => string
}

export function BucketList({ title, emptyDescription, getBucketHref }: BucketListProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const { userInfo, isLoading: accountInfoLoading, hasFetchedPolicy } = usePermissions()
  const [searchTerm, setSearchTerm] = React.useState("")
  const page = useBucketPage({ view: "FULL", search: searchTerm })
  const { rows: data, error: loadError, pending, policyLoading, admin } = page
  const denied = loadError === "denied"
  const usageLoading = !admin && (accountInfoLoading || !hasFetchedPolicy)
  const bucketUsage = React.useMemo(
    () => (admin ? undefined : getAccountBucketDisplayUsage(userInfo)),
    [admin, userInfo],
  )
  const rowsWithUsage = React.useMemo(
    () =>
      data.map((row) => {
        const usage = bucketUsage?.get(row.Name)
        const BucketHref = getBucketHref(row.Name)
        if (!usage) return { ...row, BucketHref }

        return {
          ...row,
          BucketHref,
          Count: usage.objectsCount,
          SizeBytes: usage.sizeBytes,
          InitialUsage: "initial" in usage ? usage.initial : undefined,
          EstimatedUsage: "estimated" in usage ? usage.estimated : undefined,
          ObservedAt: "completedAt" in usage ? usage.completedAt : undefined,
        }
      }),
    [bucketUsage, data, getBucketHref],
  )
  const columns: ColumnDef<BucketListViewRow>[] = React.useMemo(
    () => [
      {
        header: () => t("Bucket"),
        accessorKey: "Name",
        cell: BucketNameCell,
      },
      {
        header: () => t("Creation Date"),
        accessorKey: "CreationDate",
        cell: ({ row }) => formatDateTime(row.original.CreationDate),
      },
      {
        header: () => t("Object Count"),
        accessorKey: "Count",
        enableSorting: !admin,
        meta: { align: "end" },
        cell: ({ row }) =>
          row.original.Count !== undefined ? (
            <span>
              {formatInteger(row.original.Count)}
              {row.original.Stale && (
                <span
                  className="ms-2 text-xs text-muted-foreground"
                  title={row.original.ObservedAt ? formatDateTime(row.original.ObservedAt) : undefined}
                >
                  {t("Stale")}
                </span>
              )}
              {row.original.EstimatedUsage && (
                <span
                  className="ms-2 text-xs text-muted-foreground"
                  title={
                    row.original.ObservedAt
                      ? t("Estimated from last complete scan at {time}; writes are still in progress", {
                          time: formatDateTime(row.original.ObservedAt),
                        })
                      : undefined
                  }
                >
                  {t("Estimated")}
                </span>
              )}
              {row.original.InitialUsage && (
                <span className="ms-2 text-xs text-muted-foreground">{t("Initial statistics")}</span>
              )}
            </span>
          ) : usageLoading ? (
            <Spinner className="size-3 text-muted-foreground" />
          ) : row.original.UsageState === "PERMISSION_DENIED" ? (
            t("Access Denied")
          ) : (
            "--"
          ),
      },
      {
        header: () => t("Size"),
        id: "SizeBytes",
        enableSorting: !admin,
        meta: { align: "end" },
        accessorFn: (row) => row.SizeBytes,
        cell: ({ row }) =>
          row.original.SizeBytes === undefined && usageLoading ? (
            <Spinner className="size-3 text-muted-foreground" />
          ) : (
            formatBytes(row.original.SizeBytes)
          ),
      },
      {
        header: () => t("Access Policy"),
        accessorKey: "IsPublic",
        enableSorting: !admin,
        cell: ({ row }) => {
          if (typeof row.original.IsPublic === "boolean") {
            return row.original.IsPublic ? (
              <span className="text-destructive">{t("Public")}</span>
            ) : (
              <span className="text-muted-foreground">{t("Private")}</span>
            )
          }
          return policyLoading ? (
            <Spinner className="size-3 text-muted-foreground" />
          ) : row.original.PolicyState === "PERMISSION_DENIED" ? (
            t("Access Denied")
          ) : admin ? (
            t("Unknown")
          ) : (
            "-"
          )
        },
      },
    ],
    [admin, formatBytes, policyLoading, t, usageLoading],
  )

  const { table } = useDataTable<BucketListViewRow>({
    data: rowsWithUsage,
    serverSorting: page.sorting,
    columns,
    manualPagination: true,
    getRowId: (row) => row.Name,
  })

  return (
    <>
      <PageHeader
        count={!pending && !loadError && !page.next && !page.previous ? page.allRows.length : undefined}
        actions={
          <>
            <OpenLocation getBucketHref={getBucketHref} />
            <Button variant="outline" onClick={page.refresh}>
              <RiRefreshLine className="size-4" aria-hidden />
              <span>{t("Refresh")}</span>
            </Button>
          </>
        }
      >
        {title}
      </PageHeader>

      <DataTable
        toolbar={
          <SearchInput
            value={searchTerm}
            onChange={setSearchTerm}
            placeholder={t("Search")}
            clearable
            className="max-w-sm"
          />
        }
        keepPreviousData={!loadError && !pending}
        table={table}
        isLoading={pending}
        caption={t("Buckets")}
        errorTitle={
          denied
            ? t("You cannot list buckets. Open a known location by name.")
            : loadError
              ? t("Failed to load bucket list")
              : undefined
        }
        onRetry={page.refresh}
        emptyTitle={searchTerm ? t("No buckets match your search") : t("No Buckets")}
        emptyDescription={searchTerm ? "" : emptyDescription}
      />
      <BucketPages {...page} />
    </>
  )
}
