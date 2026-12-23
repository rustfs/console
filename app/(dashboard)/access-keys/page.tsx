"use client"

import * as React from "react"
import { useState, useEffect } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBin5Line, RiEdit2Line } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { SearchInput } from "@/components/search-input"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { DataTablePagination } from "@/components/data-table/data-table-pagination"
import { useDataTable } from "@/hooks/use-data-table"
import { usePermissions } from "@/hooks/use-permissions"
import { AccessKeysNewItem } from "@/components/access-keys/new-item"
import { AccessKeysEditItem } from "@/components/access-keys/edit-item"
import { UserNotice } from "@/components/user/notice"
import { useAccessKeys } from "@/hooks/use-access-keys"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatServiceAccountExpiration, isRegularIamSelfAccount } from "@/lib/service-account"
import type { ColumnDef } from "@tanstack/react-table"

interface RowData {
  accessKey: string
  expiration: string | null
  name: string
  description: string
  accountStatus: string
}

export default function AccessKeysPage() {
  const { t } = useTranslation()
  const dialog = useDialog()
  const message = useMessage()
  const { listUserServiceAccounts, deleteServiceAccount } = useAccessKeys()
  const { canCapability, mayCapability, checkAction, userInfo } = usePermissions()

  const [data, setData] = useState<RowData[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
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

  const listUserAccounts = async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const res = (await listUserServiceAccounts({})) as { accounts?: RowData[] }
      setData(res?.accounts ?? [])
    } catch (error) {
      setLoadError(true)
      console.error(error)
      message.error(t("Get Data Failed"))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    listUserAccounts()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
  }, [])

  const filteredData = React.useMemo(() => {
    if (!searchTerm) return data
    const term = searchTerm.toLowerCase()
    return data.filter((row) =>
      [row.accessKey, row.name, row.description].some((value) => value?.toLowerCase().includes(term)),
    )
  }, [data, searchTerm])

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
            <Button variant="outline" size="sm" onClick={() => confirmDeleteSingle(row.original)}>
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
    columns,
    getRowId: (row) => row.accessKey,
    enableRowSelection: true,
  })

  const selectedKeys = selectedRowIds

  const openEditItem = (row: RowData) => {
    setEditItemRow(row)
    setEditItemOpen(true)
  }

  const confirmDeleteSingle = (row: RowData) => {
    dialog.error({
      title: t("Warning"),
      content: `${row.accessKey}: ${t("Are you sure you want to delete this key?")}`,
      positiveText: t("Confirm"),
      negativeText: t("Cancel"),
      onPositiveClick: () => deleteItem(row.accessKey),
    })
  }

  const deleteItem = async (accessKey: string) => {
    try {
      if (!canManageOwnAccessKeys && !(await checkAction("admin:RemoveServiceAccount")))
        throw new Error(t("Access Denied"))
      await deleteServiceAccount(accessKey)
      message.success(t("Delete Success"))
      await listUserAccounts()
    } catch (error) {
      console.error(error)
      const msg = (error as Error)?.message || t("Delete Failed")
      message.error(msg)
    }
  }

  const deleteSelected = () => {
    if (!selectedKeys.length) {
      message.error(t("Please select at least one item"))
      return
    }

    dialog.error({
      title: t("Warning"),
      content: t("Are you sure you want to delete all selected keys?"),
      positiveText: t("Confirm"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        if (!canManageOwnAccessKeys && !(await checkAction("admin:RemoveServiceAccount"))) {
          message.error(t("Access Denied"))
          return
        }
        const results = await Promise.allSettled(selectedKeys.map((key) => deleteServiceAccount(key)))
        const failures = results.filter((result) => result.status === "rejected")

        if (failures.length === 0) {
          message.success(t("Delete Success"))
          table.resetRowSelection()
        } else {
          const firstFailure = failures[0]
          const error = firstFailure?.status === "rejected" ? firstFailure.reason : undefined
          console.error(error)
          message.error((error as Error)?.message || t("Delete Failed"))
        }
        await listUserAccounts()
      },
    })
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
        count={!loading && !loadError ? data.length : undefined}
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
                  <Button variant="outline" disabled={!selectedKeys.length} onClick={deleteSelected}>
                    <RiDeleteBin5Line className="size-4" aria-hidden />
                    <span>{t("Delete Selected")}</span>
                  </Button>
                )}
              </div>
            </>
          }
          keepPreviousData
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
        <DataTablePagination table={table} className="px-2 py-3" />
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
