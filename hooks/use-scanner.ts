"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useAdmin } from "@/contexts/api-context"
import type { GetScannerConfigResponse } from "@/lib/admin-v5-contract"
import {
  SCANNER_ERROR_MESSAGES,
  normalizeScannerConfig,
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
const SAVE_TIMEOUT_MS = 15_000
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

function isTimeoutError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "TimeoutError"
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

export function useScannerData(): ScannerDataState {
  const admin = useAdmin()
  const [progress, setProgress] = useState<ScannerProgressSnapshot | null>(null)
  const [config, setConfig] = useState<ScannerConfigSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(true)
  const [configLoading, setConfigLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [progressError, setProgressError] = useState<string | null>(null)
  const [configError, setConfigError] = useState<string | null>(null)
  const [progressUnavailable, setProgressUnavailable] = useState(false)
  const [configUnavailable, setConfigUnavailable] = useState(false)
  const [lastUpdatedAt, setLastUpdatedAt] = useState<Date | null>(null)

  const mountedRef = useRef(false)
  const lifecycleRef = useRef(0)
  const refetchingRef = useRef(false)
  const savingRef = useRef(false)
  const progressVersionRef = useRef(0)
  const configVersionRef = useRef(0)
  const progressAbortRef = useRef<AbortController | null>(null)
  const configAbortRef = useRef<AbortController | null>(null)
  const saveAbortRef = useRef<AbortController | null>(null)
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
        const response = await admin.getScannerProgress(controller.signal)
        if (response === undefined)
          throw Object.assign(new Error(SCANNER_ERROR_MESSAGES.progressFallback), { status: 501 })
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
          timedOut || isTimeoutError(error)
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
  }, [admin])

  const applyConfig = useCallback((response: GetScannerConfigResponse) => {
    const normalized = normalizeScannerConfig(response)
    if (!normalized || !Array.isArray(response.env_managed_config))
      throw new Error(SCANNER_ERROR_MESSAGES.invalidResponse)
    setConfig(normalized)
    setConfigError(response.config_coverage_complete === true ? null : SCANNER_ERROR_MESSAGES.incompleteCoverage)
    setConfigUnavailable(false)
    return normalized
  }, [])

  const loadConfig = useCallback(async () => {
    if (!mountedRef.current || savingRef.current) return
    const version = ++configVersionRef.current
    configAbortRef.current?.abort()
    const controller = new AbortController()
    configAbortRef.current = controller
    setConfigLoading(true)
    let timedOut = false
    const timeout = window.setTimeout(() => {
      timedOut = true
      controller.abort()
    }, REQUEST_TIMEOUT_MS)
    try {
      const response = await admin.getScannerConfig(controller.signal)
      if (response === undefined) throw Object.assign(new Error(SCANNER_ERROR_MESSAGES.configFallback), { status: 501 })
      if (!mountedRef.current || version !== configVersionRef.current) return
      applyConfig(response)
    } catch (error) {
      if (!mountedRef.current || version !== configVersionRef.current || (controller.signal.aborted && !timedOut))
        return
      setConfigUnavailable(isUnavailableError(error))
      setConfigError(
        timedOut || isTimeoutError(error)
          ? SCANNER_ERROR_MESSAGES.requestTimeout
          : errorMessage(error, SCANNER_ERROR_MESSAGES.configFallback),
      )
    } finally {
      window.clearTimeout(timeout)
      if (configAbortRef.current === controller) configAbortRef.current = null
      if (mountedRef.current && version === configVersionRef.current) setConfigLoading(false)
    }
  }, [admin, applyConfig])

  const refetch = useCallback(async () => {
    const lifecycle = lifecycleRef.current
    if (!mountedRef.current || !lifecycle || refetchingRef.current) return
    refetchingRef.current = true
    setRefreshing(true)
    try {
      await Promise.allSettled([loadProgress(), loadConfig()])
    } finally {
      if (mountedRef.current && lifecycleRef.current === lifecycle) {
        refetchingRef.current = false
        setLoading(false)
        setRefreshing(false)
      }
    }
  }, [loadConfig, loadProgress])

  const saveConfig = useCallback(
    async (update: ScannerConfigUpdatePayload) => {
      if (savingRef.current) throw new Error(SCANNER_ERROR_MESSAGES.saveInProgress)
      if (!mountedRef.current || !config?.canUpdate || configError)
        throw new Error(SCANNER_ERROR_MESSAGES.configFallback)
      savingRef.current = true
      configVersionRef.current += 1
      configAbortRef.current?.abort()
      configAbortRef.current = null
      setConfigLoading(false)
      setSaving(true)
      const controller = new AbortController()
      saveAbortRef.current = controller
      let timedOut = false
      const timeout = window.setTimeout(() => {
        timedOut = true
        controller.abort()
      }, SAVE_TIMEOUT_MS)
      try {
        const response = await admin.updateScannerConfig(update, controller.signal)
        controller.signal.throwIfAborted()
        return applyConfig(response)
      } catch (error) {
        const failure = timedOut || isTimeoutError(error) ? new Error(SCANNER_ERROR_MESSAGES.saveTimeout) : error
        // A rejected draft can be corrected in place. Re-read permissions and uncertain writes before another save.
        if (saveAbortRef.current === controller && errorStatus(failure) !== 400) {
          setConfigError(errorMessage(failure, SCANNER_ERROR_MESSAGES.configFallback))
        }
        throw failure
      } finally {
        window.clearTimeout(timeout)
        if (saveAbortRef.current === controller) {
          saveAbortRef.current = null
          savingRef.current = false
          if (mountedRef.current) setSaving(false)
        }
      }
    },
    [admin, applyConfig, config, configError],
  )

  useEffect(() => {
    let cancelled = false
    lifecycleRef.current += 1
    mountedRef.current = true
    setSaving(false)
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
      configVersionRef.current += 1
      progressAbortRef.current?.abort()
      progressAbortRef.current = null
      progressRequestRef.current = null
      progressPromiseRef.current = null
      configAbortRef.current?.abort()
      configAbortRef.current = null
      saveAbortRef.current?.abort()
      saveAbortRef.current = null
      refetchingRef.current = false
      savingRef.current = false
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", handleVisibilityChange)
    }
  }, [loadProgress, refetch])

  return {
    progress,
    config,
    loading,
    refreshing,
    configLoading,
    saving,
    progressError,
    configError,
    progressUnavailable,
    configUnavailable,
    lastUpdatedAt,
    refetch,
    reloadConfig: loadConfig,
    saveConfig,
  }
}
