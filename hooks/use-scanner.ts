"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useAdmin } from "@/contexts/api-context"
import {
  SCANNER_ERROR_MESSAGES,
  normalizeScannerProgress,
  type ScannerConfigSnapshot,
  type ScannerConfigUpdatePayload,
  type ScannerProgressSnapshot,
} from "@/lib/scanner"

export interface ScannerDataState {
  progress: ScannerProgressSnapshot | null
  config: ScannerConfigSnapshot | null
  loading: boolean
  refreshing: boolean
  configLoading: boolean
  saving: boolean
  progressError: string | null
  configError: string | null
  progressUnavailable: boolean
  configUnavailable: boolean
  lastUpdatedAt: Date | null
  refetch: () => Promise<void>
  reloadConfig: () => Promise<void>
  saveConfig: (update: ScannerConfigUpdatePayload) => Promise<ScannerConfigSnapshot>
}

const REQUEST_TIMEOUT_MS = 12_000
const POLL_INTERVAL_MS = 10_000

function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined
  const status = (error as { status?: unknown }).status
  return typeof status === "number" ? status : undefined
}

function isUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const status = errorStatus(error)
  return status === 404 || status === 405 || status === 501 || (error as { code?: unknown }).code === "NotImplemented"
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function useScannerData(): ScannerDataState {
  const { selectScanner } = useAdmin()
  const [progress, setProgress] = useState<ScannerProgressSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(true)
  const [progressError, setProgressError] = useState<string | null>(null)
  const [progressUnavailable, setProgressUnavailable] = useState(false)
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null)

  const mountedRef = useRef(false)
  const lifecycleRef = useRef(0)
  const refetchingRef = useRef(false)
  const progressVersionRef = useRef(0)
  const progressAbortRef = useRef<AbortController | null>(null)
  const progressRequestRef = useRef<symbol | null>(null)
  const progressPromiseRef = useRef<Promise<void> | null>(null)
  const progressUnavailableRef = useRef(false)

  const loadProgress = useCallback(() => {
    if (!mountedRef.current) return Promise.resolve()
    if (progressPromiseRef.current) return progressPromiseRef.current
    const version = ++progressVersionRef.current
    const token = Symbol("scanner-progress-request")
    progressRequestRef.current = token
    const controller = new AbortController()
    progressAbortRef.current = controller
    let timedOut = false
    const timeout = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, REQUEST_TIMEOUT_MS)
    const request = (async () => {
      await Promise.resolve()
      try {
        const read = await selectScanner()
        if (!read) throw Object.assign(new Error(SCANNER_ERROR_MESSAGES.progressFallback), { status: 501 })
        const response = await read(controller.signal)
        if (!mountedRef.current || version !== progressVersionRef.current) return
        const normalized = normalizeScannerProgress(response)
        if (!normalized) throw new Error(SCANNER_ERROR_MESSAGES.invalidResponse)
        setProgress(normalized)
        setProgressError(null)
        progressUnavailableRef.current = false
        setProgressUnavailable(false)
        setLastUpdatedAt(new Date())
      } catch (error) {
        if (!mountedRef.current || version !== progressVersionRef.current || (controller.signal.aborted && !timedOut))
          return
        const unavailable = isUnavailableError(error)
        progressUnavailableRef.current = unavailable
        setProgressUnavailable(unavailable)
        setProgressError(
          timedOut
            ? SCANNER_ERROR_MESSAGES.requestTimeout
            : errorMessage(error, SCANNER_ERROR_MESSAGES.progressFallback),
        )
      } finally {
        window.clearTimeout(timeout)
        if (progressAbortRef.current === controller) progressAbortRef.current = null
        if (progressRequestRef.current === token) {
          progressRequestRef.current = null
          progressPromiseRef.current = null
        }
      }
    })()
    progressPromiseRef.current = request
    return request
  }, [selectScanner])

  const refetch = useCallback(async () => {
    const lifecycle = lifecycleRef.current
    if (!mountedRef.current || !lifecycle || refetchingRef.current) return
    refetchingRef.current = true
    setRefreshing(true)
    try {
      await loadProgress()
    } finally {
      if (mountedRef.current && lifecycleRef.current === lifecycle) {
        refetchingRef.current = false
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [loadProgress])

  // The scanner resource exposes observations only.
  const reloadConfig = useCallback(async () => {}, [])
  const saveConfig = useCallback(async (): Promise<never> => {
    throw new Error(SCANNER_ERROR_MESSAGES.configFallback)
  }, [])

  useEffect(() => {
    let cancelled = false
    lifecycleRef.current += 1
    mountedRef.current = true
    const interval = window.setInterval(() => {
      if (!cancelled && document.visibilityState === "visible" && !progressUnavailableRef.current) void loadProgress()
    }, POLL_INTERVAL_MS)
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible" && !progressUnavailableRef.current) void loadProgress()
    }
    document.addEventListener("visibilitychange", handleVisibilityChange)
    void refetch()
    return () => {
      cancelled = true
      lifecycleRef.current += 1
      mountedRef.current = false
      progressVersionRef.current += 1
      progressAbortRef.current?.abort()
      progressAbortRef.current = null
      progressRequestRef.current = null
      progressPromiseRef.current = null
      refetchingRef.current = false
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [loadProgress, refetch])

  return {
    progress,
    config: null,
    loading,
    refreshing,
    configLoading: false,
    saving: false,
    progressError,
    configError: SCANNER_ERROR_MESSAGES.configFallback,
    progressUnavailable,
    configUnavailable: true,
    lastUpdatedAt,
    refetch,
    reloadConfig,
    saveConfig,
  }
}
