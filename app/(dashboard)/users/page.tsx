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
import { useIamActions } from "@/hooks/use-iam-actions"
import { IamActionsError } from "@/components/iam-actions-error"
import { useIamBatch } from "@/hooks/use-iam-batch"
import { IamBatchStatus } from "@/components/iam-batch-status"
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
import { useResource } from "@/hooks/use-resource"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { formatDateTime } from "@/lib/functions"
import type { ColumnDef } from "@tanstack/react-table"

import { userDeletionBatch, type DirectoryUser as UserRow } from "@/lib/admin-directory"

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
  const { canCapability, mayCapability, canAction, checkAction, userInfo } = usePermissions()
  const { has, hasFeature, retry: retryActions } = useIamActions()
  const canList = canAction("admin:ListUsers")
  const canView = has("GetUser", "DETAIL") && canAction("admin:GetUser")
  const admin = useAdmin()
  const batch = useIamBatch(admin)
  const { data: hasUserDisable } = useResource(canView ? admin.hasUserDisable : null)
  const canDisable = !!hasUserDisable && canAction("admin:DisableUser")

  const canCreateUser = has("CreateUser") && canCapability("users.create")
  const canEditUser = (name: string) =>
    (canView &&
      ((has("ResetUserSecret") && canAction("admin:CreateUser")) ||
        (has("EnableUser") && canAction("admin:EnableUser")) ||
        canDisable ||
        (has("SetUserAccess") &&
          ((!hasFeature?.("USER_ACCESS_POLICIES_ONLY") &&
            has("ListGroups") &&
            (canAction("admin:RemoveUserFromGroup") ||
              (canCapability("users.assignGroups") && canAction("admin:ListGroups")))) ||
            (has("ListPolicies") && canCapability("users.policy.edit") && canAction("admin:ListUserPolicies")))))) ||
    (has("ListServiceAccounts") && (canAction("admin:ListServiceAccounts") || name === userInfo?.account_name)) ||
    ((has("CreateServiceAccount") || has("IssueServiceAccount")) &&
      mayCapability(userKeyCreationCapability(name, userInfo?.account_name)))
  const canDeleteOne = has("DeleteUser")
  const canDeleteUser = canDeleteOne && canCapability("users.delete")
  const canDeleteBatch = has("BatchDeleteUsers") && has("GetOperation")
  const canBulkDeleteUsers = (canDeleteOne || canDeleteBatch) && canCapability("users.bulkDelete")
  const canAssignGroups =
    canCapability("users.assignGroups") &&
    canAction("admin:ListGroups") &&
    has("ListGroups") &&
    (has("AddGroupMembers") || (has("BatchModifyGroupMembers") && has("GetOperation")))

  const [detailsName, setDetailsName] = useState("")
  const [searchTerm, setSearchTerm] = useState("")
  const page = useDirectoryPage(admin.listUsers, { enabled: canList, search: searchTerm, sortByName: true })
  const { rows: listed, pending: loading, error: loadError, refresh: getDataList } = page
  const [partial, setPartial] = useState<{
    source: UserRow[]
    rows: UserRow[]
    nativeTargets?: Set<UserRow>
  }>()
  const current = partial?.source === listed ? partial : undefined
  const data = current?.rows ?? listed
  const locked = batch.busy || batch.pending
  // Even a single remaining batch item must keep the original protocol and revision.
  const canDeleteRow = (row: UserRow) => canDeleteOne && !current?.nativeTargets?.has(row) && !!row.remove && !!row.etag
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
              disabled={!canDeleteRow(row.original) || locked}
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

  const { table, selectedRows, selectedRowIds } = useDataTable<UserRow>({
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
    enableRowSelection: canAssignGroups || canBulkDeleteUsers,
    initialSorting: [{ id: "updatedAt", desc: true }],
  })

  const selectedKeys = selectedRowIds
  const selectedUser =
    selectedRows.length === 1 && !current?.nativeTargets?.has(selectedRows[0]) ? selectedRows[0] : undefined
  const deletion =
    page.server && canDeleteBatch && canBulkDeleteUsers
      ? userDeletionBatch(data, selectedRows, userInfo?.account_name, current?.nativeTargets)
      : undefined
  const canDeleteSelection =
    canBulkDeleteUsers && selectedKeys.length > 0 && (selectedUser ? canDeleteRow(selectedUser) : !!deletion)
  const preparation = React.useRef<AbortController | null>(null)

  React.useEffect(() => {
    table.resetRowSelection()
    return () => preparation.current?.abort()
  }, [listed, table])

  const openEditItem = (row: UserRow) => {
    setEditRow(row)
    setEditFormOpen(true)
  }

  const confirmDelete = (row: UserRow) => {
    if (locked || !canDeleteRow(row)) return
    dialog.error({
      title: t("Warning"),
      content: `${row.accessKey}: ${t("Are you sure you want to delete this user?")}`,
      positiveText: t("Delete"),
      negativeText: t("Cancel"),
      onPositiveClick: () => deleteItem(row),
    })
  }

  const showDeleteError = (error: unknown) => {
    const rejected = error as { status?: number; reason?: string }
    if (rejected?.status === 409 && rejected.reason === "ETAG_MISMATCH") {
      message.error(t("Configuration changed. Refresh and try again."))
    } else {
      message.error(rejected?.status === 403 ? t("Access Denied") : (error as Error)?.message || t("Delete Failed"))
    }
  }

  const deleteItem = async (row: UserRow) => {
    if (!row.remove) return
    let usedRevision = false
    try {
      if (!(await checkAction("admin:DeleteUser"))) throw new Error(t("Access Denied"))
      // Even an uncertain response consumes this one-shot action.
      usedRevision = true
      await row.remove()
      message.success(t("Delete Success"))
    } catch (error) {
      showDeleteError(error)
      if (!usedRevision) return
    }
    reconcile()
  }

  const deleteByList = () => {
    if (!canDeleteSelection || locked) return
    if (selectedUser) return confirmDelete(selectedUser)
    preparation.current?.abort()
    const controller = new AbortController()
    preparation.current = controller
    const { signal } = controller
    dialog.error({
      title: t("Warning"),
      content: t("Are you sure you want to delete all selected users?") + " (" + selectedKeys.length + ")",
      positiveText: t("Delete"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        if (signal.aborted) return
        try {
          const allowed = await checkAction("admin:DeleteUser")
          if (signal.aborted) return
          if (!allowed) {
            if (deletion) reconcile()
            message.error(t("Access Denied"))
            return
          }
          if (deletion) {
            const submit = await admin.prepareIamBatch("BatchDeleteUsers", deletion.requests, signal)
            if (signal.aborted) return
            if (!submit) {
              reconcile()
              message.error(t("Configuration changed. Refresh and try again."))
              return
            }
            await batch.run(submit, (failed) => {
              if (signal.aborted) return
              if (failed.length) {
                // Refreshing a cursor would discard failures or select a new generation with the same name.
                const { rows, selection } = deletion.remaining(failed)
                setPartial({
                  source: listed,
                  rows,
                  nativeTargets: new Set([...(current?.nativeTargets ?? []), ...selectedRows]),
                })
                table.setRowSelection(selection)
                message.error(t("Delete Failed"))
              } else {
                message.success(t("Delete Success"))
                table.resetRowSelection()
                getDataList()
              }
            })
          }
        } catch (error) {
          if (!signal.aborted) showDeleteError(error)
        }
      },
    })
  }

  const reconcile = () => {
    setPartial(undefined)
    table.resetRowSelection()
    getDataList()
  }

  const addToGroup = () => {
    if (!canAssignGroups || locked || !selectedKeys.length || selectedKeys.length > 100) return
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
              <Button type="button" disabled={locked} onClick={() => setNewFormOpen(true)}>
                <RiAddLine className="size-4" aria-hidden />
                {t("Add User")}
              </Button>
            ) : null}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Users")}</h1>
      </PageHeader>
      {retryActions && <IamActionsError onRetry={retryActions} />}

      <IamBatchStatus batch={batch} onReconcile={reconcile} />
      <div className="space-y-4" inert={locked} aria-busy={batch.busy}>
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
                      disabled={!canDeleteSelection || locked}
                      onClick={deleteByList}
                    >
                      <RiDeleteBin5Line className="size-4" aria-hidden />
                      {t("Delete Selected")}
                    </Button>
                    {canAssignGroups && (
                      <Button
                        type="button"
                        variant="outline"
                        disabled={locked || !selectedKeys.length || selectedKeys.length > 100}
                        onClick={addToGroup}
                      >
                        <RiGroup2Fill className="size-4" aria-hidden />
                        {t("Add to Group")}
                      </Button>
                    )}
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

        <UserNewForm open={canCreateUser && newFormOpen} onOpenChange={setNewFormOpen} onSuccess={getDataList} />
        <UserEditForm
          canDisable={canDisable}
          open={editFormOpen}
          onOpenChange={setEditFormOpen}
          row={editRow}
          onSuccess={getDataList}
        />
        <UserAddToGroupForm
          open={canAssignGroups && addToGroupOpen}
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
