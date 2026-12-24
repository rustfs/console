"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiRefreshLine, RiSettings5Line, RiDeleteBin5Line } from "@remixicon/react"
import { Button, buttonVariants } from "@/components/ui/button"
import { SearchInput } from "@/components/search-input"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { OpenLocation } from "@/components/buckets/open-location"
import { BucketNewForm } from "@/components/buckets/new-form"
import { BucketUsageOverview } from "@/components/buckets/usage-overview"
import { Spinner } from "@/components/ui/spinner"
import { useKvDirectory } from "@/components/kv-cache/directory"
import { kvHref } from "@/lib/kv-cache/workspace"
import { useS3Ready } from "@/contexts/s3-context"
import { useBucket } from "@/hooks/use-bucket"
import { useObject } from "@/hooks/use-object"
import { usePermissions } from "@/hooks/use-permissions"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime, formatInteger } from "@/lib/functions"
import { normalizeDateToIso } from "@/lib/safe-date"
import {
  getAccountBucketUsage,
  getAccountBucketDisplayUsage,
  getAccountBucketInitialUsage,
  getAccountBucketObservedUsage,
} from "@/lib/account-bucket-usage"
import { BucketNameCell, type BucketNameRow } from "@/components/buckets/name-cell"
import { loadBucketPolicyStatuses } from "@/lib/bucket-policy-status"
import type { BucketKind, MergedBucketRecord } from "@/lib/s3-express"
import { BrowserContent } from "./content"
import type { ColumnDef } from "@tanstack/react-table"

interface BucketRow {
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

type BucketViewRow = BucketRow &
  BucketNameRow & { InitialUsage?: boolean; EstimatedUsage?: boolean; ObservedAt?: number }

function BrowserBucketsPage() {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const router = useRouter()
  const message = useMessage()
  const dialog = useDialog()
  const {
    canCapability,
    checkAction,
    permissionServiceStatus,
    checkCapability,
    mayCapability,
    userInfo,
    isLoading: accountInfoLoading,
    hasFetchedPolicy,
    fetchUserPolicy,
  } = usePermissions()
  const { listBuckets, deleteBucket, getBucketPolicyStatus } = useBucket()
  const { names: cacheBuckets } = useKvDirectory()
  const { usesDefaultEndpoint } = useS3Ready()

  const [formVisible, setFormVisible] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
  const [data, setData] = useState<BucketRow[]>([])
  const [loadError, setLoadError] = useState<"request" | "endpoint" | "denied" | null>(null)
  const [pending, setPending] = useState(true)
  const [policyLoading, setPolicyLoading] = useState(false)
  const fetchIdRef = useRef(0)

  const supportsChecks = permissionServiceStatus !== "unsupported"
  // Administrators can mount before accountinfo returns. That first snapshot
  // invalidates outstanding action checks, so do not start discovery early.
  const readyForDiscovery = !supportsChecks || hasFetchedPolicy
  const canCreateBucket = mayCapability("bucket.create")
  const endpointNotFound = loadError === "endpoint"

  const loadPolicyStatus = useCallback(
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
      } catch {
        if (fetchId !== fetchIdRef.current) return
      } finally {
        if (fetchId === fetchIdRef.current) {
          setPolicyLoading(false)
        }
      }
    },
    [getBucketPolicyStatus, supportsChecks, checkAction],
  )

  const fetchBuckets = useCallback(
    async (options?: { force?: boolean }) => {
      const fetchId = fetchIdRef.current + 1
      fetchIdRef.current = fetchId
      setPending(true)
      setLoadError(null)
      try {
        // The server also evaluates limited, per-bucket discovery for this check.
        // A denied discovery must leave direct access and creation usable.
        if (supportsChecks && !(await checkAction("s3:ListAllMyBuckets"))) {
          if (fetchId !== fetchIdRef.current) return
          setData([])
          setPolicyLoading(false)
          setLoadError("denied")
          return
        }
        if (fetchId !== fetchIdRef.current) return
        const response = await listBuckets(options)
        if (fetchId !== fetchIdRef.current) return

        const buckets = ((response as { Buckets?: Array<Partial<MergedBucketRecord>> })?.Buckets ?? [])
          .map((item): BucketRow | null => {
            const name = item?.Name
            if (!name) return null

            const bucketRow: BucketRow = {
              Name: name,
              CreationDate: normalizeDateToIso(item?.CreationDate),
              bucketKind: item?.bucketKind ?? "general",
              ...(item?.zoneId ? { zoneId: item.zoneId } : {}),
              ...(item?.bucketArn ? { bucketArn: item.bucketArn } : {}),
              ...(item?.legacyExpressSuffix ? { legacyExpressSuffix: true } : {}),
            }

            return bucketRow
          })
          .filter((bucket): bucket is BucketRow => bucket !== null)
          .sort((a, b) => a.Name.localeCompare(b.Name))

        setData(buckets)
        setPending(false)

        // Refresh invalidates in-flight permission checks. Wait for that
        // boundary before asking about policy visibility for the new rows.
        const generalBucketNames = buckets
          .filter((bucket) => bucket.bucketKind !== "directory")
          .map((bucket) => bucket.Name)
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
      } catch (error) {
        if (fetchId !== fetchIdRef.current) return
        console.error("Failed to fetch buckets:", error)
        const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
        setData([])
        setPolicyLoading(false)
        setLoadError(status === 403 ? "denied" : usesDefaultEndpoint && status === 404 ? "endpoint" : "request")
      } finally {
        if (fetchId === fetchIdRef.current) {
          setPending(false)
        }
      }
    },
    [fetchUserPolicy, listBuckets, loadPolicyStatus, usesDefaultEndpoint, checkAction, supportsChecks],
  )

  useEffect(() => {
    if (!readyForDiscovery) return
    void fetchBuckets({ force: true })
    return () => {
      fetchIdRef.current++
    }
  }, [fetchBuckets, readyForDiscovery])

  const usageLoading = accountInfoLoading || !hasFetchedPolicy
  const bucketUsage = useMemo(() => getAccountBucketUsage(userInfo), [userInfo])
  const displayUsage = useMemo(() => getAccountBucketDisplayUsage(userInfo), [userInfo])
  const initialUsage = useMemo(() => getAccountBucketInitialUsage(userInfo), [userInfo])
  const observedUsage = useMemo(() => getAccountBucketObservedUsage(userInfo), [userInfo])
  useEffect(() => {
    if (!hasFetchedPolicy || data.length === 0) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void fetchUserPolicy()
    }, 30000)
    return () => window.clearInterval(timer)
  }, [hasFetchedPolicy, data.length, fetchUserPolicy])
  const rowsWithUsage = useMemo(
    () =>
      data.map((row) => {
        if (cacheBuckets.has(row.Name)) return { ...row, BucketHref: kvHref(row.Name) }
        const usage = displayUsage.get(row.Name)
        const BucketHref = `/browser?bucket=${encodeURIComponent(row.Name)}`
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
    [displayUsage, data, cacheBuckets],
  )
  const filteredData = useMemo(
    () =>
      searchTerm
        ? rowsWithUsage.filter((bucket) => bucket.Name.toLowerCase().includes(searchTerm.toLowerCase()))
        : rowsWithUsage,
    [rowsWithUsage, searchTerm],
  )

  const objectApi = useObject("")

  const baseColumns: ColumnDef<BucketViewRow>[] = [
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
  ]

  baseColumns.push(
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
      // use numeric bytes for sorting via accessorFn, but display the formatted string
      accessorFn: (row) => (typeof row.SizeBytes === "number" ? row.SizeBytes : undefined),
      cell: ({ row }) =>
        row.original.SizeBytes === undefined && usageLoading ? (
          <Spinner className="size-3 text-muted-foreground" />
        ) : (
          formatBytes(row.original.SizeBytes)
        ),
    },
  )

  baseColumns.push({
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
  })

  baseColumns.push({
    id: "actions",
    header: () => t("Actions"),
    enableSorting: false,
    meta: { width: 200 },
    cell: ({ row }) =>
      cacheBuckets.has(row.original.Name) ? (
        <Button size="sm" variant="outline" onClick={() => router.push(kvHref(row.original.Name))}>
          {t("KV cache buckets")}
        </Button>
      ) : (
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => router.push(`/buckets?bucket=${encodeURIComponent(row.original.Name)}`)}
          >
            <RiSettings5Line className="size-4" aria-hidden />
            <span>{t("Settings")}</span>
          </Button>
          {canCapability("bucket.delete", { bucket: row.original.Name }) ? (
            <Button variant="outline" size="sm" onClick={() => confirmDelete(row.original)}>
              <RiDeleteBin5Line className="size-4" aria-hidden />
              <span>{t("Delete")}</span>
            </Button>
          ) : null}
        </div>
      ),
  })

  const { table } = useDataTable<BucketViewRow>({
    data: filteredData,
    columns: baseColumns,
    manualPagination: true,
    getRowId: (row) => row.Name,
  })

  const handleFormClosed = (value: boolean) => {
    setFormVisible(value)
    if (!value) fetchBuckets({ force: true })
  }

  const confirmDelete = (row: BucketRow) => {
    dialog.error({
      title: t("Warning"),
      content: `${row.Name}: ${t("Are you sure you want to delete this bucket?")}`,
      positiveText: t("Confirm"),
      negativeText: t("Cancel"),
      onPositiveClick: () => deleteItem(row),
    })
  }

  const deleteItem = async (row: BucketRow) => {
    try {
      if (!(await checkCapability("bucket.delete", { bucket: row.Name }))) {
        message.error(t("Access Denied"))
        return
      }
      const files = await objectApi.listObject(row.Name, undefined, 1)
      const hasObjects =
        Boolean((files as { Contents?: Array<{ Key?: string }> })?.Contents?.some((item) => Boolean(item?.Key))) ||
        Boolean((files as { CommonPrefixes?: unknown[] })?.CommonPrefixes?.length)

      if (hasObjects) {
        message.error(t("Bucket is not empty"))
        return
      }

      await deleteBucket(row.Name)
      message.success(t("Delete Success"))
      await fetchBuckets({ force: true })
    } catch (error: unknown) {
      const err = error as { response?: { data?: { message?: string } }; message?: string }
      const msg = err?.response?.data?.message ?? (error as Error)?.message ?? t("Delete Failed")
      message.error(msg)
    }
  }

  return (
    <Page>
      <PageHeader
        actions={
          <>
            {!endpointNotFound && <OpenLocation />}
            {endpointNotFound ? (
              <Link href="/config" className={buttonVariants({ variant: "outline" })}>
                {t("Server Configuration")}
              </Link>
            ) : canCreateBucket ? (
              <Button onClick={() => setFormVisible(true)}>
                <RiAddLine className="size-4" aria-hidden />
                <span>{t("Create Bucket")}</span>
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => fetchBuckets({ force: true })}>
              <RiRefreshLine className="size-4" aria-hidden />
              <span>{t("Refresh")}</span>
            </Button>
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Buckets")}</h1>
      </PageHeader>

      {loadError !== "denied" && (
        <BucketUsageOverview
          names={data.map((bucket) => bucket.Name)}
          usage={bucketUsage}
          initialUsage={initialUsage}
          observedUsage={observedUsage}
          unavailable={pending || loadError !== null}
          usageLoading={pending || usageLoading}
          usageAvailable={Array.isArray(userInfo?.buckets)}
        />
      )}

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
        keepPreviousData={!loadError}
        table={table}
        isLoading={pending}
        caption={t("Buckets")}
        errorTitle={
          loadError === "denied"
            ? t("You cannot list buckets. Open a known location by name.")
            : loadError
              ? t("Failed to load bucket list")
              : undefined
        }
        errorDescription={
          endpointNotFound ? t("Use the remote RustFS API endpoint, including protocol and port if needed.") : undefined
        }
        onRetry={() => void fetchBuckets({ force: true })}
        emptyTitle={searchTerm ? t("No buckets match your search") : t("No Buckets")}
        emptyDescription={searchTerm || !canCreateBucket ? "" : t("Create a bucket to start storing objects.")}
      />

      <BucketNewForm show={formVisible && !endpointNotFound} onShowChange={handleFormClosed} />
    </Page>
  )
}

export default function BrowserPage() {
  const searchParams = useSearchParams()
  const bucketName = searchParams.get("bucket") ?? ""
  const keyPath = searchParams.get("key") ?? ""
  const preview = searchParams.get("preview") === "true"
  const previewKey = searchParams.get("previewKey") ?? ""

  if (bucketName) {
    return (
      <BrowserContent
        key={JSON.stringify([bucketName, keyPath])}
        bucketName={bucketName}
        keyPath={keyPath}
        preview={preview}
        previewKey={previewKey}
      />
    )
  }

  return <BrowserBucketsPage />
}
