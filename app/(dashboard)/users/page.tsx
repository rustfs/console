"use client"

import * as React from "react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBin5Line, RiEdit2Line, RiGroup2Fill } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { SearchInput } from "@/components/search-input"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { DataTablePagination } from "@/components/data-table/data-table-pagination"
import { useDataTable } from "@/hooks/use-data-table"
import { usePermissions } from "@/hooks/use-permissions"
import { UserDetails } from "@/components/user/details"
import { ResourceLookup } from "@/components/resource-lookup"
import { userKeyCreationCapability } from "@/lib/user-service-account-api"
import { UserNewForm } from "@/components/user/new-form"
import { UserEditForm } from "@/components/user/edit-form"
import { UserAddToGroupForm } from "@/components/user/add-to-group-form"
import { useUsers } from "@/hooks/use-users"
import { useResource } from "@/hooks/use-resource"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"
import type { ColumnDef } from "@tanstack/react-table"

import type { DirectoryUser as UserRow } from "@/lib/admin-directory"

function formatDate(dateStr?: string) {
  if (!dateStr) return "-"
  const parsedDate = new Date(dateStr)
  if (!Number.isNaN(parsedDate.getTime())) return formatDateTime(parsedDate)
  const [datePart, timeRaw, offsetRaw] = (dateStr || "").split(" ")
  if (datePart && timeRaw && offsetRaw) {
    const time = timeRaw.substring(0, 12)
    const offset = offsetRaw.substring(0, 6)
    const isoStr = `${datePart}T${time}${offset}`
    const normalizedDate = new Date(isoStr)
    if (!Number.isNaN(normalizedDate.getTime())) return formatDateTime(normalizedDate)
  }
  return "-"
}

export default function UsersPage() {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { deleteUser } = useUsers()
  const { canCapability, mayCapability, canAction, checkAction, userInfo } = usePermissions()
  const canList = canAction("admin:ListUsers")
  const canView = canAction("admin:GetUser")
  const admin = useAdmin()
  const { data: hasUserDisable } = useResource(canView ? admin.hasUserDisable : null)
  const canDisable = !!hasUserDisable && canAction("admin:DisableUser")

  const canCreateUser = canCapability("users.create")
  const canEditUser = (name: string) =>
    (canView &&
      (canCapability("users.edit") ||
        canDisable ||
        canAction("admin:RemoveUserFromGroup") ||
        (canCapability("users.assignGroups") && canAction("admin:ListGroups")) ||
        (canCapability("users.policy.edit") && canAction("admin:ListUserPolicies")))) ||
    canAction("admin:ListServiceAccounts") ||
    name === userInfo?.account_name ||
    mayCapability(userKeyCreationCapability(name, userInfo?.account_name))
  const canDeleteUser = canCapability("users.delete")
  const canBulkDeleteUsers = canCapability("users.bulkDelete")
  const canAssignGroups = canCapability("users.assignGroups") && canAction("admin:ListGroups")

  const [detailsName, setDetailsName] = useState("")
  const [searchTerm, setSearchTerm] = useState("")
  const page = useDirectoryPage(admin.listUsers, { enabled: canList, search: searchTerm, sortByName: true })
  const { rows: data, pending: loading, error: loadError, refresh: getDataList } = page
  const [newFormOpen, setNewFormOpen] = useState(false)
  const [editFormOpen, setEditFormOpen] = useState(false)
  const [groupTargets, setGroupTargets] = useState<string[]>([])
  const [addToGroupOpen, setAddToGroupOpen] = useState(false)
  const [editRow, setEditRow] = useState<UserRow | null>(null)

  const filteredData = React.useMemo(() => {
    if (page.server || !searchTerm) return data
    const term = searchTerm.toLowerCase()
    return data.filter((row) =>
      [row.accessKey, row.policyName, ...(row.memberOf ?? [])].some((value) => value?.toLowerCase().includes(term)),
    )
  }, [data, page.server, searchTerm])

  const columns: ColumnDef<UserRow>[] = [
    {
      accessorKey: "accessKey",
      header: () => t("Name"),
      cell: ({ row }) =>
        canView ? (
          <Button
            type="button"
            variant="link"
            className="h-auto px-0 text-sm"
            onClick={() => setDetailsName(row.original.accessKey)}
          >
            {row.original.accessKey}
          </Button>
        ) : (
          <span className="font-medium">{row.original.accessKey}</span>
        ),
    },
    {
      accessorKey: "policyName",
      header: () => t("Policy Name"),
      cell: ({ row }) => <span>{row.original.policyName || ""}</span>,
    },
    {
      accessorKey: "status",
      enableSorting: !page.server,
      header: () => t("Status"),
      cell: ({ row }) => (
        <Badge variant={row.original.status === "enabled" ? "secondary" : "outline"}>
          {row.original.status === "enabled"
            ? t("Enabled")
            : row.original.status === "disabled"
              ? t("Disabled")
              : row.original.status}
        </Badge>
      ),
    },
    {
      accessorKey: "memberOf",
      header: () => t("Member Of"),
      cell: ({ row }) => <span>{row.original.memberOf?.join(", ") || ""}</span>,
    },
    {
      accessorKey: "updatedAt",
      header: () => t("Updated At"),
      cell: ({ row }) => <span>{formatDate(row.original.updatedAt)}</span>,
    },
    {
      id: "actions",
      header: () => t("Actions"),
      enableSorting: false,
      enableHiding: false,
      meta: { width: 200 },
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          {canEditUser(row.original.accessKey) ? (
            <Button type="button" variant="outline" size="sm" onClick={() => openEditItem(row.original)}>
              <RiEdit2Line className="size-4" aria-hidden />
              <span>{t("Edit")}</span>
            </Button>
          ) : null}
          {canDeleteUser ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!!row.original.remove && !row.original.etag}
              onClick={() => confirmDelete(row.original)}
            >
              <RiDeleteBin5Line className="size-4" aria-hidden />
              <span>{t("Delete")}</span>
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const { table, selectedRowIds } = useDataTable<UserRow>({
    data: filteredData,
    columns: page.server
      ? columns.filter(
          (column) =>
            !("accessorKey" in column) || column.accessorKey === "accessKey" || column.accessorKey === "status",
        )
      : columns,
    manualPagination: page.server,
    serverSorting: page.sorting,
    getRowId: (row) => row.accessKey,
    enableRowSelection: true,
    initialSorting: [{ id: "updatedAt", desc: true }],
  })

  const selectedKeys = selectedRowIds
  const conditionalDelete = data.some((row) => row.remove)
  const selectedUser = selectedKeys.length === 1 ? data.find((row) => row.accessKey === selectedKeys[0]) : undefined

  React.useEffect(() => {
    table.resetRowSelection()
  }, [data, table])

  const openEditItem = (row: UserRow) => {
    setEditRow(row)
    setEditFormOpen(true)
  }

  const confirmDelete = (row: UserRow) => {
    dialog.error({
      title: t("Warning"),
      content: `${row.accessKey}: ${t("Are you sure you want to delete this user?")}`,
      positiveText: t("Delete"),
      negativeText: t("Cancel"),
      onPositiveClick: () => deleteItem(row),
    })
  }

  const deleteItem = async (row: UserRow) => {
    try {
      if (!(await checkAction("admin:DeleteUser"))) throw new Error(t("Access Denied"))
      if (row.remove) await row.remove()
      else await deleteUser(row.accessKey)
      message.success(t("Delete Success"))
      table.resetRowSelection()
      getDataList()
    } catch (error) {
      const rejected = error as { status?: number; reason?: string }
      if (rejected.status === 409 && rejected.reason === "ETAG_MISMATCH") {
        message.error(t("Configuration changed. Refresh and try again."))
      } else {
        message.error(rejected.status === 403 ? t("Access Denied") : (error as Error)?.message || t("Delete Failed"))
      }
    }
  }

  const deleteByList = () => {
    if (!selectedKeys.length) return
    // BatchDeleteUsers must be a separate operation, never a series of conditional single deletes.
    if (conditionalDelete) {
      if (selectedUser?.remove && selectedUser.etag) confirmDelete(selectedUser)
      return
    }
    dialog.error({
      title: t("Warning"),
      content: t("Are you sure you want to delete all selected users?"),
      positiveText: t("Delete"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        if (!(await checkAction("admin:DeleteUser"))) {
          message.error(t("Access Denied"))
          return
        }
        const results = await Promise.allSettled(selectedKeys.map((key) => deleteUser(key)))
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
        getDataList()
      },
    })
  }

  const addToGroup = () => {
    setGroupTargets([...selectedKeys])
    setAddToGroupOpen(true)
  }

  return (
    <Page>
      <PageHeader
        count={canList && !loading && !loadError && !page.previous && !page.next ? data.length : undefined}
        actions={
          <>
            {canCreateUser ? (
              <Button type="button" onClick={() => setNewFormOpen(true)}>
                <RiAddLine className="size-4" aria-hidden />
                {t("Add User")}
              </Button>
            ) : null}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Users")}</h1>
      </PageHeader>

      <div className="space-y-4">
        {!canList && canView && <ResourceLookup id="user-lookup" label={t("Username")} onOpen={setDetailsName} />}
        {canList && (
          <>
            <DataTable
              toolbar={
                <>
                  <SearchInput
                    value={searchTerm}
                    onChange={setSearchTerm}
                    placeholder={t("Search Access User")}
                    clearable
                    className="max-w-xs"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={
                        !canBulkDeleteUsers || !selectedKeys.length || (conditionalDelete && !selectedUser?.etag)
                      }
                      onClick={deleteByList}
                    >
                      <RiDeleteBin5Line className="size-4" aria-hidden />
                      {t("Delete Selected")}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={!canAssignGroups || !selectedKeys.length}
                      onClick={addToGroup}
                    >
                      <RiGroup2Fill className="size-4" aria-hidden />
                      {t("Add to Group")}
                    </Button>
                  </div>
                </>
              }
              keepPreviousData
              caption={t("Users")}
              errorTitle={loadError ? t("Failed to get data") : undefined}
              onRetry={() => void getDataList()}
              table={table}
              isLoading={loading}
              emptyTitle={t("No Data")}
              emptyDescription={t("Create a user to get started")}
              tableClass="min-w-full"
            />
            {page.server ? <CursorPagination {...page} /> : <DataTablePagination table={table} />}
          </>
        )}

        {canView && detailsName && (
          <UserDetails
            key={detailsName}
            name={detailsName}
            onClose={() => setDetailsName("")}
            onEdit={
              canEditUser(detailsName)
                ? () => {
                    setDetailsName("")
                    openEditItem(
                      data.find((user) => user.accessKey === detailsName) ?? { accessKey: detailsName, status: "" },
                    )
                  }
                : undefined
            }
          />
        )}

        <UserNewForm open={newFormOpen} onOpenChange={setNewFormOpen} onSuccess={getDataList} />
        <UserEditForm
          canDisable={canDisable}
          open={editFormOpen}
          onOpenChange={setEditFormOpen}
          row={editRow}
          onSuccess={getDataList}
        />
        <UserAddToGroupForm
          open={addToGroupOpen}
          onOpenChange={setAddToGroupOpen}
          selectedUsers={groupTargets}
          onSuccess={() => {
            table.resetRowSelection()
            getDataList()
          }}
        />
      </div>
    </Page>
  )
}
