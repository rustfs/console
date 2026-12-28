"use client"

import { ObjectTransferError } from "@/lib/object-transfer"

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
import { useObjectListPagination } from "@/hooks/use-object-list-pagination"
import { useBucket } from "@/hooks/use-bucket"
import { useLocalStorage } from "@/hooks/use-local-storage"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { isForceCleanupTarget, type CapabilityCheck } from "@/lib/permission-capabilities"
import { useApi } from "@/contexts/api-context"
import { useMessage } from "@/lib/feedback/message"
import { downloadUrl } from "@/lib/export-file"
import { getAttachmentContentDisposition } from "@/lib/content-disposition"
import { formatDateTime } from "@/lib/functions"
import { cn } from "@/lib/utils"
import { normalizeDateToIso } from "@/lib/safe-date"
import { buildBucketPath } from "@/lib/bucket-path"
import {
  OBJECT_LIST_DELETED_VIEW_STORAGE_KEY,
  createObjectListScope,
  deletedObjectAccessibleLabelKey,
  isDeletedObjectListEntry,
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
import {
  buildObjectZipDownloadPayload,
  normalizeObjectZipDownloadUrl,
  type CreateObjectZipDownloadResponse,
} from "@/lib/object-zip-download"
import {
  buildRenamedObjectKey,
  getObjectBaseName,
  validateObjectRename,
  type ObjectRenameValidation,
} from "@/lib/object-rename"
import { TaskStatsButton } from "@/components/tasks/stats-button"
import { ObjectTransferDialog } from "@/components/object/transfer-dialog"
import { ObjectAppendDialog } from "@/components/object/append-dialog"
import { useBucketKind } from "@/hooks/use-s3-express"
import { classifyExpressObjectError, isValidClientToken } from "@/lib/s3-express"
import { useAddDeleteKeys, useAddDeleteFolder, useTasks } from "@/contexts/task-context"
import type { ColumnDef } from "@tanstack/react-table"

interface ObjectRow {
  Key: string
  type: "prefix" | "object"
  Size: number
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
    Code?: string
    name?: string
    message?: string
  }
  if (serviceError?.$metadata?.httpStatusCode === 403) return true

  const code = (serviceError?.Code ?? serviceError?.name ?? serviceError?.message ?? "").toLowerCase()
  return code === "accessdenied" || code === "forbidden" || code.includes("access denied")
}

interface ObjectListProps {
  bucket: string
  isDirectoryBucket?: boolean
  buildPath?: (path?: string | string[]) => string
  heading?: React.ReactNode
  navigation?: React.ReactNode
  path: string
  onOpenInfo: (bucket: string, key: string) => void
  onUploadClick: () => void
  canUpload?: boolean
  onRefresh?: () => void
  refreshTrigger?: number
  onPreview: (params: { key?: string; data?: Record<string, unknown> }) => void
}

export function ObjectList({
  bucket,
  isDirectoryBucket: isDirectoryBucketProp,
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
  const api = useApi()
  const { listObject, getSignedUrl, renameObject } = useObject(bucket)
  const { getBucketVersioning } = useBucket()
  const { canCapability, mayCapability, checkCapability, canAction, checkAction, hasPendingChecks } = usePermissions()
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
        : "unknown")
  const activeBucketKind = isDirectoryBucketProp === true ? "directory" : hookBucketKind
  const isDirectoryBucket = activeBucketKind === "directory"
  const bucketKindUnknown = activeBucketKind === "unknown"
  const bucketKindLoading = Boolean(bucketKindInfo?.loading)
  const addDeleteKeys = useAddDeleteKeys()
  const addDeleteFolder = useAddDeleteFolder()
  const tasks = useTasks()

  const [searchTerm, setSearchTerm] = React.useState("")
  const [storedDeletedView, setDeletedView] = useLocalStorage<ObjectListDeletedView>(
    OBJECT_LIST_DELETED_VIEW_STORAGE_KEY,
    readObjectListDeletedViewDefault(),
  )
  const [storedPageSize, setStoredPageSize] = useLocalStorage<unknown>(
    OBJECT_LIST_PAGE_SIZE_STORAGE_KEY,
    OBJECT_LIST_DEFAULT_PAGE_SIZE,
  )
  const deletedView = resolveObjectListDeletedView(storedDeletedView)
  const [loading, setLoading] = React.useState(false)
  const [listError, setListError] = React.useState<ObjectListError | null>(null)
  const [loadMoreError, setLoadMoreError] = React.useState(false)
  const [data, setData] = React.useState<ObjectRow[]>([])
  const [nextToken, setNextToken] = React.useState<string | undefined>()
  const [showScrollShortcuts, setShowScrollShortcuts] = React.useState(false)
  const [versioningEnabledBucket, setVersioningEnabledBucket] = React.useState<string | null>(null)
  const [deleteDialogOpen, setDeleteDialogOpen] = React.useState(false)
  const [deleteDialogKeys, setDeleteDialogKeys] = React.useState<string[]>([])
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
  const canReadVersioning = canAction("s3:GetBucketVersioning", { bucket })
  const canList = canAction("s3:ListBucket", { bucket, prefix })
  const checkingList = !canList && hasPendingChecks(buildBucketPath(bucket, prefix))
  const resolvedPageSize = resolveObjectListPageSize(storedPageSize)
  const onlyDeleted = !isDirectoryBucket && deletedView === "only"
  // "Only deleted" is a client-side narrowing over the same include-deleted
  // listing, so the wire flag is on for every view except "hide".
  const includeDeleted = !isDirectoryBucket && deletedView !== "hide"
  const listScope = React.useMemo(
    () =>
      createObjectListScope({
        bucket,
        prefix,
        pageSize: resolvedPageSize,
        includeDeleted,
      }),
    [bucket, prefix, resolvedPageSize, includeDeleted],
  )
  const rowsByKey = React.useMemo(() => {
    const rows = new Map<string, ObjectRow>()
    for (const row of data) if (!rows.has(row.Key)) rows.set(row.Key, row)
    return rows
  }, [data])
  useCapabilityChecks([
    ...data.flatMap<CapabilityCheck>((row) => {
      const context = { bucket, objectKey: row.Key, prefix }
      if (row.type === "prefix") {
        return isForceCleanupTarget(context) ? [{ capability: "objects.forceCleanup" as const, context }] : []
      }
      return [
        { capability: "objects.preview" as const, context },
        { capability: "objects.download" as const, context },
        { capability: "objects.copy" as const, context },
        { capability: "objects.move" as const, context },
        { capability: "objects.delete" as const, context },
      ]
    }),
    ...(deleteDialogForVersionedBucket
      ? deleteDialogKeys
          .filter((key) => rowsByKey.get(key)?.type !== "prefix")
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
  const activeScopeRef = React.useRef(listScope)
  const previousScopeRef = React.useRef(listScope)
  const loadingRef = React.useRef(false)
  const loadMoreRef = React.useRef<HTMLDivElement | null>(null)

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
      if (!canList) {
        loadingRef.current = false
        setNextToken(undefined)
        setData([])
        setListError(checkingList ? null : "accessDenied")
        setLoading(checkingList)
        return
      }
      loadingRef.current = true
      setLoading(true)
      if (!shouldAppend) setListError(null)
      setLoadMoreError(false)
      try {
        const response = await listObject(bucket, prefix || undefined, resolvedPageSize, token, {
          includeDeleted,
        })

        const r = response as {
          CommonPrefixes?: Array<{ Prefix?: string }>
          Contents?: Array<{ Key?: string; Size?: number; LastModified?: Date; ETag?: string }>
          NextContinuationToken?: string
        }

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

        setNextToken(r.NextContinuationToken)
        setListError(null)

        const prefixItems: ObjectRow[] = (r.CommonPrefixes ?? []).map((item) => ({
          Key: item.Prefix ?? "",
          type: "prefix" as const,
          Size: 0,
          LastModified: "",
          deleted: false,
        }))

        const objectItems: ObjectRow[] = (r.Contents ?? []).map((item) => ({
          Key: item.Key ?? "",
          type: "object" as const,
          Size: item.Size ?? 0,
          LastModified: normalizeDateToIso(item.LastModified),
          deleted: isDeletedObjectListEntry(item, includeDeleted),
        }))

        const rows = [...prefixItems, ...objectItems]
        if (shouldAppend) {
          setData((currentRows) => [...currentRows, ...rows])
        } else {
          setData(rows)
        }
      } catch (error) {
        console.error("Failed to fetch objects:", error)
        if (
          shouldApplyObjectListResponse({
            requestId,
            activeRequestId: requestIdRef.current,
            requestScope,
            activeScope: activeScopeRef.current,
          })
        ) {
          if (shouldAppend) {
            setLoadMoreError(true)
          } else {
            message.error((error as Error)?.message ?? t("Failed to load objects"))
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
    [bucket, prefix, resolvedPageSize, includeDeleted, listObject, message, t, canList, checkingList],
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

  const prevDeleteTaskIdsRef = React.useRef<Set<string>>(new Set())

  React.useEffect(() => {
    const currentDeleteTasks = tasks.filter((t) => t.kind === "delete" || t.kind === "delete-folder")
    const completedDeleteTasks = currentDeleteTasks.filter((t) => t.status === "completed")

    const newlyCompleted = completedDeleteTasks.filter((t) => !prevDeleteTaskIdsRef.current.has(t.id))

    if (newlyCompleted.length > 0) {
      const anyActive = currentDeleteTasks.some((t) => ["pending", "running"].includes(t.status))
      if (!anyActive) {
        // No more active delete tasks, refresh the list
        resetAndFetchObjects()
      }
    }

    prevDeleteTaskIdsRef.current = new Set(completedDeleteTasks.map((t) => t.id))
  }, [tasks, resetAndFetchObjects])

  React.useEffect(() => {
    if (isDirectoryBucket) {
      setVersioningEnabledBucket(null)
      return
    }
    let cancelled = false

    const loadBucketVersioningStatus = async () => {
      setVersioningEnabledBucket(null)
      if (!canReadVersioning) return

      try {
        const { Status } = await getBucketVersioning(bucket)
        if (!cancelled && Status === "Enabled") {
          setVersioningEnabledBucket(bucket)
        }
      } catch (error) {
        console.error("Failed to load bucket versioning status:", error)
      }
    }

    void loadBucketVersioningStatus()

    return () => {
      cancelled = true
    }
  }, [bucket, getBucketVersioning, canReadVersioning, isDirectoryBucket])

  const displayKey = React.useCallback(
    (key: string) => {
      if (!prefix) return key
      return key.startsWith(prefix) ? key.slice(prefix.length) : key
    },
    [prefix],
  )

  const filteredData = React.useMemo(() => {
    const term = searchTerm.trim().toLowerCase()
    return data.filter((item) => {
      if (!shouldShowObjectListRow(item, onlyDeleted)) return false
      if (term) {
        const key = displayKey(item.Key).toLowerCase()
        return key.includes(term)
      }
      return item.Key !== prefix
    })
  }, [data, searchTerm, prefix, displayKey, onlyDeleted])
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
        if (!(await checkCapability("objects.download", { bucket, objectKey: key }))) {
          message.error(t("Access Denied"))
          return
        }
        const filename = key.split("/").pop() ?? ""
        const url = await getSignedUrl(key, 3600, getAttachmentContentDisposition(filename))
        downloadUrl(url, filename)
        message.success(t("Download ready"))
      } catch (err) {
        message.error((err as Error)?.message ?? t("Download Failed"))
      } finally {
        loadingMsg.destroy()
      }
    },
    [bucket, checkCapability, message, t, getSignedUrl],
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
        filterFn: (row, _columnId, filterValue) => {
          if (!filterValue) return true
          const key = displayKey(row.original.Key ?? "").toLowerCase()
          return key.includes(String(filterValue).toLowerCase())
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
        cell: ({ row }) => {
          const key = row.original.Key
          const isObject = row.original.type === "object"
          const canPreview = isObject && canCapability("objects.preview", { bucket, objectKey: key })
          const canDownload = isObject && canCapability("objects.download", { bucket, objectKey: key })
          const canRename = isObject && mayCapability("objects.rename", { bucket, objectKey: key, prefix })
          const canAppend = isDirectoryBucket && isObject && mayCapability("objects.upload", { bucket, prefix })
          const canCopy = isObject && canCapability("objects.copy", { bucket, objectKey: key })
          const canMove = isObject && mayCapability("objects.move", { bucket, objectKey: key })
          const canDelete = isObject
            ? canCapability("objects.delete", { bucket, objectKey: key })
            : mayCapability("objects.bulkDelete", { bucket, prefix: key })
          const canForceCleanup =
            row.original.type === "prefix" && canCapability("objects.forceCleanup", { bucket, objectKey: key })

          if (
            !canPreview &&
            !canDownload &&
            !canRename &&
            !canAppend &&
            !canCopy &&
            !canMove &&
            !canDelete &&
            !canForceCleanup
          ) {
            return null
          }

          return (
            <DropdownMenu>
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
                {canPreview ? (
                  <DropdownMenuItem className={OBJECT_ACTION_MENU_ITEM_CLASS} onClick={() => onPreview({ key })}>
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
                      setAppendTarget({ key, size: row.original.Size })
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
                    {t("Copy")}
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
                {canDelete && (canPreview || canDownload || canRename || canCopy || canMove) ? (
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
        },
      },
    ],
    [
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
  useCapabilityChecks(
    checkedKeys.flatMap<CapabilityCheck>((key) => {
      if (rowsByKey.get(key)?.type === "prefix")
        return [
          { capability: "objects.download", context: { bucket, prefix: key, authType: "REST-HEADER" } },
          { capability: "objects.bulkDelete", context: { bucket, prefix: key } },
        ]
      return [{ capability: "objects.download", context: { bucket, objectKey: key, authType: "REST-HEADER" } }]
    }),
  )
  const canBulkDelete =
    checkedKeys.length > 0 &&
    checkedKeys.every((key) =>
      rowsByKey.get(key)?.type === "prefix"
        ? mayCapability("objects.bulkDelete", { bucket, prefix: key })
        : canCapability("objects.delete", { bucket, objectKey: key }),
    )
  const canBulkDownload =
    !isDirectoryBucket &&
    checkedKeys.length > 0 &&
    checkedKeys.every((key) =>
      rowsByKey.get(key)?.type === "prefix"
        ? mayCapability("objects.download", { bucket, prefix: key, authType: "REST-HEADER" })
        : canCapability("objects.download", { bucket, objectKey: key, authType: "REST-HEADER" }),
    )
  const canDeleteAllVersions =
    deleteDialogForVersionedBucket &&
    deleteDialogKeys.length > 0 &&
    deleteDialogKeys.every((key) =>
      rowsByKey.get(key)?.type === "prefix"
        ? canCapability("objects.forceCleanup", { bucket, objectKey: key })
        : canCapability("objects.version.list", { bucket, prefix: key }) &&
          mayCapability("objects.version.delete", { bucket, objectKey: key }),
    )

  const downloadMultiple = async () => {
    if (isDirectoryBucket) {
      message.warning(t("Bulk ZIP download is not supported for Directory Buckets"))
      return
    }
    if (!checkedKeys.length) {
      message.warning(t("Please select at least one item"))
      return
    }

    const selectedRows = data.filter((item) => checkedKeys.includes(item.Key))
    if (!selectedRows.length) {
      message.warning(t("No files to download"))
      return
    }

    const loadingMsg = message.loading(t("Preparing download"), { duration: 0 })

    try {
      const checks = await Promise.all(
        selectedRows.map((row) =>
          row.type === "prefix"
            ? Promise.resolve(mayCapability("objects.download", { bucket, prefix: row.Key, authType: "REST-HEADER" }))
            : checkCapability("objects.download", { bucket, objectKey: row.Key, authType: "REST-HEADER" }),
        ),
      )
      if (!checks.every(Boolean)) {
        message.error(t("Access Denied"))
        return
      }
      const payload = buildObjectZipDownloadPayload({
        bucket,
        basePrefix: prefix,
        rows: selectedRows,
      })
      const response = (await api.post("/object-zip-downloads", payload)) as CreateObjectZipDownloadResponse

      if (!response.download_url) {
        throw new Error(t("Download Failed"))
      }

      window.location.href = normalizeObjectZipDownloadUrl(response.download_url, api.resolveUrl("/"))
      table.resetRowSelection()
      message.success(t("Download ready"))
    } catch (err) {
      message.error((err as Error)?.message ?? t("Download Failed"))
    } finally {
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
      if (
        !isDirectoryBucket &&
        !(await checkCapability("objects.rename", { bucket, objectKey: renameSourceKey, targetObjectKey: targetKey }))
      ) {
        message.error(t("Access Denied"))
        return
      }
      if (actionScopeRef.current !== renameDialogScope) return
      if (isDirectoryBucket) {
        await renameObject(renameSourceKey, targetKey, {
          isDirectoryBucket: true,
          overwriteGuard: renameOverwriteGuard,
          clientToken: renameClientToken.trim() || undefined,
        })
      } else {
        await renameObject(renameSourceKey, targetKey, async (checks) => {
          if (actionScopeRef.current !== renameDialogScope) return false
          const allowed = await Promise.all(checks.map(({ action, context }) => checkAction(action, context)))
          return actionScopeRef.current === renameDialogScope && allowed.every(Boolean)
        })
      }
      if (actionScopeRef.current !== renameDialogScope) return
      message.success(t("Object renamed"))
      table.resetRowSelection()
      setRenameDialogOpen(false)
      setRenameSourceKey("")
      setRenameName("")
      setRenameClientToken("")
      setRenameError("")
      resetAndFetchObjects()
    } catch (err) {
      if (actionScopeRef.current !== renameDialogScope) return
      if (err instanceof ObjectTransferError && err.copied) {
        table.resetRowSelection()
        setRenameDialogOpen(false)
        setRenameSourceKey("")
        resetAndFetchObjects()
      }
      // Preserve user input on error so they can adjust target name or overwrite guard without retyping.
      const kind = isDirectoryBucket ? classifyExpressObjectError(err) : "unknown"
      let errMsg = err instanceof ObjectTransferError ? t(err.message) : t("Rename Failed")
      if (isDirectoryBucket) {
        const rawErrMsg = (err as Error)?.message
        errMsg = rawErrMsg ? t(rawErrMsg) : t("Rename Failed")
        if (kind === "preconditionFailed") {
          errMsg = t("Target object already exists (412 PreconditionFailed). Choose another name or allow overwrite.")
        } else if (kind === "idempotentMismatch") {
          errMsg = t("Client token was previously used with different rename parameters.")
        } else if (kind === "accessDenied") {
          errMsg = t("Access Denied. A ReadWrite S3 Express session is required to rename objects.")
        }
      }
      setRenameError(errMsg)
      message.error(errMsg)
    } finally {
      loadingMsg.destroy()
      renameSubmittingRef.current = false
      setRenameSubmitting(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (deleteCheckRef.current || deleteDialogScope !== actionScope || !deleteDialogKeys.length) return
    deleteCheckRef.current = true
    setCheckingDelete(true)
    try {
      const keys = [...deleteDialogKeys]
      if (deleteAllVersions && !canDeleteAllVersions) {
        message.error(t("Access Denied"))
        return
      }
      const checks = await Promise.all(
        keys.map((key) => {
          if (rowsByKey.get(key)?.type === "prefix") {
            return deleteAllVersions
              ? checkCapability("objects.forceCleanup", { bucket, objectKey: key })
              : Promise.resolve(mayCapability("objects.bulkDelete", { bucket, prefix: key }))
          }
          return deleteAllVersions
            ? checkCapability("objects.version.list", { bucket, prefix: key })
            : checkCapability("objects.delete", { bucket, objectKey: key })
        }),
      )
      if (!checks.every(Boolean)) {
        message.error(t("Access Denied"))
        return
      }
      if (actionScopeRef.current !== deleteDialogScope) return
      setDeleteDialogOpen(false)

      if (deleteAllVersions) {
        await handleDeleteAllVersions(keys)
      } else {
        await handleDelete(keys)
      }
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
      addDeleteFolder(forceCleanupTarget.objectKey, forceCleanupTarget.bucket, { forceDelete: true })
      message.success(t("Delete task created"))
      setForceCleanupTarget(null)
    } catch (err) {
      message.error((err as Error)?.message ?? t("Delete Failed"))
    } finally {
      setCheckingForceCleanup(false)
    }
  }

  const handleDelete = async (keys: string[]) => {
    try {
      const rowMap = new Map(data.map((item) => [item.Key, item]))
      const objectKeys: string[] = []
      const folderPrefixes: string[] = []

      for (const key of keys) {
        const row = rowMap.get(key)
        if (row?.type === "prefix") {
          folderPrefixes.push(key)
        } else {
          objectKeys.push(key)
        }
      }

      if (objectKeys.length > 0) {
        addDeleteKeys(objectKeys, bucket, undefined)
      }
      for (const prefix of folderPrefixes) {
        addDeleteFolder(prefix, bucket)
      }

      message.success(t("Delete task created"))
      table.resetRowSelection()
    } catch (err) {
      message.error((err as Error)?.message ?? t("Delete Failed"))
    }
  }

  const handleDeleteAllVersions = async (keys: string[]) => {
    try {
      const rowMap = new Map(data.map((item) => [item.Key, item]))
      const objectKeys: string[] = []
      const folderPrefixes: string[] = []

      for (const key of keys) {
        const row = rowMap.get(key)
        if (row?.type === "prefix") {
          folderPrefixes.push(key)
        } else {
          objectKeys.push(key)
        }
      }

      if (objectKeys.length > 0) {
        addDeleteKeys(objectKeys, bucket, undefined, { deleteAllVersions: true })
      }
      for (const prefix of folderPrefixes) {
        addDeleteFolder(prefix, bucket, { forceDelete: true })
      }

      message.success(t("Delete task created"))
      table.resetRowSelection()
    } catch (err) {
      message.error((err as Error)?.message ?? t("Delete Failed"))
    }
  }

  const handleBatchDelete = (trigger: HTMLElement | null = null) => {
    if (!checkedKeys.length) {
      message.warning(t("Please select at least one item"))
      return
    }
    openDeleteDialog([...checkedKeys], trigger)
  }

  React.useEffect(() => {
    const col = table.getColumn("object")
    if (col) col.setFilterValue(searchTerm || undefined)
  }, [searchTerm, table])

  const loadNextBatch = React.useCallback(() => {
    if (!nextToken || loadingRef.current) return
    void fetchObjects({ token: nextToken, append: true })
  }, [fetchObjects, nextToken])

  useObjectListPagination({ loadMoreRef, nextToken, loading, loadMoreError, loadNextBatch })

  return (
    <div className="min-w-0 space-y-8">
      <PageHeader
        actions={
          <>
            <TaskStatsButton />
            {canUpload ? (
              <Button onClick={onUploadClick}>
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

      <DataTable
        caption={t("Objects")}
        toolbar={
          <div className="flex w-full flex-wrap items-center gap-4">
            <SearchInput
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder={t("Filter loaded objects")}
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
                    {OBJECT_LIST_PAGE_SIZE_OPTIONS.map((option) => (
                      <SelectItem key={option} value={String(option)}>
                        {option}
                      </SelectItem>
                    ))}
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
          <span>{t("Filtering and sorting apply to loaded objects")}</span>
        </div>
      ) : null}

      {data.length > 0 || nextToken ? (
        <div
          ref={loadMoreRef}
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
          ) : nextToken ? (
            <span>{t("Scroll to load more objects")}</span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={loadNextBatch}
            aria-disabled={!nextToken || loading}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            {loadMoreError ? t("Retry") : nextToken ? t("Load next objects") : t("All objects loaded")}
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

      <AlertDialog open={deleteDialogOpen} onOpenChange={(open) => !checkingDelete && setDeleteDialogOpen(open)}>
        <AlertDialogContent className="sm:max-w-md" finalFocus={returnFocusToAction}>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Warning")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Are you sure you want to delete the selected objects?")}
              {deleteDialogKeys.length === 1 && deleteDialogKeys[0] ? (
                <span className="mt-1 block break-all">
                  <bdi>{deleteDialogKeys[0]}</bdi>
                </span>
              ) : null}
              {canDeleteAllVersions && (
                <label htmlFor="object-list-delete-all-versions" className="mt-4 flex items-center gap-2">
                  <Checkbox
                    id="object-list-delete-all-versions"
                    checked={deleteAllVersions}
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
              disabled={checkingDelete || deleteDialogScope !== actionScope}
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

      {transfer ? (
        <ObjectTransferDialog
          mode={transfer.mode}
          bucket={bucket}
          objectKey={transfer.key}
          returnFocus={returnFocusToAction}
          onClose={() => setTransfer(null)}
          onRefresh={resetAndFetchObjects}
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
