"use client"

import * as React from "react"
import { useCallback, useEffect, useState } from "react"
import { useSystem } from "@/hooks/use-system"
import { scheduleMicrotask } from "@/lib/schedule-microtask"
import {
  hasUsageSnapshot,
  isReplacementRecoveryUnavailableError,
  normalizeClusterDiagnostics,
  normalizeDataUsageInfo,
  normalizeMetricsInfo,
  normalizeReplacementRecovery,
  normalizeStorageInfo,
  normalizeSystemInfo,
  type ClusterDiagnostics,
  type DataUsageInfo,
  type MetricsInfo,
  type ReplacementRecoveryStatus,
  type StorageInfo,
  type SystemInfo,
} from "@/lib/performance-data"

export type {
  ClusterDiagnostics,
  DataUsageInfo,
  MetricsInfo,
  ReplacementRecoveryStatus,
  ServerInfo,
  StorageInfo,
  SystemInfo,
} from "@/lib/performance-data"

export type PerformanceDataSource = "system" | "usage" | "storage" | "metrics" | "diagnostics" | "replacementRecovery"
export type PerformanceSourceErrors = Partial<Record<PerformanceDataSource, string>>

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function hasSystemSnapshot(value: SystemInfo) {
  return Boolean(value.inventory || value.buckets || value.objects || value.servers || value.backend)
}

function hasStorageSnapshot(value: StorageInfo) {
  return Boolean(value.backend && Object.values(value.backend).some((item) => item !== undefined))
}

function hasMetricsSnapshot(value: MetricsInfo) {
  return value.clusterScanner !== undefined || value.aggregated?.scanner !== undefined
}

export function usePerformanceData() {
  const {
    getSystemInfo,
    getDataUsageInfo,
    getStorageInfo,
    getSystemMetrics,
    getClusterSnapshot,
    getReplacementRecovery,
  } = useSystem()

  const [metricsInfo, setMetricsInfo] = useState<MetricsInfo>({})
  const [systemInfo, setSystemInfo] = useState<SystemInfo>({})
  const [datausageinfo, setDatausageinfo] = useState<DataUsageInfo>({})
  const [storageinfo, setStorageinfo] = useState<StorageInfo>({})
  const [diagnosticsInfo, setDiagnosticsInfo] = useState<ClusterDiagnostics | undefined>()
  const [replacementRecoveryInfo, setReplacementRecoveryInfo] = useState<ReplacementRecoveryStatus | undefined>()
  const [hasLoaded, setHasLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [sourceErrors, setSourceErrors] = useState<PerformanceSourceErrors>({})
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null)
  const [recoveryError, setRecoveryError] = useState<string | null>(null)
  const [recoverySettled, setRecoverySettled] = useState(false)
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null)
  const [metricsUpdatedAt, setMetricsUpdatedAt] = useState<Date | null>(null)
  const [usageUpdatedAt, setUsageUpdatedAt] = useState<Date | null>(null)
  const mountedRef = React.useRef(false)
  const refetchingRef = React.useRef(false)
  const requestVersionRef = React.useRef(0)
  const hasSystemDataRef = React.useRef(false)
  const abortControllerRef = React.useRef<AbortController | null>(null)
  const diagnosticsAbortControllerRef = React.useRef<AbortController | null>(null)
  const recoveryAbortControllerRef = React.useRef<AbortController | null>(null)

  const refreshDiagnostics = useCallback(
    async (path: string, requestVersion: number) => {
      diagnosticsAbortControllerRef.current?.abort()
      const controller = new AbortController()
      let timedOut = false
      const timeout = window.setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 5_000)
      diagnosticsAbortControllerRef.current = controller

      try {
        const diagnostics = normalizeClusterDiagnostics(await getClusterSnapshot(path, controller.signal))
        if (!mountedRef.current || requestVersion !== requestVersionRef.current) return
        if (diagnostics) {
          setDiagnosticsInfo(diagnostics)
          setDiagnosticsError(null)
        } else {
          setDiagnosticsError("Cluster diagnostics are unavailable.")
        }
      } catch (diagnosticsRequestError) {
        if (!mountedRef.current || requestVersion !== requestVersionRef.current) return
        setDiagnosticsError(
          timedOut ? "Cluster diagnostics timed out." : getErrorMessage(diagnosticsRequestError, "Get Data Failed"),
        )
      } finally {
        window.clearTimeout(timeout)
        if (diagnosticsAbortControllerRef.current === controller) {
          diagnosticsAbortControllerRef.current = null
        }
      }
    },
    [getClusterSnapshot],
  )

  const refreshReplacementRecovery = useCallback(
    async (requestVersion: number) => {
      recoveryAbortControllerRef.current?.abort()
      const controller = new AbortController()
      let timedOut = false
      // Peer recovery probes can consume the server's 5s budget before the partial proof is returned.
      const timeout = window.setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 15_000)
      recoveryAbortControllerRef.current = controller

      try {
        const recovery = normalizeReplacementRecovery(await getReplacementRecovery(controller.signal))
        if (!mountedRef.current || requestVersion !== requestVersionRef.current) return
        if (recovery) {
          setReplacementRecoveryInfo(recovery)
          setRecoveryError(null)
        } else {
          setRecoveryError("Replacement recovery status is unavailable.")
        }
      } catch (recoveryRequestError) {
        if (!mountedRef.current || requestVersion !== requestVersionRef.current) return
        if (isReplacementRecoveryUnavailableError(recoveryRequestError)) {
          // The endpoint requires admin:Heal and older servers do not expose it. Treat those
          // responses as unavailable instead of a source failure banner.
          setReplacementRecoveryInfo(undefined)
          setRecoveryError(null)
        } else {
          setRecoveryError(
            timedOut ? "Replacement recovery timed out." : getErrorMessage(recoveryRequestError, "Get Data Failed"),
          )
        }
      } finally {
        window.clearTimeout(timeout)
        if (recoveryAbortControllerRef.current === controller) {
          recoveryAbortControllerRef.current = null
        }
        if (mountedRef.current && requestVersion === requestVersionRef.current) {
          setRecoverySettled(true)
        }
      }
    },
    [getReplacementRecovery],
  )

  const refetch = useCallback(async () => {
    if (!mountedRef.current || refetchingRef.current) return
    const requestVersion = ++requestVersionRef.current
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 15_000)
    abortControllerRef.current = controller
    refetchingRef.current = true
    setRefreshing(true)
    try {
      const [systemResult, usageResult, storageResult, metricsResult] = await Promise.allSettled([
        getSystemInfo(controller.signal, { includeInventory: true }),
        getDataUsageInfo(controller.signal),
        getStorageInfo(controller.signal),
        getSystemMetrics(controller.signal),
      ])
      if (!mountedRef.current || requestVersion !== requestVersionRef.current) return

      const nextSourceErrors: PerformanceSourceErrors = {}
      let systemRefreshed = false
      let optionalSourceRefreshed = false
      let diagnosticsPath: string | undefined

      if (systemResult.status === "fulfilled") {
        const normalized = normalizeSystemInfo(systemResult.value)
        if (hasSystemSnapshot(normalized)) {
          setSystemInfo(normalized)
          hasSystemDataRef.current = true
          systemRefreshed = true
          diagnosticsPath = normalized.adminDiscovery?.clusterSnapshot
        } else {
          nextSourceErrors.system = "Get Data Failed"
        }
      } else {
        nextSourceErrors.system = getErrorMessage(systemResult.reason, "Get Data Failed")
      }

      if (usageResult.status === "fulfilled" && usageResult.value !== undefined) {
        const normalized = normalizeDataUsageInfo(usageResult.value)
        if (hasUsageSnapshot(normalized)) {
          setDatausageinfo(normalized)
          setUsageUpdatedAt(new Date())
          optionalSourceRefreshed = true
        } else {
          nextSourceErrors.usage = "Get Data Failed"
        }
      } else {
        nextSourceErrors.usage =
          usageResult.status === "rejected"
            ? getErrorMessage(usageResult.reason, "Get Data Failed")
            : "Storage usage is unavailable for this account."
      }

      if (storageResult.status === "fulfilled") {
        const normalized = normalizeStorageInfo(storageResult.value)
        if (hasStorageSnapshot(normalized)) {
          setStorageinfo(normalized)
          optionalSourceRefreshed = true
        } else {
          nextSourceErrors.storage = "Get Data Failed"
        }
      } else {
        nextSourceErrors.storage = getErrorMessage(storageResult.reason, "Get Data Failed")
      }

      if (metricsResult.status === "fulfilled") {
        const normalized = normalizeMetricsInfo(metricsResult.value)
        if (hasMetricsSnapshot(normalized)) {
          setMetricsInfo(normalized)
          setMetricsUpdatedAt(new Date())
          optionalSourceRefreshed = true
        } else {
          setMetricsInfo({})
          nextSourceErrors.metrics = "Get Data Failed"
        }
      } else {
        nextSourceErrors.metrics = getErrorMessage(metricsResult.reason, "Get Data Failed")
      }

      setSourceErrors(nextSourceErrors)
      setError(
        !hasSystemDataRef.current && !systemRefreshed && !optionalSourceRefreshed
          ? "Unable to load cluster status. Check your connection and refresh."
          : null,
      )
      if (systemRefreshed) setLastUpdatedAt(new Date())
      if (systemRefreshed && diagnosticsPath) {
        // Render the primary observations now, but keep refresh single-flight until diagnostics settle.
        setHasLoaded(true)
        await Promise.all([
          refreshDiagnostics(diagnosticsPath, requestVersion),
          refreshReplacementRecovery(requestVersion),
        ])
      } else if (systemRefreshed) {
        diagnosticsAbortControllerRef.current?.abort()
        diagnosticsAbortControllerRef.current = null
        setDiagnosticsInfo(undefined)
        setDiagnosticsError(null)
        setHasLoaded(true)
        await refreshReplacementRecovery(requestVersion)
      }
    } finally {
      window.clearTimeout(timeout)
      if (abortControllerRef.current === controller) abortControllerRef.current = null
      if (requestVersion === requestVersionRef.current) {
        refetchingRef.current = false
        if (mountedRef.current) {
          setHasLoaded(true)
          setRefreshing(false)
        }
      }
    }
  }, [
    getDataUsageInfo,
    getStorageInfo,
    getSystemInfo,
    getSystemMetrics,
    refreshDiagnostics,
    refreshReplacementRecovery,
  ])

  useEffect(() => {
    let cancelled = false
    mountedRef.current = true
    hasSystemDataRef.current = false
    setSystemInfo({})
    setMetricsInfo({})
    setDatausageinfo({})
    setStorageinfo({})
    setDiagnosticsInfo(undefined)
    setReplacementRecoveryInfo(undefined)
    setRecoverySettled(false)
    setHasLoaded(false)
    setRefreshing(true)
    setError(null)
    setSourceErrors({})
    setDiagnosticsError(null)
    setRecoveryError(null)
    setLastUpdatedAt(null)
    setMetricsUpdatedAt(null)
    setUsageUpdatedAt(null)
    scheduleMicrotask(() => {
      if (!cancelled) void refetch()
    })

    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void refetch()
    }, 60_000)

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") void refetch()
    }
    document.addEventListener("visibilitychange", handleVisibilityChange)

    return () => {
      cancelled = true
      mountedRef.current = false
      requestVersionRef.current += 1
      abortControllerRef.current?.abort()
      abortControllerRef.current = null
      diagnosticsAbortControllerRef.current?.abort()
      diagnosticsAbortControllerRef.current = null
      recoveryAbortControllerRef.current?.abort()
      recoveryAbortControllerRef.current = null
      refetchingRef.current = false
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [refetch])

  return {
    systemInfo,
    metricsInfo,
    datausageinfo,
    storageinfo,
    diagnosticsInfo,
    replacementRecoveryInfo,
    replacementRecoveryPending: refreshing && !recoverySettled,
    loading: refreshing && !hasLoaded,
    refreshing,
    hasLoaded,
    error,
    sourceErrors:
      diagnosticsError || recoveryError
        ? {
            ...sourceErrors,
            ...(diagnosticsError ? { diagnostics: diagnosticsError } : {}),
            ...(recoveryError ? { replacementRecovery: recoveryError } : {}),
          }
        : sourceErrors,
    lastUpdatedAt,
    metricsUpdatedAt,
    usageUpdatedAt,
    refetch,
  }
}
