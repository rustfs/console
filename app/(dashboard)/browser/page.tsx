"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useState, useMemo, type ReactNode } from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiRefreshLine } from "@remixicon/react"
import { Button, buttonVariants } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { SearchInput } from "@/components/search-input"
import { Page } from "@/components/page"
import { EnterpriseSupportPrompt } from "@/components/enterprise/entry"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { TaskStatsButton } from "@/components/tasks/stats-button"
import { OpenLocation } from "@/components/buckets/open-location"
import { BucketNewForm } from "@/components/buckets/new-form"
import { BucketUsageOverview } from "@/components/buckets/usage-overview"
import { Spinner } from "@/components/ui/spinner"
import { useKvDirectory } from "@/components/kv-cache/directory"
import { kvHref } from "@/lib/kv-cache/workspace"
import { useS3Ready } from "@/contexts/s3-context"
import { useIamActions } from "@/hooks/use-iam-actions"
import { usePermissions } from "@/hooks/use-permissions"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime, formatInteger } from "@/lib/functions"
import {
  getAccountBucketUsage,
  getAccountBucketDisplayUsage,
  getAccountBucketInitialUsage,
  getAccountBucketObservedUsage,
} from "@/lib/account-bucket-usage"
import { BucketNameCell, type BucketNameRow } from "@/components/buckets/name-cell"
import { useBucketPage } from "@/hooks/use-bucket-page"
import { BucketActions } from "@/components/buckets/actions"
import { BucketPages } from "@/components/buckets/pages"
import type { BucketRow } from "@/lib/admin-listings"
import { BrowserContent } from "./content"
import type { CellContext, ColumnDef } from "@tanstack/react-table"

type BucketViewRow = BucketRow &
  BucketNameRow & { InitialUsage?: boolean; EstimatedUsage?: boolean; ObservedAt?: number }

type BucketActionsMeta = { width: number; render: (bucket: BucketViewRow) => ReactNode }

// TanStack mounts cell renderers as components. Keep this one mounted while the
// first menu open resolves permissions, but use the current row and callbacks.
function BucketActionsCell({ column, row }: CellContext<BucketViewRow, unknown>) {
  return (column.columnDef.meta as BucketActionsMeta).render(row.original)
}

function BrowserBucketsPage() {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const router = useRouter()
  const message = useMessage()
  const dialog = useDialog()
  const {
    checkCapability,
    mayCapability,
    userInfo,
    isLoading: accountInfoLoading,
    hasFetchedPolicy,
    canAction,
    isOwner,
  } = usePermissions()
  const { hasFeature, loading: discovering } = useIamActions()
  const { names: cacheBuckets } = useKvDirectory()
  const { usesDefaultEndpoint } = useS3Ready()

  const [formVisible, setFormVisible] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
  // An account-wide Table grant can still exclude individual S3 buckets.
  const [selection, setSelection] = useState<"ALL" | "GENERAL">()
  const canFilter = hasFeature("BUCKET_KIND_FILTER") && (isOwner || canAction("admin:GetTableBucket", { bucket: "" }))
  const mode = selection ?? (isOwner ? "GENERAL" : "ALL")
  const kind = canFilter && mode === "GENERAL" ? "GENERAL" : undefined
  const page = useBucketPage({ view: "FULL", kind, search: searchTerm, enabled: !isOwner || !discovering })
  const { rows: data, error: loadError, pending, policyLoading, admin } = page
  const unfilteredFallback = kind === "GENERAL" && admin && !page.kind
  const canCreateBucket = hasFetchedPolicy && mayCapability("bucket.create")
  const endpointNotFound = usesDefaultEndpoint && loadError === "endpoint"
  const usageLoading = !admin && (accountInfoLoading || !hasFetchedPolicy)
  const bucketUsage = useMemo(() => (admin ? new Map() : getAccountBucketUsage(userInfo)), [admin, userInfo])
  const displayUsage = useMemo(() => (admin ? undefined : getAccountBucketDisplayUsage(userInfo)), [admin, userInfo])
  const initialUsage = useMemo(() => (admin ? undefined : getAccountBucketInitialUsage(userInfo)), [admin, userInfo])
  const observedUsage = useMemo(() => (admin ? undefined : getAccountBucketObservedUsage(userInfo)), [admin, userInfo])
  const rowsWithUsage = useMemo(
    () =>
      data.map((row) => {
        if (cacheBuckets.has(row.Name)) return { ...row, BucketHref: kvHref(row.Name) }
        const usage = displayUsage?.get(row.Name)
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
      // use numeric bytes for sorting via accessorFn, but display the formatted string
      accessorFn: (row) => row.SizeBytes,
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
  })

  baseColumns.push({
    id: "actions",
    header: () => t("Actions"),
    enableSorting: false,
    cell: BucketActionsCell,
    meta: {
      width: 200,
      render: (bucket) =>
        cacheBuckets.has(bucket.Name) ? (
          <Button size="sm" variant="outline" onClick={() => router.push(kvHref(bucket.Name))}>
            {t("KV cache buckets")}
          </Button>
        ) : (
          <BucketActions
            bucket={bucket.Name}
            settings={() => router.push(`/buckets?bucket=${encodeURIComponent(bucket.Name)}`)}
            remove={bucket.deleteBucket ? () => confirmDelete(bucket) : undefined}
          />
        ),
    } satisfies BucketActionsMeta,
  })

  const { table } = useDataTable<BucketViewRow>({
    data: rowsWithUsage,
    serverSorting: page.sorting,
    columns: baseColumns,
    manualPagination: true,
    getRowId: (row) => row.Name,
  })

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
      if (!row.deleteBucket) throw new Error(t("Unavailable"))
      await row.deleteBucket()
      message.success(t("Delete Success"))
      page.refresh()
    } catch (error: unknown) {
      const err = error as { name?: string; message?: string; reason?: string; status?: number }
      if (err?.reason === "BUCKET_NOT_EMPTY" || err?.name === "BucketNotEmpty") message.error(t("Bucket is not empty"))
      else if (err?.reason === "ETAG_MISMATCH") message.error(t("Configuration changed. Refresh and try again."))
      else if (err?.status === 403) message.error(t("Access Denied"))
      else message.error(err?.message ?? t("Delete Failed"))
    }
  }

  return (
    <Page>
      <PageHeader
        actions={
          <>
            {!endpointNotFound && <OpenLocation />}
            {!endpointNotFound && <TaskStatsButton />}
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
            <Button variant="outline" onClick={page.refresh}>
              <RiRefreshLine className="size-4" aria-hidden />
              <span>{t("Refresh")}</span>
            </Button>
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("S3 Buckets")}</h1>
      </PageHeader>

      {loadError !== "denied" && (
        <BucketUsageOverview
          names={page.allRows.map((bucket) => bucket.Name)}
          page={admin ? { rows: data, number: page.page } : undefined}
          usage={bucketUsage}
          initialUsage={initialUsage}
          observedUsage={observedUsage}
          unavailable={pending || !!loadError}
          usageLoading={pending || usageLoading}
          usageAvailable={admin || Array.isArray(userInfo?.buckets)}
        />
      )}

      {page.created && (
        <Link
          className="break-all text-primary hover:underline"
          href={`/browser?bucket=${encodeURIComponent(page.created)}`}
        >
          {page.created}
        </Link>
      )}

      <DataTable
        toolbar={
          <>
            <SearchInput
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder={t("Search")}
              aria-label={t("Search buckets")}
              clearable
              className="max-w-sm"
            />
            {canFilter && !unfilteredFallback ? (
              <ToggleGroup
                variant="outline"
                className="flex-wrap"
                aria-label={t("S3 Buckets")}
                value={[mode]}
                onValueChange={([next]) => {
                  if (next === "ALL" || next === "GENERAL") setSelection(next)
                }}
              >
                <ToggleGroupItem
                  value="ALL"
                  className="min-h-11 underline-offset-4 aria-pressed:border-primary aria-pressed:underline sm:min-h-0"
                >
                  {t("All S3 buckets")}
                </ToggleGroupItem>
                <ToggleGroupItem
                  value="GENERAL"
                  className="min-h-11 underline-offset-4 aria-pressed:border-primary aria-pressed:underline sm:min-h-0"
                >
                  {t("General purpose")}
                </ToggleGroupItem>
              </ToggleGroup>
            ) : (
              <span className="text-sm text-muted-foreground">{t("All S3 buckets")}</span>
            )}
          </>
        }
        keepPreviousData={!loadError && !pending}
        table={table}
        isLoading={pending}
        caption={t("S3 Buckets")}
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
        onRetry={page.refresh}
        emptyTitle={searchTerm ? t("No buckets match your search") : t("No Buckets")}
        emptyDescription={searchTerm || !canCreateBucket ? "" : t("Create a bucket to start storing objects.")}
      />

      <BucketPages {...page} />
      {!pending && !loadError && !formVisible && !searchTerm && <EnterpriseSupportPrompt source="buckets" />}
      <BucketNewForm
        show={formVisible && !endpointNotFound}
        onShowChange={setFormVisible}
        onProvisioned={page.recordProvisioned}
      />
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
        exact={searchParams.get("exact") === "true"}
        preview={preview}
        previewKey={previewKey}
      />
    )
  }

  return <BrowserBucketsPage />
}
