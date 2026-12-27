"use client"

import { useCallback, useState } from "react"
import type { TargetChanges } from "@/lib/admin-targets"
import { EVENT_TARGET_TYPE_OPTIONS } from "@/lib/events-target-config"
import type { ColumnDef } from "@tanstack/react-table"
import { useTranslation } from "react-i18next"
import { useAdmin } from "@/contexts/api-context"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { Badge } from "@/components/ui/badge"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import type { TargetSummary } from "@/lib/event-target-api"

const checks = [
  { action: "admin:GetBucketTarget" },
  { action: "admin:SetBucketTarget" },
  { action: "admin:ServerInfo" },
]

export function useTargetAccess(path: "/audit-target" | "/events-target") {
  const { canAction, hasFetchedPolicy, hasPendingChecks } = usePermissions()
  useActionChecks(hasFetchedPolicy ? checks : [])
  return {
    canRead: hasFetchedPolicy && canAction("admin:GetBucketTarget"),
    canManageAction: hasFetchedPolicy && canAction("admin:SetBucketTarget"),
    canReadModules: hasFetchedPolicy && canAction("admin:ServerInfo"),
    pending: !hasFetchedPolicy || hasPendingChecks(path) || hasPendingChecks("/settings"),
  }
}

export type TargetAccess = ReturnType<typeof useTargetAccess>

export function useTargetPage(
  method: "listAuditTargets" | "listNotificationTargets",
  access: TargetAccess,
  search: string,
) {
  const { t } = useTranslation()
  const admin = useAdmin()
  const { canRead, canManageAction } = access
  const read = useCallback(
    (query: Parameters<(typeof admin)[typeof method]>[0], signal: AbortSignal) =>
      admin[method](query, signal, { canRead, canManageAction }),
    [admin, method, canRead, canManageAction],
  )
  const enabled = canRead || canManageAction
  const page = useDirectoryPage(read, { enabled, search })
  const legacy = !enabled || page.legacy
  const changes = page.metadata?.changes
  const [editor, setEditor] = useState<{ legacy: boolean; changes?: TargetChanges; target?: TargetSummary }>()
  // Bind an open form to the exact page that supplied its protocol and revision.
  const form = editor && editor.legacy === legacy && editor.changes === changes ? editor : undefined
  const openEditor = useCallback((target?: TargetSummary) => setEditor({ legacy, changes, target }), [changes, legacy])
  const moduleLabel = method === "listAuditTargets" ? t("Audit") : t("Notify")
  const state = page.metadata
  const label =
    state?.state === "AVAILABLE"
      ? state.enabled
        ? t("Enabled")
        : t("Disabled")
      : state?.state === "PERMISSION_DENIED"
        ? t("Access Denied")
        : t("Unavailable")
  return {
    ...page,
    legacy,
    changes,
    openEditor,
    form,
    closeEditor: () => setEditor(undefined),
    description: state ? [...(changes ? [] : [t("Read-only")]), moduleLabel, label].join(" · ") : undefined,
    searchLabel: legacy ? t("Search by target name or type") : t("Search"),
  }
}

export function canEditTarget(row: TargetSummary) {
  return (
    !!row.etag &&
    row.source === "config" &&
    row.status !== "error" &&
    EVENT_TARGET_TYPE_OPTIONS.some(({ value }) => value.toLowerCase() === row.service)
  )
}

export function targetSummaryColumns(
  t: (key: string) => string,
  enabled: boolean | undefined,
): ColumnDef<TargetSummary>[] {
  const state = (value?: string) => {
    switch (value) {
      case "online":
        return t("Online")
      case "offline":
        return t("Offline")
      case "enable":
        return t("Enabled")
      case "disable":
      case "disabled":
        return t("Disabled")
      case "error":
        return t("Error")
      default:
        return t("Unknown")
    }
  }
  const reasons: Record<string, string> = {
    authentication_failed: t("Authentication failed"),
    configuration_invalid: t("Invalid configuration"),
    connection_refused: t("Connection refused"),
    disabled: t("Disabled"),
    dns_failure: t("DNS lookup failed"),
    health_check_failed: t("Health check failed"),
    initialization_failed: t("Initialization failed"),
    not_loaded_in_runtime: t("Not loaded in the runtime"),
    reachable: t("Reachable"),
    request_failed: t("Request failed"),
    timed_out: t("Timed out"),
    tls_failure: t("TLS connection failed"),
    unreachable: t("Unreachable"),
  }
  const sources: Record<string, string> = {
    config: t("Configuration"),
    env: t("Environment"),
    mixed: t("Mixed"),
    runtime: t("Runtime"),
  }
  return [
    {
      accessorKey: "source",
      header: () => t("Source"),
      cell: ({ row }) => {
        const source = row.original.source
        return (
          <Badge variant={source === "config" ? "secondary" : "outline"}>
            {source && Object.hasOwn(sources, source) ? sources[source] : t("Unknown")}
          </Badge>
        )
      },
    },
    {
      accessorKey: "status",
      header: () => t("Status"),
      cell: ({ row }) => (
        <Badge variant={enabled !== false && row.original.status === "online" ? "secondary" : "outline"}>
          {enabled === false ? t("Module disabled") : state(row.original.status)}
        </Badge>
      ),
    },
    {
      accessorKey: "health_state",
      header: () => t("Health"),
      cell: ({ row }) => {
        const { health_state: health, health_reason: reason } = row.original
        if (enabled === false) return "—"
        return (
          <div className="space-y-1">
            <span
              className={
                health === "online"
                  ? "text-success"
                  : health === "offline" || health === "error"
                    ? "text-warning"
                    : undefined
              }
            >
              {state(health)}
            </span>
            {reason && Object.hasOwn(reasons, reason) && (
              <p className="text-xs text-muted-foreground">{reasons[reason]}</p>
            )}
          </div>
        )
      },
    },
  ]
}
