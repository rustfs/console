"use client"

import * as React from "react"
import { useState, useEffect } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBin5Line, RiEdit2Line } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { SearchInput } from "@/components/search-input"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { DataTable } from "@/components/data-table/data-table"
import { DataTablePagination } from "@/components/data-table/data-table-pagination"
import { useDataTable } from "@/hooks/use-data-table"
import { usePermissions } from "@/hooks/use-permissions"
import { Badge } from "@/components/ui/badge"
import { ResourceLookup } from "@/components/resource-lookup"
import { countPolicyStatements, isBuiltInPolicy } from "@/lib/user-policy"
import { PolicyForm, type PolicyItem } from "@/components/policies/form"
import { usePolicies } from "@/hooks/use-policies"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import type { ColumnDef } from "@tanstack/react-table"

export default function PoliciesPage() {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { listPolicies: fetchPolicies, removePolicy, getPolicy } = usePolicies()
  const { canCapability, canAction, checkAction } = usePermissions()
  const canList = canAction("admin:ListUserPolicies")
  const canRead = canAction("admin:GetPolicy")
  const canCreatePolicy = canCapability("policies.create")
  const canEditPolicy = canCapability("policies.edit")
  const canDeletePolicy = canCapability("policies.delete")

  const [data, setData] = useState<PolicyItem[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
  const [showPolicyForm, setShowPolicyForm] = useState(false)
  const [currentPolicy, setCurrentPolicy] = useState<PolicyItem | null>(null)

  const requestVersion = React.useRef(0)
  const listPolicies = React.useCallback(async () => {
    if (!canList) return
    const version = ++requestVersion.current
    setLoading(true)
    setLoadError(false)
    try {
      const res = (await fetchPolicies()) as Record<string, unknown>
      if (version !== requestVersion.current) return
      const policies: PolicyItem[] = Object.keys(res ?? {})
        .sort((a, b) => a.localeCompare(b))
        .map((key) => ({
          name: key,
          content: res[key] as string | object,
        }))
      setData(policies)
    } catch {
      if (version !== requestVersion.current) return
      setData([])
      setLoadError(true)
      message.error(t("Failed to fetch data"))
    } finally {
      if (version === requestVersion.current) setLoading(false)
    }
  }, [canList, fetchPolicies, message, t])

  useEffect(() => {
    setData([])
    setCurrentPolicy(null)
    setShowPolicyForm(false)
    void listPolicies()
    return () => {
      requestVersion.current += 1
    }
  }, [listPolicies])

  const filteredData = React.useMemo(() => {
    if (!searchTerm) return data
    const term = searchTerm.toLowerCase()
    return data.filter((row) => row.name.toLowerCase().includes(term))
  }, [data, searchTerm])

  const handleEdit = (row: PolicyItem) => {
    setCurrentPolicy({ ...row })
    setShowPolicyForm(true)
  }

  const openByName = async (name: string) => {
    if (!(await checkAction("admin:GetPolicy"))) throw new Error("Access denied")
    const policy = (await getPolicy(name)) as { policy: object }
    if (!policy?.policy) throw new Error("Missing policy")
    handleEdit({ name, content: policy.policy })
  }

  const confirmDelete = (row: PolicyItem) => {
    if (isBuiltInPolicy(row.name)) return
    dialog.error({
      title: t("Warning"),
      content: `${row.name}: ${t("Are you sure you want to delete this policy?")}`,
      positiveText: t("Confirm"),
      negativeText: t("Cancel"),
      onPositiveClick: () => deleteItem(row),
    })
  }

  const columns: ColumnDef<PolicyItem>[] = [
    {
      accessorKey: "name",
      header: () => t("Name"),
      cell: ({ row }) => <span className="break-all font-medium">{row.original.name}</span>,
    },
    {
      id: "type",
      header: () => t("Type"),
      cell: ({ row }) => (
        <Badge variant="secondary">{isBuiltInPolicy(row.original.name) ? t("Built-in") : t("Custom")}</Badge>
      ),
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
          {canEditPolicy && !isBuiltInPolicy(row.original.name) ? (
            <Button variant="outline" size="sm" onClick={() => handleEdit(row.original)}>
              <RiEdit2Line className="size-4" aria-hidden />
              <span>{t("Edit")}</span>
            </Button>
          ) : (
            <Button variant="outline" size="sm" onClick={() => handleEdit(row.original)}>
              {t("View")}
            </Button>
          )}
          {canDeletePolicy && !isBuiltInPolicy(row.original.name) ? (
            <Button variant="outline" size="sm" onClick={() => confirmDelete(row.original)}>
              <RiDeleteBin5Line className="size-4" aria-hidden />
              <span>{t("Delete")}</span>
            </Button>
          ) : null}
        </div>
      ),
    },
  ]

  const { table } = useDataTable<PolicyItem>({
    data: filteredData,
    columns,
    getRowId: (row) => row.name,
  })

  const handleNew = () => {
    setCurrentPolicy({ name: "", content: "{}" })
    setShowPolicyForm(true)
  }

  const handleShowChange = (show: boolean) => {
    setShowPolicyForm(show)
    if (!show) setCurrentPolicy(null)
  }

  const deleteItem = async (row: PolicyItem) => {
    try {
      if (isBuiltInPolicy(row.name) || !(await checkAction("admin:DeletePolicy"))) {
        message.error(t("Access Denied"))
        return
      }
      await removePolicy(row.name)
      message.success(t("Delete Success"))
      await listPolicies()
    } catch (error) {
      console.error(error)
      const msg = (error as Error)?.message || t("Delete Failed")
      message.error(msg)
    }
  }

  return (
    <Page>
      <PageHeader
        count={!loading && !loadError ? data.length : undefined}
        actions={
          <>
            {canCreatePolicy ? (
              <Button onClick={handleNew}>
                <RiAddLine className="size-4" aria-hidden />
                <span>{t("New Policy")}</span>
              </Button>
            ) : null}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("IAM Policies")}</h1>
      </PageHeader>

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
          <DataTablePagination table={table} className="px-2 py-3" />
        </div>
      )}

      <PolicyForm show={showPolicyForm} onShowChange={handleShowChange} policy={currentPolicy} onSaved={listPolicies} />
    </Page>
  )
}
