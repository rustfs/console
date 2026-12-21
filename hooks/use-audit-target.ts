"use client"

import { useCallback } from "react"
import type { TargetSummary } from "@/lib/event-target-api"
import { useApi } from "@/contexts/api-context"

export function useAuditTarget() {
  const api = useApi()

  const getAuditTargetList = useCallback(async () => {
    return api.get("/audit/target/list", { suppress403Redirect: true }) as Promise<{
      audit_endpoints?: TargetSummary[]
    }>
  }, [api])

  const updateAuditTarget = useCallback(
    async (targetType: string, targetName: string, targetData: Record<string, unknown>) => {
      return api.put(`/audit/target/${encodeURIComponent(targetType)}/${encodeURIComponent(targetName)}`, targetData)
    },
    [api],
  )

  const deleteAuditTarget = useCallback(
    async (targetType: string, targetName: string) => {
      return api.delete(`/audit/target/${encodeURIComponent(targetType)}/${encodeURIComponent(targetName)}/reset`)
    },
    [api],
  )

  return {
    getAuditTargetList,
    updateAuditTarget,
    deleteAuditTarget,
  }
}
