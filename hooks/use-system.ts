"use client"

import { useCallback } from "react"
import { useAdmin, useApi } from "@/contexts/api-context"

export function useSystem() {
  const api = useApi()

  const { getSystemInfo, getRunningStatus } = useAdmin()

  const getLicense = useCallback(async () => {
    return api.get("/license")
  }, [api])

  return {
    getSystemInfo,
    getRunningStatus,
    getLicense,
  }
}
