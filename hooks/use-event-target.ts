"use client"

import { useCallback } from "react"
import type { TargetSummary } from "@/lib/event-target-api"
import { useApi } from "@/contexts/api-context"
import { buildEventTargetSubscriptionsPath } from "@/lib/event-target-api"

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

  const getEventTargetSubscriptions = useCallback(
    async (service: string, targetName: string) => {
      return api.get(buildEventTargetSubscriptionsPath(service, targetName), { suppress403Redirect: true }) as Promise<
        Array<{
          bucket: string
          id?: string
          events: string[]
          prefix?: string
          suffix?: string
        }>
      >
    },
    [api],
  )

  return {
    getEventsTargetList,
    updateEventTarget,
    deleteEventTarget,
    getEventTargetArnList,
    getEventTargetSubscriptions,
  }
}
