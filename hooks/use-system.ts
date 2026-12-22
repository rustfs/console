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
      return api.get("/datausageinfo", {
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
    getLicense,
  }
}
