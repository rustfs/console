"use client"

import { useCallback } from "react"
import { useApi } from "@/contexts/api-context"

export function useSystem() {
  const api = useApi()

  const getSystemInfo = useCallback(
    async (signal?: AbortSignal, options?: { suppress403Redirect?: boolean; includeInventory?: boolean }) => {
      return api.get("/info", {
        ...(options?.includeInventory ? { params: { include: "inventory" } } : {}),
        ...(signal ? { signal, dedupe: false } : {}),
        ...(options?.suppress403Redirect ? { suppress403Redirect: true } : {}),
      })
    },
    [api],
  )

  const getStorageInfo = useCallback(
    async (signal?: AbortSignal) => {
      return api.get("/storageinfo", {
        suppress403Redirect: true,
        signal,
        dedupe: signal ? false : undefined,
      })
    },
    [api],
  )

  const getDataUsageInfo = useCallback(
    async (signal?: AbortSignal) => {
      try {
        return await api.get("/datausageinfo", {
          suppress403Redirect: true,
          signal,
          dedupe: signal ? false : undefined,
        })
      } catch (error: unknown) {
        const status =
          (error as { status?: number })?.status ?? (error as { response?: { status?: number } })?.response?.status
        if (status === 403) {
          // Preserve previous behavior: treat 403 as "no data" instead of rejecting.
          return undefined
        }
        throw error
      }
    },
    [api],
  )

  const getSystemMetrics = useCallback(
    async (signal?: AbortSignal) => {
      return api.get("/realtime", {
        params: {
          n: "1",
          types: "1",
          scope: "cluster",
        },
        signal,
        dedupe: signal ? false : undefined,
        suppress403Redirect: true,
      })
    },
    [api],
  )

  const getClusterSnapshot = useCallback(
    async (path: string, signal?: AbortSignal) => {
      if (!path.startsWith("/") || path.startsWith("//")) {
        throw new Error("Invalid cluster snapshot path")
      }
      return api.get(api.resolveUrl(path), {
        suppress403Redirect: true,
        signal,
        dedupe: signal ? false : undefined,
      })
    },
    [api],
  )

  const getReplacementRecovery = useCallback(
    async (signal?: AbortSignal) => {
      return api.get(api.resolveUrl("/rustfs/admin/v4/heal/replacement-recovery"), {
        suppress403Redirect: true,
        signal,
        dedupe: signal ? false : undefined,
      })
    },
    [api],
  )

  const getLicense = useCallback(async () => {
    return api.get("/license")
  }, [api])

  return {
    getSystemInfo,
    getStorageInfo,
    getDataUsageInfo,
    getSystemMetrics,
    getClusterSnapshot,
    getReplacementRecovery,
    getLicense,
  }
}
