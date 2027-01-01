"use client"

import * as React from "react"
import Link from "next/link"
import { useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import {
  RiAddLine,
  RiAlertLine,
  RiArchiveLine,
  RiArrowRightSLine,
  RiCheckLine,
  RiClipboardLine,
  RiCloudLine,
  RiDeleteBin5Line,
  RiEditLine,
  RiEyeLine,
  RiRefreshLine,
  RiTableLine,
} from "@remixicon/react"
import type { ColumnDef } from "@tanstack/react-table"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { EmptyState } from "@/components/empty-state"
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { SearchInput } from "@/components/search-input"
import { CatalogBucketPane, CatalogLayout } from "@/components/table-catalog/bucket-pane"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { DataTable } from "@/components/data-table/data-table"
import { useCatalogPages } from "@/hooks/use-catalog-pages"
import { useDataTable } from "@/hooks/use-data-table"
import { useBucketPage } from "@/hooks/use-bucket-page"
import { BucketPages } from "@/components/buckets/pages"
import {
  useTableCatalog,
  type CatalogConfig,
  type NamespaceSummary,
  type TableBucketInfo,
  type TableIdentifier,
  type ViewIdentifier,
} from "@/hooks/use-table-catalog"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { tableCatalogPermissionContext } from "@/components/table-catalog/permission-context"
import { OpenBucketDialog } from "@/components/table-catalog/open-bucket-dialog"
import { NamespaceDialog } from "@/components/table-catalog/namespace-dialog"
import { TableDialog } from "@/components/table-catalog/table-dialog"
import { TableDetailDialog } from "@/components/table-catalog/table-detail-dialog"
import { TableCommitDialog } from "@/components/table-catalog/table-commit-dialog"
import { ViewDialog, type ViewDialogMode } from "@/components/table-catalog/view-dialog"
import { ViewDetailDialog } from "@/components/table-catalog/view-detail-dialog"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { confirmTableBucketDisable } from "@/lib/table-catalog-disable"
import { copyToClipboard } from "@/lib/clipboard"
import { cn } from "@/lib/utils"
import {
  displayNamespace,
  resolveTableCatalogPrefix,
  TABLE_CATALOG_PREFIX,
  tableBucketName,
} from "@/lib/table-catalog-paths"

type CatalogTab = "tables" | "views" | "namespaces"

const rootNamespace: string[] = []

function namespaceKey(namespace: readonly string[]) {
  return JSON.stringify(namespace)
}

type CatalogBinding = Pick<TableBucketInfo, "enabled" | "disableSupported"> & Partial<TableBucketInfo>

function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function humanizeBacking(value: string | undefined, unknownLabel: string) {
  if (!value) return unknownLabel
  if (value.toLowerCase().includes("durable")) return "Durable strong"
  if (value.toLowerCase().includes("object")) return "Object-backed"
  return value
}

function tableMetadataCount(config: CatalogConfig | null) {
  if (!config) return "--"
  return config.endpoints.length ? `${config.endpoints.length} endpoints` : "--"
}

export default function TableCatalogPage() {
  return (
    <React.Suspense fallback={<Spinner />}>
      <TableCatalogRoute />
    </React.Suspense>
  )
}

function TableCatalogRoute() {
  const requested = useSearchParams().get("bucket")
  const { canAction } = usePermissions()
  useActionChecks([
    { action: "s3:ListAllMyBuckets" },
    { action: "admin:GetTableCatalog" },
    { action: "admin:GetTableBucket", context: { bucket: "" } },
  ])
  const canListS3 = canAction("s3:ListAllMyBuckets")
  const canList = canListS3 || canAction("admin:GetTableBucket", { bucket: "" })
  const canReadConfig = canAction("admin:GetTableCatalog")
  // Changing scope must discard previous selections, in-flight reads and open editors.
  return (
    <TableCatalog
      key={JSON.stringify([requested, canList, canListS3, canReadConfig])}
      requested={requested}
      canList={canList}
      canListS3={canListS3}
      canReadConfig={canReadConfig}
    />
  )
}

function TableCatalog({
  requested,
  canList,
  canListS3,
  canReadConfig,
}: {
  requested: string | null
  canList: boolean
  canListS3: boolean
  canReadConfig: boolean
}) {
  const direct = requested !== null
  const namedBucket = direct ? tableBucketName(requested) : ""
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const [config, setConfig] = React.useState<CatalogConfig | null>(null)
  const [catalogRequestPrefix, setCatalogRequestPrefix] = React.useState(TABLE_CATALOG_PREFIX)
  const {
    getCatalogConfig,
    getTableBucket,
    enableTableBucket,
    disableTableBucket,
    listNamespaces,
    dropNamespace,
    listTables,
    dropTable,
    listViews,
    dropView,
  } = useTableCatalog(catalogRequestPrefix)
  const { canAction, checkAction, canAccessPath } = usePermissions()
  const canBrowse = canAccessPath("/browser")

  const [bucketNames, setBucketNames] = React.useState<string[]>([])
  const [bucketSearch, setBucketSearch] = React.useState("")
  const [bucketKind, setBucketKind] = React.useState<"TABLE" | "GENERAL">("TABLE")
  const summaries = useBucketPage({
    view: "CATALOG",
    kind: bucketKind,
    allowS3: canListS3,
    enabled: !direct && canList,
    search: bucketSearch,
  })
  const choosingBucket = bucketKind === "GENERAL"
  const emptyListing = !bucketNames.length && !bucketSearch && !summaries.previous && !summaries.next
  const {
    allRows: catalogRows,
    admin: projected,
    pending: listingPending,
    error: listingError,
    refresh: refreshList,
  } = summaries
  const catalogConfig = React.useRef<ReturnType<typeof getCatalogConfig> | null>(null)
  React.useEffect(() => {
    catalogConfig.current = null
  }, [getCatalogConfig, canReadConfig])
  const [bucketInfo, setBucketInfo] = React.useState<Record<string, CatalogBinding>>({})
  const [bucketErrors, setBucketErrors] = React.useState<Record<string, string>>({})
  const [bucketStatusLoading, setBucketStatusLoading] = React.useState<Record<string, boolean>>({})
  const [selectedBucket, setSelectedBucket] = React.useState("")
  const [initializing, setInitializing] = React.useState(true)
  const [refreshing, setRefreshing] = React.useState(false)
  const [pageError, setPageError] = React.useState("")
  const [configError, setConfigError] = React.useState("")
  const [position, setPosition] = React.useState<{ workspace: object; parent: string[]; selected?: string }>()
  const [tableSearch, setTableSearch] = React.useState("")
  const [viewSearch, setViewSearch] = React.useState("")
  const [activeTab, setActiveTab] = React.useState<CatalogTab>("tables")
  const [namespaceDialogOpen, setNamespaceDialogOpen] = React.useState(false)
  const [namespaceDialogNamespace, setNamespaceDialogNamespace] = React.useState<NamespaceSummary | null>(null)
  const [tableDialogOpen, setTableDialogOpen] = React.useState(false)
  const [detailIdentifier, setDetailIdentifier] = React.useState<TableIdentifier | null>(null)
  const [commitIdentifier, setCommitIdentifier] = React.useState<TableIdentifier | null>(null)
  const [viewDialogOpen, setViewDialogOpen] = React.useState(false)
  const [viewDialogMode, setViewDialogMode] = React.useState<ViewDialogMode>("create")
  const [viewDialogIdentifier, setViewDialogIdentifier] = React.useState<ViewIdentifier | null>(null)
  const [viewDetailIdentifier, setViewDetailIdentifier] = React.useState<ViewIdentifier | null>(null)
  const [workspaceRefreshVersion, setWorkspaceRefreshVersion] = React.useState(0)

  const pageRequestId = React.useRef(0)
  const workspaceStatusRequestId = React.useRef(0)
  const hasLoadedRef = React.useRef(false)
  const catalogRequestPrefixRef = React.useRef(catalogRequestPrefix)
  React.useEffect(() => {
    catalogRequestPrefixRef.current = catalogRequestPrefix
  }, [catalogRequestPrefix])

  const bucketContext = tableCatalogPermissionContext(selectedBucket)
  const namespaceContext = tableCatalogPermissionContext(selectedBucket, namespaceDialogNamespace?.namespace)
  const currentTable = commitIdentifier ?? detailIdentifier
  const currentView = viewDialogIdentifier ?? viewDetailIdentifier
  const tableContext = tableCatalogPermissionContext(selectedBucket, currentTable?.namespace, currentTable?.name)
  const viewContext = tableCatalogPermissionContext(selectedBucket, currentView?.namespace, currentView?.name, "views")
  const canReadBucket = Boolean(selectedBucket) && canAction("admin:GetTableBucket", bucketContext)
  const canReadNamespaces = Boolean(canReadBucket && canAction("admin:GetTableNamespace", bucketContext))
  const canEnableBucket = canReadBucket && canAction("admin:SetTableBucket", bucketContext)
  const canCreateNamespace = canReadBucket && canAction("admin:SetTableNamespace", bucketContext)
  const canUpdateNamespace =
    Boolean(namespaceDialogNamespace) && canAction("admin:UpdateTableNamespaceProperties", namespaceContext)
  const canCommitTable = Boolean(currentTable) && canAction("admin:CommitTable", tableContext)
  const canDeleteTable = Boolean(currentTable) && canAction("admin:DeleteTable", tableContext)
  const canReplaceView = Boolean(currentView) && canAction("admin:CommitTable", viewContext)
  const canDeleteView = Boolean(currentView) && canAction("admin:DeleteTable", viewContext)

  const selectedInfo = canReadBucket && !listingPending && !listingError ? bucketInfo[selectedBucket] : undefined
  const selectedBucketEnabled = Boolean(selectedInfo?.enabled)
  const workspace = React.useMemo(
    () => ({
      selectedBucket,
      selectedBucketEnabled,
      canReadNamespaces,
      catalogRequestPrefix,
      listNamespaces,
      workspaceRefreshVersion,
    }),
    [
      selectedBucket,
      selectedBucketEnabled,
      canReadNamespaces,
      catalogRequestPrefix,
      listNamespaces,
      workspaceRefreshVersion,
    ],
  )
  const location = position?.workspace === workspace ? position : undefined
  const parent = location?.parent ?? rootNamespace
  const canListChildren =
    canReadNamespaces &&
    (!parent.length || canAction("admin:GetTableNamespace", tableCatalogPermissionContext(selectedBucket, parent)))
  const readNamespaces = React.useCallback(
    async (token: string | undefined, signal: AbortSignal) => {
      if (
        parent.length &&
        !(await checkAction("admin:GetTableNamespace", tableCatalogPermissionContext(selectedBucket, parent)))
      )
        throw new Error(t("Access Denied"))
      signal.throwIfAborted()
      return workspace.listNamespaces(workspace.selectedBucket, parent, token, signal)
    },
    [workspace, parent, checkAction, selectedBucket, t],
  )
  const namespacePage = useCatalogPages(readNamespaces, selectedBucketEnabled && canListChildren)
  const { items: namespaces, loading: namespaceLoading, refresh: loadWorkspace } = namespacePage
  const namespaceError = namespacePage.error ? t("Unable to load namespaces.") : ""
  const selectedNamespaceSegments =
    namespaces.find((row) => namespaceKey(row.namespace) === location?.selected)?.namespace ??
    namespaces[0]?.namespace ??
    rootNamespace
  const openParent = React.useCallback(
    (path: string[], selected?: string) => setPosition({ workspace, parent: path, selected }),
    [workspace],
  )
  const selectedContext = tableCatalogPermissionContext(selectedBucket, selectedNamespaceSegments)
  const hasNamespace = canReadNamespaces && selectedNamespaceSegments.length > 0
  const canReadTables = hasNamespace && canAction("admin:GetTable", selectedContext)
  const canReadViews = hasNamespace && canAction("admin:GetTableMetadata", selectedContext)
  const canCreateTable = hasNamespace && canAction("admin:CreateTable", selectedContext)
  const canCreateView = canCreateTable
  useActionChecks(
    hasNamespace
      ? ["admin:GetTable", "admin:GetTableMetadata", "admin:CreateTable"].map((action) => ({
          action,
          context: selectedContext,
        }))
      : [],
  )

  const readTables = React.useCallback(
    (token: string | undefined, signal: AbortSignal) =>
      listTables(selectedBucket, selectedNamespaceSegments, token, signal),
    [listTables, selectedBucket, selectedNamespaceSegments],
  )
  const readViews = React.useCallback(
    (token: string | undefined, signal: AbortSignal) =>
      listViews(selectedBucket, selectedNamespaceSegments, token, signal),
    [listViews, selectedBucket, selectedNamespaceSegments],
  )
  const tablePage = useCatalogPages(readTables, canReadTables, activeTab === "tables")
  const viewPage = useCatalogPages(readViews, canReadViews, activeTab === "views")
  const { items: tables, loading: tableLoading, refresh: loadTables } = tablePage
  const { items: views, loading: viewLoading, refresh: loadViews } = viewPage
  const tableError = tablePage.error ? t("Unable to load tables.") : ""
  const viewError = viewPage.error ? t("Unable to load views.") : ""
  React.useEffect(() => {
    setTableSearch("")
    setViewSearch("")
  }, [selectedBucket, selectedNamespaceSegments])
  useActionChecks([
    ...(projected || listingPending || listingError ? [] : bucketNames).map((bucket) => ({
      action: "admin:GetTableBucket",
      context: tableCatalogPermissionContext(bucket),
    })),
    ...(selectedBucket
      ? ["admin:SetTableBucket", "admin:GetTableNamespace", "admin:SetTableNamespace"].map((action) => ({
          action,
          context: bucketContext,
        }))
      : []),
    ...(activeTab === "namespaces" ? namespaces : []).flatMap(({ namespace }) => [
      {
        action: "admin:UpdateTableNamespaceProperties",
        context: tableCatalogPermissionContext(selectedBucket, namespace),
      },
      { action: "admin:DeleteTableNamespace", context: tableCatalogPermissionContext(selectedBucket, namespace) },
    ]),
    ...(activeTab === "tables" ? tables : []).flatMap(({ namespace, name }) => [
      { action: "admin:GetTableMetadata", context: tableCatalogPermissionContext(selectedBucket, namespace, name) },
      { action: "admin:CommitTable", context: tableCatalogPermissionContext(selectedBucket, namespace, name) },
      { action: "admin:DeleteTable", context: tableCatalogPermissionContext(selectedBucket, namespace, name) },
    ]),
    ...(activeTab === "views" ? views : []).flatMap(({ namespace, name }) => [
      {
        action: "admin:GetTableMetadata",
        context: tableCatalogPermissionContext(selectedBucket, namespace, name, "views"),
      },
      { action: "admin:CommitTable", context: tableCatalogPermissionContext(selectedBucket, namespace, name, "views") },
      { action: "admin:DeleteTable", context: tableCatalogPermissionContext(selectedBucket, namespace, name, "views") },
    ]),
  ])

  const readBucket = React.useCallback(
    async (bucket: string, prefix?: string) => {
      if (!(await checkAction("admin:GetTableBucket", tableCatalogPermissionContext(bucket))))
        throw new Error(t("Access Denied"))
      return getTableBucket(bucket, prefix)
    },
    [checkAction, getTableBucket, t],
  )

  const loadBucketStatuses = React.useCallback(
    async (
      names: string[],
      requestId: number,
      refreshChildren: boolean,
      requestPrefix = catalogRequestPrefixRef.current,
    ) => {
      if (!names.length) return
      setBucketStatusLoading((current) => {
        const next = { ...current }
        for (const name of names) next[name] = true
        return next
      })
      // Treat a status refresh as unknown until every response has completed.
      // This prevents stale enabled state from keeping mutation controls active
      // while the server's current table-bucket state is unavailable.
      setBucketInfo((current) => {
        const next = { ...current }
        for (const name of names) delete next[name]
        return next
      })

      const results = await Promise.allSettled(names.map((name) => readBucket(name, requestPrefix)))
      if (requestId !== pageRequestId.current) return

      setBucketInfo((current) => {
        const next = { ...current }
        results.forEach((result, index) => {
          const name = names[index]
          if (!name) return
          if (result.status === "fulfilled") next[name] = result.value
          else delete next[name]
        })
        return next
      })
      setBucketErrors((current) => {
        const next = { ...current }
        results.forEach((result, index) => {
          const name = names[index]
          if (!name) return
          if (result.status === "rejected") {
            next[name] = errorText(result.reason, t("Table bucket status is unavailable."))
          } else {
            delete next[name]
          }
        })
        return next
      })
      setBucketStatusLoading((current) => {
        const next = { ...current }
        for (const name of names) next[name] = false
        return next
      })
      if (refreshChildren) setWorkspaceRefreshVersion((version) => version + 1)
    },
    [readBucket, t],
  )

  const loadPage = React.useCallback(
    async (force = false) => {
      if (force) {
        catalogConfig.current = null
        if (!direct && canList) {
          refreshList()
          return
        }
      }
      const requestId = ++pageRequestId.current
      const isInitial = !hasLoadedRef.current
      workspaceStatusRequestId.current += 1
      setInitializing(isInitial)
      setRefreshing(!isInitial)
      setPageError("")
      setConfigError("")
      setBucketStatusLoading({})

      if (listingPending) return
      const [bucketResult, configResult] = await Promise.allSettled([
        direct || !canList
          ? Promise.resolve(namedBucket ? [namedBucket] : [])
          : listingError
            ? Promise.reject(
                new Error(listingError === "denied" ? t("Access Denied") : t("Unable to list S3 buckets.")),
              )
            : Promise.resolve(catalogRows.map((row) => row.Name)),
        canReadConfig ? (catalogConfig.current ??= getCatalogConfig()) : Promise.resolve(null),
      ])
      if (requestId !== pageRequestId.current) return

      const names = bucketResult.status === "fulfilled" ? bucketResult.value : []
      setBucketNames(names)
      setSelectedBucket((current) => (current && names.includes(current) ? current : projected ? "" : (names[0] ?? "")))
      if (bucketResult.status === "rejected") {
        setPageError(errorText(bucketResult.reason, t("Unable to list S3 buckets.")))
        setBucketInfo({})
        setBucketErrors({})
      } else if (projected) {
        const bindings: Record<string, CatalogBinding> = {}
        const errors: Record<string, string> = {}
        for (const row of catalogRows) {
          if (row.Catalog) bindings[row.Name] = row.Catalog
          else
            errors[row.Name] =
              row.CatalogState === "PERMISSION_DENIED" ? t("Access Denied") : t("Table bucket status is unavailable.")
        }
        setBucketInfo(bindings)
        setBucketErrors(errors)
      }
      let nextCatalogPrefix = catalogRequestPrefixRef.current
      if (configResult.status === "fulfilled") {
        nextCatalogPrefix = resolveTableCatalogPrefix(configResult.value)
        catalogRequestPrefixRef.current = nextCatalogPrefix
        setCatalogRequestPrefix(nextCatalogPrefix)
        setConfig(configResult.value)
      } else {
        const text = errorText(configResult.reason, t("The table catalog is unavailable."))
        setConfigError(text)
      }

      hasLoadedRef.current = true
      setInitializing(false)
      setRefreshing(false)
      if (!projected && bucketResult.status === "fulfilled")
        void loadBucketStatuses(names, requestId, !isInitial, nextCatalogPrefix)
    },
    [
      canList,
      canReadConfig,
      direct,
      namedBucket,
      getCatalogConfig,
      loadBucketStatuses,
      t,
      catalogRows,
      projected,
      listingPending,
      listingError,
      refreshList,
    ],
  )

  React.useEffect(() => {
    void loadPage()
    return () => {
      pageRequestId.current += 1
    }
  }, [loadPage])

  const refreshWorkspace = React.useCallback(async () => {
    const bucket = selectedBucket
    if (!bucket) return
    const requestId = ++workspaceStatusRequestId.current
    setBucketStatusLoading((current) => ({ ...current, [bucket]: true }))
    setBucketErrors((current) => {
      const next = { ...current }
      delete next[bucket]
      return next
    })
    setBucketInfo((current) => {
      const next = { ...current }
      delete next[bucket]
      return next
    })
    try {
      const info = await readBucket(bucket)
      if (requestId !== workspaceStatusRequestId.current) return
      setBucketInfo((current) => ({ ...current, [bucket]: info }))
      setBucketErrors((current) => {
        const next = { ...current }
        delete next[bucket]
        return next
      })
      setWorkspaceRefreshVersion((version) => version + 1)
    } catch (error) {
      if (requestId !== workspaceStatusRequestId.current) return
      const text = errorText(error, t("Table bucket status is unavailable."))
      setBucketInfo((current) => {
        const next = { ...current }
        delete next[bucket]
        return next
      })
      setBucketErrors((current) => ({ ...current, [bucket]: text }))
      message.error(text)
    } finally {
      if (requestId === workspaceStatusRequestId.current) {
        setBucketStatusLoading((current) => ({ ...current, [bucket]: false }))
      }
    }
  }, [readBucket, message, selectedBucket, t])

  const switchKind = (kind: "TABLE" | "GENERAL") => {
    setBucketSearch("")
    setBucketNames([])
    setSelectedBucket("")
    setBucketKind(kind)
  }

  const handleEnableBucket = () => {
    if (!selectedBucket || !canEnableBucket) return
    dialog.warning({
      title: t("Enable table bucket"),
      content: `${t("This will register the existing bucket as an Iceberg table bucket.")} ${selectedBucket}`,
      positiveText: t("Enable"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        try {
          if (!(await checkAction("admin:SetTableBucket", tableCatalogPermissionContext(selectedBucket))))
            throw new Error(t("Access Denied"))
          const info = await enableTableBucket(selectedBucket)
          setBucketInfo((current) => ({ ...current, [selectedBucket]: info }))
          if (summaries.kind) switchKind("TABLE")
          message.success(t("Table bucket enabled"))
        } catch (error) {
          const text = errorText(error, t("Unable to enable table bucket."))
          message.error(text)
          throw error
        }
      },
    })
  }

  const handleDisableBucket = () => {
    confirmTableBucketDisable({
      bucket: selectedBucket,
      canManage: canEnableBucket,
      info: selectedInfo,
      disable: async (bucket) => {
        if (!(await checkAction("admin:SetTableBucket", tableCatalogPermissionContext(bucket))))
          throw new Error(t("Access Denied"))
        return disableTableBucket(bucket)
      },
      onDisabled: (bucket, info) => {
        setBucketInfo((current) => ({ ...current, [bucket]: info }))
        if (summaries.kind) refreshList()
      },
      dialog,
      message,
      t,
    })
  }

  const handleDeleteNamespace = React.useCallback(
    (row: NamespaceSummary) => {
      if (
        !selectedBucket ||
        !canAction("admin:DeleteTableNamespace", tableCatalogPermissionContext(selectedBucket, row.namespace))
      )
        return
      const label = displayNamespace(row.namespace)
      dialog.error({
        title: t("Drop namespace"),
        content: `${t("This removes the namespace entry. Tables must be removed first.")} ${selectedBucket} / ${label}`,
        positiveText: t("Drop namespace"),
        negativeText: t("Cancel"),
        onPositiveClick: async () => {
          try {
            if (
              !(await checkAction(
                "admin:DeleteTableNamespace",
                tableCatalogPermissionContext(selectedBucket, row.namespace),
              ))
            )
              throw new Error(t("Access Denied"))
            await dropNamespace(selectedBucket, row.namespace)
            message.success(t("Namespace dropped"))
            loadWorkspace()
          } catch (error) {
            const text = errorText(error, t("Unable to drop namespace."))
            message.error(text)
            throw error
          }
        },
      })
    },
    [canAction, checkAction, dialog, dropNamespace, loadWorkspace, message, selectedBucket, t],
  )

  const handleEditNamespace = React.useCallback((row: NamespaceSummary) => {
    setNamespaceDialogNamespace(row)
    setNamespaceDialogOpen(true)
  }, [])

  const openCreateNamespace = React.useCallback(() => {
    setNamespaceDialogNamespace(null)
    setNamespaceDialogOpen(true)
  }, [])

  const handleDeleteTable = (identifier: TableIdentifier) => {
    if (
      !selectedBucket ||
      !canAction(
        "admin:DeleteTable",
        tableCatalogPermissionContext(selectedBucket, identifier.namespace, identifier.name),
      )
    )
      return
    const label = `${selectedBucket} / ${displayNamespace(identifier.namespace)} / ${identifier.name}`
    dialog.error({
      title: t("Drop table"),
      content: `${t("This removes the catalog entry. Data files are not purged by this action.")} ${label}`,
      positiveText: t("Drop table"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        try {
          if (
            !(await checkAction(
              "admin:DeleteTable",
              tableCatalogPermissionContext(selectedBucket, identifier.namespace, identifier.name),
            ))
          )
            throw new Error(t("Access Denied"))
          await dropTable(selectedBucket, identifier.namespace, identifier.name)
          setDetailIdentifier(null)
          message.success(t("Table dropped"))
          loadTables()
        } catch (error) {
          const text = errorText(error, t("Unable to drop table."))
          message.error(text)
          throw error
        }
      },
    })
  }

  const handleRequestCommit = React.useCallback((identifier: TableIdentifier) => {
    setDetailIdentifier(null)
    setCommitIdentifier(identifier)
  }, [])

  const handleDeleteView = React.useCallback(
    (identifier: ViewIdentifier) => {
      if (
        !selectedBucket ||
        !canAction(
          "admin:DeleteTable",
          tableCatalogPermissionContext(selectedBucket, identifier.namespace, identifier.name, "views"),
        )
      )
        return
      const label = `${selectedBucket} / ${displayNamespace(identifier.namespace)} / ${identifier.name}`
      dialog.error({
        title: t("Drop view"),
        content: `${t("This removes the view catalog entry. Existing data is not changed.")} ${label}`,
        positiveText: t("Drop view"),
        negativeText: t("Cancel"),
        onPositiveClick: async () => {
          try {
            if (
              !(await checkAction(
                "admin:DeleteTable",
                tableCatalogPermissionContext(selectedBucket, identifier.namespace, identifier.name, "views"),
              ))
            )
              throw new Error(t("Access Denied"))
            await dropView(selectedBucket, identifier.namespace, identifier.name)
            setViewDetailIdentifier(null)
            message.success(t("View dropped"))
            loadViews()
          } catch (error) {
            const text = errorText(error, t("Unable to drop view."))
            message.error(text)
            throw error
          }
        },
      })
    },
    [canAction, checkAction, dialog, dropView, loadViews, message, selectedBucket, t],
  )

  const openCreateView = () => {
    if (!selectedNamespaceSegments.length || !canCreateView) return
    setViewDialogIdentifier(null)
    setViewDialogMode("create")
    setViewDialogOpen(true)
  }

  const openEditView = React.useCallback((identifier: ViewIdentifier) => {
    setViewDetailIdentifier(null)
    setViewDialogIdentifier(identifier)
    setViewDialogMode("edit")
    setViewDialogOpen(true)
  }, [])

  const handleViewSuccess = React.useCallback(() => {
    void loadViews()
  }, [loadViews])

  const copyValue = async (value: string) => {
    try {
      await copyToClipboard(value)
      message.success(t("Copy Success"))
    } catch {
      message.error(t("Copy Failed"))
    }
  }

  const filteredBuckets = React.useMemo(() => {
    const term = bucketSearch.trim().toLowerCase()
    return term ? bucketNames.filter((name) => name.toLowerCase().includes(term)) : bucketNames
  }, [bucketNames, bucketSearch])

  const filteredTables = React.useMemo(() => {
    const term = tableSearch.trim().toLowerCase()
    return term ? tables.filter((table) => table.name.toLowerCase().includes(term)) : tables
  }, [tableSearch, tables])

  const filteredViews = React.useMemo(() => {
    const term = viewSearch.trim().toLowerCase()
    return term ? views.filter((view) => view.name.toLowerCase().includes(term)) : views
  }, [viewSearch, views])

  const tableColumns = React.useMemo<ColumnDef<TableIdentifier>[]>(
    () => [
      {
        accessorKey: "name",
        header: () => t("Table"),
        cell: ({ row }) => (
          <button
            type="button"
            className="flex min-w-0 items-center gap-2 text-start text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
            disabled={
              !canAction(
                "admin:GetTableMetadata",
                tableCatalogPermissionContext(selectedBucket, row.original.namespace, row.original.name),
              )
            }
            onClick={() => setDetailIdentifier(row.original)}
          >
            <RiTableLine className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate font-mono">{row.original.name}</span>
          </button>
        ),
      },
      {
        id: "identifier",
        header: () => t("Identifier"),
        accessorFn: (row) => `${displayNamespace(row.namespace)}.${row.name}`,
        cell: ({ row }) => (
          <span className="break-all font-mono text-muted-foreground">{`${displayNamespace(row.original.namespace)}.${row.original.name}`}</span>
        ),
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        meta: { width: 100 },
        cell: ({ row }) => (
          <Button
            variant="outline"
            size="sm"
            disabled={
              !canAction(
                "admin:GetTableMetadata",
                tableCatalogPermissionContext(selectedBucket, row.original.namespace, row.original.name),
              )
            }
            onClick={() => setDetailIdentifier(row.original)}
          >
            <RiArrowRightSLine className="size-4" aria-hidden />
            {t("View")}
          </Button>
        ),
      },
    ],
    [canAction, selectedBucket, t],
  )

  const namespaceColumns = React.useMemo<ColumnDef<NamespaceSummary>[]>(
    () => [
      {
        id: "namespace",
        header: () => t("Namespace"),
        accessorFn: (row) => displayNamespace(row.namespace),
        cell: ({ row }) => (
          <Button
            type="button"
            size="sm"
            variant="link"
            className="h-auto max-w-full whitespace-normal px-0 font-mono"
            disabled={
              !canAction(
                "admin:GetTableNamespace",
                tableCatalogPermissionContext(selectedBucket, row.original.namespace),
              )
            }
            onClick={() => openParent(row.original.namespace)}
          >
            <span className="break-all">{displayNamespace(row.original.namespace)}</span>
            <RiArrowRightSLine aria-hidden className="size-4" />
          </Button>
        ),
      },
      {
        id: "properties",
        header: () => t("Properties"),
        accessorFn: (row) => (row.propertiesLoaded ? Object.keys(row.properties).length : undefined),
        cell: ({ row }) => (row.original.propertiesLoaded ? Object.keys(row.original.properties).length : "--"),
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        meta: { width: 180 },
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleEditNamespace(row.original)}
              disabled={
                !canAction(
                  "admin:UpdateTableNamespaceProperties",
                  tableCatalogPermissionContext(selectedBucket, row.original.namespace),
                )
              }
            >
              <RiEditLine className="size-4" aria-hidden />
              {t("Edit")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => handleDeleteNamespace(row.original)}
              disabled={
                !canAction(
                  "admin:DeleteTableNamespace",
                  tableCatalogPermissionContext(selectedBucket, row.original.namespace),
                )
              }
              title={
                !canAction(
                  "admin:DeleteTableNamespace",
                  tableCatalogPermissionContext(selectedBucket, row.original.namespace),
                )
                  ? t("You do not have permission to manage namespaces.")
                  : undefined
              }
            >
              <RiDeleteBin5Line className="size-4" aria-hidden />
              {t("Drop")}
            </Button>
          </div>
        ),
      },
    ],
    [canAction, selectedBucket, handleDeleteNamespace, handleEditNamespace, openParent, t],
  )

  const viewColumns = React.useMemo<ColumnDef<ViewIdentifier>[]>(
    () => [
      {
        accessorKey: "name",
        header: () => t("View"),
        cell: ({ row }) => (
          <button
            type="button"
            className="flex min-w-0 items-center gap-2 text-start text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/50"
            disabled={
              !canAction(
                "admin:GetTableMetadata",
                tableCatalogPermissionContext(selectedBucket, row.original.namespace, row.original.name, "views"),
              )
            }
            onClick={() => setViewDetailIdentifier(row.original)}
          >
            <RiEyeLine className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate font-mono">{row.original.name}</span>
          </button>
        ),
      },
      {
        id: "identifier",
        header: () => t("Identifier"),
        accessorFn: (row) => `${displayNamespace(row.namespace)}.${row.name}`,
        cell: ({ row }) => (
          <span className="break-all font-mono text-muted-foreground">{`${displayNamespace(row.original.namespace)}.${row.original.name}`}</span>
        ),
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        meta: { width: 180 },
        cell: ({ row }) => (
          <div className="flex flex-wrap gap-1">
            <Button
              variant="outline"
              size="sm"
              disabled={
                !canAction(
                  "admin:GetTableMetadata",
                  tableCatalogPermissionContext(selectedBucket, row.original.namespace, row.original.name, "views"),
                )
              }
              onClick={() => setViewDetailIdentifier(row.original)}
            >
              <RiArrowRightSLine className="size-4" aria-hidden />
              {t("View")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleDeleteView(row.original)}
              disabled={
                !canAction(
                  "admin:DeleteTable",
                  tableCatalogPermissionContext(selectedBucket, row.original.namespace, row.original.name, "views"),
                )
              }
              title={
                !canAction(
                  "admin:DeleteTable",
                  tableCatalogPermissionContext(selectedBucket, row.original.namespace, row.original.name, "views"),
                )
                  ? t("You do not have permission to delete views.")
                  : undefined
              }
            >
              <RiDeleteBin5Line className="size-4" aria-hidden />
              {t("Drop")}
            </Button>
          </div>
        ),
      },
    ],
    [canAction, selectedBucket, handleDeleteView, t],
  )

  const { table: tableTable } = useDataTable<TableIdentifier>({
    data: filteredTables,
    columns: tableColumns,
    manualPagination: true,
    getRowId: (row) => `${namespaceKey(row.namespace)}:${row.name}`,
  })
  const { table: namespaceTable } = useDataTable<NamespaceSummary>({
    data: namespaces,
    columns: namespaceColumns,
    manualPagination: true,
    getRowId: (row) => namespaceKey(row.namespace),
  })
  const { table: viewTable } = useDataTable<ViewIdentifier>({
    data: filteredViews,
    columns: viewColumns,
    manualPagination: true,
    getRowId: (row) => `${namespaceKey(row.namespace)}:${row.name}`,
  })

  const catalogPrefixLabel = config ? resolveTableCatalogPrefix(config) : "--"
  const backing = humanizeBacking(
    config?.overrides["rustfs.catalog-backing"] ?? config?.defaults["rustfs.catalog-backing"],
    t("Unknown"),
  )
  const credentialMode = !selectedInfo?.credentialVending
    ? t("Unknown")
    : selectedInfo.credentialVending === "supported"
      ? t("Catalog-vended temporary credentials")
      : t("Client-provided S3 credentials")
  const renderWorkspace = () => {
    const selectedCatalogUri = selectedInfo?.catalogUri || (config ? `${catalogRequestPrefix}/${selectedBucket}` : "")

    if (initializing || (listingPending && !bucketNames.length)) {
      return (
        <div className="flex min-h-96 items-center justify-center gap-3 text-sm text-muted-foreground" role="status">
          <Spinner className="size-6" aria-hidden />
          {t("Loading table catalog…")}
        </div>
      )
    }

    if (pageError && !bucketNames.length) {
      return (
        <div className="border border-destructive/50 bg-destructive/10 p-6" role="alert">
          <div className="flex items-start gap-2">
            <RiAlertLine className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium text-destructive">{t("Unable to list S3 buckets.")}</p>
              <p className="mt-1 break-words text-sm text-muted-foreground">{pageError}</p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-4"
            onClick={() => void loadPage(true)}
            disabled={refreshing}
          >
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Retry")}
          </Button>
        </div>
      )
    }

    if (direct && !namedBucket) return <p role="alert">{t("Invalid bucket name")}</p>
    if (!direct && (!canList || (!canListS3 && !summaries.kind))) {
      return (
        <EmptyState
          className="min-h-96"
          icon={<RiTableLine aria-hidden />}
          title={t("Open by name")}
          description={t("Open an authorized table bucket without listing S3 buckets.")}
        />
      )
    }
    if (emptyListing) {
      if (summaries.kind === "TABLE")
        return (
          <EmptyState className="min-h-96" icon={<RiTableLine aria-hidden />} title={t("No buckets found")}>
            {canListS3 && (
              <Button onClick={() => switchKind("GENERAL")}>
                <RiAddLine aria-hidden />
                {t("Enable table bucket")}
              </Button>
            )}
          </EmptyState>
        )
      return (
        <EmptyState
          className="min-h-96"
          icon={<RiArchiveLine className="size-6" aria-hidden />}
          title={summaries.kind ? t("No buckets found") : t("No S3 buckets")}
          description={t("Create a bucket first, then enable it as a table bucket from this page.")}
        >
          {canBrowse && (
            <Button variant="outline" nativeButton={false} render={<Link href="/browser" />}>
              <RiAddLine className="size-4" aria-hidden />
              {t("Create bucket")}
            </Button>
          )}
        </EmptyState>
      )
    }

    return (
      <CatalogLayout>
        <CatalogBucketPane
          title={choosingBucket ? t("S3 bucket") : t("Table buckets")}
          description={t("Select an S3 bucket to inspect its catalog.")}
          action={
            canBrowse && (
              <Button
                variant="ghost"
                size="sm"
                nativeButton={false}
                render={<Link href="/browser" />}
                title={t("Manage buckets")}
              >
                <RiArchiveLine aria-hidden />
                <span>{t("Manage buckets")}</span>
              </Button>
            )
          }
          search={bucketSearch}
          onSearch={setBucketSearch}
          searchLabel={direct ? undefined : choosingBucket ? t("Search buckets") : t("Search table buckets")}
          names={filteredBuckets}
          selected={selectedBucket}
          onSelect={setSelectedBucket}
          icon={RiTableLine}
          badge={(name) =>
            bucketStatusLoading[name] ? (
              <Spinner className="size-3.5 shrink-0" aria-label={t("Loading…")} />
            ) : bucketErrors[name] ||
              !bucketInfo[name] ||
              (!projected && !canAction("admin:GetTableBucket", tableCatalogPermissionContext(name))) ? (
              <Badge variant="outline" title={bucketErrors[name]}>
                {t("Unknown")}
              </Badge>
            ) : bucketInfo[name]?.enabled ? (
              <Badge variant="secondary">
                <RiCheckLine aria-hidden />
                {t("Enabled")}
              </Badge>
            ) : (
              <Badge variant="outline">{t("S3 bucket")}</Badge>
            )
          }
        >
          <BucketPages {...summaries} />
        </CatalogBucketPane>

        <section className="min-w-0" aria-labelledby="selected-table-bucket-heading">
          <header className="flex flex-col items-start justify-between gap-4 border-b px-5 py-5 sm:flex-row sm:flex-wrap">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <h2 id="selected-table-bucket-heading" className="break-all font-mono text-lg font-medium">
                  {selectedBucket ? `s3://${selectedBucket}/` : t("No bucket selected")}
                </h2>
                {selectedInfo ? (
                  <Badge variant="outline">
                    {selectedInfo.enabled ? <RiCheckLine aria-hidden /> : null}
                    {selectedInfo.enabled ? t("Ready") : t("Not enabled")}
                  </Badge>
                ) : null}
              </div>
              {selectedInfo?.enabled ? (
                <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <RiCloudLine className="size-4" aria-hidden />
                    {selectedInfo.catalogType || t("Unknown")}
                  </span>
                  <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
                    <span className="shrink-0">{t("Catalog URI")}</span>
                    <code className="truncate font-mono" title={selectedCatalogUri}>
                      {selectedCatalogUri || "--"}
                    </code>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={t("Copy catalog URI")}
                      title={t("Copy catalog URI")}
                      onClick={() => void copyValue(selectedCatalogUri)}
                      disabled={!selectedCatalogUri}
                    >
                      <RiClipboardLine className="size-3.5" aria-hidden />
                    </Button>
                  </span>
                </div>
              ) : selectedInfo ? (
                <p className="text-sm text-muted-foreground">
                  {t("Enable this bucket to create namespaces and tables.")}
                </p>
              ) : null}
            </div>
            {selectedInfo?.enabled && selectedInfo.disableSupported ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleDisableBucket}
                disabled={
                  !canEnableBucket || Boolean(bucketErrors[selectedBucket]) || bucketStatusLoading[selectedBucket]
                }
              >
                {t("Disable table bucket")}
              </Button>
            ) : null}
          </header>

          {bucketErrors[selectedBucket] ? (
            <div className="m-4 border border-amber-500/40 bg-amber-500/10 p-4" role="status">
              <div className="flex items-start gap-2">
                <RiAlertLine className="mt-0.5 size-4 shrink-0" aria-hidden />
                <div className="min-w-0">
                  <p className="text-sm font-medium">{t("Table bucket status is unavailable.")}</p>
                  <p className="mt-1 break-words text-sm text-muted-foreground">{bucketErrors[selectedBucket]}</p>
                </div>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => (projected ? refreshList() : void refreshWorkspace())}
              >
                <RiRefreshLine className="size-4" aria-hidden />
                {t("Retry")}
              </Button>
            </div>
          ) : null}

          {!selectedBucket ? (
            <p role="status" className="p-5">
              {t("Select a bucket")}
            </p>
          ) : !canReadBucket && bucketInfo[selectedBucket] ? (
            <p role="status" className="p-5">
              {t("Access Denied")}
            </p>
          ) : !selectedInfo && !bucketErrors[selectedBucket] ? (
            <div
              className="flex min-h-96 items-center justify-center gap-3 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner className="size-5" aria-hidden />
              {t("Loading bucket status…")}
            </div>
          ) : selectedInfo && !selectedInfo.enabled ? (
            <EmptyState
              className="min-h-96"
              icon={<RiTableLine className="size-6" aria-hidden />}
              title={t("This bucket is not table-enabled")}
              description={t(
                "Enabling registers the existing S3 bucket as an Iceberg REST Catalog warehouse. Existing objects are not deleted.",
              )}
            >
              <Button onClick={handleEnableBucket} disabled={!canEnableBucket}>
                <RiTableLine className="size-4" aria-hidden />
                {t("Enable table bucket")}
              </Button>
            </EmptyState>
          ) : selectedInfo ? (
            <div className="min-w-0">
              <div className="space-y-4 p-5">
                {namespaceError ? (
                  <Alert variant="destructive">
                    <RiAlertLine className="size-4" aria-hidden />
                    <AlertTitle>{t("Unable to load namespaces")}</AlertTitle>
                    <AlertDescription>
                      <span className="break-words">{namespaceError}</span>
                      <Button variant="outline" size="sm" className="mt-3" onClick={() => void loadWorkspace()}>
                        <RiRefreshLine className="size-4" aria-hidden />
                        {t("Retry")}
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : null}

                {parent.length > 0 && (
                  <div className="flex min-w-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openParent(parent.slice(0, -1), namespaceKey(parent))}
                    >
                      {t("Back")}
                    </Button>
                    <span className="break-all font-mono text-sm">{displayNamespace(parent)}</span>
                  </div>
                )}
                {!canListChildren && <p role="status">{t("Access Denied")}</p>}
                <Tabs
                  value={activeTab}
                  onValueChange={(value) => setActiveTab((value as CatalogTab) || "tables")}
                  className="gap-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
                    <TabsList
                      variant="line"
                      className="h-10 max-w-full justify-start gap-1 overflow-x-auto p-0 [&>button]:flex-none [&>button]:px-3"
                    >
                      <TabsTrigger value="tables">{t("Tables")}</TabsTrigger>
                      <TabsTrigger value="views">{t("Views")}</TabsTrigger>
                      <TabsTrigger value="namespaces">{t("Namespaces")}</TabsTrigger>
                    </TabsList>
                    <div className="page-actions">
                      {activeTab === "tables" ? (
                        <Button
                          onClick={() => setTableDialogOpen(true)}
                          disabled={!canCreateTable || !selectedNamespaceSegments.length}
                        >
                          <RiAddLine className="size-4" aria-hidden />
                          {t("Create table")}
                        </Button>
                      ) : activeTab === "views" ? (
                        <Button onClick={openCreateView} disabled={!canCreateView || !selectedNamespaceSegments.length}>
                          <RiAddLine className="size-4" aria-hidden />
                          {t("Create view")}
                        </Button>
                      ) : (
                        <Button onClick={openCreateNamespace} disabled={!canCreateNamespace}>
                          <RiAddLine className="size-4" aria-hidden />
                          {t("Create namespace")}
                        </Button>
                      )}
                    </div>
                  </div>
                  {activeTab !== "namespaces" ? (
                    <div className="flex flex-wrap items-center gap-3">
                      <label htmlFor="table-catalog-namespace-select" className="text-sm text-muted-foreground">
                        {t("Namespace")}
                      </label>
                      <NativeSelect
                        id="table-catalog-namespace-select"
                        name="namespace"
                        value={namespaces.length ? namespaceKey(selectedNamespaceSegments) : ""}
                        onChange={(event) => openParent(parent, event.target.value)}
                        className="w-full sm:w-52"
                        disabled={namespaceLoading || !namespaces.length}
                        aria-label={t("Select namespace")}
                      >
                        {!namespaces.length ? (
                          <NativeSelectOption value="">{t("No namespaces")}</NativeSelectOption>
                        ) : null}
                        {namespaces.map((item) => {
                          const key = namespaceKey(item.namespace)
                          return (
                            <NativeSelectOption key={key} value={key}>
                              {displayNamespace(item.namespace)}
                            </NativeSelectOption>
                          )
                        })}
                      </NativeSelect>
                      {hasNamespace && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={!canAction("admin:GetTableNamespace", selectedContext)}
                          onClick={() => openParent(selectedNamespaceSegments)}
                        >
                          {t("Expand")}
                          <RiArrowRightSLine aria-hidden className="size-4" />
                        </Button>
                      )}
                      {namespacePage.more && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={namespaceLoading}
                          onClick={namespacePage.more}
                        >
                          {t("Load more")}
                        </Button>
                      )}
                      <Button variant="ghost" onClick={openCreateNamespace} disabled={!canCreateNamespace}>
                        <RiAddLine className="size-4" aria-hidden />
                        {t("Create namespace")}
                      </Button>
                      {namespaceLoading ? <Spinner className="size-4" aria-label={t("Loading…")} /> : null}
                    </div>
                  ) : null}

                  <TabsContent value="tables" className="mt-0 space-y-3">
                    {tableError ? (
                      <Alert variant="destructive">
                        <RiAlertLine className="size-4" aria-hidden />
                        <AlertTitle>{t("Unable to load tables")}</AlertTitle>
                        <AlertDescription>
                          <span className="break-words">{tableError}</span>
                          <Button variant="outline" size="sm" className="mt-3" onClick={() => void loadTables()}>
                            <RiRefreshLine className="size-4" aria-hidden />
                            {t("Retry")}
                          </Button>
                        </AlertDescription>
                      </Alert>
                    ) : null}
                    {hasNamespace && !canReadTables ? (
                      <p role="status">{t("Access Denied")}</p>
                    ) : (
                      !tableError &&
                      canListChildren &&
                      !namespaceError && (
                        <DataTable
                          table={tableTable}
                          toolbar={
                            <SearchInput
                              value={tableSearch}
                              onChange={setTableSearch}
                              placeholder={t("Search tables")}
                              aria-label={t("Search tables")}
                              clearable
                            />
                          }
                          isLoading={tableLoading && !tables.length}
                          caption={t("Iceberg tables")}
                          emptyTitle={
                            tablePage.more ? t("Load more") : tableSearch ? t("No matching tables") : t("No tables")
                          }
                          emptyDescription={
                            tablePage.more
                              ? ""
                              : tableSearch
                                ? t("Try a different table name.")
                                : t("Create a table in this namespace to start publishing data.")
                          }
                        />
                      )
                    )}
                    {tablePage.more && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={tableLoading}
                        onClick={tablePage.more}
                      >
                        {tableLoading && <Spinner className="size-4" />}
                        {t("Load more")}
                      </Button>
                    )}
                  </TabsContent>

                  <TabsContent value="views" className="mt-0 space-y-3">
                    {viewError ? (
                      <Alert variant="destructive">
                        <RiAlertLine className="size-4" aria-hidden />
                        <AlertTitle>{t("Unable to load views")}</AlertTitle>
                        <AlertDescription>
                          <span className="break-words">{viewError}</span>
                          <Button variant="outline" size="sm" className="mt-3" onClick={() => void loadViews()}>
                            <RiRefreshLine className="size-4" aria-hidden />
                            {t("Retry")}
                          </Button>
                        </AlertDescription>
                      </Alert>
                    ) : null}
                    {hasNamespace && !canReadViews ? (
                      <p role="status">{t("Access Denied")}</p>
                    ) : (
                      !viewError &&
                      canListChildren &&
                      !namespaceError && (
                        <DataTable
                          table={viewTable}
                          toolbar={
                            <SearchInput
                              value={viewSearch}
                              onChange={setViewSearch}
                              placeholder={t("Search views")}
                              aria-label={t("Search views")}
                              clearable
                            />
                          }
                          isLoading={viewLoading && !views.length}
                          caption={t("Iceberg views")}
                          emptyTitle={
                            viewPage.more ? t("Load more") : viewSearch ? t("No matching views") : t("No views")
                          }
                          emptyDescription={
                            viewPage.more
                              ? ""
                              : viewSearch
                                ? t("Try a different view name.")
                                : t("Create a view in this namespace to expose SQL.")
                          }
                        />
                      )
                    )}
                    {viewPage.more && (
                      <Button type="button" variant="outline" size="sm" disabled={viewLoading} onClick={viewPage.more}>
                        {viewLoading && <Spinner className="size-4" />}
                        {t("Load more")}
                      </Button>
                    )}
                  </TabsContent>

                  <TabsContent value="namespaces" className="mt-0 space-y-3">
                    <p className="text-sm text-muted-foreground">
                      {t("Namespaces group tables and carry optional catalog properties.")}
                    </p>
                    {canListChildren && !namespaceError && (
                      <DataTable
                        table={namespaceTable}
                        isLoading={namespaceLoading && !namespaces.length}
                        caption={t("Iceberg namespaces")}
                        emptyTitle={t("No namespaces")}
                        emptyDescription={t("Create a namespace before creating an Iceberg table.")}
                      />
                    )}
                    {namespacePage.more && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={namespaceLoading}
                        onClick={namespacePage.more}
                      >
                        {t("Load more")}
                      </Button>
                    )}
                  </TabsContent>
                </Tabs>
              </div>
            </div>
          ) : null}
        </section>
      </CatalogLayout>
    )
  }

  return (
    <Page>
      <PageHeader
        description={
          <p className="text-sm text-muted-foreground">
            {t("Manage Iceberg REST Catalog table buckets, namespaces, tables, and views.")}
          </p>
        }
        actions={
          <>
            {direct && canList && (
              <Button variant="outline" nativeButton={false} render={<Link href="/table-catalog" />}>
                {t("Table buckets")}
              </Button>
            )}
            {canListS3 && (choosingBucket || (summaries.kind === "TABLE" && !emptyListing)) && (
              <Button variant="outline" onClick={() => switchKind(choosingBucket ? "TABLE" : "GENERAL")}>
                {choosingBucket ? t("Table buckets") : t("Enable table bucket")}
              </Button>
            )}
            <OpenBucketDialog selected={selectedBucket} />
            <Button variant="outline" onClick={() => void loadPage(true)} disabled={refreshing}>
              <RiRefreshLine
                className={cn("size-4", refreshing && "animate-spin motion-reduce:animate-none")}
                aria-hidden
              />
              {refreshing ? t("Refreshing…") : t("Refresh")}
            </Button>
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-bold">{t("S3 Tables")}</h1>
          <Badge variant="outline">{t("Iceberg REST Catalog")}</Badge>
        </div>
      </PageHeader>

      {configError ? (
        <Alert variant="destructive">
          <RiAlertLine className="size-4" aria-hidden />
          <AlertTitle>{t("The table catalog could not be loaded.")}</AlertTitle>
          <AlertDescription>
            <span className="break-words">{configError}</span>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => void loadPage(true)}
              disabled={refreshing}
            >
              <RiRefreshLine className="size-4" aria-hidden />
              {t("Retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {pageError && bucketNames.length ? (
        <div className="border border-destructive/50 bg-destructive/10 p-4" role="alert">
          <div className="flex items-start gap-2">
            <RiAlertLine className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium text-destructive">{t("The table catalog could not be loaded.")}</p>
              <p className="mt-1 break-words text-sm text-muted-foreground">{pageError}</p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="mt-3"
            onClick={() => void loadPage(true)}
            disabled={refreshing}
          >
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Retry")}
          </Button>
        </div>
      ) : null}

      {renderWorkspace()}

      <section aria-labelledby="table-catalog-state-heading" className="border-y py-4">
        <h2 id="table-catalog-state-heading" className="sr-only">
          {t("Table catalog status")}
        </h2>
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr]">
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">{t("Catalog endpoint")}</p>
            <p className="break-all font-mono text-sm">{catalogPrefixLabel}</p>
          </div>
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">{t("Catalog backing")}</p>
            <p className="text-sm">{backing}</p>
          </div>
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">{t("Credential mode")}</p>
            <p className="break-words text-sm">{credentialMode}</p>
          </div>
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">{t("Catalog contract")}</p>
            <p className="text-sm">{tableMetadataCount(config)}</p>
          </div>
        </div>
      </section>

      <NamespaceDialog
        open={namespaceDialogOpen}
        bucket={selectedBucket}
        catalogPrefix={catalogRequestPrefix}
        initialNamespace={namespaceDialogNamespace}
        canCreate={canCreateNamespace}
        canUpdate={canUpdateNamespace}
        onOpenChange={setNamespaceDialogOpen}
        onSuccess={() => void loadWorkspace()}
      />
      <TableDialog
        open={tableDialogOpen}
        bucket={selectedBucket}
        catalogPrefix={catalogRequestPrefix}
        namespace={selectedNamespaceSegments}
        canCreate={canCreateTable}
        onOpenChange={setTableDialogOpen}
        onSuccess={() => void loadTables()}
      />
      <TableDetailDialog
        open={Boolean(detailIdentifier)}
        bucket={selectedBucket}
        catalogPrefix={catalogRequestPrefix}
        identifier={detailIdentifier}
        onOpenChange={(open) => {
          if (!open) setDetailIdentifier(null)
        }}
        canCommit={canCommitTable}
        canDelete={canDeleteTable}
        onRequestCommit={handleRequestCommit}
        onRequestDelete={handleDeleteTable}
      />
      <TableCommitDialog
        open={Boolean(commitIdentifier)}
        bucket={selectedBucket}
        catalogPrefix={catalogRequestPrefix}
        identifier={commitIdentifier}
        canCommit={canCommitTable}
        onOpenChange={(open) => {
          if (!open) setCommitIdentifier(null)
        }}
        onSuccess={() => {
          setCommitIdentifier(null)
          void loadTables()
        }}
      />
      <ViewDialog
        open={viewDialogOpen}
        bucket={selectedBucket}
        catalogPrefix={catalogRequestPrefix}
        namespace={viewDialogIdentifier?.namespace ?? selectedNamespaceSegments}
        mode={viewDialogMode}
        identifier={viewDialogIdentifier}
        canSubmit={viewDialogMode === "create" ? canCreateView : canReplaceView}
        onOpenChange={setViewDialogOpen}
        onSuccess={handleViewSuccess}
      />
      <ViewDetailDialog
        open={Boolean(viewDetailIdentifier)}
        bucket={selectedBucket}
        catalogPrefix={catalogRequestPrefix}
        identifier={viewDetailIdentifier}
        canReplace={canReplaceView}
        canDelete={canDeleteView}
        onOpenChange={(open) => {
          if (!open) setViewDetailIdentifier(null)
        }}
        onRequestEdit={openEditView}
        onRequestDelete={handleDeleteView}
      />
    </Page>
  )
}
