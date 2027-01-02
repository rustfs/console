"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import Link from "next/link"
import { useTranslation } from "react-i18next"
import {
  RiFileAddLine,
  RiDeleteBin5Line,
  RiDownloadCloud2Line,
  RiRefreshLine,
  RiFolderLine,
  RiFileLine,
  RiEyeLine,
  RiEdit2Line,
  RiFileCopyLine,
  RiFolderTransferLine,
  RiArrowUpSLine,
  RiArrowDownSLine,
  RiMore2Line,
  RiFileAddFill,
} from "@remixicon/react"
import { Badge } from "@/components/ui/badge"
import { Alert, AlertDescription } from "@/components/ui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { SearchInput } from "@/components/search-input"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { DANGER_BUTTON_CLASS } from "@/components/danger-button"
import { Spinner } from "@/components/ui/spinner"
import { useDataTable } from "@/hooks/use-data-table"
import { useObject } from "@/hooks/use-object"
import type { ObjectReader } from "@/lib/admin-listings"
import { useLocalStorage } from "@/hooks/use-local-storage"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { isForceCleanupTarget, type CapabilityCheck } from "@/lib/permission-capabilities"
import { useAdmin } from "@/contexts/api-context"
import { useKvDirectory } from "@/components/kv-cache/directory"
import { ObjectJobDialog } from "@/components/object/job-dialog"
import type { ObjectJob } from "@/lib/admin-object-jobs"
import type { Deletion } from "@/lib/admin-object-jobs"
import { useMessage } from "@/lib/feedback/message"
import { saveMedia } from "@/lib/object-media"
import { getObjectZipDownloadFilename } from "@/lib/object-zip-download"
import { formatDateTime } from "@/lib/functions"
import { cn } from "@/lib/utils"
import { normalizeDateToIso } from "@/lib/safe-date"
import { buildBucketPath } from "@/lib/bucket-path"
import {
  OBJECT_LIST_DELETED_VIEW_STORAGE_KEY,
  createObjectListScope,
  deletedObjectAccessibleLabelKey,
  readObjectListDeletedViewDefault,
  resolveObjectListDeletedView,
  resolveObjectListDisplayState,
  shouldApplyObjectListResponse,
  shouldResetObjectListPagination,
  shouldResetObjectListSearch,
  shouldShowObjectListRow,
  type ObjectListDeletedView,
} from "@/lib/object-list-state"
import {
  OBJECT_LIST_DEFAULT_PAGE_SIZE,
  OBJECT_LIST_PAGE_SIZE_OPTIONS,
  resolveObjectListPageSize,
} from "@/lib/object-list-pagination"
import { type ObjectZipCreator } from "@/lib/object-zip-download"
import {
  buildRenamedObjectKey,
  getObjectBaseName,
  validateObjectRename,
  type ObjectRenameValidation,
} from "@/lib/object-rename"
import { ObjectNewForm } from "@/components/object/new-form"
import { TaskStatsButton } from "@/components/tasks/stats-button"
import { ObjectTransferDialog } from "@/components/object/transfer-dialog"
import { ObjectAppendDialog } from "@/components/s3-express/append-dialog"
import { useBucketKind, useS3ExpressSession } from "@/hooks/use-s3-express"
import { classifyExpressObjectError, isValidClientToken, type S3ExpressZonalClient } from "@/lib/s3-express"
import type { ColumnDef } from "@tanstack/react-table"

interface ObjectRow {
  Key: string
  VersionId?: string
  Revision?: string
  ETag?: string
  Actions?: string[]
  type: "prefix" | "object"
  Size?: number | bigint
  LastModified: string
  deleted: boolean
}

type ObjectListError = "accessDenied" | "loadFailed"

const OBJECT_ACTION_MENU_ITEM_CLASS = "min-h-11 lg:min-h-8"

const OBJECT_LIST_DELETED_VIEW_OPTIONS: Array<{ value: ObjectListDeletedView; labelKey: string }> = [
  { value: "hide", labelKey: "Hide Deleted Objects" },
  { value: "show", labelKey: "Show Deleted Objects" },
  { value: "only", labelKey: "Show Only Deleted Objects" },
]
const OBJECT_LIST_PAGE_SIZE_STORAGE_KEY = "object-list-page-size"

function isAccessDeniedError(error: unknown): boolean {
  const serviceError = error as {
    $metadata?: { httpStatusCode?: number }
    status?: number
    Code?: string
    name?: string
    message?: string
  }
  if (serviceError?.status === 403 || serviceError?.$metadata?.httpStatusCode === 403) return true

  const code = (serviceError?.Code ?? serviceError?.name ?? serviceError?.message ?? "").toLowerCase()
  return code === "accessdenied" || code === "forbidden" || code.includes("access denied")
}

function ObjectActionGate({
  children,
}: {
  children: (active: boolean, onOpenChange: (open: boolean) => void, pending: boolean) => React.ReactNode
}) {
  const [open, setOpen] = React.useState(false)
  const { hasPendingChecks } = usePermissions()
  return children(open, setOpen, open && hasPendingChecks())
}

interface ObjectListProps {
  reader: ObjectReader | null | "failed"
  bucket: string
  isDirectoryBucket?: boolean
  zonalClient?: S3ExpressZonalClient | null
  buildPath?: (path?: string | string[]) => string
  heading?: React.ReactNode
  navigation?: React.ReactNode
  path: string
  onOpenInfo: (bucket: string, key: string) => void
  onUploadClick: (bucketEtag?: string) => void
  canUpload?: boolean
  onRefresh?: () => void
  refreshTrigger?: number
  onPreview: (params: { key?: string; data?: Record<string, unknown> }) => void
}

export function ObjectList({
  reader,
  bucket,
  isDirectoryBucket: isDirectoryBucketProp,
  zonalClient: zonalClientProp,
  buildPath,
  heading,
  navigation,
  path,
  onOpenInfo,
  onUploadClick,
  canUpload = false,
  onRefresh,
  refreshTrigger = 0,
  onPreview,
}: ObjectListProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const { getObjectDeletion, getObjectTransfer, objects, getObjectZipDownload } = useAdmin()
  const { names: kvBuckets } = useKvDirectory()
  const { downloadObject } = useObject(bucket)
  const bucketEtag = React.useRef<string | undefined>(undefined)
  const cursors = React.useRef(new Set<string>())
  const {
    canCapability,
    mayCapability,
    checkCapability,
    canAction,
    hasPendingChecks,
    isAdmin,
    hasFetchedPolicy,
    isLoading,
  } = usePermissions()
  const bucketKindInfo = useBucketKind(bucket) as
    | {
        bucketKind?: "general" | "directory" | "unknown"
        isDirectoryBucket?: boolean
        loading?: boolean
        reload?: () => Promise<void>
      }
    | null
    | undefined
  const reloadBucketKind = bucketKindInfo?.reload
  const reloadBucketKindRef = React.useRef(reloadBucketKind)
  React.useEffect(() => {
    reloadBucketKindRef.current = reloadBucketKind
  }, [reloadBucketKind])
  const hookBucketKind =
    bucketKindInfo?.bucketKind ??
    (bucketKindInfo?.isDirectoryBucket === true
      ? "directory"
      : bucketKindInfo?.isDirectoryBucket === false
        ? "general"
        : bucketKindInfo
          ? "unknown"
          : "general")
  const activeBucketKind = isDirectoryBucketProp === true ? "directory" : hookBucketKind
  const isDirectoryBucket = activeBucketKind === "directory"
  const bucketKindUnknown = activeBucketKind === "unknown"
  const bucketKindLoading = Boolean(bucketKindInfo?.loading)
  const sessionHook = useS3ExpressSession(isDirectoryBucket && !zonalClientProp ? bucket : "") as
    | { zonalClient?: S3ExpressZonalClient | null }
    | null
    | undefined
  const activeZonalClient = zonalClientProp ?? sessionHook?.zonalClient ?? null

  const [searchTerm, setSearchTerm] = React.useState("")
  const [storedDeletedView, setDeletedView] = useLocalStorage<ObjectListDeletedView>(
    OBJECT_LIST_DELETED_VIEW_STORAGE_KEY,
    readObjectListDeletedViewDefault(),
  )
  const [creation, setCreation] = React.useState<{ kind: "FILE" | "FOLDER"; etag?: string; scope: string }>()
  const [storedPageSize, setStoredPageSize] = useLocalStorage<unknown>(
    OBJECT_LIST_PAGE_SIZE_STORAGE_KEY,
    OBJECT_LIST_DEFAULT_PAGE_SIZE,
  )
  const deletedView = resolveObjectListDeletedView(storedDeletedView)
  const [loading, setLoading] = React.useState(false)
  const [listError, setListError] = React.useState<ObjectListError | null>(null)
  const [loadMoreError, setLoadMoreError] = React.useState(false)
  const [snapshotChanged, setSnapshotChanged] = React.useState(false)
  const [data, setData] = React.useState<ObjectRow[]>([])
  const [nextToken, setNextToken] = React.useState<string | undefined>()
  const [showScrollShortcuts, setShowScrollShortcuts] = React.useState(false)
  const [versioningEnabledBucket, setVersioningEnabledBucket] = React.useState<string | null>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false)
  const [deleteDialogKeys, setDeleteDialogKeys] = React.useState<string[]>([])
  const partialSelection = React.useRef(false)
  const [deleteOffer, setDeleteOffer] = React.useState<{
    source: typeof getObjectDeletion
    submit?: Awaited<ReturnType<typeof getObjectDeletion>>
    failed?: boolean
  }>()
  const [activeJob, setActiveJob] = React.useState<{
    scope: string
    job: ObjectJob
    title: string
    success: string
    removed?: string[]
    destination?: { bucket: string; object: string }
    remaining?: string[]
  }>()
  React.useEffect(() => {
    if (!deleteDialogOpen || deleteOffer || isDirectoryBucket) return
    let active = true
    getObjectDeletion().then(
      (submit) => {
        if (active) setDeleteOffer({ source: getObjectDeletion, submit, failed: !submit })
      },
      () => {
        if (active) setDeleteOffer({ source: getObjectDeletion, failed: true })
      },
    )
    return () => {
      active = false
    }
  }, [deleteDialogOpen, deleteOffer, getObjectDeletion, isDirectoryBucket])
  const removal = deleteOffer?.source === getObjectDeletion ? deleteOffer : undefined
  const actionScope = `${bucket}\0${path}`
  const actionScopeRef = React.useRef(actionScope)
  React.useEffect(() => {
    actionScopeRef.current = actionScope
  }, [actionScope])
  const [deleteDialogScope, setDeleteDialogScope] = React.useState(actionScope)
  const deleteDialogForVersionedBucket =
    deleteDialogOpen && deleteDialogScope === actionScope && versioningEnabledBucket === bucket
  const deleteCheckRef = React.useRef(false)
  const [checkingDelete, setCheckingDelete] = React.useState(false)
  const [deleteAllVersions, setDeleteAllVersions] = React.useState(false)
  const [forceCleanupTarget, setForceCleanupTarget] = React.useState<{ bucket: string; objectKey: string } | null>(null)
  const [checkingForceCleanup, setCheckingForceCleanup] = React.useState(false)
  const [renameDialogOpen, setRenameDialogOpen] = React.useState(false)
  const [renameSourceKey, setRenameSourceKey] = React.useState("")
  const [renameDialogScope, setRenameDialogScope] = React.useState(actionScope)
  const [renameName, setRenameName] = React.useState("")
  const [renameOverwriteGuard, setRenameOverwriteGuard] = React.useState(true)
  const [renameClientToken, setRenameClientToken] = React.useState("")
  const [renameError, setRenameError] = React.useState("")
  const [renameSubmitting, setRenameSubmitting] = React.useState(false)
  const renameSubmittingRef = React.useRef(false)
  const [appendTarget, setAppendTarget] = React.useState<{ key: string; size?: number } | null>(null)
  const [transfer, setTransfer] = React.useState<{ mode: "copy" | "move"; key: string } | null>(null)
  const refreshButtonRef = React.useRef<HTMLButtonElement>(null)
  const actionTriggerRef = React.useRef<HTMLElement | null>(null)
  const rowActionTriggerRefs = React.useRef(new Map<string, HTMLButtonElement>())
  const setRowActionTrigger = React.useCallback((rowId: string, node: HTMLButtonElement | null) => {
    if (node) {
      rowActionTriggerRefs.current.set(rowId, node)
    } else {
      rowActionTriggerRefs.current.delete(rowId)
    }
  }, [])
  const getRowActionTrigger = React.useCallback((rowId: string) => rowActionTriggerRefs.current.get(rowId) ?? null, [])
  const returnFocusToAction = React.useCallback(
    () => (actionTriggerRef.current?.isConnected ? actionTriggerRef.current : refreshButtonRef.current),
    [],
  )

  const prefix = path
  // The management reader authorizes the exact prefix. Other routes may allow upload without listing.
  const directRead = typeof reader === "function" && (isAdmin || isDirectoryBucket)
  const refreshingPolicy = directRead && !isDirectoryBucket && hasFetchedPolicy && isLoading
  const canList = directRead
    ? !refreshingPolicy
    : typeof reader === "function" && canAction("s3:ListBucket", { bucket, prefix })
  const checkingList = refreshingPolicy || (!canList && hasPendingChecks(buildBucketPath(bucket, prefix)))
  const storedSize = resolveObjectListPageSize(storedPageSize)
  const resolvedPageSize = Math.min(storedSize, 500)
  const [submittedSearch, setSubmittedSearch] = React.useState<{ scope: string; term: string }>()
  React.useEffect(() => {
    const term = searchTerm.trim()
    const timer = window.setTimeout(() => setSubmittedSearch(term ? { scope: actionScope, term } : undefined), 250)
    return () => window.clearTimeout(timer)
  }, [actionScope, searchTerm])
  const search = submittedSearch?.scope === actionScope ? submittedSearch.term : ""
  const requestedView: ObjectListDeletedView = isDirectoryBucket ? "hide" : deletedView
  const onlyDeleted = !isDirectoryBucket && deletedView === "only"
  const includeDeleted = !isDirectoryBucket && deletedView !== "hide"
  const listScope = React.useMemo(
    () =>
      createObjectListScope({
        bucket,
        prefix,
        pageSize: resolvedPageSize,
        includeDeleted,
        deletedView: requestedView,
        search,
      }),
    [bucket, prefix, resolvedPageSize, includeDeleted, requestedView, search],
  )
  const rowsByKey = React.useMemo(() => {
    const rows = new Map<string, ObjectRow>()
    for (const row of data) if (!rows.has(row.Key)) rows.set(row.Key, row)
    return rows
  }, [data])
  useCapabilityChecks([
    ...(deleteDialogForVersionedBucket
      ? deleteDialogKeys
          .filter((key) => removal?.submit || rowsByKey.get(key)?.type !== "prefix")
          .flatMap<CapabilityCheck>((key) => [
            { capability: "objects.version.list", context: { bucket, prefix: key } },
            { capability: "objects.version.delete", context: { bucket, objectKey: key } },
          ])
      : []),
  ])

  const bucketPath = React.useCallback(
    (p?: string | string[]) => (buildPath ? buildPath(p) : buildBucketPath(bucket, p)),
    [bucket, buildPath],
  )
  const requestIdRef = React.useRef(0)
  const inFlight = React.useRef<AbortController | null>(null)
  React.useEffect(
    () => () => {
      requestIdRef.current++
      inFlight.current?.abort()
    },
    [],
  )
  const activeScopeRef = React.useRef(listScope)
  const previousScopeRef = React.useRef(listScope)
  const loadingRef = React.useRef(false)

  React.useEffect(() => {
    activeScopeRef.current = listScope
  }, [listScope])

  React.useEffect(() => {
    loadingRef.current = loading
  }, [loading])

  const updateScrollShortcutVisibility = React.useCallback(() => {
    setShowScrollShortcuts(document.documentElement.scrollHeight > window.innerHeight)
  }, [])

  React.useEffect(() => {
    updateScrollShortcutVisibility()
  }, [data.length, loading, updateScrollShortcutVisibility])

  React.useEffect(() => {
    updateScrollShortcutVisibility()
    window.addEventListener("resize", updateScrollShortcutVisibility)
    window.addEventListener("scroll", updateScrollShortcutVisibility, { passive: true })

    return () => {
      window.removeEventListener("resize", updateScrollShortcutVisibility)
      window.removeEventListener("scroll", updateScrollShortcutVisibility)
    }
  }, [updateScrollShortcutVisibility])

  const scrollToTop = React.useCallback(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" })
  }, [])

  const scrollToBottom = React.useCallback(() => {
    window.scrollTo({ top: document.documentElement.scrollHeight, left: 0, behavior: "auto" })
  }, [])

  const fetchObjects = React.useCallback(
    async (options?: { token?: string; resetPagination?: boolean; append?: boolean }) => {
      const token = options?.resetPagination ? undefined : options?.token
      const shouldAppend = Boolean(options?.append && token)
      const requestId = requestIdRef.current + 1
      requestIdRef.current = requestId
      const requestScope = activeScopeRef.current
      inFlight.current?.abort()
      if (!reader || reader === "failed") {
        loadingRef.current = reader === null
        setLoading(reader === null)
        setListError(reader !== null ? "loadFailed" : null)
        setData([])
        setNextToken(undefined)
        return
      }
      if (!canList) {
        setVersioningEnabledBucket(null)
        loadingRef.current = false
        setNextToken(undefined)
        setData([])
        setListError(checkingList ? null : "accessDenied")
        setLoading(checkingList)
        return
      }
      loadingRef.current = true
      setLoading(true)
      if (!shouldAppend) {
        setSnapshotChanged(false)
        setListError(null)
      }
      setLoadMoreError(false)
      try {
        const controller = new AbortController()
        inFlight.current = controller
        const r = await reader(
          {
            bucket,
            prefix,
            pageSize: resolvedPageSize,
            pageToken: token,
            deletedView: requestedView === "only" ? "ONLY" : requestedView === "show" ? "SHOW" : "HIDE",
            search,
          },
          controller.signal,
        )
        if (
          !shouldApplyObjectListResponse({
            requestId,
            activeRequestId: requestIdRef.current,
            requestScope,
            activeScope: activeScopeRef.current,
          })
        ) {
          return
        }

        if (!shouldAppend) {
          bucketEtag.current = r.BucketEtag
          cursors.current.clear()
        } else if (bucketEtag.current !== r.BucketEtag) throw new Error("Bucket changed during listing")
        if (r.NextContinuationToken) {
          if (cursors.current.has(r.NextContinuationToken)) throw new Error("Repeated listing cursor")
          cursors.current.add(r.NextContinuationToken)
        }
        setVersioningEnabledBucket(r.versioningEnabled ? bucket : null)
        setNextToken(r.NextContinuationToken)
        setListError(null)

        const prefixItems: ObjectRow[] = (r.CommonPrefixes ?? []).map((item) => ({
          Key: item.Prefix ?? "",
          ...(item.Actions && { Actions: item.Actions }),
          type: "prefix" as const,
          Size: 0,
          LastModified: "",
          deleted: false,
        }))

        const objectItems: ObjectRow[] = (r.Contents ?? []).map((item) => ({
          Key: item.Key ?? "",
          ...(item.VersionId !== undefined && { VersionId: item.VersionId }),
          type: "object" as const,
          Size: item.Size,
          ...(item.Revision && { Revision: item.Revision }),
          ...(item.ETag && { ETag: item.ETag }),
          ...(item.Actions && { Actions: item.Actions }),
          LastModified: normalizeDateToIso(item.LastModified),
          deleted: item.Deleted === true,
        }))

        const rows = [...prefixItems, ...objectItems]
        if (shouldAppend) {
          setData((currentRows) => [...currentRows, ...rows])
        } else {
          setData(rows)
        }
      } catch (error) {
        if (
          shouldApplyObjectListResponse({
            requestId,
            activeRequestId: requestIdRef.current,
            requestScope,
            activeScope: activeScopeRef.current,
          })
        ) {
          setNextToken(undefined)
          setVersioningEnabledBucket(null)
          if (shouldAppend && !isAccessDeniedError(error)) {
            setLoadMoreError(true)
          } else {
            message.error(t("Failed to load objects"))
            setNextToken(undefined)
            setData([])
            setListError(isAccessDeniedError(error) ? "accessDenied" : "loadFailed")
          }
        }
      } finally {
        window.setTimeout(() => {
          if (
            shouldApplyObjectListResponse({
              requestId,
              activeRequestId: requestIdRef.current,
              requestScope,
              activeScope: activeScopeRef.current,
            })
          ) {
            loadingRef.current = false
            setLoading(false)
          }
        }, 200)
      }
    },
    [bucket, prefix, resolvedPageSize, message, t, canList, checkingList, reader, requestedView, search],
  )

  const resetAndFetchObjects = React.useCallback(() => {
    setNextToken(undefined)
    setData([])
    void fetchObjects({ resetPagination: true })
  }, [fetchObjects])

  const handleRefresh = () => {
    void reloadBucketKind?.()
    if (onRefresh) onRefresh()
    else resetAndFetchObjects()
  }

  const prevRefreshTriggerRef = React.useRef(refreshTrigger)

  React.useEffect(() => {
    const previousScope = previousScopeRef.current
    const shouldResetPagination = shouldResetObjectListPagination(previousScope, listScope)
    if (shouldResetObjectListSearch(previousScope, listScope)) {
      setSearchTerm("")
    }
    previousScopeRef.current = listScope
    const isRefresh = prevRefreshTriggerRef.current !== refreshTrigger
    prevRefreshTriggerRef.current = refreshTrigger

    if (isRefresh || shouldResetPagination) {
      if (isRefresh) void reloadBucketKindRef.current?.()
      resetAndFetchObjects()
    } else {
      void fetchObjects({ resetPagination: true })
    }
  }, [listScope, refreshTrigger, fetchObjects, resetAndFetchObjects])

  const displayKey = React.useCallback(
    (key: string) => {
      if (!prefix) return key
      return key.startsWith(prefix) ? key.slice(prefix.length) : key
    },
    [prefix],
  )

  const filteredData = React.useMemo(
    () => data.filter((item) => item.Key !== prefix && shouldShowObjectListRow(item, onlyDeleted)),
    [data, prefix, onlyDeleted],
  )
  const displayState = resolveObjectListDisplayState({
    searchTerm,
    filteredCount: filteredData.length,
    loadedCount: data.length,
    hasMore: Boolean(nextToken),
    loading,
    onlyDeleted,
  })
  const filteredEmptyState = displayState === "filtered-partial" || displayState === "filtered-empty"
  const emptyTitle = filteredEmptyState
    ? t(displayState === "filtered-partial" ? "No matches in loaded objects" : "No matching objects")
    : displayState === "partial"
      ? t("Load next objects")
      : t("No Objects")
  const emptyDescription = filteredEmptyState
    ? t(
        displayState === "filtered-partial"
          ? "More objects have not been searched yet."
          : "No loaded objects match this filter.",
      )
    : displayState === "partial"
      ? t("More objects have not been searched yet.")
      : t("Upload files or create folders to populate this bucket.")

  const downloadFile = React.useCallback(
    async (key: string) => {
      if (!key) return
      const loadingMsg = message.loading(t("Getting URL"), { duration: 0 })
      try {
        const filename = key.split("/").pop() ?? ""
        if (isDirectoryBucket && activeZonalClient) {
          await activeZonalClient.downloadObject(key, filename)
          message.success(t("Download ready"))
          return
        }
        if (!(await checkCapability("objects.download", { bucket, objectKey: key }))) {
          message.error(t("Access Denied"))
          return
        }
        const row = rowsByKey.get(key)
        await downloadObject(key, filename, row?.VersionId, row?.Revision)
        message.success(t("Download ready"))
      } catch (err) {
        message.error((err as Error)?.message ?? t("Download Failed"))
      } finally {
        loadingMsg.destroy()
      }
    },
    [activeZonalClient, bucket, checkCapability, downloadObject, isDirectoryBucket, message, rowsByKey, t],
  )

  const getRenameValidationMessage = React.useCallback(
    (validation: ObjectRenameValidation) => {
      switch (validation) {
        case "empty":
          return t("Object name is required")
        case "containsSlash":
          return t("Object name cannot contain slashes")
        case "sameName":
          return t("New object name must be different")
      }
    },
    [t],
  )

  const renameValidation = renameSourceKey ? validateObjectRename(renameSourceKey, renameName) : "empty"

  const openRenameDialog = React.useCallback(
    (key: string, trigger: HTMLElement | null = null) => {
      actionTriggerRef.current = trigger
      setRenameSourceKey(key)
      setRenameDialogScope(actionScope)
      setRenameName(getObjectBaseName(key))
      setRenameOverwriteGuard(true)
      setRenameClientToken("")
      setRenameError("")
      setRenameDialogOpen(true)
    },
    [actionScope],
  )

  const openDeleteDialog = React.useCallback(
    (keys: string[], trigger: HTMLElement | null = null) => {
      actionTriggerRef.current = trigger
      partialSelection.current = false
      setDeleteOffer(undefined)
      setDeleteDialogKeys(keys)
      setDeleteDialogScope(actionScope)
      setDeleteAllVersions(false)
      setDeleteDialogOpen(true)
    },
    [actionScope],
  )

  const columns: ColumnDef<ObjectRow>[] = React.useMemo(
    () => [
      {
        id: "object",
        header: () => t("Object"),
        accessorFn: (row) => displayKey(row.Key ?? ""),
        cell: ({ row }) => {
          const key = row.original.Key ?? ""
          const display = displayKey(key) || "/"

          if (row.original.type === "prefix") {
            return (
              <Link
                href={bucketPath(row.original.Key)}
                className="flex min-w-0 max-w-full items-center gap-2 text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
              >
                <RiFolderLine className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 truncate">{display}</span>
              </Link>
            )
          }
          const deletedLabelKey = deletedObjectAccessibleLabelKey(row.original.deleted)
          return (
            <button
              type="button"
              className="flex min-w-0 max-w-full items-center gap-2 text-start text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
              onClick={() => onOpenInfo(bucket, row.original.Key)}
            >
              <RiFileLine className="size-4 shrink-0" aria-hidden />
              {row.original.deleted ? (
                <del className="min-w-0 truncate text-destructive line-through">{display}</del>
              ) : (
                <span className="min-w-0 truncate">{display}</span>
              )}
              {deletedLabelKey ? <span className="sr-only">{` (${t(deletedLabelKey)})`}</span> : null}
            </button>
          )
        },
      },
      {
        id: "size",
        header: () => t("Size"),
        accessorFn: (row) => (row.type === "object" ? row.Size : -1),
        cell: ({ row }) => (row.original.type === "object" ? formatBytes(row.original.Size) : "-"),
      },
      {
        id: "lastModified",
        header: () => (
          <span className="flex flex-col items-start">
            <span>{t("Last Modified")}</span>
            {nextToken ? (
              <span className="text-xs font-normal text-muted-foreground">{t("Loaded objects only")}</span>
            ) : null}
          </span>
        ),
        accessorFn: (row) => (row.type === "prefix" || !row.LastModified ? "" : new Date(row.LastModified).getTime()),
        cell: ({ row }) => (row.original.LastModified ? formatDateTime(row.original.LastModified) : "-"),
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        cell: ({ row }) => (
          <ObjectActionGate>
            {(active, onOpenChange, pending) => {
              const key = row.original.Key
              const isObject = row.original.type === "object"
              const canPreview =
                active &&
                isObject &&
                (isDirectoryBucket
                  ? Boolean(activeZonalClient)
                  : (row.original.Actions?.includes("PREVIEW") ?? true) &&
                    canCapability("objects.preview", { bucket, objectKey: key }))
              const canDownload =
                active &&
                isObject &&
                (isDirectoryBucket
                  ? Boolean(activeZonalClient)
                  : (row.original.Actions?.includes("DOWNLOAD") ?? true) &&
                    canCapability("objects.download", { bucket, objectKey: key }))
              const canRename =
                active &&
                isObject &&
                (isDirectoryBucket
                  ? Boolean(activeZonalClient)
                  : mayCapability("objects.rename", { bucket, objectKey: key, prefix }))
              const canAppend = active && isDirectoryBucket && isObject && Boolean(activeZonalClient)
              const canCopy =
                active && !isDirectoryBucket && isObject && canCapability("objects.copy", { bucket, objectKey: key })
              const canMove =
                active && !isDirectoryBucket && isObject && mayCapability("objects.move", { bucket, objectKey: key })
              const canDelete =
                active &&
                (isDirectoryBucket
                  ? Boolean(activeZonalClient)
                  : isObject
                    ? canCapability("objects.delete", { bucket, objectKey: key })
                    : mayCapability("objects.bulkDelete", { bucket, prefix: key }))
              const canForceCleanup =
                active &&
                !isDirectoryBucket &&
                row.original.type === "prefix" &&
                canCapability("objects.forceCleanup", { bucket, objectKey: key })

              const noActions =
                !canPreview &&
                !canDownload &&
                !canRename &&
                !canAppend &&
                !canCopy &&
                !canMove &&
                !canDelete &&
                !canForceCleanup
              return (
                <DropdownMenu onOpenChange={onOpenChange}>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        ref={(node) => setRowActionTrigger(row.id, node)}
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${t("Actions")}: ${displayKey(key)}`}
                      >
                        <RiMore2Line className="size-4" aria-hidden />
                      </Button>
                    }
                  />
                  <DropdownMenuContent align="end" className="w-max min-w-40 max-w-[calc(100vw-2rem)]">
                    {noActions && (
                      <DropdownMenuItem disabled>
                        {!active || pending ? t("Loading") : t("Access Denied")}
                      </DropdownMenuItem>
                    )}
                    {canPreview ? (
                      <DropdownMenuItem
                        className={OBJECT_ACTION_MENU_ITEM_CLASS}
                        onClick={() =>
                          onPreview({
                            key,
                            data: row.original.VersionId
                              ? {
                                  SelectedVersionId: row.original.VersionId,
                                  Revision: row.original.Revision,
                                  ContentLength: row.original.Size,
                                }
                              : undefined,
                          })
                        }
                      >
                        <RiEyeLine className="size-4" aria-hidden />
                        {t("Preview")}
                      </DropdownMenuItem>
                    ) : null}
                    {canDownload ? (
                      <DropdownMenuItem className={OBJECT_ACTION_MENU_ITEM_CLASS} onClick={() => downloadFile(key)}>
                        <RiDownloadCloud2Line className="size-4" aria-hidden />
                        {t("Download")}
                      </DropdownMenuItem>
                    ) : null}
                    {canRename ? (
                      <DropdownMenuItem
                        className={OBJECT_ACTION_MENU_ITEM_CLASS}
                        onClick={() => openRenameDialog(key, getRowActionTrigger(row.id))}
                      >
                        <RiEdit2Line className="size-4" aria-hidden />
                        {t("Rename")}
                      </DropdownMenuItem>
                    ) : null}
                    {canAppend ? (
                      <DropdownMenuItem
                        className={OBJECT_ACTION_MENU_ITEM_CLASS}
                        onClick={() => {
                          actionTriggerRef.current = getRowActionTrigger(row.id)
                          setAppendTarget({
                            key,
                            size: row.original.Size !== undefined ? Number(row.original.Size) : undefined,
                          })
                        }}
                      >
                        <RiFileAddFill className="size-4" aria-hidden />
                        {t("Append Data")}
                      </DropdownMenuItem>
                    ) : null}
                    {canCopy ? (
                      <DropdownMenuItem
                        className={OBJECT_ACTION_MENU_ITEM_CLASS}
                        onClick={() => {
                          actionTriggerRef.current = getRowActionTrigger(row.id)
                          setTransfer({ mode: "copy", key })
                        }}
                      >
                        <RiFileCopyLine className="size-4" aria-hidden />
                        {t("Copy Object")}
                      </DropdownMenuItem>
                    ) : null}
                    {canMove ? (
                      <DropdownMenuItem
                        className={OBJECT_ACTION_MENU_ITEM_CLASS}
                        onClick={() => {
                          actionTriggerRef.current = getRowActionTrigger(row.id)
                          setTransfer({ mode: "move", key })
                        }}
                      >
                        <RiFolderTransferLine className="size-4" aria-hidden />
                        {t("Move")}
                      </DropdownMenuItem>
                    ) : null}
                    {canDelete && (canPreview || canDownload || canRename || canAppend || canCopy || canMove) ? (
                      <DropdownMenuSeparator />
                    ) : null}
                    {canDelete ? (
                      <DropdownMenuItem
                        className={OBJECT_ACTION_MENU_ITEM_CLASS}
                        variant="destructive"
                        onClick={() => openDeleteDialog([key], getRowActionTrigger(row.id))}
                      >
                        <RiDeleteBin5Line className="size-4" aria-hidden />
                        {t("Delete")}
                      </DropdownMenuItem>
                    ) : null}
                    {canForceCleanup ? (
                      <DropdownMenuItem
                        className={OBJECT_ACTION_MENU_ITEM_CLASS}
                        variant="destructive"
                        onClick={() => {
                          actionTriggerRef.current = getRowActionTrigger(row.id)
                          setForceCleanupTarget({ bucket, objectKey: key })
                        }}
                      >
                        <RiDeleteBin5Line className="size-4" aria-hidden />
                        {t("Force Cleanup Folder")}
                      </DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              )
            }}
          </ObjectActionGate>
        ),
      },
    ],
    [
      activeZonalClient,
      formatBytes,
      t,
      displayKey,
      bucketPath,
      onOpenInfo,
      bucket,
      downloadFile,
      canCapability,
      mayCapability,
      openRenameDialog,
      onPreview,
      prefix,
      openDeleteDialog,
      nextToken,
      isDirectoryBucket,
      setRowActionTrigger,
      getRowActionTrigger,
    ],
  )

  const { table, selectedRowIds } = useDataTable<ObjectRow>({
    data: filteredData,
    columns,
    getRowId: (row) => row.Key,
    enableRowSelection: true,
    manualPagination: true,
  })

  const checkedKeys = selectedRowIds
  const preparingZip = React.useRef(false)
  const zipPrefixes = checkedKeys.some((key) => rowsByKey.get(key)?.type === "prefix")
  const [zipOffer, setZipOffer] = React.useState<{
    source: typeof getObjectZipDownload
    prefixes: boolean
    create?: ObjectZipCreator
    failed?: boolean
  }>()
  React.useEffect(() => {
    let active = true
    getObjectZipDownload(zipPrefixes).then(
      (create) => {
        if (active) setZipOffer({ source: getObjectZipDownload, prefixes: zipPrefixes, create })
      },
      () => {
        if (active) setZipOffer({ source: getObjectZipDownload, prefixes: zipPrefixes, failed: true })
      },
    )
    return () => {
      active = false
    }
  }, [getObjectZipDownload, zipPrefixes])
  const zip = zipOffer?.source === getObjectZipDownload && zipOffer.prefixes === zipPrefixes ? zipOffer : undefined
  useCapabilityChecks(
    checkedKeys.flatMap<CapabilityCheck>((key) => {
      const folder = rowsByKey.get(key)?.type === "prefix"
      const checks: CapabilityCheck[] = []
      if (folder) checks.push({ capability: "objects.bulkDelete", context: { bucket, prefix: key } })
      return checks
    }),
  )
  const canBulkDelete =
    checkedKeys.length > 0 &&
    (isDirectoryBucket
      ? Boolean(activeZonalClient)
      : checkedKeys.every((key) =>
          rowsByKey.get(key)?.type === "prefix"
            ? mayCapability("objects.bulkDelete", { bucket, prefix: key })
            : canCapability("objects.delete", { bucket, objectKey: key }),
        ))
  const canBulkDownload =
    !isDirectoryBucket &&
    checkedKeys.length > 0 &&
    !!zip?.create &&
    checkedKeys.every((key) => rowsByKey.get(key)?.deleted === false)
  const canDeleteAllVersions =
    deleteDialogForVersionedBucket &&
    !!removal &&
    !removal.failed &&
    deleteDialogKeys.length > 0 &&
    deleteDialogKeys.every(
      (key) =>
        canCapability("objects.version.list", { bucket, prefix: key }) &&
        mayCapability("objects.version.delete", { bucket, objectKey: key }),
    )
  const confirmKeys = deleteDialogKeys.slice(0, 1000)
  const deletingFolder = confirmKeys.length === 1 && rowsByKey.get(confirmKeys[0])?.type === "prefix"

  function finishObjectJob(success: boolean) {
    setActiveJob(undefined)
    if (!activeJob || activeJob.scope !== actionScope) return
    // The receipt confirms keys, not a new directory snapshot or continuation token.
    requestIdRef.current++
    inFlight.current?.abort()
    loadingRef.current = false
    setLoading(false)
    setLoadMoreError(false)
    setNextToken(undefined)
    setSnapshotChanged(true)
    if (success) {
      const removed = new Set(activeJob.removed)
      const target = activeJob.destination
      setData((rows) => {
        const updated = rows.filter((row) => !removed.has(row.Key))
        if (
          target?.bucket === bucket &&
          !searchTerm.trim() &&
          !onlyDeleted &&
          target.object.startsWith(prefix) &&
          !target.object.slice(prefix.length).includes("/")
        ) {
          return [
            ...updated.filter((row) => row.Key !== target.object),
            { Key: target.object, type: "object", deleted: false, LastModified: "" },
          ]
        }
        return updated
      })
    }
    if (success && activeJob.remaining?.length) {
      partialSelection.current = true
      setDeleteDialogKeys(activeJob.remaining)
      setDeleteAllVersions(false)
      setDeleteDialogOpen(true)
      return
    }
    if (success) message.success(activeJob.success)
    table.resetRowSelection()
  }

  const downloadMultiple = async () => {
    if (isDirectoryBucket) {
      message.warning(t("Bulk ZIP download is not supported for Directory Buckets"))
      return
    }
    if (!zip || preparingZip.current) return
    if (!zip.create) {
      message.error(t("Download Failed"))
      return
    }
    if (!checkedKeys.length) {
      message.warning(t("Please select at least one item"))
      return
    }

    const selected = new Set(checkedKeys)
    const selectedRows = data.filter((item) => selected.has(item.Key))
    if (
      !selectedRows.length ||
      selectedRows.length !== checkedKeys.length ||
      new Set(selectedRows.map((row) => row.Key)).size !== checkedKeys.length
    ) {
      message.warning(t("No files to download"))
      return
    }

    preparingZip.current = true
    const requestId = requestIdRef.current
    const loadingMsg = message.loading(t("Preparing download"), { duration: 0 })

    try {
      const ticket = await zip.create({ bucket, basePrefix: prefix, rows: selectedRows })
      if (requestId !== requestIdRef.current) return
      await saveMedia(objects, ticket, getObjectZipDownloadFilename(bucket, prefix))
    } catch (err) {
      if (requestId === requestIdRef.current)
        message.error((err as { status?: number })?.status === 403 ? t("Access Denied") : t("Download Failed"))
    } finally {
      preparingZip.current = false
      loadingMsg.destroy()
    }
  }

  const handleRenameOpenChange = (open: boolean) => {
    if (renameSubmitting || renameSubmittingRef.current) return
    setRenameDialogOpen(open)
    if (!open) {
      setRenameSourceKey("")
      setRenameName("")
      setRenameClientToken("")
      setRenameOverwriteGuard(true)
      setRenameError("")
    }
  }

  const renameClientTokenError =
    isDirectoryBucket && renameClientToken.trim() && !isValidClientToken(renameClientToken.trim())
      ? t("Client token must be 1-64 visible ASCII characters")
      : ""

  const handleConfirmRename = async () => {
    if (!renameSourceKey || renameSubmitting || renameSubmittingRef.current || renameDialogScope !== actionScope) return
    if (bucketKindUnknown) {
      setRenameError(
        bucketKindLoading ? t("Loading…") : t("Unable to load this setting. Refresh before making changes."),
      )
      return
    }

    const validation = validateObjectRename(renameSourceKey, renameName)
    if (validation) {
      message.warning(getRenameValidationMessage(validation))
      return
    }
    if (renameClientTokenError) {
      setRenameError(renameClientTokenError)
      return
    }

    const targetKey = buildRenamedObjectKey(renameSourceKey, renameName)
    const loadingMsg = message.loading(t("Renaming object"), { duration: 0 })
    renameSubmittingRef.current = true
    setRenameSubmitting(true)
    setRenameError("")

    try {
      if (isDirectoryBucket) {
        if (!activeZonalClient) {
          throw new Error(t("Unavailable"))
        }
        await activeZonalClient.renameObject({
          sourceKey: renameSourceKey,
          targetKey,
          overwrite: !renameOverwriteGuard,
          clientToken: renameClientToken.trim() || undefined,
        })
        if (actionScopeRef.current !== renameDialogScope) return
        message.success(t("Object renamed"))
        table.resetRowSelection()
        setRenameDialogOpen(false)
        setRenameSourceKey("")
        setRenameName("")
        setRenameClientToken("")
        setRenameError("")
        resetAndFetchObjects()
        return
      }
      if (kvBuckets.has(bucket)) {
        message.error(t("Access Denied"))
        return
      }
      const move = await getObjectTransfer()
      if (actionScopeRef.current !== renameDialogScope) return
      if (move) {
        const job = await move({
          mode: "MOVE",
          source: { bucket, object: renameSourceKey },
          ...(rowsByKey.get(renameSourceKey)?.Revision && { sourceRevision: rowsByKey.get(renameSourceKey)?.Revision }),
          ...(rowsByKey.get(renameSourceKey)?.ETag && {
            expectedSourceContentEtag: rowsByKey.get(renameSourceKey)?.ETag,
          }),
          ...(bucketEtag.current && { destinationBucketEtag: bucketEtag.current }),
          destination: { bucket, object: targetKey },
        })
        if (actionScopeRef.current !== renameDialogScope) return
        setRenameDialogOpen(false)
        setRenameSourceKey("")
        setRenameName("")
        setActiveJob({
          scope: actionScope,
          job,
          title: t("Rename Object"),
          success: t("Object renamed"),
          removed: [renameSourceKey],
          destination: { bucket, object: targetKey },
        })
        return
      }
      throw new Error("Object transfer unavailable")
    } catch (err) {
      if (actionScopeRef.current !== renameDialogScope) return
      if (isDirectoryBucket) {
        const kind = classifyExpressObjectError(err)
        const rawErrMsg = (err as Error)?.message
        let errMsg = rawErrMsg ? t(rawErrMsg) : t("Rename Failed")
        if (kind === "preconditionFailed") {
          errMsg = t("Target object already exists (412 PreconditionFailed). Choose another name or allow overwrite.")
        } else if (kind === "idempotentMismatch") {
          errMsg = t("Client token was previously used with different rename parameters.")
        } else if (kind === "accessDenied") {
          errMsg = t("Access Denied. A ReadWrite S3 Express session is required to rename objects.")
        }
        setRenameError(errMsg)
        message.error(errMsg)
        return
      }
      if ((err as { status?: number })?.status === 403) {
        message.error(t("Access Denied"))
        return
      }
      message.error(t("Rename Failed"))
    } finally {
      loadingMsg.destroy()
      renameSubmittingRef.current = false
      setRenameSubmitting(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (
      deleteCheckRef.current ||
      deleteDialogScope !== actionScope ||
      (!isDirectoryBucket && (!removal || removal.failed)) ||
      (isDirectoryBucket && !activeZonalClient) ||
      !confirmKeys.length
    )
      return
    deleteCheckRef.current = true
    setCheckingDelete(true)
    try {
      const keys = [...confirmKeys]
      if (
        kvBuckets.has(bucket) ||
        deleteDialogKeys.some((key) => !rowsByKey.has(key)) ||
        new Set(deleteDialogKeys).size !== deleteDialogKeys.length
      ) {
        message.error(t("Delete Failed"))
        return
      }
      if (isDirectoryBucket && activeZonalClient) {
        const resolvedKeys: string[] = []
        for (const key of keys) {
          const row = rowsByKey.get(key)!
          if (row.type === "prefix") {
            let continuationToken: string | undefined
            const seenTokens = new Set<string>()
            for (;;) {
              const page = await activeZonalClient.listObjects({ prefix: key, continuationToken })
              for (const item of page.Contents) {
                resolvedKeys.push(item.Key)
              }
              if (!page.IsTruncated || !page.NextContinuationToken || seenTokens.has(page.NextContinuationToken)) break
              seenTokens.add(page.NextContinuationToken)
              continuationToken = page.NextContinuationToken
            }
            if (!resolvedKeys.includes(key)) resolvedKeys.push(key)
          } else {
            resolvedKeys.push(key)
          }
        }
        const uniqueKeys = Array.from(new Set(resolvedKeys))
        if (uniqueKeys.length === 1) {
          await activeZonalClient.deleteObject(uniqueKeys[0]!)
        } else if (uniqueKeys.length > 1) {
          await activeZonalClient.deleteObjects(uniqueKeys)
        }
        if (actionScopeRef.current !== deleteDialogScope) return
        setDeleteDialogOpen(false)
        table.resetRowSelection()
        message.success(t("Delete Success"))
        resetAndFetchObjects()
        return
      }
      if (deleteAllVersions && !canDeleteAllVersions) {
        message.error(t("Access Denied"))
        return
      }
      if (removal?.submit) {
        const input: Deletion = {
          scope: "BATCH",
          ...(bucketEtag.current && { bucketEtag: bucketEtag.current }),
          allVersions: deleteAllVersions,
          confirm: true,
          items: keys.map((key) => {
            const row = rowsByKey.get(key)!
            return row.type === "prefix"
              ? { prefix: key }
              : {
                  object: key,
                  ...(!deleteAllVersions && row.Revision && { revision: row.Revision }),
                  ...(!deleteAllVersions && row.VersionId && { versionId: row.VersionId }),
                }
          }),
        }
        const job = await removal.submit(bucket, input)
        if (actionScopeRef.current !== deleteDialogScope) return
        const selected = new Set(keys)
        setDeleteDialogOpen(false)
        setActiveJob({
          scope: actionScope,
          job,
          title: t("Delete"),
          success: t("Delete Success"),
          removed: keys,
          remaining: deleteDialogKeys.filter((key) => !selected.has(key)),
        })
        return
      }
    } catch (error) {
      if (actionScopeRef.current === deleteDialogScope)
        message.error((error as { status?: number })?.status === 403 ? t("Access Denied") : t("Delete Failed"))
    } finally {
      deleteCheckRef.current = false
      setCheckingDelete(false)
    }
  }

  const handleForceCleanup = async () => {
    if (
      !forceCleanupTarget ||
      forceCleanupTarget.bucket !== bucket ||
      !isForceCleanupTarget(forceCleanupTarget) ||
      !canCapability("objects.forceCleanup", forceCleanupTarget)
    ) {
      message.error(t("Access Denied"))
      return
    }
    if (checkingForceCleanup) return
    setCheckingForceCleanup(true)
    try {
      if (!(await checkCapability("objects.forceCleanup", forceCleanupTarget))) {
        message.error(t("Access Denied"))
        return
      }
      const submit = await getObjectDeletion()
      if (!submit || kvBuckets.has(bucket)) throw new Error(t("Delete Failed"))
      const job = await submit(bucket, {
        scope: "PREFIX",
        prefix: forceCleanupTarget.objectKey,
        confirmForce: true,
        allVersions: true,
        confirm: true,
      })
      if (actionScopeRef.current !== actionScope) return
      setActiveJob({
        scope: actionScope,
        job,
        title: t("Force Cleanup Folder"),
        success: t("Delete Success"),
        removed: [forceCleanupTarget.objectKey],
      })
      setForceCleanupTarget(null)
    } catch (err) {
      message.error((err as Error)?.message ?? t("Delete Failed"))
    } finally {
      setCheckingForceCleanup(false)
    }
  }

  const handleBatchDelete = (trigger: HTMLElement | null = null) => {
    if (!checkedKeys.length) {
      message.warning(t("Please select at least one item"))
      return
    }
    openDeleteDialog([...checkedKeys], trigger)
  }

  const loadNextBatch = React.useCallback(() => {
    if (!nextToken || loadingRef.current) return
    void fetchObjects({ token: nextToken, append: true })
  }, [fetchObjects, nextToken])

  return (
    <div className="min-w-0 space-y-8">
      <PageHeader
        actions={
          <>
            <TaskStatsButton bucket={bucket} />
            {canUpload && (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="outline" />}>{t("Create")}</DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => setCreation({ kind: "FILE", etag: bucketEtag.current, scope: actionScope })}
                  >
                    {t("New File")}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => setCreation({ kind: "FOLDER", etag: bucketEtag.current, scope: actionScope })}
                  >
                    {t("New Folder")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {canUpload ? (
              <Button onClick={() => onUploadClick(bucketEtag.current)}>
                <RiFileAddLine className="size-4" aria-hidden />
                <span>
                  {t("Upload File")}/{t("Folder")}
                </span>
              </Button>
            ) : null}
            <Button ref={refreshButtonRef} type="button" variant="outline" onClick={handleRefresh}>
              <RiRefreshLine className="size-4" aria-hidden />
              <span>{t("Refresh")}</span>
            </Button>
          </>
        }
      >
        {heading ?? <h1>{bucket}</h1>}
      </PageHeader>

      {navigation}
      {canUpload && creation?.scope === actionScope && (
        <ObjectNewForm
          key={actionScope}
          show
          onShowChange={(open) => {
            if (!open) setCreation(undefined)
          }}
          bucketName={bucket}
          prefix={prefix}
          asPrefix={creation.kind === "FOLDER"}
          bucketEtag={creation.etag}
          onCreateObject={
            isDirectoryBucket && activeZonalClient
              ? async (fullKey, kind) => {
                  if (kind === "FOLDER") {
                    await activeZonalClient.createFolder(fullKey)
                  } else {
                    await activeZonalClient.putObject({
                      key: fullKey,
                      body: new Uint8Array(0),
                      contentType: "application/octet-stream",
                    })
                  }
                }
              : undefined
          }
          onSuccess={onRefresh ?? resetAndFetchObjects}
        />
      )}

      <DataTable
        caption={t("Objects")}
        toolbar={
          <div className="flex w-full flex-wrap items-center gap-4">
            <SearchInput
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder={t("Search")}
              clearable
              className="lg:max-w-sm"
            />
            {!isDirectoryBucket ? (
              <RadioGroup
                value={deletedView}
                onValueChange={(value) => setDeletedView(resolveObjectListDeletedView(value))}
                className="flex w-auto flex-wrap items-center gap-x-4 gap-y-2"
                aria-label={t("Deleted Objects")}
              >
                {OBJECT_LIST_DELETED_VIEW_OPTIONS.map((option) => (
                  <label
                    key={option.value}
                    htmlFor={`object-list-deleted-view-${option.value}`}
                    className="flex items-center gap-2 text-sm text-muted-foreground cursor-pointer"
                  >
                    <RadioGroupItem id={`object-list-deleted-view-${option.value}`} value={option.value} />
                    <span>{t(option.labelKey)}</span>
                  </label>
                ))}
              </RadioGroup>
            ) : null}
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span id="object-list-page-size-label">{t("Objects per batch")}</span>
              <Select
                value={String(resolvedPageSize)}
                onValueChange={(value) => {
                  if (value) setStoredPageSize(Number(value))
                }}
              >
                <SelectTrigger aria-labelledby="object-list-page-size-label" className="w-24">
                  <SelectValue>{resolvedPageSize}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {OBJECT_LIST_PAGE_SIZE_OPTIONS.map((option) =>
                      option > 500 ? null : (
                        <SelectItem key={option} value={String(option)}>
                          {option}
                        </SelectItem>
                      ),
                    )}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <div className="ms-auto flex flex-wrap items-center gap-2">
              {checkedKeys.length > 0 ? (
                <>
                  {canBulkDelete ? (
                    <Button
                      variant="outline"
                      className="border-destructive text-destructive"
                      onClick={(event) => handleBatchDelete(event.currentTarget)}
                    >
                      <RiDeleteBin5Line className="size-4" aria-hidden />
                      <span>{t("Delete Selected")}</span>
                    </Button>
                  ) : null}
                  {canBulkDownload ? (
                    <Button variant="outline" onClick={downloadMultiple}>
                      <RiDownloadCloud2Line className="size-4" aria-hidden />
                      <span>{t("Download")}</span>
                    </Button>
                  ) : null}
                </>
              ) : null}
            </div>
          </div>
        }
        table={table}
        virtualizeRows
        isLoading={displayState === "loading" || displayState === "filtered-loading"}
        errorTitle={
          listError === "accessDenied"
            ? t("You cannot list this prefix.")
            : listError === "loadFailed"
              ? t("Failed to load objects")
              : undefined
        }
        emptyTitle={emptyTitle}
        emptyDescription={emptyDescription}
      />

      {!listError ? (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
          <span>
            {t("Loaded {count} objects", {
              count: data.length,
            })}
          </span>
          {snapshotChanged ? (
            <span role="status">{t("Previously reported data may be out of date.")}</span>
          ) : (
            <span>{t("Loaded objects only")}</span>
          )}
        </div>
      ) : null}

      {data.length > 0 || nextToken || loadMoreError ? (
        <div
          role={loadMoreError ? "alert" : undefined}
          className="flex min-h-10 flex-wrap items-center justify-center gap-3 text-sm text-muted-foreground"
        >
          {loadMoreError ? (
            <span className="text-destructive">
              {t("Failed to load more objects. Loaded objects remain available.")}
            </span>
          ) : loading && nextToken ? (
            <span className="inline-flex items-center gap-2">
              <Spinner className="size-4" />
              {t("Loading more objects")}
            </span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={loadMoreError ? resetAndFetchObjects : loadNextBatch}
            aria-disabled={(!nextToken && !loadMoreError) || loading}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            {loadMoreError ? t("Refresh") : nextToken ? t("Load next objects") : t("All objects loaded")}
          </Button>
        </div>
      ) : null}

      {showScrollShortcuts ? (
        <div className="fixed end-4 bottom-4 z-40 flex flex-col gap-2">
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="bg-background/95 shadow-none backdrop-blur"
            onClick={scrollToTop}
            aria-label={t("Back to top")}
            title={t("Back to top")}
          >
            <RiArrowUpSLine className="size-5" aria-hidden />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className="bg-background/95 shadow-none backdrop-blur"
            onClick={scrollToBottom}
            aria-label={t("Go to bottom")}
            title={t("Go to bottom")}
          >
            <RiArrowDownSLine className="size-5" aria-hidden />
          </Button>
        </div>
      ) : null}

      <AlertDialog
        open={deleteDialogOpen}
        onOpenChange={(open) => {
          if (checkingDelete) return
          setDeleteDialogOpen(open)
          if (!open && partialSelection.current) {
            table.resetRowSelection()
            resetAndFetchObjects()
          }
        }}
      >
        <AlertDialogContent className="sm:max-w-md" finalFocus={returnFocusToAction}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Warning")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Are you sure you want to delete the selected objects?")}
              {confirmKeys.length > 0 && (
                <span className="mt-1 block max-h-36 overflow-auto break-all">
                  {removal?.submit && deletingFolder && <span className="block">{t("Prefix")}</span>}
                  {confirmKeys.map((key) => (
                    <bdi key={key} className="block">
                      {key}
                    </bdi>
                  ))}
                </span>
              )}
              {removal?.failed && (
                <span role="alert" className="mt-2 block text-destructive">
                  {t("Request failed")}
                </span>
              )}
              {canDeleteAllVersions && (
                <label htmlFor="object-list-delete-all-versions" className="mt-4 flex items-center gap-2">
                  <Checkbox
                    id="object-list-delete-all-versions"
                    checked={deleteAllVersions}
                    disabled={checkingDelete}
                    onCheckedChange={(v) => setDeleteAllVersions(v === true)}
                  />
                  <span>{t("Delete All Versions")}</span>
                </label>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="outline" className="w-full sm:w-auto text-foreground" disabled={checkingDelete}>
              {t("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant={"destructive"}
              className={cn("w-full sm:w-auto", DANGER_BUTTON_CLASS)}
              onClick={(event) => {
                event.preventDefault()
                void handleConfirmDelete()
              }}
              disabled={
                checkingDelete ||
                deleteDialogScope !== actionScope ||
                (!isDirectoryBucket && (!removal || removal.failed)) ||
                (isDirectoryBucket && !activeZonalClient) ||
                !confirmKeys.length
              }
            >
              {t("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={forceCleanupTarget !== null}
        onOpenChange={(open) => {
          if (!open && !checkingForceCleanup) setForceCleanupTarget(null)
        }}
      >
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-md"
          finalFocus={returnFocusToAction}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Force Cleanup Folder")}</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogDescription className="min-h-0 overflow-y-auto">
            {t(
              "Permanently delete all objects, versions, delete markers, and residual files in this folder. This cannot be undone.",
            )}
            <span className="mt-3 block break-all font-mono">
              <bdi>
                {forceCleanupTarget?.bucket}/{forceCleanupTarget?.objectKey}
              </bdi>
            </span>
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel
              variant="outline"
              className="min-h-11 w-full sm:min-h-8 sm:w-auto text-foreground"
              disabled={checkingForceCleanup}
            >
              {t("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant={"destructive"}
              className={cn("min-h-11 w-full sm:min-h-8 sm:w-auto", DANGER_BUTTON_CLASS)}
              onClick={(event) => {
                event.preventDefault()
                void handleForceCleanup()
              }}
              disabled={
                checkingForceCleanup ||
                !forceCleanupTarget ||
                forceCleanupTarget.bucket !== bucket ||
                !canCapability("objects.forceCleanup", forceCleanupTarget)
              }
            >
              {t("Force Cleanup Folder")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {activeJob?.scope === actionScope && (
        <ObjectJobDialog
          key={activeJob.job.name}
          initial={activeJob.job}
          title={activeJob.title}
          onSuccess={() => finishObjectJob(true)}
          onClose={() => finishObjectJob(false)}
        />
      )}
      {transfer ? (
        <ObjectTransferDialog
          mode={transfer.mode}
          bucket={bucket}
          objectKey={transfer.key}
          sourceRevision={rowsByKey.get(transfer.key)?.Revision}
          expectedSourceContentEtag={rowsByKey.get(transfer.key)?.ETag}
          returnFocus={returnFocusToAction}
          onClose={() => setTransfer(null)}
          onJob={(job, destination) =>
            setActiveJob({
              scope: actionScope,
              job,
              title: transfer.mode === "copy" ? t("Copy Object") : t("Move Object"),
              success: transfer.mode === "copy" ? t("Object copied") : t("Object moved"),
              removed: transfer.mode === "move" ? [transfer.key] : [],
              destination,
            })
          }
        />
      ) : null}

      <ObjectAppendDialog
        open={appendTarget !== null}
        onOpenChange={(open) => {
          if (!open) setAppendTarget(null)
        }}
        bucketName={bucket}
        objectKey={appendTarget?.key ?? null}
        initialSize={appendTarget?.size}
        zonalClient={activeZonalClient}
        finalFocus={returnFocusToAction}
        onSuccess={resetAndFetchObjects}
      />

      <Dialog open={renameDialogOpen} onOpenChange={handleRenameOpenChange} disablePointerDismissal>
        <DialogContent className="sm:max-w-md" finalFocus={returnFocusToAction}>
          <DialogHeader>
            <DialogTitle className="flex flex-wrap items-center gap-2">
              <span>{t("Rename Object")}</span>
              {isDirectoryBucket ? (
                <Badge variant="secondary" className="text-[11px]">
                  {t("Zero-Copy")}
                </Badge>
              ) : null}
            </DialogTitle>
            <DialogDescription className="break-all">
              <bdi dir="ltr">{renameSourceKey}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            {bucketKindUnknown ? (
              bucketKindLoading ? (
                <p className="text-xs text-muted-foreground" role="status">
                  {t("Loading…")}
                </p>
              ) : (
                <div className="space-y-2">
                  <Alert variant="destructive" role="alert">
                    <AlertDescription>
                      {t("Unable to load this setting. Refresh before making changes.")}
                    </AlertDescription>
                  </Alert>
                  <Button type="button" size="sm" variant="outline" onClick={() => void reloadBucketKind?.()}>
                    {t("Retry")}
                  </Button>
                </div>
              )
            ) : null}
            {renameError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{renameError}</AlertDescription>
              </Alert>
            ) : null}
            <Input
              name="object-rename-name"
              value={renameName}
              onChange={(e) => {
                setRenameName(e.target.value)
                setRenameError("")
              }}
              aria-label={t("Object Name")}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
            {renameValidation ? (
              <p className="text-xs text-destructive">{getRenameValidationMessage(renameValidation)}</p>
            ) : null}
            {isDirectoryBucket ? (
              <div className="space-y-3 border-t pt-3">
                <label
                  htmlFor="object-rename-overwrite-guard"
                  className="flex cursor-pointer items-center gap-2 text-sm"
                >
                  <Checkbox
                    id="object-rename-overwrite-guard"
                    checked={renameOverwriteGuard}
                    onCheckedChange={(checked) => setRenameOverwriteGuard(checked === true)}
                    disabled={renameSubmitting}
                  />
                  <span>{t("Prevent overwriting existing target (If-None-Match: *)")}</span>
                </label>
                <div className="space-y-1">
                  <label htmlFor="object-rename-client-token" className="text-xs font-medium text-muted-foreground">
                    {t("Client Token (Optional Idempotency Key)")}
                  </label>
                  <Input
                    id="object-rename-client-token"
                    name="object-rename-client-token"
                    value={renameClientToken}
                    onChange={(e) => {
                      setRenameClientToken(e.target.value)
                      setRenameError("")
                    }}
                    placeholder={t("1-64 visible ASCII characters")}
                    autoComplete="off"
                    spellCheck={false}
                    dir="ltr"
                    disabled={renameSubmitting}
                    aria-invalid={Boolean(renameClientTokenError)}
                  />
                  {renameClientTokenError ? <p className="text-xs text-destructive">{renameClientTokenError}</p> : null}
                </div>
              </div>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" disabled={renameSubmitting} onClick={() => handleRenameOpenChange(false)}>
              {t("Cancel")}
            </Button>
            <Button
              disabled={
                Boolean(renameValidation) ||
                Boolean(renameClientTokenError) ||
                bucketKindUnknown ||
                renameSubmitting ||
                renameDialogScope !== actionScope
              }
              onClick={handleConfirmRename}
            >
              {t("Rename")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
