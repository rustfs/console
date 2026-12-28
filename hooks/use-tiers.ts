"use client"

import { useCallback } from "react"
import { useAdminOptional, useApi } from "@/contexts/api-context"
import { parseTierStatsResponse } from "@/lib/tier-stats"
import type { TierEditor, TierDeletionConfirmation } from "@/lib/admin-tier-changes"
import { buildTierPayload, type TierFormValues, type TierProviderType } from "@/lib/tier-config"

export interface TierConfig {
  name?: string
  endpoint?: string
  bucket?: string
  prefix?: string
  region?: string
  [key: string]: unknown
}

export interface TierRow {
  type: string
  etag?: string
  summary?: TierConfig
  wasabi?: TierConfig
  rustfs?: TierConfig
  minio?: TierConfig
  s3?: TierConfig
  aliyun?: TierConfig
  tencent?: TierConfig
  huaweicloud?: TierConfig
  azure?: TierConfig
  gcs?: TierConfig
  r2?: TierConfig
  [key: string]: unknown
}

export interface ManualTransitionRunOptions {
  bucket: string
  prefix?: string
  tier?: string
  dryRun?: boolean
  maxObjects?: number
}

export interface ManualTransitionRunReport {
  bucket?: string
  prefix?: string
  tier?: string
  dry_run?: boolean
  eligible?: number
  enqueued?: number
  dry_run_eligible?: number
  transition_completed?: number
  transition_failed?: number
  tier_failure?: number
  truncated_by_limit?: boolean
  truncated_by_duration?: boolean
  lifecycle_config_found?: boolean
  scanned?: number
  transitioned?: number
  already_transitioned?: number
  skipped?: number
  failed?: number
  tier_failures?: number
  [key: string]: unknown
}

export interface ManualTransitionJobResponse {
  job_id?: string
  failure_reason?: string | null
  cancel_requested?: boolean
  dry_run?: boolean
  bucket?: string
  tier?: string
  jobId?: string
  state?: string
  status?: string
  error?: string | null
  status_endpoint?: string
  cancel_endpoint?: string
  report?: ManualTransitionRunReport
  progress?: { completed?: string; total?: string }
  [key: string]: unknown
}

export function useTiers() {
  const api = useApi()
  const admin = useAdminOptional()

  const addTiers = useCallback(
    async (provider: TierProviderType, values: TierFormValues) => {
      if (await admin?.createTier(provider, values)) return
      await api.put("/tier?force=false", buildTierPayload(provider, values))
    },
    [admin, api],
  )

  const prepareTierUpdate = useCallback(
    async (name: string, provider: string, etag?: string): Promise<TierEditor> => {
      const selected = await admin?.prepareTierUpdate(name, provider, etag)
      return (
        selected ?? {
          name,
          json: false,
          async save(credentials) {
            await api.post(`/tier/${encodeURIComponent(name)}`, credentials)
          },
        }
      )
    },
    [admin, api],
  )

  const listTiers = useCallback(
    async (options?: { suppress403Redirect?: boolean }) => {
      return api.get("/tier", options) as Promise<TierRow[]>
    },
    [api],
  )

  const getTierStats = useCallback(async () => {
    const inventory = await admin?.getTierStats()
    if (inventory !== undefined) return inventory
    return parseTierStatsResponse(await api.get("/tier-stats", { suppress403Redirect: true }))
  }, [admin, api])

  const removeTiers = useCallback(
    async (name: string, etag?: string): Promise<TierDeletionConfirmation | undefined> => {
      const result = await admin?.deleteTier(name, etag)
      if (result === undefined) await api.delete(`/tier/${encodeURIComponent(name)}?force=false`, {})
      else if (result !== true) return result
    },
    [admin, api],
  )

  const checkTierDeletion = useCallback(
    async (name: string): Promise<unknown> => {
      const check = await admin?.getTierDeletionCheck(name)
      if (check !== undefined) return check
      return api.get(`/tier/${encodeURIComponent(name)}/deletion-check`, { suppress403Redirect: true })
    },
    [admin, api],
  )

  const retryTierCleanup = useCallback(
    async (name: string): Promise<unknown> => {
      return api.post(`/tier/${encodeURIComponent(name)}/cleanup-retry`, null, { suppress403Redirect: true })
    },
    [api],
  )

  const runManualTransition = useCallback(
    async (options: ManualTransitionRunOptions) => {
      const job = await admin?.createTransitionJob(options)
      if (job !== undefined) return job
      const params: Record<string, string> = {
        bucket: options.bucket,
        mode: "async",
      }
      if (options.prefix) params.prefix = options.prefix
      if (options.tier) params.tier = options.tier
      if (typeof options.dryRun === "boolean") params.dryRun = String(options.dryRun)
      if (typeof options.maxObjects === "number" && Number.isFinite(options.maxObjects)) {
        params.maxObjects = String(options.maxObjects)
      }
      return api.post("/ilm/transition/run", null, {
        params,
        suppress403Redirect: true,
      }) as Promise<ManualTransitionJobResponse>
    },
    [admin, api],
  )

  const getManualTransitionJob = useCallback(
    async (jobId: string) => {
      const job = await admin?.getTransitionJob(jobId)
      if (job !== undefined) return job
      return api.get(`/ilm/transition/jobs/${encodeURIComponent(jobId)}`, {
        suppress403Redirect: true,
      }) as Promise<ManualTransitionJobResponse>
    },
    [admin, api],
  )

  const cancelManualTransitionJob = useCallback(
    async (jobId: string, current?: ManualTransitionJobResponse) => {
      const job = await admin?.cancelTransitionJob(jobId, current)
      if (job !== undefined) return job
      return api.delete(`/ilm/transition/jobs/${encodeURIComponent(jobId)}`, {
        suppress403Redirect: true,
      }) as Promise<ManualTransitionJobResponse>
    },
    [admin, api],
  )

  return {
    addTiers,
    prepareTierUpdate,
    listTiers,
    getTierStats,
    removeTiers,
    checkTierDeletion,
    retryTierCleanup,
    runManualTransition,
    getManualTransitionJob,
    cancelManualTransitionJob,
  }
}
