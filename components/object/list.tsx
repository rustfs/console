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
  RiLink,
  RiFolderTransferLine,
  RiArrowUpSLine,
  RiArrowDownSLine,
  RiMore2Line,
} from "@remixicon/react"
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
import { buildObjectUrl } from "@/lib/s3-location"
import { useS3Location } from "@/hooks/use-s3-location"
import { copyToClipboard } from "@/lib/clipboard"
import { useObject } from "@/hooks/use-object"
import type { ObjectReader } from "@/lib/admin-listings"
import { useObjectListPagination } from "@/hooks/use-object-list-pagination"
import { useBucket } from "@/hooks/use-bucket"
import { useLocalStorage } from "@/hooks/use-local-storage"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { isForceCleanupTarget, type CapabilityCheck } from "@/lib/permission-capabilities"
import { useAdmin, useApi } from "@/contexts/api-context"
import { useKvDirectory } from "@/components/kv-cache/directory"
import { ObjectJobDialog } from "@/components/object/job-dialog"
import type { ObjectJob } from "@/lib/admin-object-jobs"
import type { CreateObjectDeletionRequest } from "@/lib/admin-v5-contract"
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
  type ObjectZipCreator,
} from "@/lib/object-zip-download"
import {
  buildRenamedObjectKey,
  getObjectBaseName,
  validateObjectRename,
  type ObjectRenameValidation,
} from "@/lib/object-rename"
import { TaskStatsButton } from "@/components/tasks/stats-button"
import { ObjectTransferDialog } from "@/components/object/transfer-dialog"
import { useAddDeleteKeys, useAddDeleteFolder, useTasks } from "@/contexts/task-context"
import type { ColumnDef } from "@tanstack/react-table"

interface ObjectRow {
  Key: string
  VersionId?: string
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
  defer,
  children,
}: {
  defer: boolean
  children: (active: boolean, onOpenChange: (open: boolean) => void, pending: boolean) => React.ReactNode
}) {
  const [open, setOpen] = React.useState(false)
  const { hasPendingChecks } = usePermissions()
  return children(!defer || open, setOpen, open && hasPendingChecks())
}

interface ObjectListProps {
  reader?: ObjectReader | null | "failed"
  bucket: string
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
  reader,
  bucket,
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
  const { getObjectDeletion, getObjectTransfer } = useAdmin()
  const { names: kvBuckets } = useKvDirectory()
  const bucketUrl = useS3Location(bucket)?.url
  const { listObject, getSignedUrl, renameObject } = useObject(bucket)
  const { getBucketVersioning, getObjectZipDownload } = useBucket()
  const {
    canCapability,
    mayCapability,
    checkCapability,
    canAction,
    checkAction,
    hasPendingChecks,
    isAdmin,
    hasFetchedPolicy,
    isLoading,
  } = usePermissions()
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
    if (!deleteDialogOpen || deleteOffer) return
    let active = true
    getObjectDeletion().then(
      (submit) => {
        if (active) setDeleteOffer({ source: getObjectDeletion, submit })
      },
      () => {
        if (active) setDeleteOffer({ source: getObjectDeletion, failed: true })
      },
    )
    return () => {
      active = false
    }
  }, [deleteDialogOpen, deleteOffer, getObjectDeletion])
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
  const [renameSubmitting, setRenameSubmitting] = React.useState(false)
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
  const admin = reader !== undefined
  const canReadVersioning = reader === undefined && canAction("s3:GetBucketVersioning", { bucket })
  // The V5 reader authorizes the exact prefix. Other routes may allow upload without listing.
  const directRead = typeof reader === "function" && isAdmin
  const refreshingPolicy = directRead && hasFetchedPolicy && isLoading
  const canList = directRead
    ? !refreshingPolicy
    : (reader === undefined || typeof reader === "function") && canAction("s3:ListBucket", { bucket, prefix })
  const checkingList = refreshingPolicy || (!canList && hasPendingChecks(buildBucketPath(bucket, prefix)))
  const storedSize = resolveObjectListPageSize(storedPageSize)
  const resolvedPageSize = admin ? Math.min(storedSize, 500) : storedSize
  const [submittedSearch, setSubmittedSearch] = React.useState<{ scope: string; term: string }>()
  React.useEffect(() => {
    if (!admin) return
    const term = searchTerm.trim()
    const timer = window.setTimeout(() => setSubmittedSearch(term ? { scope: actionScope, term } : undefined), 250)
    return () => window.clearTimeout(timer)
  }, [admin, actionScope, searchTerm])
  const search = admin && submittedSearch?.scope === actionScope ? submittedSearch.term : ""
  const requestedView = admin ? deletedView : undefined
  const onlyDeleted = deletedView === "only"
  // Legacy ListObjectsV2 has one include-deleted flag. Admin distinguishes all three views.
  const includeDeleted = deletedView !== "hide"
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
    ...(admin ? [] : data).flatMap<CapabilityCheck>((row) => {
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
          .filter((key) => removal?.submit || rowsByKey.get(key)?.type !== "prefix")
          .flatMap<CapabilityCheck>((key) => [
            { capability: "objects.version.list", context: { bucket, prefix: key } },
            { capability: "objects.version.delete", context: { bucket, objectKey: key } },
          ])
      : []),
  ])

  const bucketPath = React.useCallback((p?: string | string[]) => buildBucketPath(bucket, p), [bucket])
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
      inFlight.current?.abort()
      if (reader === null || reader === "failed") {
        loadingRef.current = reader === null
        setLoading(reader === null)
        setListError(reader === "failed" ? "loadFailed" : null)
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
        const r: {
          CommonPrefixes?: Array<{ Prefix?: string }>
          Contents?: Array<{
            Key?: string
            VersionId?: string
            Size?: number | bigint
            LastModified?: Date | string
            ETag?: string
            Deleted?: boolean
          }>
          NextContinuationToken?: string
          versioningEnabled?: boolean
        } = reader
          ? await reader(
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
          : await listObject(bucket, prefix || undefined, resolvedPageSize, token, {
              includeDeleted,
            })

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

        if (reader) setVersioningEnabledBucket(r.versioningEnabled ? bucket : null)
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
          ...(item.VersionId !== undefined && { VersionId: item.VersionId }),
          type: "object" as const,
          Size: reader ? item.Size : (item.Size ?? 0),
          LastModified: normalizeDateToIso(item.LastModified),
          deleted: reader ? item.Deleted === true : isDeletedObjectListEntry(item, includeDeleted),
        }))

        const rows = [...prefixItems, ...objectItems]
        if (shouldAppend) {
          setData((currentRows) => [...currentRows, ...rows])
        } else {
          setData(rows)
        }
      } catch (error) {
        if (!reader) console.error("Failed to fetch objects:", error)
        if (
          shouldApplyObjectListResponse({
            requestId,
            activeRequestId: requestIdRef.current,
            requestScope,
            activeScope: activeScopeRef.current,
          })
        ) {
          if (reader) {
            setNextToken(undefined)
            setVersioningEnabledBucket(null)
          }
          if (shouldAppend && !(reader && isAccessDeniedError(error))) {
            setLoadMoreError(true)
          } else {
            if (reader) message.error(t("Failed to load objects"))
            else message.error((error as Error)?.message ?? t("Failed to load objects"))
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
    [
      bucket,
      prefix,
      resolvedPageSize,
      includeDeleted,
      listObject,
      message,
      t,
      canList,
      checkingList,
      reader,
      requestedView,
      search,
    ],
  )

  const resetAndFetchObjects = React.useCallback(() => {
    setNextToken(undefined)
    setData([])
    void fetchObjects({ resetPagination: true })
  }, [fetchObjects])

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
    let cancelled = false

    const loadBucketVersioningStatus = async () => {
      if (reader !== undefined) return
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
  }, [bucket, getBucketVersioning, canReadVersioning, reader])

  const displayKey = React.useCallback(
    (key: string) => {
      if (!prefix) return key
      return key.startsWith(prefix) ? key.slice(prefix.length) : key
    },
    [prefix],
  )

  const filteredData = React.useMemo(() => {
    const term = admin ? "" : searchTerm.trim().toLowerCase()
    return data.filter((item) => {
      if (!shouldShowObjectListRow(item, onlyDeleted)) return false
      if (term) {
        const key = displayKey(item.Key).toLowerCase()
        return key.includes(term)
      }
      return item.Key !== prefix
    })
  }, [admin, data, searchTerm, prefix, displayKey, onlyDeleted])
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
        cell: ({ row }) => (
          <ObjectActionGate defer={admin}>
            {(active, onOpenChange, pending) => {
              const key = row.original.Key
              const isObject = row.original.type === "object"
              const objectUrl = isObject && !row.original.deleted ? buildObjectUrl(bucketUrl, key) : ""
              const canPreview = active && isObject && canCapability("objects.preview", { bucket, objectKey: key })
              const canDownload = active && isObject && canCapability("objects.download", { bucket, objectKey: key })
              const canRename =
                active && isObject && mayCapability("objects.rename", { bucket, objectKey: key, prefix })
              const canCopy = active && isObject && canCapability("objects.copy", { bucket, objectKey: key })
              const canMove = active && isObject && mayCapability("objects.move", { bucket, objectKey: key })
              const canDelete =
                active &&
                (isObject
                  ? canCapability("objects.delete", { bucket, objectKey: key })
                  : mayCapability("objects.bulkDelete", { bucket, prefix: key }))
              const canForceCleanup =
                active &&
                row.original.type === "prefix" &&
                canCapability("objects.forceCleanup", { bucket, objectKey: key })

              const noActions =
                !canPreview && !canDownload && !canRename && !canCopy && !canMove && !canDelete && !canForceCleanup
              if (!admin && noActions && !objectUrl) {
                return null
              }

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
                    {objectUrl && (
                      <DropdownMenuItem
                        className={OBJECT_ACTION_MENU_ITEM_CLASS}
                        onClick={async () => {
                          try {
                            await copyToClipboard(objectUrl)
                            message.success(t("Copy Success"))
                          } catch {
                            message.error(t("Copy Failed"))
                          }
                        }}
                      >
                        <RiLink className="size-4" aria-hidden />
                        {t("Copy object URL")}
                      </DropdownMenuItem>
                    )}
                    {admin && noActions && (!objectUrl || !active || pending) && (
                      <DropdownMenuItem disabled>
                        {!active || pending ? t("Loading") : t("Access Denied")}
                      </DropdownMenuItem>
                    )}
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
                    {canDelete && (objectUrl || canPreview || canDownload || canRename || canCopy || canMove) ? (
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
      admin,
      formatBytes,
      t,
      displayKey,
      bucketPath,
      bucketUrl,
      message,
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
  const legacyZip = zip && !zip.create && !zip.failed
  const unsupportedVersion = legacyZip && checkedKeys.some((key) => rowsByKey.get(key)?.VersionId !== undefined)
  useCapabilityChecks(
    checkedKeys.flatMap<CapabilityCheck>((key) => {
      const folder = rowsByKey.get(key)?.type === "prefix"
      const checks: CapabilityCheck[] = []
      if (legacyZip && !unsupportedVersion)
        checks.push({
          capability: "objects.download",
          context: { bucket, ...(folder ? { prefix: key } : { objectKey: key }), authType: "REST-HEADER" },
        })
      if (folder) checks.push({ capability: "objects.bulkDelete", context: { bucket, prefix: key } })
      return checks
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
    checkedKeys.length > 0 &&
    zip &&
    !unsupportedVersion &&
    (legacyZip
      ? checkedKeys.every((key) =>
          rowsByKey.get(key)?.type === "prefix"
            ? mayCapability("objects.download", { bucket, prefix: key, authType: "REST-HEADER" })
            : canCapability("objects.download", { bucket, objectKey: key, authType: "REST-HEADER" }),
        )
      : checkedKeys.every((key) => rowsByKey.get(key)?.deleted === false))
  const hasFolder = deleteDialogKeys.some((key) => rowsByKey.get(key)?.type === "prefix")
  const legacyFolder = deleteDialogForVersionedBucket && hasFolder && removal && !removal.failed && !removal.submit
  const canDeleteAllVersions =
    deleteDialogForVersionedBucket &&
    !!removal &&
    !removal.failed &&
    !legacyFolder &&
    deleteDialogKeys.length > 0 &&
    deleteDialogKeys.every(
      (key) =>
        canCapability("objects.version.list", { bucket, prefix: key }) &&
        mayCapability("objects.version.delete", { bucket, objectKey: key }),
    )
  // A deletion job owns either explicit keys or exactly one displayed prefix.
  const firstKey = deleteDialogKeys[0]
  const deletingFolder = rowsByKey.get(firstKey)?.type === "prefix"
  const confirmKeys = !removal?.submit
    ? deleteDialogKeys
    : deletingFolder || deleteAllVersions || firstKey?.endsWith("/")
      ? deleteDialogKeys.slice(0, 1)
      : deleteDialogKeys.filter((key) => rowsByKey.get(key)?.type === "object" && !key.endsWith("/")).slice(0, 1000)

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
    if (!zip || preparingZip.current) return
    if (zip.failed) {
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
      if (zip.create) {
        const url = await zip.create({ bucket, basePrefix: prefix, rows: selectedRows })
        if (requestId !== requestIdRef.current) return
        // The browser streams the archive. Issuing a ticket cannot confirm its redemption.
        const link = document.createElement("a")
        link.href = url
        link.download = ""
        link.rel = "noreferrer"
        link.click()
        return
      }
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
      if (requestId === requestIdRef.current)
        message.error((err as { status?: number })?.status === 403 ? t("Access Denied") : t("Download Failed"))
    } finally {
      preparingZip.current = false
      loadingMsg.destroy()
    }
  }

  const handleRenameOpenChange = (open: boolean) => {
    if (renameSubmitting) return
    setRenameDialogOpen(open)
    if (!open) {
      setRenameSourceKey("")
      setRenameName("")
    }
  }

  const handleConfirmRename = async () => {
    if (!renameSourceKey || renameSubmitting || renameDialogScope !== actionScope) return

    const validation = validateObjectRename(renameSourceKey, renameName)
    if (validation) {
      message.warning(getRenameValidationMessage(validation))
      return
    }

    const targetKey = buildRenamedObjectKey(renameSourceKey, renameName)
    const loadingMsg = message.loading(t("Renaming object"), { duration: 0 })
    setRenameSubmitting(true)

    try {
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
      if (
        !(await checkCapability("objects.rename", { bucket, objectKey: renameSourceKey, targetObjectKey: targetKey }))
      ) {
        message.error(t("Access Denied"))
        return
      }
      if (actionScopeRef.current !== renameDialogScope) return
      await renameObject(renameSourceKey, targetKey, async (checks) => {
        if (actionScopeRef.current !== renameDialogScope) return false
        const allowed = await Promise.all(checks.map(({ action, context }) => checkAction(action, context)))
        return actionScopeRef.current === renameDialogScope && allowed.every(Boolean)
      })
      if (actionScopeRef.current !== renameDialogScope) return
      message.success(t("Object renamed"))
      table.resetRowSelection()
      setRenameDialogOpen(false)
      setRenameSourceKey("")
      setRenameName("")
      resetAndFetchObjects()
    } catch (err) {
      if (actionScopeRef.current !== renameDialogScope) return
      if ((err as { status?: number })?.status === 403) {
        message.error(t("Access Denied"))
        return
      }
      if (err instanceof ObjectTransferError && err.copied) {
        table.resetRowSelection()
        setRenameDialogOpen(false)
        setRenameSourceKey("")
        resetAndFetchObjects()
      }
      message.error(err instanceof ObjectTransferError ? t(err.message) : t("Rename Failed"))
    } finally {
      loadingMsg.destroy()
      setRenameSubmitting(false)
    }
  }

  const handleConfirmDelete = async () => {
    if (
      deleteCheckRef.current ||
      deleteDialogScope !== actionScope ||
      !removal ||
      removal.failed ||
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
      if (deleteAllVersions && hasFolder && !removal.submit) {
        message.error(
          t(
            "To delete all versions on this server, select files only. Use Force Cleanup Folder separately for folders.",
          ),
        )
        return
      }
      if (deleteAllVersions && !canDeleteAllVersions) {
        message.error(t("Access Denied"))
        return
      }
      if (removal.submit) {
        const input: CreateObjectDeletionRequest = deletingFolder
          ? { scope: "PREFIX", prefix: firstKey, allVersions: deleteAllVersions, confirm: true }
          : keys.length === 1
            ? { scope: "EXACT", object: keys[0], allVersions: deleteAllVersions, confirm: true }
            : { scope: "SELECTION", objects: keys.map((object) => ({ object })), allVersions: false, confirm: true }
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
      const checks = await Promise.all(
        keys.map((key) => {
          if (rowsByKey.get(key)?.type === "prefix" && !deleteAllVersions) {
            return Promise.resolve(
              isForceCleanupTarget({ bucket, objectKey: key }) &&
                mayCapability("objects.bulkDelete", { bucket, prefix: key }),
            )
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
      addDeleteKeys(keys, bucket, undefined, { deleteAllVersions: true })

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
    if (col) col.setFilterValue(admin ? undefined : searchTerm || undefined)
  }, [admin, searchTerm, table])

  const loadNextBatch = React.useCallback(() => {
    if (!nextToken || loadingRef.current) return
    void fetchObjects({ token: nextToken, append: true })
  }, [fetchObjects, nextToken])

  useObjectListPagination({
    loadMoreRef,
    nextToken: admin ? undefined : nextToken,
    loading,
    loadMoreError,
    loadNextBatch,
  })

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
            <Button
              ref={refreshButtonRef}
              type="button"
              variant="outline"
              onClick={() => (onRefresh ? onRefresh() : resetAndFetchObjects())}
            >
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
              placeholder={admin ? t("Search") : t("Filter loaded objects")}
              clearable
              className="lg:max-w-sm"
            />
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
                      admin && option > 500 ? null : (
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
            <span>{admin ? t("Loaded objects only") : t("Filtering and sorting apply to loaded objects")}</span>
          )}
        </div>
      ) : null}

      {data.length > 0 || nextToken || loadMoreError ? (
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
          ) : nextToken && !admin ? (
            <span>{t("Scroll to load more objects")}</span>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={admin && loadMoreError ? resetAndFetchObjects : loadNextBatch}
            aria-disabled={(!nextToken && !loadMoreError) || loading}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            {loadMoreError
              ? admin
                ? t("Refresh")
                : t("Retry")
              : nextToken
                ? t("Load next objects")
                : t("All objects loaded")}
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
              {legacyFolder && (
                <span className="mt-2 block">
                  {t(
                    "To delete all versions on this server, select files only. Use Force Cleanup Folder separately for folders.",
                  )}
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
                checkingDelete || deleteDialogScope !== actionScope || !removal || removal.failed || !confirmKeys.length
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
          returnFocus={returnFocusToAction}
          onClose={() => setTransfer(null)}
          onRefresh={resetAndFetchObjects}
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

      <Dialog open={renameDialogOpen} onOpenChange={handleRenameOpenChange} disablePointerDismissal>
        <DialogContent className="sm:max-w-md" finalFocus={returnFocusToAction}>
          <DialogHeader>
            <DialogTitle>{t("Rename Object")}</DialogTitle>
            <DialogDescription className="break-all">{renameSourceKey}</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-2">
            <Input
              name="object-rename-name"
              value={renameName}
              onChange={(e) => setRenameName(e.target.value)}
              aria-label={t("Object Name")}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
            {renameValidation ? (
              <p className="text-xs text-destructive">{getRenameValidationMessage(renameValidation)}</p>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" disabled={renameSubmitting} onClick={() => handleRenameOpenChange(false)}>
              {t("Cancel")}
            </Button>
            <Button
              disabled={Boolean(renameValidation) || renameSubmitting || renameDialogScope !== actionScope}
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
