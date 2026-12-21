"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { useSystem } from "@/hooks/use-system"
import {
  hasUsageSnapshot,
  normalizeDataUsageInfo,
  normalizeStorageInfo,
  normalizeSystemInfo,
  type DataUsageInfo,
  type StorageInfo,
  type SystemInfo,
} from "@/lib/performance-data"
import { scheduleMicrotask } from "@/lib/schedule-microtask"

const checks = ["admin:ServerInfo", "admin:DataUsageInfo", "s3:ListBucket", "admin:StorageInfo"].map((action) => ({
  action,
}))

type Observation<T> = {
  value?: T
  updatedAt?: Date
  error?: "denied" | "failed"
}

async function observe<T>(read: () => Promise<T | undefined>): Promise<Observation<T>> {
  try {
    const value = await read()
    if (value !== undefined) return { value, updatedAt: new Date() }
  } catch (error) {
    const status = (error as { status?: number } | null)?.status
    // An authorization failure invalidates even the previous observation.
    if (status === 401 || status === 403) return { error: "denied" }
  }
  return { error: "failed" }
}

type Snapshot = {
  system?: Observation<SystemInfo>
  usage?: Observation<DataUsageInfo>
  storage?: Observation<StorageInfo>
}

export function usePerformanceData() {
  const { getSystemInfo, getDataUsageInfo, getStorageInfo } = useSystem()
  const { canAction } = usePermissions()
  useActionChecks(checks)
  const system = canAction("admin:ServerInfo")
  const usage = canAction("admin:DataUsageInfo") || canAction("s3:ListBucket")
  const storage = canAction("admin:StorageInfo")
  // Each API client is scoped to a session. Permission changes also discard old data synchronously.
  const scope = useMemo(
    () => ({
      system: system ? getSystemInfo : null,
      usage: usage ? getDataUsageInfo : null,
      storage: storage ? getStorageInfo : null,
    }),
    [getDataUsageInfo, getStorageInfo, getSystemInfo, system, usage, storage],
  )
  const [snapshot, setSnapshot] = useState<Snapshot & { scope: typeof scope }>()
  const [pending, setPending] = useState(true)
  const current = snapshot?.scope === scope ? snapshot : undefined
  const controller = useRef<AbortController | null>(null)

  const refetch = useCallback(async () => {
    if (controller.current) return
    const request = new AbortController()
    controller.current = request
    const timer = window.setTimeout(() => request.abort(), 15_000)
    setPending(true)
    const { system: readSystem, usage: readUsage, storage: readStorage } = scope
    try {
      const [system, usage, storage] = await Promise.all([
        readSystem &&
          observe(async () => {
            const data = normalizeSystemInfo(
              await readSystem(request.signal, { includeInventory: true, suppress403Redirect: true }),
            )
            return data.inventory || data.buckets || data.objects || data.servers || data.backend ? data : undefined
          }),
        readUsage &&
          observe(async () => {
            const data = normalizeDataUsageInfo(await readUsage(request.signal))
            return hasUsageSnapshot(data) ? data : undefined
          }),
        readStorage &&
          observe(async () => {
            const data = normalizeStorageInfo(await readStorage(request.signal))
            return data.backend && Object.values(data.backend).some((item) => item !== undefined) ? data : undefined
          }),
      ])
      if (controller.current !== request) return
      setSnapshot((last) => {
        const previous = last?.scope === scope ? last : undefined
        return {
          scope,
          system: keepLastGood(system, previous?.system),
          usage: keepLastGood(usage, previous?.usage),
          storage: keepLastGood(storage, previous?.storage),
        }
      })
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

function keepLastGood<T>(next: Observation<T> | null, previous?: Observation<T>) {
  return next?.error === "failed" ? { ...previous, ...next } : (next ?? undefined)
}
