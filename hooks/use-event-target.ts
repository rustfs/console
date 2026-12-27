"use client"

import { useCallback, useMemo } from "react"
import type { TargetSummary } from "@/lib/event-target-api"
import { useAdmin, useApi } from "@/contexts/api-context"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { usePermissions } from "@/hooks/use-permissions"
import type { DirectoryQuery } from "@/lib/admin-directory"
import { buildEventTargetSubscriptionsPath, subscriptionRows } from "@/lib/event-target-api"

export function useEventTarget() {
  const api = useApi()

  const getEventsTargetList = useCallback(async () => {
    return api.get("/target/list", { suppress403Redirect: true }) as Promise<{
      notify_enabled?: unknown
      notification_endpoints?: TargetSummary[]
    }>
  }, [api])

  const updateEventTarget = useCallback(
    async (targetType: string, targetName: string, targetData: Record<string, unknown>) => {
      return api.put(`/target/${encodeURIComponent(targetType)}/${encodeURIComponent(targetName)}`, targetData)
    },
    [api],
  )

  const deleteEventTarget = useCallback(
    async (targetType: string, targetName: string) => {
      return api.delete(`/target/${encodeURIComponent(targetType)}/${encodeURIComponent(targetName)}/reset`)
    },
    [api],
  )

  const getEventTargetArnList = useCallback(async () => {
    return api.get("/target/arns")
  }, [api])

  return {
    getEventsTargetList,
    updateEventTarget,
    deleteEventTarget,
    getEventTargetArnList,
  }
}

export function useTargetSubscriptions(service: string, target: string) {
  const admin = useAdmin()
  const api = useApi()
  const { checkAction } = usePermissions()
  const read = useMemo(() => {
    const list = admin.listTargetSubscriptions(service, target)
    return async (query: DirectoryQuery, signal: AbortSignal) => {
      if (!(await checkAction("admin:GetBucketTarget"))) throw new Error("Access denied")
      signal.throwIfAborted()
      const page = await list(query, signal)
      if (page) return page
      const rows = await api.get(buildEventTargetSubscriptionsPath(service, target), {
        signal,
        suppress403Redirect: true,
      })
      return { server: false, rows: subscriptionRows(rows) }
    }
  }, [admin, api, checkAction, service, target])
  return useDirectoryPage(read, { enabled: true, search: "" })
}
