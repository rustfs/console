"use client"

import * as React from "react"
import { useAdmin } from "@/contexts/api-context"
import { migrationStatus, type MigrationRevision, type MigrationStatus } from "@/lib/admin-migration"
import type {
  OnDemandMigrationBackfillRequest,
  OnDemandMigrationConfig,
  OnDemandMigrationGetResponse,
} from "@/types/on-demand-migration"

export function useOnDemandMigration() {
  const admin = useAdmin()
  return React.useMemo(
    () => ({
      getConfig: async (bucket: string, revision?: MigrationRevision): Promise<OnDemandMigrationGetResponse> => {
        const result = await admin.getBucketMigration(bucket, revision)
        if (!result) throw new Error("Migration configuration unavailable")
        return result
      },
      getStatus: async (bucket: string): Promise<MigrationStatus> => {
        const snapshot = await admin.getBucketMigrationStatus(bucket, "BASIC")
        if (snapshot) return migrationStatus(bucket, snapshot).status
        throw new Error("Migration status unavailable")
      },
      getManagement: async (bucket: string) => {
        const snapshot = await admin.getBucketMigrationStatus(bucket, "MANAGEMENT")
        return snapshot ? migrationStatus(bucket, snapshot, true) : undefined
      },
      setConfig: async (
        bucket: string,
        config: OnDemandMigrationConfig,
        dryRun = false,
        revision?: MigrationRevision,
      ) => {
        const saved = await admin.updateBucketMigration(bucket, config, dryRun, revision)
        if (saved === undefined) throw new Error("Migration update unavailable")
        return { probe: null }
      },
      deleteConfig: async (bucket: string, revision: MigrationRevision | undefined) => {
        if (!(await admin.resetBucketMigration(bucket, revision))) throw new Error("Migration reset unavailable")
      },
      getBackfillProgress: (bucket: string, runId: string, incarnation: string) =>
        admin.getBucketBackfill(bucket, runId, incarnation),
      getBackfill: async (bucket: string, runId: string, incarnation?: string) => {
        if (incarnation) {
          const job = await admin.getBucketBackfill(bucket, runId, incarnation)
          if (job) return job
        }
        throw new Error("Backfill unavailable")
      },
      startBackfill: async (
        bucket: string,
        request: OnDemandMigrationBackfillRequest,
        revision?: MigrationRevision,
      ) => {
        const runId = await admin.startBucketBackfill(bucket, request, revision)
        if (runId !== undefined) return runId
        throw new Error("Backfill unavailable")
      },
      supportsBackfillCancellation: () => admin.supportsBucketBackfillCancellation(),
      cancelBackfill: (bucket: string, runId: string, incarnation?: string) =>
        admin.cancelBucketBackfill(bucket, runId, incarnation),
    }),
    [admin],
  )
}
