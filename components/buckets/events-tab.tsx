"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiEditLine, RiRefreshLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { EventsNewForm } from "@/components/events/new-form"
import { EventsEditForm } from "@/components/events/edit-form"
import { getEventsColumns } from "@/components/events/columns"
import { NotificationSummary } from "@/components/events/notification-summary"
import { useAdmin } from "@/contexts/api-context"
import { useResource } from "@/hooks/use-resource"

import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import {
  getDisplayEvents,
  getNotificationType,
  TYPE_BADGE_CLASSES,
  type NotificationFormValue,
  type NotificationItem,
} from "@/lib/events"

const emptyRows: NotificationItem[] = []

interface BucketEventsTabProps {
  bucketName: string
  hideTitle?: boolean
  renderHeader?: (actions: React.ReactNode) => React.ReactNode
}

export function BucketEventsTab({ bucketName, hideTitle = false, renderHeader }: BucketEventsTabProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { getBucketNotifications, saveBucketNotificationRule, removeBucketNotificationRule } = useAdmin()
  const read = React.useCallback(
    (signal: AbortSignal) => getBucketNotifications(bucketName, signal),
    [bucketName, getBucketNotifications],
  )
  const snapshot = useResource(read)
  const replaceSnapshot = snapshot.replace
  const view = snapshot.data
  const canEditEvents = view?.rules.canEdit === true
  const loading = snapshot.loading
  const data = view?.rules.data ?? emptyRows
  const [mutatingId, setMutatingId] = React.useState<string | null>(null)
  const [newFormOpen, setNewFormOpen] = React.useState(false)
  const [editing, setEditing] = React.useState<NotificationItem | null>(null)
  const [formEtag, setFormEtag] = React.useState<string>()
  const [loadingTargets, setLoadingTargets] = React.useState(false)

  const canManageBucketEvents = canEditEvents && !loading && !loadingTargets && !mutatingId
  const canSave = canManageBucketEvents && view?.canSaveRule === true
  const canRemove = canManageBucketEvents && view?.canRemoveRule === true
  const targets = view?.targets.data

  const moreTargets =
    view?.nextTargets && targets?.nextPageToken
      ? async () => {
          const token = targets.nextPageToken
          if (loadingTargets || mutatingId || !token || !view.nextTargets) return
          setLoadingTargets(true)
          try {
            const page = await view.nextTargets(token)
            const names = new Set(targets.rows.map((target) => target.name))
            if (page.rows.some((target) => names.has(target.name))) throw new Error("Invalid notification cursor")
            replaceSnapshot({
              ...view,
              targets: { state: "AVAILABLE", data: { ...page, rows: [...targets.rows, ...page.rows] } },
            })
          } catch (error) {
            if ((error as { status?: number })?.status === 403)
              replaceSnapshot({ ...view, targets: { state: "PERMISSION_DENIED", data: undefined } })
            throw error
          } finally {
            setLoadingTargets(false)
          }
        }
      : undefined

  const saveRule = async (value: NotificationFormValue) => {
    if (!view || !canSave || !formEtag) throw new Error(t("Configuration changed. Refresh and try again."))
    const targetType = editing?.arn === value.target ? editing.type : getNotificationType(value.target)
    const kind = targetType === "SQS" ? "QUEUE" : targetType === "Lambda" ? "LAMBDA" : "TOPIC"
    setMutatingId(editing?.id ?? "new")
    try {
      const updated = await saveBucketNotificationRule(bucketName, {
        intent: editing ? "UPDATE" : "CREATE",
        ruleId: editing?.sourceId,
        rule: { ...value, kind },
        etag: formEtag,
      })
      replaceSnapshot({ ...view, ...updated })
    } catch (error) {
      const rejected = error as { status?: number; reason?: string }
      if (rejected.status === 409 && rejected.reason === "ETAG_MISMATCH")
        throw new Error(t("Configuration changed. Refresh and try again."), { cause: error })
      throw error
    } finally {
      setMutatingId(null)
    }
  }

  const handleRowDelete = React.useCallback(
    (row: NotificationItem) => {
      if (!canRemove || row.readOnly) return
      if (!row.sourceId) {
        message.error(t("This subscription has no stable ID. Refresh before deleting it."))
        return
      }

      dialog.warning({
        title: t("Confirm Delete"),
        content: `${t("Are you sure you want to delete this notification configuration?")} ${row.sourceId} · ${bucketName}`,
        positiveText: t("Delete Event Subscription"),
        negativeText: t("Cancel"),
        onPositiveClick: async () => {
          if (mutatingId) return
          setMutatingId(row.sourceId ?? row.id)
          try {
            if (!view) return
            if (!view.rules.etag || !row.sourceId) throw new Error(t("Configuration changed. Refresh and try again."))
            const updated = await removeBucketNotificationRule(bucketName, {
              ruleId: row.sourceId,
              etag: view.rules.etag,
            })
            replaceSnapshot({ ...view, ...updated })
            message.success(t("Delete Success"))
          } catch (error) {
            message.error(`${t("Delete Failed")}: ${(error as Error).message ?? error}`)
          } finally {
            setMutatingId(null)
          }
        },
      })
    },
    [bucketName, canRemove, dialog, message, mutatingId, removeBucketNotificationRule, replaceSnapshot, t, view],
  )

  const handleRowEdit = React.useCallback(
    (row: NotificationItem) => {
      if (!canSave || row.readOnly) return
      if (!row.sourceId) {
        message.error(t("Configuration changed. Refresh and try again."))
        return
      }

      setFormEtag(view?.rules.etag)
      setEditing(row)
    },
    [canSave, message, t, view?.rules.etag],
  )

  const columns = React.useMemo(() => {
    const columns = getEventsColumns(
      t,
      canSave ? handleRowEdit : undefined,
      canRemove ? handleRowDelete : undefined,
      !!view,
    )
    return view && !view.canSaveRule && !view.canRemoveRule
      ? columns.filter((column) => column.id !== "actions")
      : columns
  }, [canRemove, canSave, handleRowDelete, handleRowEdit, t, view])

  const { table } = useDataTable<NotificationItem>({
    data,
    columns,
    getRowId: (row) => row.id,
  })

  const actions = (
    <>
      {canEditEvents && view?.canSaveRule ? (
        <Button
          onClick={() => {
            setFormEtag(view?.rules.etag)
            setNewFormOpen(true)
          }}
          disabled={!canSave || (!targets?.rows.length && !moreTargets)}
        >
          <RiAddLine className="size-4" aria-hidden />
          <span>{t("Add Event Subscription")}</span>
        </Button>
      ) : null}
      <Button variant="outline" onClick={snapshot.reload} disabled={loading || mutatingId !== null}>
        <RiRefreshLine className="size-4" aria-hidden />
        <span>{t("Refresh")}</span>
      </Button>
    </>
  )

  const header = (
    <>
      {renderHeader ? (
        renderHeader(actions)
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {hideTitle ? null : <h2 className="text-lg font-medium">{t("Events")}</h2>}
          <div className="grid w-full gap-2 sm:ms-auto sm:flex sm:w-auto">{actions}</div>
        </div>
      )}

      {view && <NotificationSummary key={bucketName} snapshot={view} loadMore={moreTargets} loading={loadingTargets} />}
    </>
  )
  if (!view?.rules.data && view?.rules.state !== "NOT_CONFIGURED") {
    return (
      <div className="flex flex-col gap-4">
        {header}
        {loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("Loading")}
          </p>
        ) : !view ? (
          <Alert variant="destructive">
            <AlertTitle>{t("Event subscriptions unavailable")}</AlertTitle>
            <AlertDescription>
              {t((snapshot.error as { status?: number })?.status === 403 ? "Access Denied" : "Refresh to try again.")}
            </AlertDescription>
          </Alert>
        ) : null}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-4">
      {header}
      <div className="hidden md:block">
        <DataTable table={table} isLoading={loading} emptyTitle={t("No event subscriptions")} emptyDescription="" />
      </div>

      <div className="space-y-3 md:hidden" aria-live="polite">
        {loading && data.length === 0 ? (
          <div className="border p-4 text-sm text-muted-foreground">{t("Loading")}</div>
        ) : data.length === 0 ? (
          <div className="border p-4">
            <p className="text-sm font-medium">{t("No event subscriptions")}</p>
          </div>
        ) : (
          data.map((item) => (
            <article key={item.id} className="space-y-4 border p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="break-all text-sm font-medium">{item.sourceId ?? t("Unnamed subscription")}</h3>
                  <p className="mt-1 break-all text-xs text-muted-foreground">{item.arn}</p>
                </div>
                <Badge className={TYPE_BADGE_CLASSES[item.type] ?? ""}>{item.type}</Badge>
              </div>
              <div className="flex flex-wrap gap-1">
                {getDisplayEvents(item.events, !!view).map((event) => (
                  <Badge
                    key={event}
                    variant="secondary"
                    className={view ? "max-w-full whitespace-normal break-all" : undefined}
                  >
                    {event}
                  </Badge>
                ))}
              </div>
              {item.prefix || item.suffix ? (
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <dt className="text-xs text-muted-foreground">{t("Prefix")}</dt>
                    <dd className="break-all">{item.prefix || "-"}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t("Suffix")}</dt>
                    <dd className="break-all">{item.suffix || "-"}</dd>
                  </div>
                </dl>
              ) : null}
              {canEditEvents && !item.readOnly ? (
                <div className="space-y-2">
                  {view?.canSaveRule && (
                    <Button
                      variant="outline"
                      className="min-h-11 w-full whitespace-normal break-all"
                      onClick={() => handleRowEdit(item)}
                      disabled={!canSave || !item.sourceId}
                    >
                      <RiEditLine className="size-4" aria-hidden />
                      {`${t("Edit")}: ${item.sourceId ?? t("Unnamed subscription")}`}
                    </Button>
                  )}
                  {view?.canRemoveRule && (
                    <Button
                      variant="outline"
                      className="min-h-11 w-full whitespace-normal break-all"
                      onClick={() => handleRowDelete(item)}
                      disabled={!canRemove || !item.sourceId}
                    >
                      {`${t("Delete Event Subscription")}: ${item.sourceId ?? t("Unnamed subscription")}`}
                    </Button>
                  )}
                </div>
              ) : null}
            </article>
          ))
        )}
      </div>

      {view?.canSaveRule && view.rules.canEdit ? (
        <>
          <EventsNewForm
            open={newFormOpen}
            onOpenChange={setNewFormOpen}
            bucketName={bucketName}
            disabled={!canSave || view?.targets.state === "PERMISSION_DENIED"}
            native={{ arns: targets?.rows.map(({ arn }) => arn) ?? [], loadMore: moreTargets, save: saveRule }}
          />

          <EventsEditForm
            open={editing !== null}
            onOpenChange={(nextOpen) => {
              if (!nextOpen) setEditing(null)
            }}
            bucketName={bucketName}
            subscription={editing}
            disabled={!canSave}
            native={{ arns: targets?.rows.map(({ arn }) => arn) ?? [], loadMore: moreTargets, save: saveRule }}
          />
        </>
      ) : null}
    </div>
  )
}
