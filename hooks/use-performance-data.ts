"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { PAGE_ANY_ACTION } from "@/lib/console-permissions"
import { useSystem } from "@/hooks/use-system"
import { failedStatus, mergeStatus, type RunningStatus, type StatusSection } from "@/lib/admin-status"
import { scheduleMicrotask } from "@/lib/schedule-microtask"

const checks = PAGE_ANY_ACTION["/status"].map((action) => ({
  action,
}))

export function usePerformanceData() {
  const { getRunningStatus } = useSystem()
  const { canAction, mayReadDataUsage, hasPendingChecks, hasFetchedPolicy } = usePermissions()
  // Legacy admin discovery can finish first. Its initial policy load invalidates earlier checks.
  useActionChecks(hasFetchedPolicy ? checks : [])
  const system = hasFetchedPolicy && canAction("admin:ServerInfo")
  const usage = hasFetchedPolicy && mayReadDataUsage()
  const storage = hasFetchedPolicy && canAction("admin:StorageInfo")
  const resolving = !hasFetchedPolicy || hasPendingChecks("/status")
  // Wait for the permission batch before selecting a single projection. Drop old data on a scope change.
  const scope = useMemo(() => {
    const sections: StatusSection[] = []
    if (system) sections.push("system")
    if (usage) sections.push("usage")
    if (storage) sections.push("storage")
    return { sections, getRunningStatus, resolving }
  }, [getRunningStatus, system, usage, storage, resolving])
  const [snapshot, setSnapshot] = useState<RunningStatus & { scope: typeof scope }>()
  const [pending, setPending] = useState(true)
  const current = snapshot?.scope === scope ? snapshot : undefined
  const controller = useRef<AbortController | null>(null)

  const refetch = useCallback(async () => {
    if (controller.current || scope.resolving) return
    const request = new AbortController()
    controller.current = request
    const timer = window.setTimeout(() => request.abort(), 15_000)
    setPending(true)
    try {
      const next = scope.sections.length
        ? await scope
            .getRunningStatus(scope.sections, request.signal)
            .catch((error) => failedStatus(scope.sections, error))
        : {}
      if (controller.current !== request) return
      setSnapshot((last) => ({ scope, ...mergeStatus(next, last?.scope === scope ? last : undefined) }))
    } finally {
      window.clearTimeout(timer)
      if (controller.current === request) {
        controller.current = null
        setPending(false)
      }
    }
  }, [scope])

  useEffect(() => {
    let cancelled = false
    scheduleMicrotask(() => {
      if (!cancelled) void refetch()
    })
    const refreshVisible = () => {
      if (document.visibilityState === "visible") void refetch()
    }
    const interval = window.setInterval(refreshVisible, 60_000)
    document.addEventListener("visibilitychange", refreshVisible)
    return () => {
      cancelled = true
      controller.current?.abort()
      controller.current = null
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", refreshVisible)
    }
  }, [refetch])

  return { ...current, loading: !current, refreshing: !current || pending, refetch }
}
