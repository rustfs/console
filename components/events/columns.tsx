"use client"

import { RiDeleteBin7Line, RiEditLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { TYPE_BADGE_CLASSES, getDisplayEvents, type NotificationItem } from "@/lib/events"
import type { ColumnDef } from "@tanstack/react-table"
import type { TFunction } from "i18next"

export function getEventsColumns(
  t: TFunction,
  onEdit: ((row: NotificationItem) => void) | undefined,
  onDelete: ((row: NotificationItem) => void) | undefined,
  exactEvents = false,
): ColumnDef<NotificationItem>[] {
  return [
    {
      id: "sourceId",
      header: () => t("Rule ID"),
      cell: ({ row }) => (
        <span className="break-all font-medium">{row.original.sourceId || t("Unnamed subscription")}</span>
      ),
      meta: { maxWidth: "12rem" },
    },
    {
      id: "type",
      header: () => t("Type"),
      cell: ({ row }) => <Badge className={TYPE_BADGE_CLASSES[row.original.type] ?? ""}>{row.original.type}</Badge>,
      meta: { maxWidth: "7rem" },
    },
    {
      id: "arn",
      header: () => t("ARN"),
      cell: ({ row }) => <span className="whitespace-normal break-all font-mono text-xs">{row.original.arn}</span>,
      meta: { minWidth: "10rem", maxWidth: "180px" },
    },
    {
      id: "events",
      header: () => t("Events"),
      cell: ({ row }) => (
        <div className="flex flex-wrap gap-1">
          {getDisplayEvents(row.original.events, exactEvents).map((event) => (
            <Badge
              key={event}
              variant="secondary"
              className={exactEvents ? "max-w-full whitespace-normal break-all" : undefined}
            >
              {event}
            </Badge>
          ))}
        </div>
      ),
      meta: { maxWidth: "13rem" },
    },
    {
      id: "prefix",
      header: () => t("Prefix"),
      cell: ({ row }) => <span>{row.original.prefix ?? "-"}</span>,
      meta: { maxWidth: "9rem" },
    },
    {
      id: "suffix",
      header: () => t("Suffix"),
      cell: ({ row }) => <span>{row.original.suffix ?? "-"}</span>,
      meta: { maxWidth: "9rem" },
    },
    {
      id: "actions",
      header: () => t("Actions"),
      enableSorting: false,
      meta: { maxWidth: "12rem" },
      cell: ({ row }) => (
        <div className="flex items-center gap-2">
          {!row.original.readOnly ? (
            <>
              {onEdit && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-2"
                  disabled={!row.original.sourceId}
                  aria-label={`${t("Edit Event Subscription")} ${row.original.sourceId ?? t("Unnamed subscription")}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onEdit(row.original)
                  }}
                >
                  <RiEditLine className="size-4" aria-hidden />
                  <span>{t("Edit")}</span>
                </Button>
              )}
              {onDelete && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="gap-2"
                  disabled={!row.original.sourceId}
                  aria-label={`${t("Delete Event Subscription")} ${row.original.sourceId ?? t("Unnamed subscription")}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onDelete(row.original)
                  }}
                >
                  <RiDeleteBin7Line className="size-4" aria-hidden />
                  <span>{t("Delete")}</span>
                </Button>
              )}
            </>
          ) : null}
        </div>
      ),
    },
  ]
}
