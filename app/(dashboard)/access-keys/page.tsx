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
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { useDataTable } from "@/hooks/use-data-table"
import { usePermissions } from "@/hooks/use-permissions"
import { AccessKeysNewItem } from "@/components/access-keys/new-item"
import { AccessKeysEditItem } from "@/components/access-keys/edit-item"
import { UserNotice } from "@/components/user/notice"
import { useAccessKeys } from "@/hooks/use-access-keys"
import { removeServiceAccounts } from "@/lib/user-service-account-api"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatServiceAccountExpiration, isRegularIamSelfAccount } from "@/lib/service-account"
import type { ColumnDef } from "@tanstack/react-table"

import type { DirectoryServiceAccount as RowData } from "@/lib/admin-directory"

export default function AccessKeysPage() {
  const { t } = useTranslation()
  const dialog = useDialog()
  const message = useMessage()
  const { listServiceAccounts, deleteServiceAccount, prepareServiceAccountDeletion } = useAccessKeys()
  const { canCapability, mayCapability, checkAction, userInfo } = usePermissions()

  const [searchTerm, setSearchTerm] = useState("")
  const page = useDirectoryPage(listServiceAccounts, { enabled: true, search: searchTerm })
  const { rows: data, pending: loading, error: loadError, refresh: listUserAccounts } = page
  const [newItemVisible, setNewItemVisible] = useState(false)
  const [editItemOpen, setEditItemOpen] = useState(false)
  const [editItemRow, setEditItemRow] = useState<RowData | null>(null)
  const [noticeOpen, setNoticeOpen] = useState(false)
  const [noticeData, setNoticeData] = useState<{
    credentials?: { accessKey?: string; secretKey?: string }
    url?: string
  } | null>(null)

  const canManageOwnAccessKeys = isRegularIamSelfAccount(userInfo)
  const canCreateAccessKey = mayCapability("accessKeys.create")
  const canEditAccessKey = canManageOwnAccessKeys || canCapability("accessKeys.edit")
  const canDeleteAccessKey = canManageOwnAccessKeys || canCapability("accessKeys.delete")
  const canBulkDeleteAccessKeys = canManageOwnAccessKeys || canCapability("accessKeys.bulkDelete")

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

  const { table, selectedRowIds } = useDataTable<RowData>({
    data: filteredData,
    columns: page.server ? columns.map((column) => ({ ...column, enableSorting: false })) : columns,
    manualPagination: page.server,
    getRowId: (row) => row.accessKey,
    enableRowSelection: true,
  })

  React.useEffect(() => {
    table.resetRowSelection()
  }, [data, table])

  const selectedKeys = selectedRowIds

  const openEditItem = (row: RowData) => {
    setEditItemRow(row)
    setEditItemOpen(true)
  }

  const deletion = React.useRef<AbortController | null>(null)
  React.useEffect(() => () => deletion.current?.abort(), [data])

  const confirmDelete = async (keys: string[], bulk = false) => {
    if (!keys.length) return
    deletion.current?.abort()
    const controller = new AbortController()
    deletion.current = controller
    const { signal } = controller
    try {
      const owner = typeof userInfo?.account_name === "string" ? userInfo.account_name : undefined
      const remove = await prepareServiceAccountDeletion(keys, owner, signal)
      if (signal.aborted) return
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
            if (remove) await remove()
            else await removeServiceAccounts(keys, deleteServiceAccount, signal)
            if (signal.aborted) return
            message.success(t("Delete Success"))
            if (bulk) table.resetRowSelection()
          } catch (error) {
            if (!signal.aborted) message.error((error as Error)?.message || t("Delete Failed"))
          } finally {
            if (!signal.aborted) listUserAccounts()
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
              <Button onClick={() => setNewItemVisible(true)}>
                <RiAddLine className="size-4" aria-hidden />
                <span>{t("Add Access Key")}</span>
              </Button>
            ) : null}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Access Keys")}</h1>
      </PageHeader>

      <div className="space-y-3">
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
                    disabled={!selectedKeys.length}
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
      </div>

      <AccessKeysNewItem
        visible={newItemVisible}
        onVisibleChange={setNewItemVisible}
        onSuccess={listUserAccounts}
        onNotice={handleNotice}
      />

      <AccessKeysEditItem
        open={editItemOpen}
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
