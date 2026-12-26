"use client"

import * as React from "react"
import { useAdminOptional, useApi } from "@/contexts/api-context"
import { migrationStatus, type MigrationRevision, type MigrationStatus } from "@/lib/admin-migration"
import type {
  OnDemandMigrationBackfillRequest,
  OnDemandMigrationBackfillResponse,
  OnDemandMigrationConfig,
  OnDemandMigrationGetResponse,
  OnDemandMigrationSetResponse,
} from "@/types/on-demand-migration"

const pathFor = (bucket: string) => `/on-demand-migration/${encodeURIComponent(bucket)}`
const requestOptions = { suppress403Redirect: true, dedupe: false } as const

export function useOnDemandMigration() {
  const api = useApi()
  const admin = useAdminOptional()

  return React.useMemo(
    () => ({
      getConfig: (bucket: string) => api.get(pathFor(bucket), requestOptions) as Promise<OnDemandMigrationGetResponse>,
      getStatus: async (bucket: string): Promise<MigrationStatus> => {
        const snapshot = await admin?.getBucketMigrationStatus(bucket, "BASIC")
        if (snapshot) return migrationStatus(bucket, snapshot).status
        return api.get(`${pathFor(bucket)}/status`, requestOptions) as Promise<MigrationStatus>
      },
      getManagement: async (bucket: string) => {
        const snapshot = await admin?.getBucketMigrationStatus(bucket, "MANAGEMENT")
        return snapshot ? migrationStatus(bucket, snapshot, true) : undefined
      },
      setConfig: async (
        bucket: string,
        config: OnDemandMigrationConfig,
        dryRun = false,
        revision?: MigrationRevision,
      ) => {
        const saved = await admin?.updateBucketMigration(bucket, config, dryRun, revision)
        // v5 validates the source without disclosing a sample object.
        if (saved !== undefined) return { probe: null }
        return api.put(pathFor(bucket), config, {
          ...requestOptions,
          suppressBodyLogging: true,
          params: dryRun ? { "dry-run": "true" } : undefined,
        }) as Promise<OnDemandMigrationSetResponse>
      },
      deleteConfig: async (
        bucket: string,
        revision: MigrationRevision | undefined,
        verifyLegacy: () => Promise<void>,
      ) => {
        if ((await admin?.resetBucketMigration(bucket, revision)) !== undefined) return
        await verifyLegacy()
        await api.delete(pathFor(bucket), requestOptions)
      },
      getBackfillProgress: (bucket: string, runId: string, incarnation: string) =>
        admin?.getBucketBackfill(bucket, runId, incarnation),
      getBackfill: async (bucket: string, runId: string, incarnation?: string) => {
        if (incarnation) {
          const job = await admin?.getBucketBackfill(bucket, runId, incarnation)
          if (job) return job
        }
        const result = await (api.get(
          `${pathFor(bucket)}/backfill`,
          requestOptions,
        ) as Promise<OnDemandMigrationBackfillResponse>)
        return result.job
      },
      startBackfill: async (
        bucket: string,
        request: OnDemandMigrationBackfillRequest,
        revision?: MigrationRevision,
      ) => {
        const runId = await admin?.startBucketBackfill(bucket, request, revision)
        if (runId !== undefined) return runId
        await api.post(`${pathFor(bucket)}/backfill`, request, {
          ...requestOptions,
          params: { op: "start" },
        })
      },
      cancelBackfill: (bucket: string, runId: string, incarnation?: string) =>
        admin?.cancelBucketBackfill(bucket, runId, incarnation),
      cancelBackfillLegacy: (bucket: string) =>
        api.post(`${pathFor(bucket)}/backfill`, undefined, {
          ...requestOptions,
          params: { op: "cancel" },
        }) as Promise<OnDemandMigrationBackfillResponse>,
    }),
    [api, admin],
  )
}
