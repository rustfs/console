"use client"

import { useCallback } from "react"
import { useTranslation } from "react-i18next"
import { usePermissions } from "@/hooks/use-permissions"
import {
  siteRepairId,
  normalizeResyncResponse,
  resyncActivity,
  siteActions,
  SiteResyncReadError,
} from "@/lib/site-replication-operations"
import type { SiteWriteMethod } from "@/lib/admin-site-actions"
import type { SiteListPeer } from "@/lib/admin-site-overview"
import {
  localSiteDeployment,
  readSiteBinding,
  siteJoinPayload,
  registerSiteBindings,
  verifySiteBindings,
  verifySiteTopology,
  type RegisteredSite,
  type SiteBinding,
} from "@/lib/site-replication-bindings"
import { useAdmin, useApi } from "@/contexts/api-context"
import type {
  SiteReplicationAddResponse,
  SiteReplicationEditResponse,
  SiteReplicationEntityStats,
  SiteReplicationInfo,
  SiteReplicationMetric,
  SiteReplicationMetricsSummary,
  SiteReplicationPeerError,
  SiteReplicationPeerInfo,
  SiteReplicationPendingOperation,
  SiteReplicationPolicyStats,
  SiteReplicationQueueStat,
  SiteReplicationRemoveInput,
  SiteReplicationRemoveResponse,
  SiteReplicationResyncOperation,
  SiteReplicationResyncPagination,
  SiteReplicationResyncResponse,
  SiteReplicationRetryStats,
  SiteReplicationSiteSummary,
  SiteReplicationStateInfo,
  SiteReplicationStatus,
  SiteReplicationSyncState,
  SiteReplicationTimedErrors,
  SiteReplicationVolume,
  SiteReplicationWorkerStat,
  SiteReplicationBucketStats,
} from "@/types/site-replication"

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" ? (value as JsonRecord) : {}
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : ""
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0
}

function asBoolean(value: unknown): boolean {
  return typeof value === "boolean" ? value : false
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
}

function mapRecord<T>(value: unknown, normalize: (item: unknown) => T): Record<string, T> {
  return Object.fromEntries(Object.entries(asRecord(value)).map(([key, item]) => [key, normalize(item)]))
}

function normalizeSyncState(value: unknown): SiteReplicationSyncState {
  const normalized = asString(value).toLowerCase()
  if (normalized === "enable" || normalized === "disable") {
    return normalized
  }
  return "unknown"
}

function normalizeWorkerStat(value: unknown): SiteReplicationWorkerStat {
  const record = asRecord(value)

  return {
    curr: asNumber(record.curr),
    avg: asNumber(record.avg),
    max: asNumber(record.max),
  }
}

function normalizeVolume(value: unknown): SiteReplicationVolume {
  const record = asRecord(value)

  return { count: asNumber(record.count), bytes: asNumber(record.bytes) }
}

function normalizeTimedErrors(value: unknown): SiteReplicationTimedErrors {
  const record = asRecord(value)

  return {
    lastMinute: normalizeVolume(record.lastMinute),
    lastHour: normalizeVolume(record.lastHour),
    totals: normalizeVolume(record.totals),
  }
}

function normalizeQueueStat(value: unknown): SiteReplicationQueueStat {
  const record = asRecord(value)

  return {
    curr: normalizeVolume(record.curr),
    avg: normalizeVolume(record.avg),
    max: normalizeVolume(record.max),
  }
}

// Both fields are omitted by the server while nothing is outstanding, so an
// absent value means "healthy", not "unknown".
function normalizePendingOperation(value: unknown): SiteReplicationPendingOperation | undefined {
  const record = asRecord(value)
  const operation = asString(record.operation)
  if (!operation) {
    return undefined
  }

  return {
    operation,
    id: asString(record.id),
    pendingPeers: asStringArray(record.pendingPeers),
    ackedPeers: asStringArray(record.ackedPeers),
    updatedAt: asString(record.updatedAt) || undefined,
  }
}

function normalizeRetryStats(value: unknown): SiteReplicationRetryStats | undefined {
  if (!value || typeof value !== "object") {
    return undefined
  }
  const record = asRecord(value)

  return {
    pending: asNumber(record.pending),
    failed: asNumber(record.failed),
    lastError: asString(record.lastError),
  }
}

function normalizePeerError(value: unknown): SiteReplicationPeerError {
  const record = asRecord(value)

  return { name: asString(record.name), endpoint: asString(record.endpoint), error: asString(record.error) }
}

function normalizeBucketStats(value: unknown): SiteReplicationBucketStats {
  const record = asRecord(value)

  return {
    hasBucket: asBoolean(record.HasBucket),
    bucketMarkedDeleted: asBoolean(record.BucketMarkedDeleted),
    tagMismatch: asBoolean(record.TagMismatch),
    versioningConfigMismatch: asBoolean(record.VersioningConfigMismatch),
    objectLockConfigMismatch: asBoolean(record.OLockConfigMismatch),
    policyMismatch: asBoolean(record.PolicyMismatch),
    sseConfigMismatch: asBoolean(record.SSEConfigMismatch),
    replicationCfgMismatch: asBoolean(record.ReplicationCfgMismatch),
    quotaCfgMismatch: asBoolean(record.QuotaCfgMismatch),
    corsCfgMismatch: asBoolean(record.CorsCfgMismatch),
  }
}

function normalizePolicyStats(value: unknown): SiteReplicationPolicyStats {
  const record = asRecord(value)

  return { hasPolicy: asBoolean(record.HasPolicy), policyMismatch: asBoolean(record.PolicyMismatch) }
}

function normalizeEntityStats<T>(value: unknown, normalize: (item: unknown) => T): SiteReplicationEntityStats<T> {
  return mapRecord(value, (entity) => mapRecord(entity, normalize))
}

// User, group, and ILM expiry rule entries only exist on the sites that hold
// the entity, so the inner keys are the holding deployment IDs.
function normalizeEntitySites(value: unknown): Record<string, string[]> {
  return mapRecord(value, (entity) => Object.keys(asRecord(entity)))
}

function normalizePeerInfo(value: unknown): SiteReplicationPeerInfo {
  const record = asRecord(value)
  const bandwidth = asRecord(record.defaultbandwidth)

  return {
    endpoint: asString(record.endpoint),
    name: asString(record.name),
    deploymentId: asString(record.deploymentID),
    syncState: normalizeSyncState(record.sync),
    defaultBandwidth: {
      limit: asNumber(bandwidth.bandwidthLimitPerBucket),
      set: asBoolean(bandwidth.set),
      updatedAt: asString(bandwidth.updatedAt) || undefined,
    },
    replicateIlmExpiry: asBoolean(record["replicate-ilm-expiry"]),
    objectNamingMode: asString(record.objectNamingMode),
    skipTlsVerify: asBoolean(record.skipTlsVerify ?? record.skip_tls_verify),
    caCertPem: asString(record.caCertPem ?? record.ca_cert_pem),
    apiVersion: asString(record.apiVersion) || undefined,
  }
}

function buildPeerPayload(peer: SiteReplicationPeerInfo) {
  return {
    endpoint: peer.endpoint,
    name: peer.name,
    deploymentID: peer.deploymentId,
    sync: peer.syncState,
    defaultbandwidth: {
      bandwidthLimitPerBucket: peer.defaultBandwidth.limit,
      set: peer.defaultBandwidth.set,
      updatedAt: peer.defaultBandwidth.updatedAt,
    },
    "replicate-ilm-expiry": peer.replicateIlmExpiry,
    objectNamingMode: peer.objectNamingMode,
    skipTlsVerify: peer.skipTlsVerify,
    caCertPem: peer.caCertPem,
    apiVersion: peer.apiVersion,
  }
}

function normalizePeerMap(value: unknown): Record<string, SiteReplicationPeerInfo> {
  const record = asRecord(value)

  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, normalizePeerInfo(item)]))
}

function normalizeSiteSummary(value: unknown): SiteReplicationSiteSummary {
  const record = asRecord(value)

  return {
    replicatedBuckets: asNumber(record.ReplicatedBuckets),
    replicatedTags: asNumber(record.ReplicatedTags),
    replicatedBucketPolicies: asNumber(record.ReplicatedBucketPolicies),
    replicatedIamPolicies: asNumber(record.ReplicatedIAMPolicies),
    replicatedUsers: asNumber(record.ReplicatedUsers),
    replicatedGroups: asNumber(record.ReplicatedGroups),
    replicatedLockConfig: asNumber(record.ReplicatedLockConfig),
    replicatedSseConfig: asNumber(record.ReplicatedSSEConfig),
    replicatedVersioningConfig: asNumber(record.ReplicatedVersioningConfig),
    replicatedQuotaConfig: asNumber(record.ReplicatedQuotaConfig),
    replicatedUserPolicyMappings: asNumber(record.ReplicatedUserPolicyMappings),
    replicatedGroupPolicyMappings: asNumber(record.ReplicatedGroupPolicyMappings),
    replicatedIlmExpiryRules: asNumber(record.ReplicatedILMExpiryRules),
    replicatedCorsConfig: asNumber(record.ReplicatedCorsConfig),
    totalBucketsCount: asNumber(record.TotalBucketsCount),
    totalTagsCount: asNumber(record.TotalTagsCount),
    totalBucketPoliciesCount: asNumber(record.TotalBucketPoliciesCount),
    totalIamPoliciesCount: asNumber(record.TotalIAMPoliciesCount),
    totalLockConfigCount: asNumber(record.TotalLockConfigCount),
    totalSseConfigCount: asNumber(record.TotalSSEConfigCount),
    totalVersioningConfigCount: asNumber(record.TotalVersioningConfigCount),
    totalQuotaConfigCount: asNumber(record.TotalQuotaConfigCount),
    totalUsersCount: asNumber(record.TotalUsersCount),
    totalGroupsCount: asNumber(record.TotalGroupsCount),
    totalUserPolicyMappingCount: asNumber(record.TotalUserPolicyMappingCount),
    totalGroupPolicyMappingCount: asNumber(record.TotalGroupPolicyMappingCount),
    totalIlmExpiryRulesCount: asNumber(record.TotalILMExpiryRulesCount),
    totalCorsConfigCount: asNumber(record.TotalCorsConfigCount),
    apiVersion: asString(record.apiVersion) || undefined,
  }
}

function normalizeSiteSummaryMap(value: unknown): Record<string, SiteReplicationSiteSummary> {
  const record = asRecord(value)

  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, normalizeSiteSummary(item)]))
}

function normalizeStateInfo(value: unknown): SiteReplicationStateInfo {
  const record = asRecord(value)

  return {
    name: asString(record.name),
    peers: normalizePeerMap(record.peers),
    updatedAt: asString(record.updatedAt) || undefined,
    apiVersion: asString(record.apiVersion) || undefined,
  }
}

function normalizeStateInfoMap(value: unknown): Record<string, SiteReplicationStateInfo> {
  const record = asRecord(value)

  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, normalizeStateInfo(item)]))
}

function normalizeMetric(value: unknown): SiteReplicationMetric {
  const record = asRecord(value)

  return {
    deploymentId: asString(record.deploymentID),
    endpoint: asString(record.endpoint),
    totalDowntimeNs: asNumber(record.totalDowntime),
    lastOnline: asString(record.lastOnline) || undefined,
    online: asBoolean(record.isOnline),
    replicatedSize: asNumber(record.replicatedSize),
    replicatedCount: asNumber(record.replicatedCount),
    failed: normalizeTimedErrors(record.failed),
  }
}

function normalizeMetricMap(value: unknown): Record<string, SiteReplicationMetric> {
  const record = asRecord(value)

  return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, normalizeMetric(item)]))
}

function normalizeMetricsSummary(value: unknown): SiteReplicationMetricsSummary {
  const record = asRecord(value)

  return {
    activeWorkers: normalizeWorkerStat(record.activeWorkers),
    replicaSize: asNumber(record.replicaSize),
    replicaCount: asNumber(record.replicaCount),
    queued: normalizeQueueStat(record.queued),
    metrics: normalizeMetricMap(record.replMetrics),
  }
}

function normalizeInfo(value: unknown): SiteReplicationInfo {
  const record = asRecord(value)
  const sites = Array.isArray(record.sites) ? record.sites.map(normalizePeerInfo) : []

  return {
    enabled: asBoolean(record.enabled),
    name: asString(record.name),
    sites,
    serviceAccountAccessKey: asString(record.serviceAccountAccessKey),
    pendingOperation: normalizePendingOperation(record.pendingOperation),
    retryStats: normalizeRetryStats(record.retryStats),
    apiVersion: asString(record.apiVersion) || undefined,
  }
}

function normalizeStatus(value: unknown): SiteReplicationStatus {
  const record = asRecord(value)

  return {
    enabled: asBoolean(record.enabled),
    maxBuckets: asNumber(record.MaxBuckets),
    maxUsers: asNumber(record.MaxUsers),
    maxGroups: asNumber(record.MaxGroups),
    maxPolicies: asNumber(record.MaxPolicies),
    maxIlmExpiryRules: asNumber(record.MaxILMExpiryRules),
    sites: normalizePeerMap(record.Sites),
    statsSummary: normalizeSiteSummaryMap(record.StatsSummary),
    peerStates: normalizeStateInfoMap(record.PeerStates),
    peerErrors: mapRecord(record.PeerErrors, normalizePeerError),
    pendingOperation: normalizePendingOperation(record.PendingOperation),
    retryStats: normalizeRetryStats(record.RetryStats),
    metrics: normalizeMetricsSummary(record.Metrics),
    bucketStats: normalizeEntityStats(record.BucketStats, normalizeBucketStats),
    policyStats: normalizeEntityStats(record.PolicyStats, normalizePolicyStats),
    userSites: normalizeEntitySites(record.UserStats),
    groupSites: normalizeEntitySites(record.GroupStats),
    ilmExpiryRuleSites: normalizeEntitySites(record.ILMExpiryStats),
    apiVersion: asString(record.apiVersion) || undefined,
  }
}

function normalizeAddResponse(value: unknown): SiteReplicationAddResponse {
  const record = asRecord(value)

  return {
    success: asBoolean(record.success),
    status: asString(record.status),
    errorDetail: asString(record.errorDetail),
    initialSyncErrorMessage: asString(record.initialSyncErrorMessage),
    apiVersion: asString(record.apiVersion) || undefined,
  }
}

function normalizeEditResponse(value: unknown): SiteReplicationEditResponse {
  const record = asRecord(value)

  return {
    success: asBoolean(record.success),
    status: asString(record.status),
    errorDetail: asString(record.errorDetail),
    apiVersion: asString(record.apiVersion) || undefined,
  }
}

function normalizeRemoveResponse(value: unknown): SiteReplicationRemoveResponse {
  const record = asRecord(value)

  return {
    status: asString(record.status),
    errorDetail: asString(record.errorDetail),
    apiVersion: asString(record.apiVersion) || undefined,
  }
}

function buildQuery(query: Record<string, string | undefined>) {
  const params = new URLSearchParams()

  Object.entries(query).forEach(([key, value]) => {
    if (value) {
      params.set(key, value)
    }
  })

  const queryString = params.toString()
  return queryString ? `?${queryString}` : ""
}

const requestOptions = {
  suppress403Redirect: true,
  dedupe: false,
  suppressBodyLogging: true,
  redirect: "error",
} as const

export function useSiteReplication() {
  const api = useApi()
  const admin = useAdmin()
  const { t } = useTranslation()
  const { checkAction } = usePermissions()
  const requireAction = useCallback(
    async (operation: keyof typeof siteActions) => {
      if (!(await checkAction(siteActions[operation]))) {
        if (operation === "resync") throw new SiteResyncReadError(t("Permission required"))
        throw new Error(t("Permission required"))
      }
    },
    [checkAction, t],
  )

  const getSiteReplicationInfo = useCallback(async () => {
    const response = await api.get("/site-replication/info", requestOptions)
    if (typeof asRecord(response).enabled !== "boolean") throw new Error(t("Load Failed"))
    return normalizeInfo(response)
  }, [api, t])

  const getSiteRepair = useCallback(
    async (value: string, signal: AbortSignal) => {
      const operationId = siteRepairId(value)
      if (!operationId) throw new Error(t("Enter a valid operation ID."))
      await requireAction("repair")
      signal.throwIfAborted()
      const receipt = await admin.getSiteRepairOperation(operationId, signal)
      signal.throwIfAborted()
      const { state, target, updateTime } = receipt.metadata
      if (
        receipt.name !== "operations/repair-site-replication-" + operationId ||
        target !== "siteReplication/repairStatus" ||
        !["RUNNING", "PARTIAL", "SUCCEEDED", "FAILED"].includes(state) ||
        receipt.done !== (state !== "RUNNING") ||
        (state === "FAILED") !== !!receipt.error ||
        (state === "SUCCEEDED" || state === "PARTIAL") !== !!receipt.response ||
        (updateTime !== undefined && (typeof updateTime !== "string" || !Number.isFinite(Date.parse(updateTime))))
      )
        throw new Error(t("Load Failed"))
      const status =
        state === "RUNNING" ? "running" : state === "PARTIAL" ? "partial" : state === "SUCCEEDED" ? "success" : "failed"
      return { operationId, status, updatedAt: updateTime } as const
    },
    [admin, requireAction, t],
  )

  const getSiteBinding = useCallback(
    async (deploymentId: string) => {
      await requireAction("configure")
      return readSiteBinding(await admin.selectSiteBindings(), deploymentId)
    },
    [admin, requireAction],
  )

  const getLocalSiteId = useCallback(async () => {
    await requireAction("read")
    return localSiteDeployment(await admin.selectSiteBindings())
  }, [admin, requireAction])

  const registerEndpoints = useCallback(
    async (sites: RegisteredSite[], previous?: SiteBinding | null) => {
      await requireAction("configure")
      if (previous === undefined) await requireAction("read")
      return registerSiteBindings(await admin.selectSiteBindings(), sites, previous)
    },
    [admin, requireAction],
  )

  const getSiteReplicationStatus = useCallback(
    async (query?: Record<string, string>) => {
      const response = await api.get("/site-replication/status", { ...requestOptions, params: query })
      if (typeof asRecord(response).enabled !== "boolean") throw new Error(t("Load Failed"))
      return normalizeStatus(response)
    },
    [api, t],
  )

  // A newly available native write requires a fresh versioned topology. An
  // unversioned form must not bypass its precondition with a legacy request.
  const requireLegacyWrite = useCallback(
    async (method: SiteWriteMethod) => {
      if (await admin.hasSiteWrite(method)) throw new Error(t("Configuration changed. Refresh and try again."))
    },
    [admin, t],
  )

  const addSiteReplication = useCallback(
    async (sites: RegisteredSite[], options?: { replicateIlmExpiry?: boolean; separateEndpoints?: boolean }) => {
      await requireLegacyWrite("AddReplicationSites")
      const separateEndpoints = options?.separateEndpoints
      const payload = siteJoinPayload(sites, separateEndpoints)

      const query = buildQuery({
        replicateILMExpiry: options?.replicateIlmExpiry ? "true" : undefined,
      })

      await requireAction("configure")
      if (separateEndpoints) {
        await requireAction("read")
        await verifySiteBindings(await admin.selectSiteBindings(), sites)
      }
      const response = await api.put(`/site-replication/add${query}`, payload, requestOptions)
      const result = normalizeAddResponse(response)
      if (separateEndpoints && result.success) verifySiteTopology(sites, (await getSiteReplicationInfo()).sites)
      return result
    },
    [admin, api, getSiteReplicationInfo, requireAction, requireLegacyWrite],
  )

  const editSiteReplication = useCallback(
    async (
      peer: SiteReplicationPeerInfo,
      options?: { enableIlmExpiryReplication?: boolean; disableIlmExpiryReplication?: boolean },
    ) => {
      const query = buildQuery({
        enableILMExpiryReplication: options?.enableIlmExpiryReplication ? "true" : undefined,
        disableILMExpiryReplication: options?.disableIlmExpiryReplication ? "true" : undefined,
      })

      await requireLegacyWrite("UpdateReplicationSite")
      await requireAction("configure")
      const response = await api.put(`/site-replication/edit${query}`, buildPeerPayload(peer), requestOptions)

      return normalizeEditResponse(response)
    },
    [api, requireAction, requireLegacyWrite],
  )

  const setSiteReplicationIlmExpiry = useCallback(
    async (enabled: boolean) => {
      await requireLegacyWrite("UpdateSiteReplication")
      await requireAction("configure")
      const response = await api.put(
        `/site-replication/edit${buildQuery({
          enableILMExpiryReplication: enabled ? "true" : undefined,
          disableILMExpiryReplication: enabled ? undefined : "true",
        })}`,
        {},
        requestOptions,
      )

      return normalizeEditResponse(response)
    },
    [api, requireAction, requireLegacyWrite],
  )

  const removeSiteReplication = useCallback(
    async ({ siteNames, removeAll = false }: SiteReplicationRemoveInput) => {
      await requireLegacyWrite("RemoveReplicationSites")
      await requireAction("remove")
      const response = await api.put(
        "/site-replication/remove",
        {
          sites: siteNames,
          all: removeAll,
        },
        requestOptions,
      )

      return normalizeRemoveResponse(response)
    },
    [api, requireAction, requireLegacyWrite],
  )

  const resyncSiteReplication = useCallback(
    async (
      operation: SiteReplicationResyncOperation,
      peer: SiteListPeer,
      pagination?: SiteReplicationResyncPagination,
      read?: { previous: SiteReplicationResyncResponse; view: "prepare" | "refresh" | "poll" | "next" },
    ) => {
      await requireAction("resync")
      function rejected(error: unknown): never {
        const { status } = asRecord(error)
        if (status === 403) throw new SiteResyncReadError(t("Permission required"))
        if (status === 409) throw new SiteResyncReadError(t("Configuration changed. Refresh and try again."))
        throw new SiteResyncReadError(t("Operation Failed"))
      }
      if (operation === "start") {
        const created = await admin.createSiteResync(peer.deploymentId).catch(rejected)
        if (created) return created
      }
      if (operation === "cancel") {
        if (!read?.previous.resyncId) throw new Error(t("Configuration changed. Refresh and try again."))
        const canceled = await admin.cancelSiteResync(peer.deploymentId, read.previous).catch(rejected)
        if (canceled) return canceled
        // v3 can only cancel the current job for the site. Recheck its identity before writing.
        const current = normalizeResyncResponse(
          await api.put(
            "/site-replication/resync/op?operation=status",
            "etag" in peer ? { deploymentID: peer.deploymentId } : buildPeerPayload(peer),
            requestOptions,
          ),
        )
        if (
          current.resyncId !== read.previous.resyncId ||
          !resyncActivity(current).running ||
          current.state === "canceling"
        )
          throw new Error(t("Configuration changed. Refresh and try again."))
      }
      if (operation === "status" && read && (!pagination || read.previous.nativePage)) {
        try {
          const page = await admin.getSiteResync(
            peer.deploymentId,
            read.previous,
            read.view === "prepare" ? "refresh" : read.view,
          )
          if (page) return page
          if (read.view === "prepare") return read.previous
        } catch (error) {
          throw new SiteResyncReadError(asRecord(error).status === 403 ? t("Permission required") : t("Load Failed"))
        }
      }
      const response = await api.put(
        `/site-replication/resync/op${buildQuery({
          operation,
          offset: pagination?.offset !== undefined ? String(pagination.offset) : undefined,
          limit: pagination?.limit !== undefined ? String(pagination.limit) : undefined,
          cursor: pagination?.cursor,
          continuationToken: pagination?.continuationToken,
        })}`,
        "etag" in peer ? { deploymentID: peer.deploymentId } : buildPeerPayload(peer),
        requestOptions,
      )

      const result = normalizeResyncResponse(response)
      if (!result.resyncId && !(operation === "status" && result.status === "not-found")) {
        throw new Error(result.errorDetail || t("Operation Failed"))
      }
      return result
    },
    [admin, api, requireAction, t],
  )

  return {
    getSiteRepair,
    getLocalSiteId,
    getSiteBinding,
    registerEndpoints,
    getSiteReplicationInfo,
    getSiteOverview: admin.getSiteOverview,
    getSiteReplicationStatus,
    addSiteReplication,
    editSiteReplication,
    setSiteReplicationIlmExpiry,
    removeSiteReplication,
    resyncSiteReplication,
  }
}
