"use client"

import { usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useState, useEffect, useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiRefreshLine, RiDeleteBin5Line } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Spinner } from "@/components/ui/spinner"
import { Button } from "@/components/ui/button"
import {
  useTargetAccess,
  useTargetPage,
  targetSummaryColumns,
  canEditTarget,
  type TargetAccess,
} from "@/components/events-target/target-summary"
import { filterTargets, type TargetSummary as RowData } from "@/lib/event-target-api"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { SearchInput } from "@/components/search-input"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { useAuditTarget } from "@/hooks/use-audit-target"
import { useModuleSwitches } from "@/hooks/use-module-switches"
import { AuditTargetNewForm } from "@/components/audit-target/new-form"
import { canManageAuditTargets } from "@/lib/audit-target-access"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { targetErrorMessage } from "@/lib/target-form"
import type { ColumnDef } from "@tanstack/react-table"

function isConfigSource(source: string | undefined) {
  return source === "config"
}

export default function AuditTargetPage() {
  const access = useTargetAccess("/audit-target")
  if (access.pending) return <Spinner />
  return <Targets key={JSON.stringify(access)} {...access} />
}

function Targets(access: TargetAccess) {
  const { canRead, canManageAction, canReadModules } = access
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { checkAction } = usePermissions()
  const { getAuditTargetList, deleteAuditTarget } = useAuditTarget()
  const { getModuleSwitches } = useModuleSwitches()

  const [legacyData, setData] = useState<RowData[]>([])
  const [legacyLoading, setLoading] = useState(true)
  const [legacyError, setLoadError] = useState(false)
  const [searchTerm, setSearchTerm] = useState("")
  const page = useTargetPage("listAuditTargets", access, searchTerm)
  const loading = page.legacy ? legacyLoading : page.pending
  const { changes, openEditor } = page
  const [legacyEnabled, setAuditEnabled] = useState<boolean | undefined>(undefined)

  const data = page.legacy ? legacyData : page.rows
  const loadError = page.legacy ? legacyError : page.error
  const auditEnabled = page.legacy ? legacyEnabled : page.metadata?.enabled
  const canManageTargets = page.legacy ? canManageAuditTargets(auditEnabled) && !loading && !loadError : !!changes
  const requestRef = React.useRef(0)

  const loadLegacy = useCallback(async () => {
    const current = ++requestRef.current
    setLoading(true)
    setLoadError(false)
    try {
      const [response, switches] = await Promise.allSettled([
        canRead ? getAuditTargetList() : Promise.resolve(null),
        canReadModules ? getModuleSwitches() : Promise.resolve(null),
      ])

      if (current !== requestRef.current) return
      if (switches.status === "fulfilled" && switches.value) {
        setAuditEnabled(switches.value.audit_enabled)
      }

      if (response.status === "rejected") {
        throw response.reason
      }

      if (canRead && !Array.isArray(response.value?.audit_endpoints)) throw new Error()
      setData(response.value?.audit_endpoints ?? [])
    } catch {
      if (current !== requestRef.current) return
      setData([])
      setLoadError(true)
    } finally {
      if (current === requestRef.current) setLoading(false)
    }
  }, [canRead, canReadModules, getAuditTargetList, getModuleSwitches])

  const loadData = page.legacy ? loadLegacy : page.refresh
  useEffect(() => {
    if (!page.legacy) return
    loadLegacy()
    return () => {
      requestRef.current += 1
    }
  }, [page.legacy, loadLegacy])

  const filteredData = useMemo(
    () => (page.legacy ? filterTargets(data, searchTerm) : data),
    [data, page.legacy, searchTerm],
  )

  const deleteItem = useCallback(
    async (row: RowData) => {
      if (!canManageTargets) {
        message.warning(t("Audit is disabled. Enable audit before managing audit targets."))
        return
      }

      try {
        if (!(await checkAction("admin:SetBucketTarget"))) throw new Error(t("Access Denied"))
        if (!page.legacy) {
          if (!changes?.remove) throw new Error(t("Delete Failed"))
          await changes.remove(row)
        } else await deleteAuditTarget(`audit_${row.service}`, row.account_id)
        message.success(t("Delete Success"))
        loadData()
      } catch (error) {
        message.error(targetErrorMessage(error, t("Delete Failed"), t))
      }
    },
    [checkAction, canManageTargets, deleteAuditTarget, loadData, message, t, page.legacy, changes],
  )

  const confirmDelete = useCallback(
    (row: RowData) => {
      if (!canManageAction || !canManageTargets) return
      if (!isConfigSource(row.source)) return

      dialog.error({
        title: t("Warning"),
        content: `${row.account_id}: ${t("Are you sure you want to delete this audit target?")}`,
        positiveText: t("Confirm"),
        negativeText: t("Cancel"),
        onPositiveClick: () => deleteItem(row),
      })
    },
    [canManageAction, canManageTargets, deleteItem, dialog, t],
  )

  const columns: ColumnDef<RowData>[] = useMemo(
    () => [
      {
        accessorKey: "account_id",
        header: () => t("Audit Targets"),
        cell: ({ row }) => <span className="font-mono text-sm">{row.original.account_id}</span>,
      },
      {
        accessorKey: "service",
        header: () => t("Type"),
        cell: ({ row }) => <span>{row.original.service}</span>,
      },
      ...targetSummaryColumns(t, page.legacy ? auditEnabled : undefined),
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        enableHiding: false,
        meta: { width: changes?.update ? 160 : 90 },
        cell: ({ row }) =>
          isConfigSource(row.original.source) ? (
            <div className="flex flex-wrap items-center gap-2">
              {changes?.update && canManageAction && canEditTarget(row.original) && (
                <Button variant="outline" size="sm" onClick={() => openEditor(row.original)}>
                  {t("Edit")}
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={() => confirmDelete(row.original)}
                disabled={
                  !canManageAction || !canManageTargets || (!page.legacy && (!changes?.remove || !row.original.etag))
                }
              >
                <RiDeleteBin5Line className="size-4" aria-hidden />
                <span>{t("Delete")}</span>
              </Button>
            </div>
          ) : (
            <span className="text-muted-foreground">-</span>
          ),
      },
    ],
    [page.legacy, auditEnabled, canManageAction, canManageTargets, confirmDelete, t, changes, openEditor],
  )

  const { table } = useDataTable<RowData>({
    data: filteredData,
    columns: page.server ? columns.map((column) => ({ ...column, enableSorting: false })) : columns,
    manualPagination: page.server,
    manualSorting: page.server,
    getRowId: (row) => `${row.service}-${row.account_id}`,
  })

  return (
    <Page>
      <PageHeader
        description={page.description}
        count={canRead && !page.previous && !page.next && !loading && !loadError ? data.length : undefined}
        actions={
          <div className="grid w-full shrink-0 gap-2 sm:grid-cols-[minmax(12rem,1fr)_auto] lg:w-auto">
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end lg:flex-nowrap">
              <Button
                variant="outline"
                className="h-11 w-full sm:h-8 sm:w-auto"
                onClick={() => openEditor()}
                disabled={!canManageAction || !canManageTargets || (!page.legacy && !changes?.create)}
              >
                <RiAddLine className="size-4" aria-hidden />
                <span>{t("Add Audit Target")}</span>
              </Button>
              {(canRead || canReadModules) && (
                <Button
                  variant="outline"
                  className="h-11 w-full sm:h-8 sm:w-auto"
                  onClick={loadData}
                  disabled={loading}
                >
                  <RiRefreshLine className="size-4" aria-hidden />
                  <span>{t("Refresh")}</span>
                </Button>
              )}
            </div>
          </div>
        }
      >
        <h1 className="text-2xl font-bold">{t("Audit Targets")}</h1>
      </PageHeader>

      {page.legacy && auditEnabled === false ? (
        <Alert>
          <AlertTitle>{t("Audit is disabled")}</AlertTitle>
          <AlertDescription>{t("Enable audit in Settings before managing audit targets.")}</AlertDescription>
        </Alert>
      ) : null}

      {!canRead ? (
        <p role="status" className="border p-4 text-sm text-muted-foreground">
          {t("You do not have permission to list targets.")}
        </p>
      ) : (
        <DataTable
          toolbar={
            <SearchInput
              value={searchTerm}
              onChange={setSearchTerm}
              placeholder={page.searchLabel}
              aria-label={page.searchLabel}
              clearable
              className="w-full sm:w-80"
            />
          }
          keepPreviousData={page.legacy}
          caption={t("Audit Targets")}
          errorTitle={loadError ? t("Failed to get data") : undefined}
          onRetry={() => void loadData()}
          table={table}
          isLoading={loading}
          emptyTitle={searchTerm.trim() ? t("No results found") : t("No Audit Targets")}
          emptyDescription={
            searchTerm.trim() || !canManageAction ? undefined : t("Create an audit target to forward audit logs.")
          }
        />
      )}

      {page.server && <CursorPagination {...page} />}

      {page.form && (
        <AuditTargetNewForm
          open
          onOpenChange={page.closeEditor}
          onSuccess={loadData}
          changes={page.form.changes}
          editing={page.form.target}
        />
      )}
    </Page>
  )
}
