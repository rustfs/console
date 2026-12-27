"use client"

import { usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useState, useEffect, useCallback, useMemo } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiRefreshLine, RiDeleteBin5Line, RiArrowRightSLine, RiArrowDownSLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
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
import { useEventTarget } from "@/hooks/use-event-target"
import { useModuleSwitches } from "@/hooks/use-module-switches"
import { EventsTargetNewForm } from "@/components/events-target/new-form"
import {
  applyEventDestinationsLoadResult,
  canManageEventDestinations,
  initialEventDestinationsState,
  resolveEventDestinationsNotifyState,
  type EventDestinationsLoadState,
} from "@/lib/event-destinations-state"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { targetErrorMessage } from "@/lib/target-form"
import type { ColumnDef } from "@tanstack/react-table"
import { TableCell, TableRow } from "@/components/ui/table"
import { Spinner } from "@/components/ui/spinner"

interface SubscriptionData {
  bucket: string
  id?: string
  events: string[]
  prefix?: string
  suffix?: string
}

function isConfigSource(source: string | undefined) {
  return source === "config"
}

export default function EventsTargetPage() {
  const access = useTargetAccess("/events-target")
  if (access.pending) return <Spinner />
  return <Targets key={JSON.stringify(access)} {...access} />
}

function Targets(access: TargetAccess) {
  const { canRead, canManageAction, canReadModules } = access
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { checkAction } = usePermissions()
  const { getEventsTargetList, deleteEventTarget, getEventTargetSubscriptions } = useEventTarget()
  const { getModuleSwitches } = useModuleSwitches()

  const [loadState, setLoadState] = useState<EventDestinationsLoadState<RowData>>({
    ...initialEventDestinationsState,
  })
  const [legacyLoading, setLoading] = useState(true)
  const [searchTerm, setSearchTerm] = useState("")
  const page = useTargetPage("listNotificationTargets", access, searchTerm)
  const loading = page.legacy ? legacyLoading : page.pending
  const { changes, openEditor } = page
  const [expandedRowId, setExpandedRowId] = useState<string>()
  const [subscriptions, setSubscriptions] = useState<Record<string, SubscriptionData[]>>({})
  const [subscriptionLoading, setSubscriptionLoading] = useState<Record<string, boolean>>({})
  const [subscriptionErrors, setSubscriptionErrors] = useState<Record<string, boolean>>({})
  const loadingRef = React.useRef(false)
  const requestVersionRef = React.useRef(0)

  const data = page.legacy ? loadState.data : page.rows
  const loadFailed = page.legacy ? loadState.loadFailed : page.error
  const notifyEnabled = page.legacy ? loadState.notifyEnabled : page.metadata?.enabled
  const notifyFailed = page.legacy && loadState.notifyFailed
  const canManageDestinations = page.legacy
    ? !canRead
      ? !loading && notifyEnabled !== false
      : canManageEventDestinations({
          notifyEnabled,
          loading,
          loadFailed,
          notifyFailed,
        })
    : !!changes

  const clearSubscriptions = useCallback(() => {
    requestVersionRef.current += 1
    setExpandedRowId(undefined)
    setSubscriptions({})
    setSubscriptionLoading({})
    setSubscriptionErrors({})
  }, [])

  useEffect(() => {
    if (!page.legacy && page.pending) clearSubscriptions()
  }, [clearSubscriptions, page.legacy, page.pending])

  const loadLegacy = useCallback(async () => {
    if (loadingRef.current) return
    loadingRef.current = true
    clearSubscriptions()
    const requestVersion = requestVersionRef.current
    setLoading(true)
    try {
      const response = canRead ? await getEventsTargetList() : { notification_endpoints: [] }
      if (canRead && !Array.isArray(response.notification_endpoints)) throw new Error()
      const nextNotifyEnabled = await resolveEventDestinationsNotifyState(response, () =>
        canReadModules ? getModuleSwitches() : Promise.resolve(undefined),
      )

      if (requestVersion !== requestVersionRef.current) return
      const list = (response.notification_endpoints ?? []) as RowData[]
      setLoadState((current) =>
        applyEventDestinationsLoadResult(current, {
          ok: true,
          data: list,
          notifyEnabled: nextNotifyEnabled,
        }),
      )
    } catch (error) {
      if (requestVersion !== requestVersionRef.current) return
      const status = (error as { status?: number } | null)?.status
      setLoadState((current) =>
        applyEventDestinationsLoadResult(status === 401 || status === 403 ? { ...current, data: [] } : current, {
          ok: false,
        }),
      )
    } finally {
      if (requestVersion === requestVersionRef.current) {
        loadingRef.current = false
        setLoading(false)
      }
    }
  }, [canRead, canReadModules, clearSubscriptions, getEventsTargetList, getModuleSwitches])

  const loadData = page.legacy ? loadLegacy : page.refresh
  useEffect(() => {
    if (!page.legacy) return
    loadLegacy()
    return () => {
      requestVersionRef.current += 1
      loadingRef.current = false
    }
  }, [page.legacy, loadLegacy])

  const filteredData = useMemo(
    () => (page.legacy ? filterTargets(data, searchTerm) : data),
    [data, page.legacy, searchTerm],
  )

  const deleteItem = useCallback(
    async (row: RowData) => {
      if (!canManageDestinations) {
        message.warning(t("Notify is disabled. Enable notify before managing event destinations."))
        return
      }

      try {
        if (!(await checkAction("admin:SetBucketTarget"))) throw new Error(t("Access Denied"))
        if (!page.legacy) {
          if (!changes?.remove) throw new Error(t("Delete Failed"))
          await changes.remove(row)
        } else await deleteEventTarget(`notify_${row.service}`, row.account_id)
        message.success(t("Delete Success"))
        loadData()
      } catch (error) {
        message.error(targetErrorMessage(error, t("Delete Failed"), t))
      }
    },
    [checkAction, canManageDestinations, deleteEventTarget, loadData, message, t, page.legacy, changes],
  )

  const confirmDelete = useCallback(
    (row: RowData) => {
      if (!canManageAction || !canManageDestinations) return
      if (!isConfigSource(row.source)) return

      dialog.error({
        title: t("Warning"),
        content: `${row.account_id}: ${t("Are you sure you want to delete this destination?")}`,
        positiveText: t("Confirm"),
        negativeText: t("Cancel"),
        onPositiveClick: () => deleteItem(row),
      })
    },
    [canManageAction, canManageDestinations, deleteItem, dialog, t],
  )

  const toggleSubscriptions = useCallback(
    async (row: RowData) => {
      if (!canRead || loading || loadFailed) return
      const request = requestVersionRef.current
      const rowId = `${row.service}-${row.account_id}`
      if (expandedRowId === rowId) {
        setExpandedRowId(undefined)
        return
      }
      setExpandedRowId(rowId)
      if (subscriptions[rowId] || subscriptionLoading[rowId]) return
      setSubscriptionLoading((current) => ({ ...current, [rowId]: true }))
      setSubscriptionErrors((current) => ({ ...current, [rowId]: false }))
      try {
        if (!(await checkAction("admin:GetBucketTarget"))) throw new Error()
        if (request !== requestVersionRef.current) return
        const result = await getEventTargetSubscriptions(row.service, row.account_id)
        if (request !== requestVersionRef.current) return
        if (!Array.isArray(result)) throw new Error()
        setSubscriptions((current) => ({ ...current, [rowId]: result }))
      } catch {
        if (request === requestVersionRef.current) setSubscriptionErrors((current) => ({ ...current, [rowId]: true }))
      } finally {
        if (request === requestVersionRef.current) setSubscriptionLoading((current) => ({ ...current, [rowId]: false }))
      }
    },
    [
      checkAction,
      canRead,
      loading,
      loadFailed,
      expandedRowId,
      getEventTargetSubscriptions,
      subscriptionLoading,
      subscriptions,
    ],
  )

  const columns: ColumnDef<RowData>[] = useMemo(
    () => [
      {
        accessorKey: "account_id",
        header: () => t("Event Destinations"),
        cell: ({ row }) => {
          const rowId = row.id
          const expanded = expandedRowId === rowId
          return (
            <button
              type="button"
              className="flex max-w-full items-center gap-2 rounded-none text-start font-medium text-sm outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/50"
              aria-expanded={expanded}
              onClick={() => toggleSubscriptions(row.original)}
            >
              {expanded ? (
                <RiArrowDownSLine className="size-4 shrink-0" aria-hidden />
              ) : (
                <RiArrowRightSLine className="size-4 shrink-0" aria-hidden />
              )}
              <span className="truncate">{row.original.account_id}</span>
            </button>
          )
        },
      },
      {
        accessorKey: "service",
        header: () => t("Type"),
        cell: ({ row }) => <span>{row.original.service}</span>,
      },
      ...targetSummaryColumns(t, page.legacy ? notifyEnabled : undefined),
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
                  !canManageAction ||
                  !canManageDestinations ||
                  (!page.legacy && (!changes?.remove || !row.original.etag))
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
    [
      page.legacy,
      notifyEnabled,
      canManageAction,
      canManageDestinations,
      confirmDelete,
      changes,
      openEditor,
      expandedRowId,
      t,
      toggleSubscriptions,
    ],
  )

  const { table } = useDataTable<RowData>({
    data: filteredData,
    columns: page.server ? columns.map((column) => ({ ...column, enableSorting: false })) : columns,
    manualPagination: page.server,
    manualSorting: page.server,
    getRowId: (row) => `${row.service}-${row.account_id}`,
  })

  const renderExpandedRow = useCallback(
    (row: { id: string }) => {
      const rowId = row.id
      const items = subscriptions[rowId] ?? []
      const loadingSubscriptions = subscriptionLoading[rowId]
      const failed = subscriptionErrors[rowId]
      return (
        <TableRow>
          <TableCell colSpan={columns.length} className="bg-muted/20 px-6 py-4">
            {loadingSubscriptions ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Spinner className="size-4" />
                {t("Loading subscriptions…")}
              </div>
            ) : failed ? (
              <p role="alert" className="text-sm text-destructive">
                {t("Unable to load subscriptions. Expand again to retry.")}
              </p>
            ) : items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("This destination is not used by any event subscription.")}
              </p>
            ) : (
              <div className="space-y-2">
                <h3 className="text-sm font-medium">{t("Event subscriptions using this destination")}</h3>
                <div className="grid gap-2 text-sm sm:grid-cols-[minmax(8rem,1fr)_minmax(10rem,1fr)_minmax(12rem,2fr)]">
                  {items.map((item) => (
                    <React.Fragment key={`${item.bucket}-${item.id ?? "subscription"}`}>
                      <span className="font-mono break-all">{item.bucket}</span>
                      <span className="break-all">{item.id ?? "-"}</span>
                      <span className="text-muted-foreground break-words">
                        {item.events.join(", ") || "-"}
                        {item.prefix || item.suffix
                          ? ` · ${item.prefix ? `prefix=${item.prefix}` : ""}${item.suffix ? ` ${item.suffix ? `suffix=${item.suffix}` : ""}` : ""}`
                          : ""}
                      </span>
                    </React.Fragment>
                  ))}
                </div>
              </div>
            )}
          </TableCell>
        </TableRow>
      )
    },
    [columns.length, subscriptionErrors, subscriptionLoading, subscriptions, t],
  )

  return (
    <Page>
      <PageHeader
        description={page.description}
        count={canRead && !page.previous && !page.next && !loading && !loadFailed ? data.length : undefined}
        actions={
          <>
            <Button
              onClick={() => openEditor()}
              disabled={!canManageAction || !canManageDestinations || (!page.legacy && !changes?.create)}
            >
              <RiAddLine className="size-4" aria-hidden />
              <span>{t("Add Event Destination")}</span>
            </Button>
            {(canRead || canReadModules) && (
              <Button variant="outline" onClick={loadData} disabled={loading}>
                <RiRefreshLine className="size-4" aria-hidden />
                <span>{loading ? t("Refreshing…") : t("Refresh")}</span>
              </Button>
            )}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Event Destinations")}</h1>
      </PageHeader>

      {page.legacy && notifyEnabled === false ? (
        <Alert>
          <AlertTitle>{t("Notify is disabled")}</AlertTitle>
          <AlertDescription>{t("Enable notify in Settings before managing event destinations.")}</AlertDescription>
        </Alert>
      ) : null}

      {canRead && notifyFailed ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Notify status unavailable")}</AlertTitle>
          <AlertDescription>
            {t("Unable to verify whether notify is enabled. Refresh before making changes.")}
          </AlertDescription>
        </Alert>
      ) : null}

      {loadFailed ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Load Failed")}</AlertTitle>
          <AlertDescription>
            {data.length > 0 ? t("Previously loaded values may be stale.") : t("Refresh to try again.")}
          </AlertDescription>
        </Alert>
      ) : null}

      {!canRead ? (
        <p role="status" className="border p-4 text-sm text-muted-foreground">
          {t("You do not have permission to list targets.")}
        </p>
      ) : data.length > 0 || !loadFailed ? (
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
          table={table}
          isLoading={loading && data.length === 0}
          emptyTitle={searchTerm.trim() ? t("No results found") : t("No Destinations")}
          emptyDescription={
            searchTerm.trim() || !canManageAction
              ? undefined
              : t("Create an event destination to forward notifications.")
          }
          caption={t("Event Destinations")}
          expandedRowId={expandedRowId}
          renderExpandedRow={renderExpandedRow}
        />
      ) : null}

      {page.server && <CursorPagination {...page} />}

      {page.form && (
        <EventsTargetNewForm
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
