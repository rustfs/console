"use client"

import * as React from "react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBin5Line, RiEdit2Line } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { SearchInput } from "@/components/search-input"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { DataTablePagination } from "@/components/data-table/data-table-pagination"
import { IamBatchStatus } from "@/components/iam-batch-status"
import { useIamBatch } from "@/hooks/use-iam-batch"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { useDataTable } from "@/hooks/use-data-table"
import { usePermissions } from "@/hooks/use-permissions"
import { AccessKeysNewItem } from "@/components/access-keys/new-item"
import { AccessKeysEditItem } from "@/components/access-keys/edit-item"
import { UserNotice } from "@/components/user/notice"
import { useAccessKeys } from "@/hooks/use-access-keys"
import { useIamActions } from "@/hooks/use-iam-actions"
import { IamActionsError } from "@/components/iam-actions-error"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatServiceAccountExpiration, isRegularIamSelfAccount } from "@/lib/service-account"
import type { ColumnDef } from "@tanstack/react-table"

import { serviceAccountDeletionBatch, type DirectoryServiceAccount as RowData } from "@/lib/admin-directory"

export default function AccessKeysPage() {
  const { t } = useTranslation()
  const dialog = useDialog()
  const message = useMessage()
  const { has, retry: retryActions } = useIamActions()
  const { listServiceAccounts, prepareServiceAccountDeletion, hasIamBatch, prepareIamBatch } = useAccessKeys()
  const batch = useIamBatch(prepareIamBatch)
  const locked = batch.busy || batch.pending
  const { canCapability, mayCapability, checkAction, userInfo } = usePermissions()

  const [searchTerm, setSearchTerm] = useState("")
  const page = useDirectoryPage(listServiceAccounts, { enabled: true, search: searchTerm })
  const { rows: listed, pending: loading, error: loadError, refresh: listUserAccounts } = page
  const [partial, setPartial] = useState<{ source: RowData[]; rows: RowData[]; failed: Set<string> }>()
  const retained = partial?.source === listed ? partial : undefined
  const data = retained?.rows ?? listed
  const [newItemVisible, setNewItemVisible] = useState(false)
  const [editItemOpen, setEditItemOpen] = useState(false)
  const [editItemRow, setEditItemRow] = useState<RowData | null>(null)
  const [noticeOpen, setNoticeOpen] = useState(false)
  const [noticeData, setNoticeData] = useState<{
    credentials?: { accessKey?: string; secretKey?: string }
    url?: string
  } | null>(null)

  const canManageOwnAccessKeys = isRegularIamSelfAccount(userInfo)
  const canCreateAccessKey =
    (has("CreateServiceAccount") || has("IssueServiceAccount")) && mayCapability("accessKeys.create")
  const canEditAccessKey =
    has("GetServiceAccount", "BASIC") &&
    (has("UpdateServiceAccount") || has("RotateServiceAccountSecret")) &&
    (canManageOwnAccessKeys || canCapability("accessKeys.edit"))
  const canDelete = has("GetServiceAccount", "BASIC") && has("DeleteServiceAccount")
  const canDeleteAccessKey = canDelete && (canManageOwnAccessKeys || canCapability("accessKeys.delete"))
  const canBulkDeleteAccessKeys =
    (canDelete || (has("BatchDeleteServiceAccounts") && has("GetOperation"))) &&
    (canManageOwnAccessKeys || canCapability("accessKeys.bulkDelete"))

  const filteredData = React.useMemo(() => {
    if (page.server || !searchTerm) return data
    const term = searchTerm.toLowerCase()
    return data.filter((row) =>
      [row.accessKey, row.name, row.description].some((value) => value?.toLowerCase().includes(term)),
    )
  }, [data, page.server, searchTerm])

  const columns: ColumnDef<RowData>[] = [
    {
      accessorKey: "accessKey",
      header: () => t("Access Key"),
      cell: ({ row }) => <span className="font-mono text-sm">{row.original.accessKey}</span>,
    },
    {
      accessorKey: "expiration",
      header: () => t("Expiration"),
      cell: ({ row }) => formatServiceAccountExpiration(row.original.expiration),
    },
    {
      accessorKey: "accountStatus",
      header: () => t("Status"),
      cell: ({ row }) => (
        <Badge variant={row.original.accountStatus === "on" ? "secondary" : "destructive"}>
          {row.original.accountStatus === "on" ? t("Available") : t("Disabled")}
        </Badge>
      ),
    },
    {
      accessorKey: "name",
      header: () => t("Name"),
      cell: ({ row }) => <span>{row.original.name || "-"}</span>,
    },
    {
      id: "description",
      header: () => t("Description"),
      cell: ({ row }) => <span>{row.original.description || "-"}</span>,
    },
    {
      id: "actions",
      header: () => t("Actions"),
      enableSorting: false,
      enableHiding: false,
      meta: { width: 200 },
      cell: ({ row }) => (
        <div className="flex justify-center gap-2">
          {canEditAccessKey ? (
            <Button variant="outline" size="sm" onClick={() => openEditItem(row.original)}>
              <RiEdit2Line className="size-4" aria-hidden />
              <span>{t("Edit")}</span>
            </Button>
          ) : null}
          {canDeleteAccessKey ? (
            <Button variant="outline" size="sm" onClick={() => void confirmDelete([row.original.accessKey])}>
              <RiDeleteBin5Line className="size-4" aria-hidden />
              <span>{t("Delete")}</span>
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const { table, selectedRowIds, selectedRows } = useDataTable<RowData>({
    data: filteredData,
    columns: page.server ? columns.map((column) => ({ ...column, enableSorting: false })) : columns,
    manualPagination: page.server,
    getRowId: (row) => row.accessKey,
    enableRowSelection: canBulkDeleteAccessKeys,
  })

  React.useEffect(() => {
    table.resetRowSelection()
  }, [listed, table])

  const selectedKeys = selectedRowIds

  const openEditItem = (row: RowData) => {
    setEditItemRow(row)
    setEditItemOpen(true)
  }

  const deletion = React.useRef<AbortController | null>(null)
  React.useEffect(() => () => deletion.current?.abort(), [listed, prepareIamBatch])

  const confirmDelete = async (keys: string[], bulk = false) => {
    if (!keys.length || locked) return
    deletion.current?.abort()
    const controller = new AbortController()
    deletion.current = controller
    const { signal } = controller
    try {
      const owner = typeof userInfo?.account_name === "string" ? userInfo.account_name : undefined
      // A single failure still belongs to the original batch. Its revision must survive a manual retry.
      const retry = keys.some((key) => retained?.failed.has(key))
      const useBatch =
        retry || (bulk && (keys.length > 1 || !canDelete) && (await hasIamBatch("BatchDeleteServiceAccounts")))
      if (signal.aborted) return
      if (useBatch && !page.server) throw new Error("Missing service account revisions")
      const submit = useBatch
        ? await prepareIamBatch(
            "BatchDeleteServiceAccounts",
            serviceAccountDeletionBatch(
              data,
              bulk ? selectedRows : data.filter((row) => row.accessKey === keys[0]),
              owner,
            ),
            signal,
          )
        : undefined
      if (useBatch && !submit) throw new Error("Service account batch unavailable")
      const remove = submit ? undefined : await prepareServiceAccountDeletion(keys, owner, signal)
      if (signal.aborted) return
      if (!submit && !remove) throw new Error("Service account deletion unavailable")
      dialog.error({
        title: t("Warning"),
        content: bulk
          ? t("Are you sure you want to delete all selected keys?")
          : keys[0] + ": " + t("Are you sure you want to delete this key?"),
        positiveText: t("Confirm"),
        negativeText: t("Cancel"),
        onPositiveClick: async () => {
          if (signal.aborted) return
          try {
            if (!canManageOwnAccessKeys && !(await checkAction("admin:RemoveServiceAccount")))
              throw new Error(t("Access Denied"))
            if (signal.aborted) return
            if (submit) {
              await batch.run(submit, (failedIndices) => {
                if (signal.aborted) return
                if (failedIndices.length) {
                  // Keep failed revisions on the original page. Re-fetching can select a replacement with the same key.
                  const failed = new Set(failedIndices.map((index) => keys[index]))
                  const removed = new Set(keys.filter((key) => !failed.has(key)))
                  setPartial({
                    source: listed,
                    rows: data.filter((row) => !removed.has(row.accessKey)),
                    failed: new Set([...(retained?.failed ?? []), ...failed]),
                  })
                  table.setRowSelection(Object.fromEntries([...failed].map((key) => [key, true])))
                  message.error(t("Delete Failed") + " (" + failed.size + "/" + keys.length + ")")
                } else {
                  message.success(t("Delete Success"))
                  table.resetRowSelection()
                  listUserAccounts()
                }
              })
              return
            }
            try {
              if (!remove) return
              await remove()
              if (signal.aborted) return
              message.success(t("Delete Success"))
              if (bulk) table.resetRowSelection()
            } finally {
              if (!signal.aborted) listUserAccounts()
            }
          } catch (error) {
            if (!signal.aborted) message.error((error as Error)?.message || t("Delete Failed"))
          }
        },
      })
    } catch {
      if (!signal.aborted) message.error(t("Failed to get data"))
    }
  }

  const handleNotice = (data: unknown) => {
    setNoticeData(data as { credentials?: { accessKey?: string; secretKey?: string }; url?: string })
    setNoticeOpen(true)
  }

  const handleNoticeClose = () => {
    setNoticeData(null)
    listUserAccounts()
  }

  return (
    <Page>
      <PageHeader
        description={
          typeof userInfo?.account_name === "string"
            ? t("Access keys for {name}", { name: userInfo.account_name })
            : undefined
        }
        count={!loading && !loadError && !page.previous && !page.next ? data.length : undefined}
        actions={
          <>
            {canCreateAccessKey ? (
              <Button disabled={locked} onClick={() => setNewItemVisible(true)}>
                <RiAddLine className="size-4" aria-hidden />
                <span>{t("Add Access Key")}</span>
              </Button>
            ) : null}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Access Keys")}</h1>
      </PageHeader>
      {retryActions && <IamActionsError onRetry={retryActions} />}

      <IamBatchStatus
        batch={batch}
        onReconcile={() => {
          setPartial(undefined)
          table.resetRowSelection()
          listUserAccounts()
        }}
      />
      <fieldset disabled={locked} className="min-w-0 space-y-3">
        <DataTable
          toolbar={
            <>
              <SearchInput
                value={searchTerm}
                onChange={setSearchTerm}
                placeholder={t("Search Access Key")}
                clearable
                className="max-w-xs"
              />
              <div className="flex flex-wrap items-center gap-2">
                {selectedKeys.length > 0 && canBulkDeleteAccessKeys && (
                  <Button
                    variant="outline"
                    disabled={locked || !selectedKeys.length}
                    onClick={() => void confirmDelete(selectedKeys, true)}
                  >
                    <RiDeleteBin5Line className="size-4" aria-hidden />
                    <span>{t("Delete Selected")}</span>
                  </Button>
                )}
              </div>
            </>
          }
          keepPreviousData={!page.server}
          caption={t("Access Keys")}
          errorTitle={loadError ? t("Failed to get data") : undefined}
          onRetry={() => void listUserAccounts()}
          table={table}
          isLoading={loading}
          emptyTitle={t("No Access Keys")}
          emptyDescription={t("Create a new access key to get started.")}
          className="overflow-hidden"
          tableClass="min-w-full"
        />
        {page.server ? <CursorPagination {...page} /> : <DataTablePagination table={table} className="px-2 py-3" />}
      </fieldset>

      <AccessKeysNewItem
        visible={canCreateAccessKey && newItemVisible}
        onVisibleChange={setNewItemVisible}
        onSuccess={listUserAccounts}
        onNotice={handleNotice}
      />

      <AccessKeysEditItem
        open={canEditAccessKey && editItemOpen}
        onOpenChange={setEditItemOpen}
        row={editItemRow}
        onSuccess={listUserAccounts}
      />

      <UserNotice
        open={noticeOpen}
        onOpenChange={setNoticeOpen}
        data={noticeData}
        onClose={handleNoticeClose}
        title={t("New access key has been created")}
      />
    </Page>
  )
}
