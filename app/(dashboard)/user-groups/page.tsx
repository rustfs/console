"use client"

import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBin5Line, RiEdit2Line, RiGroup2Fill } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { SearchInput } from "@/components/search-input"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { DataTablePagination } from "@/components/data-table/data-table-pagination"
import { useDataTable } from "@/hooks/use-data-table"
import { ResourceLookup } from "@/components/resource-lookup"
import { UserGroupNewForm } from "@/components/user-group/new-form"
import { UserGroupEditForm } from "@/components/user-group/edit-form"
import { UserGroupSetPoliciesMultiple } from "@/components/user-group/set-policies-multiple"
import { useIamActions } from "@/hooks/use-iam-actions"
import { IamActionsError } from "@/components/iam-actions-error"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import type { ColumnDef } from "@tanstack/react-table"

import type { DirectoryGroup as GroupRow } from "@/lib/admin-directory"

export default function UserGroupsPage() {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { has, retry: retryActions } = useIamActions()
  const { canAction, checkAction } = usePermissions()
  useActionChecks([
    { action: "admin:GetGroup" },
    { action: "admin:AddUserToGroup" },
    { action: "admin:RemoveUserFromGroup" },
    { action: "admin:EnableGroup" },
    { action: "admin:DisableGroup" },
    { action: "admin:AttachUserOrGroupPolicy" },
    { action: "admin:ListUserPolicies" },
  ])
  const canCreateGroup = has("CreateGroup") && canAction("admin:AddUserToGroup")
  const canList = has("ListGroups") && canAction("admin:ListGroups")
  const canViewGroup = has("GetGroup") && canAction("admin:GetGroup")
  const canRemoveFromGroup = canAction("admin:RemoveUserFromGroup")
  const canModifyMembers = has("BatchModifyGroupMembers") && has("GetOperation")
  const canDelete = has("DeleteGroup")
  const canReplace = has("ReplacePolicyBindings")
  const canBulkReplace = has("BatchReplacePolicyBindings") && has("GetOperation")
  const canEditGroup =
    canViewGroup &&
    (((has("AddGroupMembers") || canModifyMembers) && canAction("admin:AddUserToGroup")) ||
      ((has("RemoveGroupMembers") || canModifyMembers) && canRemoveFromGroup) ||
      (has("EnableGroup") && canAction("admin:EnableGroup")) ||
      (has("DisableGroup") && canAction("admin:DisableGroup")) ||
      (canReplace && has("ListPolicies") && canAction("admin:AttachUserOrGroupPolicy")))
  const canDeleteGroup = React.useCallback(
    (row: GroupRow) => canDelete && canRemoveFromGroup && (canViewGroup || !!row.etag),
    [canDelete, canRemoveFromGroup, canViewGroup],
  )
  const canAssignPolicies =
    (canReplace || canBulkReplace) &&
    has("ListPolicies") &&
    canAction("admin:AttachUserOrGroupPolicy") &&
    canAction("admin:ListUserPolicies")

  const [searchTerm, setSearchTerm] = useState("")
  const admin = useAdmin()
  const page = useDirectoryPage(admin.listGroups, { enabled: canList, search: searchTerm })
  const { rows: data, pending: loading, error: loadError, refresh: getDataList } = page
  const [newFormOpen, setNewFormOpen] = useState(false)
  const [editFormOpen, setEditFormOpen] = useState(false)
  const [editRow, setEditRow] = useState<(GroupRow & { readOnly: boolean }) | null>(null)
  const [policySelection, setPolicySelection] = useState<{ admin: typeof admin; groups: GroupRow[] }>()

  const filteredData = React.useMemo(() => {
    if (page.server || !searchTerm) return data
    const term = searchTerm.toLowerCase()
    return data.filter((row) => row.name.toLowerCase().includes(term))
  }, [data, page.server, searchTerm])

  const openEditItem = React.useCallback(
    (row: GroupRow) => {
      if (!canViewGroup) return
      setEditRow({ ...row, readOnly: !canEditGroup })
      setEditFormOpen(true)
    },
    [canViewGroup, canEditGroup],
  )

  const deletion = React.useRef<AbortController | undefined>(undefined)
  React.useEffect(() => () => deletion.current?.abort(), [admin])

  const confirmDelete = React.useCallback(
    async (row: GroupRow) => {
      if (!canDeleteGroup(row)) return
      deletion.current?.abort()
      const controller = new AbortController()
      deletion.current = controller
      const { signal } = controller
      const listed = row.etag ? { etag: row.etag, memberCount: row.memberCount } : undefined
      try {
        const prepared = await admin.prepareGroupDeletion(row.name, signal, listed)
        if (signal.aborted) return
        if (!prepared) {
          message.error(t("Access Denied"))
          return
        }
        if (prepared.empty === false) {
          message.error(t("Please remove members first"))
          getDataList()
          return
        }
        const confirmation = dialog.error({
          title: t("Confirm Delete"),
          content: row.name,
          positiveText: t("Delete"),
          negativeText: t("Cancel"),
          onPositiveClick: async () => {
            try {
              if (signal.aborted) return
              if (
                (!listed && !(await checkAction("admin:GetGroup"))) ||
                !(await checkAction("admin:RemoveUserFromGroup"))
              ) {
                if (!signal.aborted) message.error(t("Access Denied"))
                return
              }
              if (signal.aborted) return
              await prepared.remove()
              if (!signal.aborted) message.success(t("Delete Success"))
            } catch (error) {
              if (signal.aborted) return
              const { status, reason } = (error ?? {}) as { status?: number; reason?: string }
              if (status === 412 && reason === "GROUP_NOT_EMPTY") message.error(t("Please remove members first"))
              else if (status === 409 || status === 412)
                message.error(t("Configuration changed. Refresh and try again."))
              else if (status === 403) message.error(t("Access Denied"))
              else message.error(t("Delete Failed"))
            } finally {
              if (!signal.aborted) getDataList()
            }
          },
        })
        signal.addEventListener("abort", confirmation.destroy, { once: true })
      } catch {
        if (!signal.aborted) message.error(t("Failed to get data"))
      }
    },
    [admin, canDeleteGroup, checkAction, dialog, getDataList, message, t],
  )

  const columns: ColumnDef<GroupRow>[] = React.useMemo(
    () => [
      {
        accessorKey: "name",
        enableSorting: !page.server,
        header: () => t("Name"),
        cell: ({ row }) => <span className="font-medium">{row.original.name}</span>,
        filterFn: "includesString",
      },
      ...(page.server
        ? [
            {
              accessorKey: "status",
              enableSorting: false,
              header: () => t("Status"),
              cell: ({ row }) => (row.original.status === "enabled" ? t("Enabled") : t("Disabled")),
            } satisfies ColumnDef<GroupRow>,
          ]
        : []),
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        enableHiding: false,
        meta: { width: 200 },
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => openEditItem(row.original)}
              disabled={!canViewGroup}
            >
              {canEditGroup ? <RiEdit2Line className="size-4" aria-hidden /> : null}
              <span>{canEditGroup ? t("Edit") : t("View")}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void confirmDelete(row.original)}
              disabled={!canDeleteGroup(row.original) || loading || loadError}
            >
              <RiDeleteBin5Line className="size-4" aria-hidden />
              <span>{t("Delete")}</span>
            </Button>
          </div>
        ),
      },
    ],
    [canViewGroup, canEditGroup, canDeleteGroup, t, openEditItem, confirmDelete, page.server, loading, loadError],
  )

  const { table, selectedRows } = useDataTable<GroupRow>({
    data: filteredData,
    columns,
    manualPagination: page.server,
    manualSorting: page.server,
    getRowId: (row) => row.name,
    enableRowSelection: canAssignPolicies,
  })

  React.useEffect(() => {
    table.resetRowSelection()
  }, [data, table])

  return (
    <Page>
      <PageHeader
        count={canList && !loading && !loadError && !page.previous && !page.next ? data.length : undefined}
        actions={
          <>
            <Button type="button" onClick={() => setNewFormOpen(true)} disabled={!canCreateGroup}>
              <RiAddLine className="size-4" aria-hidden />
              {t("Add User Group")}
            </Button>
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("User Groups")}</h1>
      </PageHeader>
      {retryActions && <IamActionsError onRetry={retryActions} />}

      <div className="space-y-4">
        {!canList && canViewGroup && (
          <ResourceLookup id="group-lookup" label={t("Group Name")} onOpen={(name) => openEditItem({ name })} />
        )}
        {canList && (
          <>
            <DataTable
              toolbar={
                <>
                  <SearchInput
                    value={searchTerm}
                    onChange={setSearchTerm}
                    placeholder={t("Search User Group")}
                    clearable
                    className="max-w-md"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={
                        !canAssignPolicies ||
                        !selectedRows.length ||
                        selectedRows.length > 100 ||
                        selectedRows.some((row) => !row.bindingEtag) ||
                        loading ||
                        loadError
                      }
                      onClick={() => setPolicySelection({ admin, groups: selectedRows })}
                    >
                      <RiGroup2Fill className="size-4" aria-hidden />
                      {t("Assign Policy")}
                    </Button>
                  </div>
                </>
              }
              keepPreviousData
              caption={t("User Groups")}
              errorTitle={loadError ? t("Failed to get data") : undefined}
              onRetry={() => void getDataList()}
              table={table}
              isLoading={loading}
              emptyTitle={t("No Data")}
              emptyDescription={t("Create user groups to organize permissions")}
              tableClass="min-w-full"
            />
            {page.server ? <CursorPagination {...page} /> : <DataTablePagination table={table} />}
          </>
        )}

        <UserGroupNewForm open={canCreateGroup && newFormOpen} onOpenChange={setNewFormOpen} onSuccess={getDataList} />
        <UserGroupEditForm
          open={canViewGroup && editFormOpen}
          onOpenChange={setEditFormOpen}
          row={editRow}
          onSuccess={getDataList}
        />
        {policySelection?.admin === admin && (
          <UserGroupSetPoliciesMultiple
            groups={policySelection.groups}
            onClose={() => setPolicySelection(undefined)}
            onChangePoliciesSuccess={getDataList}
          />
        )}
      </div>
    </Page>
  )
}
