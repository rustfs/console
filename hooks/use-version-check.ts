"use client"

import { useCallback } from "react"
import { useApi } from "@/contexts/api-context"
import { normalizeVersionCheckSnapshot, type VersionCheckSnapshot } from "@/lib/version-check"

export function useVersionCheck() {
  const api = useApi()

  const getVersionCheck = useCallback(
    async (options?: { suppress403Redirect?: boolean }): Promise<VersionCheckSnapshot | null> => {
      const response = await api.get("/version-check", options)
      return normalizeVersionCheckSnapshot(response)
    },
    [api],
  )

  return {
    getVersionCheck,
  }
}
