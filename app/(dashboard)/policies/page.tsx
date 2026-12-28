"use client"

import * as React from "react"
import { useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBin5Line, RiEdit2Line } from "@remixicon/react"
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
import { usePermissions } from "@/hooks/use-permissions"
import { Badge } from "@/components/ui/badge"
import { ResourceLookup } from "@/components/resource-lookup"
import { countPolicyStatements, isBuiltInPolicy } from "@/lib/user-policy"
import { PolicyForm, type PolicyItem } from "@/components/policies/form"
import { useIamActions } from "@/hooks/use-iam-actions"
import { IamActionsError } from "@/components/iam-actions-error"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import type { DirectoryPolicy } from "@/lib/admin-directory"
import { policyRevisionChanged, policyWriteError } from "@/lib/admin-policy-writes"
import type { ColumnDef } from "@tanstack/react-table"

export default function PoliciesPage() {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { has, retry: retryActions } = useIamActions()
  const { canCapability, canAction, checkAction } = usePermissions()
  const canList = canAction("admin:ListUserPolicies")
  const canRead = has("GetPolicy") && canAction("admin:GetPolicy")
  const canCreatePolicy = has("CreatePolicy") && canCapability("policies.create")
  const canEditPolicy = has("UpdatePolicy") && canCapability("policies.edit")
  const canDeletePolicy = has("DeletePolicy") && canCapability("policies.delete")

  const [searchTerm, setSearchTerm] = useState("")
  const admin = useAdmin()
  const page = useDirectoryPage(admin.listPolicies, { enabled: canList, search: searchTerm })
  const { rows: data, pending: loading, error: loadError, refresh: listPolicies } = page
  const [showPolicyForm, setShowPolicyForm] = useState(false)
  const [currentPolicy, setCurrentPolicy] = useState<PolicyItem | null>(null)

  const [opening, setOpening] = useState(false)
  const detailVersion = React.useRef(0)
  React.useEffect(() => {
    setCurrentPolicy(null)
    setShowPolicyForm(false)
    setOpening(false)
    return () => {
      detailVersion.current += 1
    }
  }, [admin, canList, canRead])

  const filteredData = React.useMemo(() => {
    if (page.server || !searchTerm) return data
    const term = searchTerm.toLowerCase()
    return data.filter((row) => row.name.toLowerCase().includes(term))
  }, [data, page.server, searchTerm])

  const handleEdit = (row: PolicyItem) => {
    setCurrentPolicy({ ...row })
    setShowPolicyForm(true)
  }

  const openByName = async (
    name: string,
    readOnly = !canEditPolicy || isBuiltInPolicy(name),
    listed?: DirectoryPolicy["content"],
  ) => {
    const version = ++detailVersion.current
    setOpening(true)
    try {
      const canFetch = canRead && (listed !== undefined || (await checkAction("admin:GetPolicy")))
      if (version !== detailVersion.current) return
      if (listed === undefined && !canFetch) throw new Error("Access denied")
      const edit = readOnly ? undefined : await admin.getPolicyForEdit(name, canFetch)
      if (version !== detailVersion.current) return
      if (!readOnly && !edit) throw new Error("Policy editing is unavailable")
      const content = edit?.policy ?? listed ?? (await admin.getPolicyForView(name))?.policy
      if (version !== detailVersion.current) return
      if (!content) throw new Error("Missing policy")
      handleEdit({ name, content, readOnly, save: edit?.save })
    } finally {
      if (version === detailVersion.current) setOpening(false)
    }
  }

  const openPolicy = (row: DirectoryPolicy) => {
    if (opening || (row.content === undefined && !canRead)) return
    void openByName(row.name, row.builtIn || !canEditPolicy, row.content).catch((error) =>
      message.error(t(policyWriteError(error, "Failed to get data"))),
    )
  }

  const confirmDelete = async (row: DirectoryPolicy) => {
    if (row.builtIn || opening) return
    const version = ++detailVersion.current
    setOpening(true)
    try {
      const remove = await admin.preparePolicyDeletion(row.name, canRead, row.etag)
      if (!remove) throw new Error("Policy deletion is unavailable")
      if (version !== detailVersion.current) return
      dialog.error({
        title: t("Warning"),
        content: `${row.name}: ${t("Are you sure you want to delete this policy?")}`,
        positiveText: t("Confirm"),
        negativeText: t("Cancel"),
        onPositiveClick: () => {
          if (version === detailVersion.current) return deleteItem(row, remove)
        },
      })
    } catch (error) {
      if (version === detailVersion.current) message.error(t(policyWriteError(error, "Failed to get data")))
    } finally {
      if (version === detailVersion.current) setOpening(false)
    }
  }

  const columns: ColumnDef<DirectoryPolicy>[] = [
    {
      accessorKey: "name",
      enableSorting: !page.server,
      header: () => t("Name"),
      cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span>,
    },
    {
      id: "type",
      header: () => t("Type"),
      cell: ({ row }) => <Badge variant="secondary">{row.original.builtIn ? t("Built-in") : t("Custom")}</Badge>,
    },
    {
      id: "statements",
      header: () => t("Statements"),
      cell: ({ row }) => countPolicyStatements(row.original.content) ?? "—",
    },
    {
      id: "actions",
      header: () => t("Actions"),
      enableSorting: false,
      enableHiding: false,
      meta: { width: 200 },
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          {canEditPolicy && !row.original.builtIn ? (
            <Button
              variant="outline"
              size="sm"
              disabled={opening || (page.server && !canRead)}
              onClick={() => openPolicy(row.original)}
            >
              <RiEdit2Line className="size-4" aria-hidden />
              <span>{t("Edit")}</span>
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={opening || (page.server && !canRead)}
              onClick={() => openPolicy(row.original)}
            >
              {t("View")}
            </Button>
          )}
          {canDeletePolicy && !row.original.builtIn ? (
            <Button variant="outline" size="sm" disabled={opening} onClick={() => confirmDelete(row.original)}>
              <RiDeleteBin5Line className="size-4" aria-hidden />
              <span>{t("Delete")}</span>
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const { table } = useDataTable<DirectoryPolicy>({
    data: filteredData,
    columns: page.server ? columns.filter((column) => column.id !== "statements") : columns,
    manualPagination: page.server,
    manualSorting: page.server,
    getRowId: (row) => row.name,
  })

  const handleNew = async () => {
    const version = ++detailVersion.current
    setOpening(true)
    try {
      const save = await admin.getPolicyCreator()
      if (!save) throw new Error("Policy creation is unavailable")
      if (version === detailVersion.current) handleEdit({ name: "", content: "{}", save })
    } catch (error) {
      if (version === detailVersion.current) message.error(t(policyWriteError(error, "Failed to get data")))
    } finally {
      if (version === detailVersion.current) setOpening(false)
    }
  }

  const handleShowChange = (show: boolean) => {
    setShowPolicyForm(show)
    if (!show) setCurrentPolicy(null)
  }

  const deleteItem = async (row: DirectoryPolicy, remove: () => Promise<void>) => {
    try {
      if (row.builtIn || !(await checkAction("admin:DeletePolicy"))) {
        message.error(t("Access Denied"))
        return
      }
      await remove()
      message.success(t("Delete Success"))
      listPolicies()
    } catch (error) {
      message.error(t(policyWriteError(error, "Delete Failed")))
      if (policyRevisionChanged(error)) {
        detailVersion.current += 1
        listPolicies()
      }
    }
  }

  return (
    <Page>
      <PageHeader
        count={canList && !loading && !loadError && !page.previous && !page.next ? data.length : undefined}
        actions={
          <>
            {canCreatePolicy ? (
              <Button disabled={opening} onClick={handleNew}>
                <RiAddLine className="size-4" aria-hidden />
                <span>{t("New Policy")}</span>
              </Button>
            ) : null}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("IAM Policies")}</h1>
      </PageHeader>
      {retryActions && <IamActionsError onRetry={retryActions} />}

      {!canList && canRead && <ResourceLookup id="policy-lookup" label={t("Policy Name")} onOpen={openByName} />}
      {canList && (
        <div className="space-y-3">
          <DataTable
            toolbar={
              <SearchInput
                value={searchTerm}
                onChange={setSearchTerm}
                placeholder={t("Search")}
                clearable
                className="max-w-sm"
              />
            }
            keepPreviousData
            caption={t("Policies")}
            errorTitle={loadError ? t("Failed to get data") : undefined}
            onRetry={() => void listPolicies()}
            table={table}
            isLoading={loading}
            emptyTitle={t("No Policies")}
            emptyDescription={t("Create a policy to manage access control templates.")}
          />
          {page.server ? <CursorPagination {...page} /> : <DataTablePagination table={table} className="px-2 py-3" />}
        </div>
      )}

      <PolicyForm show={showPolicyForm} onShowChange={handleShowChange} policy={currentPolicy} onSaved={listPolicies} />
    </Page>
  )
}
