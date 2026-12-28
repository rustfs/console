"use client"

import { useAdmin } from "@/contexts/api-context"

export function useSystem() {
  const { getSystemInfo, getRunningStatus } = useAdmin()
  return { getSystemInfo, getRunningStatus }
}
