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
import { useBucket } from "@/hooks/use-bucket"
import { usePermissions } from "@/hooks/use-permissions"
import { Spinner } from "@/components/ui/spinner"
import { formatDateTime, formatInteger } from "@/lib/functions"
import { normalizeDateToIso } from "@/lib/safe-date"
import { getAccountBucketDisplayUsage } from "@/lib/account-bucket-usage"
import { BucketNameCell, type BucketNameRow } from "@/components/buckets/name-cell"
import { loadBucketPolicyStatuses } from "@/lib/bucket-policy-status"
import type { BucketKind, MergedBucketRecord } from "@/lib/s3-express"
import type { ColumnDef } from "@tanstack/react-table"

export interface BucketListRow {
  Name: string
  CreationDate: string
  Count?: number
  SizeBytes?: number
  IsPublic?: boolean
  bucketKind?: BucketKind
  zoneId?: string
  bucketArn?: string
  legacyExpressSuffix?: boolean
}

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
  const { listBuckets, getBucketPolicyStatus } = useBucket()
  const {
    userInfo,
    isLoading: accountInfoLoading,
    hasFetchedPolicy,
    fetchUserPolicy,
    checkAction,
    permissionServiceStatus,
  } = usePermissions()
  const supportsChecks = permissionServiceStatus !== "unsupported"
  // Administrators can mount before accountinfo returns. That first snapshot
  // invalidates outstanding action checks, so do not start discovery early.
  const readyForDiscovery = !supportsChecks || hasFetchedPolicy
  const [denied, setDenied] = React.useState(false)

  const [searchTerm, setSearchTerm] = React.useState("")
  const [data, setData] = React.useState<BucketListRow[]>([])
  const [loadError, setLoadError] = React.useState(false)
  const [pending, setPending] = React.useState(true)
  const [policyLoading, setPolicyLoading] = React.useState(false)
  const fetchIdRef = React.useRef(0)

  const loadPolicyStatus = React.useCallback(
    async (fetchId: number, bucketNames: string[]) => {
      if (bucketNames.length === 0) {
        setPolicyLoading(false)
        return
      }

      try {
        const policyMap = await loadBucketPolicyStatuses(bucketNames, async (bucket) => {
          if (supportsChecks && !(await checkAction("s3:GetBucketPolicyStatus", { bucket }))) return {}
          if (fetchId !== fetchIdRef.current) return {}
          return getBucketPolicyStatus(bucket)
        })
        if (fetchId !== fetchIdRef.current) return

        setData((prev) =>
          prev.map((row) => ({
            ...row,
            IsPublic: policyMap[row.Name],
          })),
        )
      } finally {
        if (fetchId === fetchIdRef.current) {
          setPolicyLoading(false)
        }
      }
    },
    [getBucketPolicyStatus, supportsChecks, checkAction],
  )

  const fetchBuckets = React.useCallback(
    async (options?: { force?: boolean }) => {
      const fetchId = fetchIdRef.current + 1
      fetchIdRef.current = fetchId
      setPending(true)
      setLoadError(false)
      setDenied(false)
      try {
        if (supportsChecks && !(await checkAction("s3:ListAllMyBuckets"))) {
          if (fetchId !== fetchIdRef.current) return
          setData([])
          setPolicyLoading(false)
          setDenied(true)
          return
        }
        if (fetchId !== fetchIdRef.current) return
        const response = await listBuckets(options)
        if (fetchId !== fetchIdRef.current) return

        const buckets = ((response as { Buckets?: Array<Partial<MergedBucketRecord>> })?.Buckets ?? [])
          .map((item): BucketListRow | null => {
            const name = item?.Name
            if (!name) return null

            return {
              Name: name,
              CreationDate: normalizeDateToIso(item?.CreationDate),
              bucketKind: item?.bucketKind ?? "general",
              ...(item?.zoneId ? { zoneId: item.zoneId } : {}),
              ...(item?.bucketArn ? { bucketArn: item.bucketArn } : {}),
              ...(item?.legacyExpressSuffix ? { legacyExpressSuffix: true } : {}),
            }
          })
          .filter((bucket): bucket is BucketListRow => bucket !== null)
          .sort((a, b) => a.Name.localeCompare(b.Name))

        setData(buckets)

        const generalBucketNames = buckets
          .filter((bucket) => bucket.bucketKind !== "directory")
          .map((bucket) => bucket.Name)
        // Refresh invalidates in-flight permission checks. Wait for that
        // boundary before asking about policy visibility for the new rows.
        if (generalBucketNames.length > 0) {
          setPolicyLoading(true)
          if (options?.force) await fetchUserPolicy()
          if (fetchId !== fetchIdRef.current) return
          void loadPolicyStatus(fetchId, generalBucketNames)
        } else {
          if (options?.force) await fetchUserPolicy()
          if (fetchId !== fetchIdRef.current) return
          setPolicyLoading(false)
        }
      } catch {
        if (fetchId !== fetchIdRef.current) return
        setData([])
        setLoadError(true)
      } finally {
        if (fetchId === fetchIdRef.current) {
          setPending(false)
        }
      }
    },
    [fetchUserPolicy, listBuckets, loadPolicyStatus, checkAction, supportsChecks],
  )

  React.useEffect(() => {
    if (!readyForDiscovery) return
    void fetchBuckets()
    return () => {
      fetchIdRef.current++
    }
  }, [fetchBuckets, readyForDiscovery])

  const usageLoading = accountInfoLoading || !hasFetchedPolicy
  const bucketUsage = React.useMemo(() => getAccountBucketDisplayUsage(userInfo), [userInfo])
  React.useEffect(() => {
    if (!hasFetchedPolicy || data.length === 0) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void fetchUserPolicy()
    }, 30000)
    return () => window.clearInterval(timer)
  }, [hasFetchedPolicy, data.length, fetchUserPolicy])
  const rowsWithUsage = React.useMemo(
    () =>
      data.map((row) => {
        const usage = bucketUsage.get(row.Name)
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
  const filteredData = React.useMemo(
    () =>
      searchTerm
        ? rowsWithUsage.filter((bucket) => bucket.Name.toLowerCase().includes(searchTerm.toLowerCase()))
        : rowsWithUsage,
    [rowsWithUsage, searchTerm],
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
        meta: { align: "end" },
        cell: ({ row }) =>
          typeof row.original.Count === "number" ? (
            <span>
              {formatInteger(row.original.Count)}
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
          ) : (
            "--"
          ),
      },
      {
        header: () => t("Size"),
        id: "SizeBytes",
        meta: { align: "end" },
        accessorFn: (row) => (typeof row.SizeBytes === "number" ? row.SizeBytes : undefined),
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
        cell: ({ row }) => {
          if (typeof row.original.IsPublic === "boolean") {
            return row.original.IsPublic ? (
              <span className="text-destructive">{t("Public")}</span>
            ) : (
              <span className="text-muted-foreground">{t("Private")}</span>
            )
          }
          return policyLoading ? <Spinner className="size-3 text-muted-foreground" /> : "-"
        },
      },
    ],
    [formatBytes, policyLoading, t, usageLoading],
  )

  const { table } = useDataTable<BucketListViewRow>({
    data: filteredData,
    columns,
    manualPagination: true,
    getRowId: (row) => row.Name,
  })

  return (
    <>
      <PageHeader
        count={!pending && !loadError ? data.length : undefined}
        actions={
          <>
            <OpenLocation getBucketHref={getBucketHref} />
            <Button variant="outline" onClick={() => fetchBuckets({ force: true })}>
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
        keepPreviousData={!loadError && !denied}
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
        onRetry={() => void fetchBuckets({ force: true })}
        emptyTitle={searchTerm ? t("No buckets match your search") : t("No Buckets")}
        emptyDescription={searchTerm ? "" : emptyDescription}
      />
    </>
  )
}
