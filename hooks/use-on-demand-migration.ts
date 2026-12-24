"use client"

import * as React from "react"
import { useAdminOptional, useApi } from "@/contexts/api-context"
import { migrationStatus } from "@/lib/admin-migration"
import type {
  OnDemandMigrationBackfillRequest,
  OnDemandMigrationBackfillResponse,
  OnDemandMigrationConfig,
  OnDemandMigrationGetResponse,
  OnDemandMigrationSetResponse,
  OnDemandMigrationStatus,
} from "@/types/on-demand-migration"

const pathFor = (bucket: string) => `/on-demand-migration/${encodeURIComponent(bucket)}`
const requestOptions = { suppress403Redirect: true, dedupe: false } as const

export function useOnDemandMigration() {
  const api = useApi()
  const admin = useAdminOptional()

  return React.useMemo(
    () => ({
      getConfig: (bucket: string) => api.get(pathFor(bucket), requestOptions) as Promise<OnDemandMigrationGetResponse>,
      getStatus: async (bucket: string): Promise<OnDemandMigrationStatus> => {
        const snapshot = await admin?.getBucketMigrationStatus(bucket, "BASIC")
        if (snapshot) return migrationStatus(bucket, snapshot).status
        return api.get(`${pathFor(bucket)}/status`, requestOptions) as Promise<OnDemandMigrationStatus>
      },
      getManagement: async (bucket: string) => {
        const snapshot = await admin?.getBucketMigrationStatus(bucket, "MANAGEMENT")
        return snapshot ? migrationStatus(bucket, snapshot, true) : undefined
      },
      setConfig: (bucket: string, config: OnDemandMigrationConfig, dryRun = false) =>
        api.put(pathFor(bucket), config, {
          ...requestOptions,
          suppressBodyLogging: true,
          params: dryRun ? { "dry-run": "true" } : undefined,
        }) as Promise<OnDemandMigrationSetResponse>,
      deleteConfig: (bucket: string) => api.delete(pathFor(bucket), requestOptions) as Promise<null>,
      getBackfill: (bucket: string) =>
        api.get(`${pathFor(bucket)}/backfill`, requestOptions) as Promise<OnDemandMigrationBackfillResponse>,
      startBackfill: (bucket: string, request: OnDemandMigrationBackfillRequest) =>
        api.post(`${pathFor(bucket)}/backfill`, request, {
          ...requestOptions,
          params: { op: "start" },
        }) as Promise<OnDemandMigrationBackfillResponse>,
      cancelBackfill: (bucket: string, runId: string) => admin?.cancelBucketBackfill(bucket, runId),
      cancelBackfillLegacy: (bucket: string) =>
        api.post(`${pathFor(bucket)}/backfill`, undefined, {
          ...requestOptions,
          params: { op: "cancel" },
        }) as Promise<OnDemandMigrationBackfillResponse>,
    }),
    [api, admin],
  )
}
