import { createObjectClient } from "./admin-object-client"
import { objectRoutes, type ObjectMethod } from "./admin-object-contract"
import type { ApiClient, ApiTransport } from "./api-client"
import type { IApiErrorHandler } from "@/types/api"
import { readCapabilities } from "./admin-capabilities"
import { isSecretKeyValid } from "./secret-key"
import type { UserAssignments } from "./user-assignments"
import { accountChanges, accountWriteMethods } from "./admin-account-changes"
import { serviceAccountClient, serviceAccountWrites } from "./admin-service-accounts"
import { oidcClient, oidcMethods } from "./admin-oidc"
import { iamArchiveClient, iamArchiveMethods } from "./admin-iam-archive"
import { iamBatchClient, iamBatchMethods } from "./admin-iam-batches"
import { policyWriteMethods, policyWrites } from "./admin-policy-writes"
import { poolMovement, poolMovementMethods } from "./admin-pool-movement"
import { validMfaResetReason } from "./user-detail-view"
import { kmsBackupClient, kmsBackupMethods } from "./admin-kms-backup"
import { kmsKeyClient, kmsKeyMethods } from "./admin-kms-keys"
import { kmsLocalBackupClient, kmsLocalBackupMethods } from "./admin-kms-local-backup"
import { kmsRekeyClient, kmsRekeyMethods } from "./admin-kms-rekey"
import {
  KmsDefaultUnavailable,
  kmsKeySegment,
  readCreatedKmsKey,
  readKms,
  readKmsConfig,
  readKmsStatus,
  submitKmsChange,
  validKmsRevision,
} from "./admin-kms"
import { withSiteActions, type SiteWriteMethod } from "./admin-site-actions"
import { siteResyncReader } from "./admin-site-resync"
import { readSiteOverview, siteStatusReader, withSiteStatus } from "./admin-site-overview"
import type {
  KmsConfigResponse,
  KmsCreateKeyRequest,
  KmsDetailedStatusResponse,
  KmsServiceStatusResponse,
} from "@/types/kms"
import {
  backfillProgress,
  backfillStarted,
  cancelledBackfill,
  migrationEditor,
  migrationEtag,
  migrationSaved,
  migrationUpdate,
  type MigrationRevision,
} from "./admin-migration"
import type { OnDemandMigrationBackfillRequest, OnDemandMigrationConfig } from "@/types/on-demand-migration"
import {
  adminV5,
  type GetApiCapabilitiesResponse,
  type GetScannerProgressResponse,
  type GetScannerConfigResponse,
  type UpdateScannerConfigRequest,
  type UpdateScannerConfigResponse,
  type GetOperationResponse,
  type GetOidcRuntimeResponse,
  type RegisterSiteAdminEndpointRequest,
  type GetAccountAdminStatusResponse,
  type CreateGroupRequest,
  type CreateGroupResponse,
  type AddGroupMembersRequest,
  type BatchModifyGroupMembersRequest,
  type EnableGroupRequest,
  type EnableUserRequest,
  type CreateUserRequest,
  type CreateUserResponse,
  type SetUserAccessRequest,
  type SetUserAccessResponse,
  type ResetUserSecretRequest,
  type ResetUserMfaRequest,
  type ResetUserSecretResponse,
  type CheckAccountPermissionsRequest,
  type CheckAccountPermissionsResponse,
  type CheckVectorKeysRequest,
  type CheckVectorKeysResponse,
  type ClearBucketQuotaRequest,
  type ClearBucketQuotaResponse,
  type ClearBucketSettingRequest,
  type ClearBucketSettingResponse,
  type GetBucketQuotaResponse,
  type InspectObjectRequest,
  type SearchObjectVersionsRequest,
  type CreateKmsKeyRequest,
  type UpdateKmsConfigRequest,
  type UpdateKmsConfigResponse,
  type GetStorageUnitsResponse,
  type UpdateStorageUnitsRequest,
  type ListNotificationTargetsResponse,
  type GetKvOverviewResponse,
  type GetBucketMigrationStatusResponse,
  type GetTierDeletionCheckResponse,
  type SaveBucketLifecycleRuleRequest,
  type RemoveBucketLifecycleRuleRequest,
  type SaveBucketNotificationRuleRequest,
  type RemoveBucketNotificationRuleRequest,
  type RemoveBucketReplicationRuleResponse,
  type SaveBucketReplicationRuleRequest,
  type ListServiceAccountsResponse,
  type SearchAccessKeysRequest,
  type VerifyKvEntryReadRequest,
  type VerifyKvEntryReadResponse,
  type UpdateBucketQuotaRequest,
  type UpdateBucketQuotaResponse,
  type UpdateBucketSettingsRequest,
  type UpdateBucketSettingsResponse,
} from "./admin-v5-contract"
import { readRuntimeFeatures, type RuntimeCapabilitiesNormalization } from "./runtime-capabilities"
import {
  bucketReplicationSnapshot,
  replicationOperation,
  replicationOperationId,
  replicationTargetPage,
  type SaveReplicationRule,
} from "./admin-replication"
import {
  readModuleSwitches,
  moduleSwitchUpdate,
  readUpdatedModuleSwitches,
  type ModuleSwitchSnapshot,
  type ModuleSwitchPayload,
} from "./module-switches"
import { readReleaseInfo } from "./version-check"
import { readServerLicense } from "./server-license"
import { assertKvBinding, validatedPlacement, validCacheBucket, type KvOverview } from "./kv-cache/workspace"
import type { KvClient } from "./kv-cache/client"
import { kvDeletionBody, validEntryKey } from "./kv-cache/entries"
import type { StorageUnitSystem } from "./storage-units"
import { parseUint64, validEtag } from "./admin-values"
import {
  checkPage,
  pageQuery,
  bucketPage,
  bucketQuery,
  objectPage,
  objectQuery,
  validBucket,
  type BucketQuery,
  type ObjectReader,
} from "./admin-listings"
import {
  poolId,
  poolQuery,
  readPool,
  readPoolPage,
  readDecommissions,
  readMaintenance,
  readRebalance,
  type PoolReads,
  type PoolView,
} from "./admin-pools"
import { clusterIdentity, readRunningStatus, statusMethods, type StatusSection } from "./admin-status"

import {
  identityProvider,
  providerId,
  providerPage,
  providerQuery,
  type ProviderQuery,
} from "./admin-identity-providers"
import { targetPage, targetMethods, targetSubscriptions, type TargetMethod } from "./admin-targets"
import { bucketNotifications, notificationTargets } from "./admin-notifications"
import { tierInventory, tierStatsPage } from "./tier-stats"
import {
  transitionJob,
  transitionJobId,
  transitionRequest,
  transitionRevision,
  UnconfirmedTransitionStart,
  type TransitionView,
} from "./tier-transition"
import type { ManualTransitionRunOptions } from "../hooks/use-tiers"
import {
  createTierBody,
  prepareTierCleanup,
  saveTier,
  tierCredentialsBody,
  tierOperationOnce,
  tierRevision,
  tierWriteError,
  tierWriteUnconfirmed,
  TierChangeError,
  type TierCleanupAction,
  type TierEditor,
} from "./admin-tier-changes"
import type { TierFormValues, TierProviderType } from "./tier-config"
import { bucketLifecycle, tierChoicePage } from "./admin-lifecycle"
import { readHourlyResource, hourlyResourceBody, type HourlyLifecycleRule } from "./hourly-lifecycle"
import type { Scope as VectorScope } from "./vectors/client"
import { checkName, indexScope, validVectorKey } from "./vectors/model"
import { prepareKeyQuery, type KeyQueryInput } from "./admin-vector-query"
import { accountSnapshot, permissionBody } from "./admin-account"
import {
  accessKey,
  accessKeyPage,
  accessKeyPageRequest,
  accessKeyProvider,
  accessKeyPrincipal,
  temporaryAccount,
  type AccessKeyListQuery,
} from "./admin-access-keys"
import {
  directoryId,
  directoryQuery,
  userDetails,
  type UserDetailsSnapshot,
  userRevision,
  type DirectoryUser,
  userPolicyPreview,
  groupDetails,
  groupMemberOperation,
  policyDetails,
  userDirectory,
  groupDirectory,
  serviceAccountDirectory,
  policyDirectory,
  type DirectoryPage,
  type DirectoryQuery,
  type DirectoryReader,
} from "./admin-directory"
import {
  bucketSettings,
  bucketCorsDocument,
  readBucketCorsSettings,
  readBucketEncryptionSettings,
  readBucketObjectLockSettings,
  readBucketVersioningSettings,
  type BucketVersioningStatus,
  readBucketPolicySettings,
  readBucketTagSettings,
  readQuota,
  type BucketQuota,
  type BucketEncryptionWrite,
  type BucketDefaultRetention,
  type BucketPolicyRevision,
  type BucketTagRevision,
} from "./admin-bucket-settings"
import { normalizeBucketCorsConfig, type BucketCorsConfiguration } from "./bucket-cors"
import { validTags, type CacheTag } from "./kv-cache/settings"
import { inspection, versionPage, objectRequestBody } from "./admin-objects"
import { deletionBody, objectJob, objectOperations, transferBody } from "./admin-object-jobs"
import type {
  Deletion as CreateObjectDeletionRequest,
  Transfer as CreateObjectTransferRequest,
} from "./admin-object-jobs"
import { adminRequestHeaders } from "./admin-request-headers"
import { randomUUID } from "./functions"
import { healJobId, healStatus } from "./admin-heal"
import { fileActions, fileExpansion } from "./admin-pool-expansion"
import { bucketProvisioner } from "./admin-bucket-setup"
import { objectZipSelection, objectZipArtifact, type ObjectZipCreator } from "./object-zip-download"

export type { BucketQuota } from "./admin-bucket-settings"

type QuotaReceipt = { quota: ReturnType<typeof readQuota>; reloadState: UpdateBucketQuotaResponse["reloadState"] }

export class UnconfirmedQuotaWrite extends Error {
  readonly retry: () => Promise<QuotaReceipt>
  constructor(cause: unknown, retry: () => Promise<QuotaReceipt>) {
    super("Could not confirm the quota change", { cause })
    this.retry = retry
  }
}

// Only operations with Console adapters are eligible for discovery.
const autoMethods = [
  "GetBucketQuota",
  "GetStorageUnits",
  "GetKvOverview",
  "GetRuntimeCapabilities",
  "GetScannerProgress",
  "GetScannerConfig",
  "UpdateScannerConfig",
  "GetHealJob",
  "GetReleaseInfo",
  "GetServerLicense",
  "GetClusterSnapshot",
  "GetCluster",
  "GetStorage",
  "GetDataUsage",
  "ListBucketSummaries",
  "ListObjectEntries",
  "GetBucketSettings",
  "InspectObject",
  "SearchObjectVersions",

  "DeleteBucket",
  "ModifyObjectTags",
  "CreateObjectZipDownload",
  "ProvisionBucket",
  "ResumeBucketProvisioning",
  "UpdateBucketQuota",
  "ClearBucketQuota",
  "UpdateBucketSettings",
  "ClearBucketSetting",
  "GetAccount",
  "GetAccountAdminStatus",
  ...accountWriteMethods,
  "CheckAccountPermissions",
  "GetModuleSwitches",
  "UpdateModuleSwitches",
  "UpdateStorageUnits",
  "GetKms",
  "GetKmsStatus",
  "GetKmsConfig",
  "CreateKmsKey",
  "UpdateKmsConfig",
  ...kmsKeyMethods,
  ...kmsBackupMethods,
  ...kmsLocalBackupMethods,
  ...kmsRekeyMethods,
  "ListUsers",
  "GetUser",
  "CreateUser",
  "SetUserAccess",
  "ResetUserSecret",
  "ResetUserMfa",
  "EnableUser",
  "DisableUser",
  "DeleteUser",
  "ListServiceAccounts",
  "GetServiceAccount",
  ...serviceAccountWrites,
  "ListAccessKeys",
  "GetAccessKey",
  "SearchAccessKeys",
  "GetTemporaryAccount",
  "GetOidcRuntime",
  "ListIdentityProviders",
  "GetIdentityProvider",
  ...oidcMethods,
  ...iamArchiveMethods,
  ...iamBatchMethods,
  ...policyWriteMethods,
  "ListGroups",
  "CreateGroup",
  "DeleteGroup",
  "AddGroupMembers",
  "RemoveGroupMembers",
  "BatchModifyGroupMembers",
  "EnableGroup",
  "DisableGroup",
  "ListPolicies",
  "GetGroup",
  "GetPolicy",
  "ListAuditTargets",
  "ListNotificationTargets",
  "ListTargetSubscriptions",
  ...targetMethods.ListAuditTargets,
  ...targetMethods.ListNotificationTargets,
  "GetBucketNotifications",
  "SaveBucketNotificationRule",
  "RemoveBucketNotificationRule",
  "GetBucketMigration",
  "GetBucketMigrationStatus",
  "UpdateBucketMigration",
  "ResetBucketMigration",
  "GetBucketBackfill",
  "StartBucketBackfill",
  "CancelBucketBackfill",
  "GetBucketReplication",
  "GetOperation",
  "ListOperations",
  "ListOperationResults",
  "CreateObjectTransfer",
  "CreateObjectDeletion",
  "SaveBucketReplicationRule",
  "RemoveBucketReplicationRule",
  "ListReplicationTargets",
  "DeleteReplicationTarget",
  "GetBucketLifecycle",
  "GetHourlyLifecycle",
  "UpdateHourlyLifecycle",
  "SaveBucketLifecycleRule",
  "RemoveBucketLifecycleRule",
  "ListTiers",
  "GetTierStats",
  "GetTransitionJob",
  "CreateTransitionJob",
  "CancelTransitionJob",
  "GetTierDeletionCheck",
  "RetryTierCleanup",
  "CreateTier",
  "UpdateTier",
  "DeleteTier",
  "CheckVectorKeys",
  "QueryVectorsByKey",
  "VerifyKvEntryRead",
  "ListPools",
  "GetPool",
  "GetPoolMaintenance",
  "ListDecommissions",
  "GetRebalance",
  "GetSiteResync",
  "GetSiteReplication",
  "GetSiteReplicationStatus",
  "GetSiteAdminEndpoint",
  "RegisterSiteAdminEndpoint",
  "AddReplicationSites",
  "RemoveReplicationSites",
  "UpdateReplicationSite",
  "UpdateSiteReplication",
  "CreateSiteResync",
  "CancelSiteResync",
] as const satisfies readonly (keyof typeof adminV5)[]

const bucketSettingsWriteMethods = ["GetBucketSettings", "UpdateBucketSettings", "ClearBucketSetting"] as const
type AdminMethod =
  | (typeof autoMethods)[number]
  | (typeof fileActions)[number]
  | ReturnType<typeof poolMovementMethods>[number]

type IamActions = ((method: AdminMethod, view?: string) => boolean) & {
  hasFeature: (feature: string) => boolean
}

interface AdminOptions {
  methods?: string
  accessKeyId?: string
  signal: AbortSignal
  errorHandler: IApiErrorHandler
}

function readKvOverview(bucket: string, includeSample: boolean, value: GetKvOverviewResponse): KvOverview {
  if (value?.name !== `buckets/${bucket}/kvOverview` || !validEtag(value.bindingEtag)) {
    throw new Error("Invalid KV overview")
  }
  const placement = validatedPlacement(value.placement)
  const overview: KvOverview = {
    bindingEtag: value.bindingEtag,
    placement: { ...placement, raw: JSON.stringify(placement) },
  }
  if (!includeSample) {
    if (value.sampleState !== undefined || value.sample !== undefined) throw new Error("Unexpected KV sample")
    return overview
  }
  if (value.sampleState === "PERMISSION_DENIED" || value.sampleState === "UNAVAILABLE") {
    if (value.sample !== undefined) throw new Error("Unexpected KV sample")
    return { ...overview, sample: { state: value.sampleState } }
  }
  if (value.sampleState !== "AVAILABLE" || !Array.isArray(value.sample) || value.sample.length > 4)
    throw new Error("Invalid KV sample")
  const keys = new Set<string>()
  const items = value.sample.map((item) => {
    if (
      typeof item?.key !== "string" ||
      !item.key ||
      keys.has(item.key) ||
      typeof item.etag !== "string" ||
      typeof item.lastModified !== "string" ||
      !Number.isFinite(Date.parse(item.lastModified))
    )
      throw new Error("Invalid KV sample entry")
    keys.add(item.key)
    return {
      key: item.key,
      size: parseUint64(item.sizeBytes),
      etag: item.etag,
      lastModified: new Date(item.lastModified),
    }
  })
  return { ...overview, sample: { state: "AVAILABLE", items } }
}

async function adminError(response: Response) {
  const payload = await response.json().catch(() => null)
  const error = payload?.error
  const info =
    Array.isArray(error?.details) &&
    error.details.find(
      (detail: Record<string, unknown>) =>
        detail?.["@type"] === "type.googleapis.com/google.rpc.ErrorInfo" && detail.domain === "admin.rustfs.com",
    )
  return Object.assign(
    new Error(typeof error?.message === "string" ? error.message : `Admin API error ${response.status}`),
    {
      status: response.status,
      code: typeof error?.status === "string" ? error.status : undefined,
      reason: typeof info?.reason === "string" ? info.reason : undefined,
    },
  )
}

function shareRead<T>(load: () => Promise<T>) {
  let request: Promise<T> | undefined
  return () =>
    (request ??= load().finally(() => {
      request = undefined
    }))
}

/** One instance per authenticated session and management endpoint. */
export function createAdminClient(
  endpoint: Pick<ApiClient, "resolveUrl">,
  transport: ApiTransport,
  { methods, signal, errorHandler, accessKeyId }: AdminOptions,
) {
  const pending = new Map<string, Promise<BucketQuota | null>>()

  async function sendV5(
    route: (typeof adminV5)[keyof typeof adminV5],
    {
      bucket,
      vector,
      id,
      query,
      scope = signal,
      body,
    }: {
      bucket?: string
      vector?: VectorScope
      id?: string
      query?: URLSearchParams
      scope?: AbortSignal
      body?: string
    } = {},
  ) {
    scope.throwIfAborted()
    const expectsBody = route.method === "POST" || route.method === "PATCH" || route.method === "PUT"
    if (expectsBody !== (body !== undefined)) throw new Error("Invalid Admin request body")
    const path = route.path
      .replace("{bucket}", encodeURIComponent(bucket ?? ""))
      .replace("{pool}", () => poolId(id ?? ""))
      .replace("{vectorBucket}", () => checkName(vector?.vectorBucketName ?? "", "bucket"))
      .replace("{index}", () => checkName(vector?.indexName ?? "", "index"))
      .replace("/kmsKeys/{key}", () => "/kmsKeys/" + kmsKeySegment(id ?? ""))
      .replace(
        /\{(?:user|group|policy|provider|section|serviceAccount|key|temporaryAccount|tier|target|operation|decommission|resync|site|setup|job|restore)\}/,
        () => encodeURIComponent(directoryId(id ?? "")),
      )
    const url = endpoint.resolveUrl(path + (query?.size ? "?" + query.toString().replaceAll("+", "%20") : ""))
    // Allow the server to report incomplete work after its own deadline.
    let timeout = 10_000
    if (
      route === adminV5.RemoveReplicationSites ||
      route === adminV5.AddReplicationSites ||
      route === adminV5.RegisterSiteAdminEndpoint
    )
      timeout = 60_000
    // Decommission writes serialize with the worker and persist a fenced pool transition.
    if (
      route === adminV5.CreateDecommission ||
      route === adminV5.CancelDecommission ||
      route === adminV5.ClearDecommission ||
      route === adminV5.CreateKmsBackup ||
      route === adminV5.ValidateKmsRestore ||
      route === adminV5.CreateKmsRestore ||
      route === adminV5.AbortKmsRestore ||
      route === adminV5.CreateKmsLocalBackup ||
      route === adminV5.ValidateKmsLocalRestore ||
      route === adminV5.CreateKmsLocalRestore ||
      route === adminV5.AbortKmsLocalRestore ||
      route === adminV5.ReloadKms
    )
      timeout = 60_000
    if (route === adminV5.VerifyKvEntryRead) timeout = 35_000
    if (route === adminV5.GetScannerProgress || route === adminV5.GetScannerConfig) timeout = 12_000
    if (route === adminV5.UpdateScannerConfig || route === adminV5.GetTierDeletionCheck) timeout = 15_000
    // The elected pool writer and its peers have separate, sequential commit deadlines.
    if (route === adminV5.ReloadPools) timeout = 720_000
    else if (fileActions.some((action) => adminV5[action] === route)) timeout = 35_000
    // Only escaped path separators need a signing decision. Discovery itself has none.
    const strictPathSegments =
      /%2f/i.test(path) && (await capabilities()).features?.includes("STRICT_PATH_SEGMENTS") === true
    const signAllQueryValues = route === adminV5.GetClusterSnapshot || route === adminV5.GetBucketSettings
    const requestSignal = AbortSignal.any([scope, AbortSignal.timeout(timeout)])
    requestSignal.throwIfAborted()
    const response = await transport.fetch(url, {
      method: route.method,
      ...((signAllQueryValues || strictPathSegments) && { aws: { signAllQueryValues, strictPathSegments } }),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: requestSignal,
      ...(body !== undefined && { body }),
      headers: adminRequestHeaders(route.method, body),
    })
    requestSignal.throwIfAborted()
    if (!response.ok) {
      if (response.status === 401) await errorHandler.handle401(url)
      throw await adminError(response)
    }
    const expectedStatus =
      route === adminV5.CreateIntegrityJobFromManifest
        ? 201
        : route === adminV5.SaveBucketReplicationRule || route === adminV5.StartBucketBackfill
          ? 202
          : 200
    const acceptedJob =
      response.status === 202 &&
      (route === adminV5.CreateObjectDeletion ||
        route === adminV5.CreateIamImport ||
        route === adminV5.ReloadPools ||
        route === adminV5.CreateObjectTransfer ||
        route === adminV5.DeleteTier ||
        route === adminV5.RetryTierCleanup ||
        route === adminV5.CreateTransitionJob)
    if (
      (response.status !== expectedStatus && !acceptedJob) ||
      (route === adminV5.IssueServiceAccount &&
        !response.headers
          .get("Cache-Control")
          ?.split(",")
          .some((value) => value.trim().toLowerCase() === "no-store")) ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")
    ) {
      throw new Error("Expected an Admin API JSON response")
    }
    const value = await response.json()
    requestSignal.throwIfAborted()
    return value
  }

  function discover() {
    // Preserve a failed background probe for the first reader, then allow an explicit refresh.
    return {
      expires: Date.now() + 60_000,
      result: sendV5(adminV5.GetApiCapabilities)
        .then(readCapabilities)
        .then(
          (capabilities) => ({ capabilities }),
          (error: unknown) => ({ error }),
        ),
    }
  }
  const configured = methods?.split(",").map((name) => name.trim()) ?? [
    ...Object.keys(adminV5),
    ...Object.keys(objectRoutes),
  ]
  const fileOptIn = configured.includes("ListPools") && configured.includes("GetOperation") ? fileActions : []
  const enabled: readonly AdminMethod[] = [...autoMethods, ...fileOptIn, ...poolMovementMethods(configured)].filter(
    (method) => configured.includes(method),
  )
  const useAccount = enabled.includes("GetAccount")
  let discovery = enabled.length ? discover() : undefined
  const invalidateDiscovery = () => {
    discovery = undefined
  }

  async function capabilities(): Promise<GetApiCapabilitiesResponse> {
    signal.throwIfAborted()
    if (!discovery || discovery.expires <= Date.now()) discovery = discover()
    const current = discovery
    const outcome = await current.result
    signal.throwIfAborted()
    if ("error" in outcome) {
      if (current === discovery) discovery = undefined
      throw outcome.error
    }
    return outcome.capabilities
  }

  function advertised({ methods, supportedViews }: GetApiCapabilitiesResponse, method: AdminMethod, view?: string) {
    const views = supportedViews?.find((item) => item.method === method)
    const defaultView =
      method === "GetAccount" ||
      method === "GetUser" ||
      method === "ListPools" ||
      method === "GetSiteReplication" ||
      method === "GetKmsRekeyStatus"
        ? "BASIC"
        : "FULL"
    return methods.includes(method) && (!view || (views ? views.views.includes(view) : view === defaultView))
  }

  async function supports(method: AdminMethod, view?: string, feature?: string) {
    signal.throwIfAborted()
    if (!enabled.includes(method)) return false
    const offer = await capabilities()
    return advertised(offer, method, view) && (!feature || offer.features?.includes(feature) === true)
  }

  // V5 method names only describe the local V5 routes, not the distributed object contract.
  function objectAvailable(offer: GetApiCapabilitiesResponse, method: ObjectMethod) {
    return (
      configured.includes(method) &&
      !!offer.features?.some(
        (feature) => feature === "OBJECT_MANAGEMENT_V2" || feature === "OBJECT_MANAGEMENT_V2/" + method,
      )
    )
  }

  async function supportsObject(method: ObjectMethod) {
    return configured.includes(method) && objectAvailable(await capabilities(), method)
  }

  const objects = createObjectClient(
    endpoint,
    transport,
    signal,
    (url) => errorHandler.handle401(url),
    adminError,
    async (method) => {
      if (!(await supportsObject(method))) throw new Error("Object management capability changed")
    },
  )

  function candidatePaging(offer: GetApiCapabilitiesResponse, parent: AdminMethod, list: AdminMethod, view?: string) {
    return (
      offer.features?.includes("CANDIDATE_PAGING") === true &&
      advertised(offer, parent) &&
      enabled.includes(list) &&
      advertised(offer, list, view)
    )
  }

  async function getHealJob(input: string, request: AbortSignal, pageToken?: string) {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    const id = healJobId(input)
    if (!id || (pageToken !== undefined && !pageToken)) throw new Error("Invalid heal query")
    if (!(await supports("GetHealJob"))) throw new Error("Heal job unavailable")
    const query = new URLSearchParams({ pageSize: "50" })
    if (pageToken) query.set("pageToken", pageToken)
    return healStatus(id, await sendV5(adminV5.GetHealJob, { id, query, scope }), pageToken)
  }

  async function getScannerProgress(request: AbortSignal): Promise<GetScannerProgressResponse | undefined> {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    if (!(await supports("GetScannerProgress"))) return undefined
    return sendV5(adminV5.GetScannerProgress, { scope })
  }

  async function getScannerConfig(request: AbortSignal): Promise<GetScannerConfigResponse | undefined> {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    if (!(await supports("GetScannerConfig"))) return undefined
    const writable = await supports("UpdateScannerConfig")
    const config: GetScannerConfigResponse = await sendV5(adminV5.GetScannerConfig, { scope })
    return { ...config, can_update: writable && config?.can_update === true }
  }

  async function updateScannerConfig(
    update: UpdateScannerConfigRequest,
    request: AbortSignal,
  ): Promise<UpdateScannerConfigResponse> {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    if (!(await supports("UpdateScannerConfig"))) throw new Error("Scanner configuration update unavailable")
    return sendV5(adminV5.UpdateScannerConfig, { scope, body: JSON.stringify(update) })
  }

  async function loadAccount(view: "BASIC" | "SESSION") {
    if (!(await supports("GetAccount", view))) return undefined
    const query = new URLSearchParams({ view })
    return accountSnapshot(await sendV5(adminV5.GetAccount, { query }), view, accessKeyId)
  }

  // Keep one result (including an error) for bootstrap, navigation and the profile.
  // Only an explicit refresh can reissue a selected session read.
  let session: ReturnType<typeof loadAccount> | undefined
  async function getAccountSession(refresh = false) {
    signal.throwIfAborted()
    if (!session || refresh) session = loadAccount("SESSION")
    const result = await session
    signal.throwIfAborted()
    return result
  }

  async function getAccountInfo(refresh = false) {
    const snapshot = (await getAccountSession(refresh)) ?? (await loadAccount("BASIC"))
    return snapshot?.profile
  }

  async function getAccountAdminStatus() {
    if (!(await supports("GetAccountAdminStatus"))) return undefined
    const status: GetAccountAdminStatusResponse = await sendV5(adminV5.GetAccountAdminStatus)
    if (status?.name !== "account/adminStatus" || typeof status.isAdmin !== "boolean") {
      throw new Error("Invalid account admin status")
    }
    return status.isAdmin
  }

  async function checkAccountPermissions(
    checks: CheckAccountPermissionsRequest["checks"],
  ): Promise<CheckAccountPermissionsResponse | undefined> {
    if (!(await supports("CheckAccountPermissions"))) return undefined
    return sendV5(adminV5.CheckAccountPermissions, { body: permissionBody(checks) })
  }

  async function checkVectorKeys(vector: VectorScope, keys: string[]) {
    const supported = await supports("CheckVectorKeys")
    signal.throwIfAborted()
    if (!supported) return undefined
    if (!Array.isArray(keys) || !keys.length || keys.length > 500) throw new Error("Invalid vector key count")
    const request: CheckVectorKeysRequest = { keys: [...keys] }
    if (!request.keys.every(validVectorKey) || new Set(request.keys).size !== request.keys.length)
      throw new Error("Invalid vector keys")
    const result: CheckVectorKeysResponse = await sendV5(adminV5.CheckVectorKeys, {
      vector,
      body: JSON.stringify(request),
    })
    if (
      !Array.isArray(result?.present) ||
      Object.keys(result).length !== 1 ||
      result.present.length !== request.keys.length ||
      !result.present.every((flag) => typeof flag === "boolean")
    )
      throw new Error("Invalid vector key check")
    return result.present
  }

  async function queryVectorsByKey(index: VectorScope, input: KeyQueryInput, request?: AbortSignal) {
    const context = request ? AbortSignal.any([signal, request]) : signal
    context.throwIfAborted()
    const supported = await supports("QueryVectorsByKey")
    context.throwIfAborted()
    if (!supported) return undefined
    const vector = indexScope(index)
    return prepareKeyQuery(input, async (body, page) => {
      const scope = page ? AbortSignal.any([context, page]) : context
      scope.throwIfAborted()
      if (!(await supports("QueryVectorsByKey"))) throw new Error("Vector query capability changed")
      return sendV5(adminV5.QueryVectorsByKey, { vector, body, scope })
    })
  }

  function targetReader(method: TargetMethod) {
    return async (
      query: DirectoryQuery,
      request?: AbortSignal,
      access?: { canRead: boolean; canManageAction: boolean },
    ) => {
      const scope = request ? AbortSignal.any([signal, request]) : signal
      scope.throwIfAborted()
      // A legacy manager used a separate list and a whole-record PUT. Decide
      // that path before the first business request, never from a write failure.
      const selectingWrites = access?.canManageAction && targetMethods[method].some((name) => enabled.includes(name))
      if (selectingWrites && !enabled.includes(method)) throw new Error("Target list is not enabled")
      const offer =
        enabled.includes(method) && (!access?.canManageAction || selectingWrites) ? await capabilities() : undefined
      scope.throwIfAborted()
      if (!offer || !advertised(offer, method, "FULL")) {
        if (query.pageToken !== undefined || (offer && targetMethods[method].some((name) => advertised(offer, name))))
          throw new Error("Target capability changed")
        return undefined
      }
      if (access && !access.canRead) throw new Error("Target directory unavailable")
      if (query.orderBy) throw new Error("Invalid target order")
      const params = directoryQuery(query)
      params.set("includeModuleState", "true")
      const page = targetPage(method, await sendV5(adminV5[method], { query: params, scope }), {
        available: (name) => access?.canManageAction !== false && enabled.includes(name) && advertised(offer, name),
        send: async (name, input) => {
          if (!(await supports(name)) || !(await supports(method, "FULL"))) throw new Error("Target capability changed")
          return sendV5(adminV5[name], { ...input, scope })
        },
      })
      checkPage(query, page.rows.length, page.nextPageToken)
      return page
    }
  }

  function directoryReader<Value, Row>(adapter: {
    method: "ListUsers" | "ListGroups" | "ListPolicies" | "ListServiceAccounts"
    query?: (query: DirectoryQuery) => URLSearchParams
    page: (value: Value) => DirectoryPage<Row>
  }): DirectoryReader<Row> {
    return async (query, request) => {
      const scope = request ? AbortSignal.any([signal, request]) : signal
      scope.throwIfAborted()
      const supported = await supports(adapter.method)
      scope.throwIfAborted()
      if (!supported) throw new Error("Directory capability changed")
      if (query.orderBy && (adapter.method !== "ListUsers" || !["name", "name desc"].includes(query.orderBy)))
        throw new Error("Invalid directory order")
      const page = adapter.page(
        await sendV5(adminV5[adapter.method], { query: (adapter.query ?? directoryQuery)(query), scope }),
      )
      checkPage(query, page.rows.length, page.nextPageToken)
      return page
    }
  }

  function listUserServiceAccounts(user: string, query: DirectoryQuery, request?: AbortSignal) {
    return directoryReader({
      ...serviceAccountDirectory,
      query: (input) => {
        const params = directoryQuery(input)
        params.set("parent", `users/${directoryId(user)}`)
        return params
      },
      page: (value: ListServiceAccountsResponse) => serviceAccountDirectory.page(value, user),
    })(query, request)
  }

  async function listAccessKeys(input: AccessKeyListQuery = {}, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supports("ListAccessKeys"))) {
      if (input.pageToken !== undefined) throw new Error("Access key list capability changed")
      return undefined
    }
    const { provider, parent } = input
    const page = accessKeyPageRequest(input)
    const query = pageQuery(page)
    if (provider !== undefined) query.set("provider", accessKeyProvider(provider))
    if (parent !== undefined) query.set("parent", accessKeyPrincipal(parent))
    return accessKeyPage(await sendV5(adminV5.ListAccessKeys, { query, scope }), page, {
      provider,
      principals: parent === undefined ? [] : [parent],
    })
  }

  async function getAccessKey(id: string, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supports("GetAccessKey"))) return undefined
    return accessKey(await sendV5(adminV5.GetAccessKey, { id, scope }), id)
  }

  async function searchAccessKeys(input: SearchAccessKeysRequest, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supports("SearchAccessKeys"))) {
      if (input.pageToken !== undefined) throw new Error("Access key search capability changed")
      return undefined
    }
    const { provider, principals, kind } = input
    accessKeyProvider(provider)
    if (!Array.isArray(principals)) throw new Error("Invalid access key principals")
    const parents = principals.map(accessKeyPrincipal)
    if (kind !== undefined && kind !== "SERVICE_ACCOUNT" && kind !== "STS") throw new Error("Invalid access key kind")
    const page = accessKeyPageRequest(input)
    const body = JSON.stringify({ provider, principals: parents, kind, ...page })
    return accessKeyPage(await sendV5(adminV5.SearchAccessKeys, { body, scope }), page, {
      provider,
      principals: parents,
      kind,
    })
  }

  async function getTemporaryAccount(id: string, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supports("GetTemporaryAccount"))) return undefined
    return temporaryAccount(await sendV5(adminV5.GetTemporaryAccount, { id, scope }), id)
  }

  async function getUserPolicyPreview(name: string, request: AbortSignal) {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    const supported = await supports("GetUser", "ACCESS")
    scope.throwIfAborted()
    if (!supported) return undefined
    const query = new URLSearchParams({ view: "ACCESS" })
    return userPolicyPreview(name, await sendV5(adminV5.GetUser, { id: name, query, scope }))
  }

  // These projections have no binding revision. Editors keep their complete legacy reads.
  const readUsers = directoryReader(userDirectory)
  const listUsers: DirectoryReader<DirectoryUser> = async (query, request) => {
    const page = await readUsers(query, request)
    if (!(await supports("DeleteUser"))) return page
    request?.throwIfAborted()
    // Bind deletion to the listed generation. Never substitute a later GetUser for a stale row.
    for (const row of page.rows) {
      const { accessKey, etag } = row
      let used = false
      row.remove = async () => {
        if (!page.server || !userRevision(etag)) throw new Error("Missing user revision")
        if (!(await supports("DeleteUser")) || used) throw new Error("User deletion is unavailable")
        used = true
        const result = await sendV5(adminV5.DeleteUser, {
          id: accessKey,
          query: new URLSearchParams({ etag, requestId: randomUUID() }),
        })
        if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length)
          throw new Error("Invalid user deletion receipt")
      }
    }
    return page
  }

  function assignmentReferences(kind: "groups" | "policies", ids: string[]) {
    if (!Array.isArray(ids) || ids.length > 100 || new Set(ids).size !== ids.length)
      throw new Error("Invalid user assignments")
    return ids.map((id) => {
      if (groupId(id).endsWith("__XLDIR__") || (kind === "policies" && id.includes(",")))
        throw new Error("Invalid user assignment")
      return kind + "/" + id
    })
  }

  function initialUserAccess(selection?: UserAssignments) {
    if (!selection || (!selection.groups.length && !selection.policies.length)) return undefined
    return {
      ...(selection.groups.length && { groups: assignmentReferences("groups", selection.groups) }),
      ...(selection.policies.length && { policies: assignmentReferences("policies", selection.policies) }),
    }
  }

  async function getUserCreator() {
    if (!(await supports("CreateUser"))) return undefined
    const feature = "CREATE_USER_INITIAL_ACCESS"
    const initialAccess = await supports("CreateUser", undefined, feature)
    let used = false
    return {
      initialAccess,
      async create(name: string, secretKey: string, selection?: UserAssignments) {
        const size = new TextEncoder().encode(directoryId(name)).length
        if (size < 3 || size > 250 || /\p{Cs}/u.test(name) || !isSecretKeyValid(secretKey) || /\p{Cs}/u.test(secretKey))
          throw new Error("Invalid user credentials")
        const access = initialUserAccess(selection)
        if (access && !initialAccess) throw new Error("Initial access is unavailable")
        const query = new URLSearchParams({ userId: name, requestId: randomUUID() })
        const input: CreateUserRequest = { secretKey, ...(access && { initialAccess: access }) }
        const body = JSON.stringify(input)
        if (new TextEncoder().encode(body).length > 16 * 1024) throw new Error("Invalid user creation request size")
        if (!(await supports("CreateUser", undefined, access ? feature : undefined)) || used)
          throw new Error("User creation is unavailable")
        used = true
        const result: CreateUserResponse = await sendV5(adminV5.CreateUser, { query, body })
        if (
          result?.name !== "users/" + name ||
          result.accessKey !== name ||
          result.status !== "ENABLED" ||
          !userRevision(result.etag)
        )
          throw new Error("Invalid user creation receipt")
      },
    }
  }

  async function getUserForEdit(name: string, requireV5 = false) {
    const actions = (["EnableUser", "DisableUser", "ResetUserSecret"] as const).filter((action) =>
      enabled.includes(action),
    )
    const offer = actions.length || enabled.includes("SetUserAccess") ? await capabilities() : undefined
    const canReset = actions.includes("ResetUserSecret") && !!offer && advertised(offer, "ResetUserSecret")
    const access = !!offer && enabled.includes("SetUserAccess") && advertised(offer, "SetUserAccess")
    const policiesOnly = offer?.features?.includes("USER_ACCESS_POLICIES_ONLY") === true
    const account = !!offer && actions.some((action) => advertised(offer, action))
    if (!offer || !enabled.includes("GetUser") || !advertised(offer, "GetUser", "DETAIL") || (!account && !access)) {
      if (requireV5 || canReset || access) throw new Error("User editing is unavailable")
      return undefined
    }
    const query = new URLSearchParams({ view: "DETAIL" })
    const value = await sendV5(adminV5.GetUser, { id: name, query })
    const detail = userDetails(name, value)
    const etag: unknown = value.etag
    if (!userRevision(etag)) throw new Error("Missing user revision")
    const action = detail.status === "enabled" ? "DisableUser" : "EnableUser"
    const canToggle = actions.includes(action) && advertised(offer, action)
    const accessEtag: unknown = value.accessEtag
    let used = false
    const saveAccess =
      access && userRevision(accessEtag) && detail.policies.state === "AVAILABLE" && detail.groups.state === "AVAILABLE"
        ? async ({
            policies,
            addGroups = [],
            removeGroups = [],
          }: Pick<SetUserAccessRequest, "policies" | "addGroups" | "removeGroups">) => {
            const changes = addGroups.length + removeGroups.length
            if (
              (policiesOnly && changes > 0) ||
              changes > 100 ||
              (policies === undefined && !changes) ||
              addGroups.some((id) => removeGroups.includes(id))
            )
              throw new Error("Invalid user assignments")
            const request: SetUserAccessRequest = {
              etag: accessEtag,
              requestId: randomUUID(),
              ...(policies !== undefined && { policies: assignmentReferences("policies", policies) }),
              ...(addGroups.length && { addGroups: assignmentReferences("groups", addGroups) }),
              ...(removeGroups.length && { removeGroups: assignmentReferences("groups", removeGroups) }),
            }
            const body = JSON.stringify(request)
            if (new TextEncoder().encode(body).length > 64 * 1024) throw new Error("Invalid user assignment size")
            if (!(await supports("SetUserAccess")) || !(await supports("GetUser", "DETAIL")) || used)
              throw new Error("User editing is unavailable")
            used = true
            const result: SetUserAccessResponse = await sendV5(adminV5.SetUserAccess, { id: name, body })
            if (
              result?.name !== value.name ||
              result.accessKey !== name ||
              result.status !== value.status ||
              !userRevision(result.etag) ||
              !userRevision(result.accessEtag)
            )
              throw new Error("Invalid user access receipt")
          }
        : undefined
    return {
      user: {
        status: detail.status,
        memberOf: detail.groups.state === "AVAILABLE" ? detail.groups.value : undefined,
        policies: detail.policies.state === "AVAILABLE" ? detail.policies.value : undefined,
      },
      editor: {
        canToggle,
        accessOnly: !account,
        access: access ? { save: saveAccess, policiesOnly } : undefined,
        resetSecret: canReset
          ? async (newSecretKey: string) => {
              if (!isSecretKeyValid(newSecretKey) || /\p{Cs}/u.test(newSecretKey))
                throw new Error("Invalid user credentials")
              if (!(await supports("ResetUserSecret")) || !(await supports("GetUser", "DETAIL")) || used)
                throw new Error("User editing is unavailable")
              used = true
              const input: ResetUserSecretRequest = { newSecretKey, etag }
              const result: ResetUserSecretResponse = await sendV5(adminV5.ResetUserSecret, {
                id: name,
                body: JSON.stringify(input),
              })
              if (
                typeof result?.sessionsRevoked !== "boolean" ||
                (result.propagationState !== undefined && typeof result.propagationState !== "string")
              )
                throw new Error("Invalid password change receipt")
              return result.sessionsRevoked
            }
          : undefined,
        async toggleStatus() {
          if (!canToggle || !(await supports(action)) || used) throw new Error("User editing is unavailable")
          used = true
          const input: EnableUserRequest = { etag, requestId: randomUUID() }
          const result = await sendV5(adminV5[action], { id: name, body: JSON.stringify(input) })
          if (
            result?.name !== value.name ||
            result.accessKey !== name ||
            result.status !== (action === "EnableUser" ? "ENABLED" : "DISABLED") ||
            !userRevision(result.etag) ||
            result.etag === etag
          )
            throw new Error("Invalid user status receipt")
        },
      },
    }
  }

  async function getUserForView(
    name: string,
    request?: AbortSignal,
    forReset = false,
  ): Promise<UserDetailsSnapshot | undefined> {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const canReset = forReset && (await supports("ResetUserMfa"))
    const supported = await supports("GetUser", "DETAIL")
    scope.throwIfAborted()
    if (!supported && forReset) throw new Error("User MFA reset requires user details")
    if (!supported) return undefined
    const query = new URLSearchParams({ view: "DETAIL" })
    const value = await sendV5(adminV5.GetUser, { id: name, query, scope })
    const detail = userDetails(name, value)
    if (!canReset || name === accessKeyId || !detail.mfa.value?.enabled) return detail
    // The enrollment can change independently of the user's profile.
    const etag: unknown = value.mfa.etag
    if (!userRevision(etag)) throw new Error("Missing MFA revision")
    let used = false
    return {
      ...detail,
      async resetMfa(reason: string) {
        scope.throwIfAborted()
        if (!validMfaResetReason(reason)) throw new Error("Invalid MFA reset reason")
        if (!(await supports("ResetUserMfa")) || used) throw new Error("MFA reset unavailable")
        used = true
        const input: ResetUserMfaRequest = { etag, reason }
        const result = await sendV5(adminV5.ResetUserMfa, { id: name, body: JSON.stringify(input), scope })
        if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length)
          throw new Error("Invalid MFA reset receipt")
      },
    }
  }

  async function getOidcRuntime(request: AbortSignal): Promise<GetOidcRuntimeResponse> {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    if (!(await supports("GetOidcRuntime"))) throw new Error("OIDC runtime unavailable")
    return sendV5(adminV5.GetOidcRuntime, { scope })
  }

  async function listIdentityProviders(query: ProviderQuery, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supports("ListIdentityProviders"))) {
      scope.throwIfAborted()
      if (query.pageToken !== undefined) throw new Error("Identity provider capability changed")
      return undefined
    }
    return providerPage(query, await sendV5(adminV5.ListIdentityProviders, { query: providerQuery(query), scope }))
  }

  async function getIdentityProvider(id: string) {
    if (!(await supports("GetIdentityProvider"))) return undefined
    return identityProvider(await sendV5(adminV5.GetIdentityProvider, { id: providerId(id) }), id)
  }

  function groupId(name: string) {
    if (/\p{Cs}/u.test(directoryId(name)) || new TextEncoder().encode(name).length > 255)
      throw new Error("Invalid group name")
    return name
  }

  async function getGroupForView(name: string) {
    if (!(await supports("GetGroup"))) return undefined
    return groupDetails(name, await sendV5(adminV5.GetGroup, { id: groupId(name) }))
  }

  async function prepareGroupDeletion(
    name: string,
    request?: AbortSignal,
    listed?: { etag: string; memberCount?: string },
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const available = (await supports("DeleteGroup")) && (listed !== undefined || (await supports("GetGroup")))
    scope.throwIfAborted()
    if (!available) return undefined
    const id = groupId(name)
    let etag: string | undefined
    if (listed) {
      if (listed.memberCount !== undefined) {
        if (!/^(0|[1-9][0-9]{0,19})$/.test(listed.memberCount)) throw new Error("Invalid group member count")
        if (listed.memberCount !== "0") return { empty: false as const }
      }
      etag = listed.etag
    } else {
      const value = await sendV5(adminV5.GetGroup, { id, scope })
      if (groupDetails(name, value).members.length) return { empty: false as const }
      etag = value.etag
    }
    if (!userRevision(etag)) throw new Error("Missing group revision")
    const query = new URLSearchParams({ etag, requestId: randomUUID() })
    let used = false
    return {
      // Membership may be private. The conditional DELETE always checks for an empty group.
      empty: listed && listed.memberCount === undefined ? undefined : (true as const),
      async remove() {
        if (!(await supports("DeleteGroup")) || used) throw new Error("Group deletion unavailable")
        used = true
        const value = await sendV5(adminV5.DeleteGroup, { id, query, scope })
        if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length)
          throw new Error("Invalid group deletion receipt")
      },
    }
  }

  function groupMember(member: string) {
    if (/\p{Cs}/u.test(directoryId(member)) || new TextEncoder().encode(member).length > 255)
      throw new Error("Invalid group member")
    return `users/${member}`
  }

  async function getGroupForEdit(name: string, requireV5 = false) {
    const actions = [
      "AddGroupMembers",
      "RemoveGroupMembers",
      "BatchModifyGroupMembers",
      "EnableGroup",
      "DisableGroup",
    ] as const
    type Action = (typeof actions)[number]
    function available(offer: GetApiCapabilitiesResponse, action: Action) {
      return (
        advertised(offer, "GetGroup") &&
        advertised(offer, action) &&
        (action !== "BatchModifyGroupMembers" ||
          (enabled.includes("GetOperation") && advertised(offer, "GetOperation")))
      )
    }
    const configured = actions.filter((action) => enabled.includes(action))
    const offer = configured.length && enabled.includes("GetGroup") ? await capabilities() : undefined
    const offered = offer ? configured.filter((action) => available(offer, action)) : []
    if (!offered.length) {
      if (requireV5) throw new Error("Group editing is unavailable")
      return undefined
    }
    const value = await sendV5(adminV5.GetGroup, { id: groupId(name) })
    const group = groupDetails(name, value)
    const etag: unknown = value.etag
    if (!validEtag(etag)) throw new Error("Missing group revision")
    const toggle = group.status === "enabled" ? "DisableGroup" : "EnableGroup"
    let used = false

    async function submit(
      action: Action,
      input: AddGroupMembersRequest | EnableGroupRequest | BatchModifyGroupMembersRequest,
    ) {
      const current = await capabilities()
      if (!offered.includes(action) || !available(current, action) || used)
        throw new Error("Group editing is unavailable")
      const body = JSON.stringify(input)
      if (new TextEncoder().encode(body).length > 1024 * 1024) throw new Error("Group edit exceeds 1 MiB")
      // A failed response can still mean the change was committed. Require a new snapshot before another write.
      used = true
      try {
        return await sendV5(adminV5[action], { id: name, body })
      } catch (error) {
        if (action !== "BatchModifyGroupMembers" || typeof (error as { status?: number })?.status === "number")
          throw error
        throw Object.assign(new Error("Unconfirmed group change", { cause: error }), {
          reason: "GROUP_CHANGE_UNCONFIRMED",
        })
      }
    }

    async function write(
      action: Exclude<Action, "BatchModifyGroupMembers">,
      input: AddGroupMembersRequest | EnableGroupRequest,
    ) {
      const result = await submit(action, input)
      const expected = action === "EnableGroup" ? "ENABLED" : action === "DisableGroup" ? "DISABLED" : value.status
      if (result?.name !== `groups/${name}` || result.status !== expected)
        throw new Error("Invalid group edit response")
    }

    async function batchModifyMembers(added: string[], removed: string[]) {
      const count = added.length + removed.length
      if (!added.length || !removed.length || count > 100 || new Set([...added, ...removed]).size !== count)
        throw new Error("Invalid group membership delta")
      const receipt = await submit("BatchModifyGroupMembers", {
        requestId: randomUUID(),
        requests: [
          { name: value.name, etag: value.etag, add: added.map(groupMember), remove: removed.map(groupMember) },
        ],
      })
      const operation: string = receipt?.name
      if (
        typeof operation !== "string" ||
        !/^operations\/batch-modify-group-members-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          operation,
        )
      )
        throw new Error("Invalid group operation name")
      const initial = groupMemberOperation(operation, receipt)
      return {
        name: operation,
        async check() {
          if (initial.done) return initial
          if (!(await supports("GetOperation"))) throw new Error("Group operation lookup is unavailable")
          return groupMemberOperation(
            operation,
            await sendV5(adminV5.GetOperation, { id: operation.slice("operations/".length) }),
          )
        },
      }
    }

    return {
      group,
      editor: {
        batchModifyMembers: offered.includes("BatchModifyGroupMembers") ? batchModifyMembers : undefined,
        canToggle: offered.includes(toggle),
        canAdd: offered.includes("AddGroupMembers"),
        canRemove: offered.includes("RemoveGroupMembers"),
        toggleStatus: () => write(toggle, { etag }),
        async changeMembers(added: string[], removed: string[]) {
          if (Boolean(added.length) === Boolean(removed.length)) throw new Error("Expected one group membership action")
          const action = added.length ? "AddGroupMembers" : "RemoveGroupMembers"
          await write(action, { etag, members: (added.length ? added : removed).map(groupMember) })
        },
      },
    }
  }

  async function prepareGroupCreation() {
    if (!(await supports("CreateGroup"))) throw new Error("Group creation is unavailable")
    return {
      createOnly: true,
      async submit(group: string, members: string[]) {
        signal.throwIfAborted()
        const utf8 = new TextEncoder()
        if (/[\s\p{Cs}]/u.test(directoryId(group)) || utf8.encode(group).length > 250)
          throw new Error("Invalid group name")
        const input: CreateGroupRequest = {}
        if (members.length) input.members = members.map(groupMember)
        const body = JSON.stringify(input)
        if (utf8.encode(body).length > 1024 * 1024) throw new Error("Group creation exceeds 1 MiB")
        if (!(await supports("CreateGroup"))) throw new Error("Group creation is unavailable")
        const result: CreateGroupResponse = await sendV5(adminV5.CreateGroup, {
          query: new URLSearchParams({ groupId: group }),
          body,
        })
        if (result?.name !== `groups/${group}` || result.status !== "ENABLED")
          throw new Error("Invalid group creation response")
      },
    }
  }

  async function getPolicyForView(name: string) {
    if (!(await supports("GetPolicy"))) return undefined
    return policyDetails(name, await sendV5(adminV5.GetPolicy, { id: name }))
  }

  // An absent reader selects the legacy flow before any business request. A cursor must never cross protocols.
  async function listBucketSummaries(
    query: BucketQuery,
    request?: AbortSignal,
    managementOnly = false,
    canReadKind?: () => Promise<boolean>,
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const offer = enabled.includes("ListBucketSummaries") ? await capabilities() : undefined
    scope.throwIfAborted()
    if (!offer || !advertised(offer, "ListBucketSummaries", query.view)) {
      if (managementOnly || query.pageToken) throw new Error("Bucket listing capability changed")
      return undefined
    }
    // Check the catalog grant only when the serving cluster can classify the list.
    if (query.kind && (!offer.features?.includes("BUCKET_KIND_FILTER") || (canReadKind && !(await canReadKind())))) {
      if (query.pageToken) throw new Error("Bucket listing capability changed")
      if (query.kind === "VECTOR" || query.allowS3 === false) return undefined
      query = { ...query, kind: undefined }
    }
    const remove = async (bucket: string, etag: string) => {
      scope.throwIfAborted()
      if (!(await supports("DeleteBucket"))) throw new Error("Bucket deletion capability changed")
      const result = await sendV5(adminV5.DeleteBucket, { bucket, query: new URLSearchParams({ etag }), scope })
      if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length)
        throw new Error("Invalid bucket deletion receipt")
    }
    return bucketPage(
      query,
      await sendV5(adminV5.ListBucketSummaries, { query: bucketQuery(query), scope }),
      enabled.includes("DeleteBucket") && advertised(offer, "DeleteBucket") ? remove : undefined,
    )
  }

  const listObjectEntries: ObjectReader = async (query, request) => {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supportsObject("ListObjectEntries"))) throw new Error("Object listing capability changed")
    return objectPage(
      query,
      await objects.request("ListObjectEntries", { bucket: query.bucket, query: objectQuery(query), scope }),
    )
  }

  async function selectObjectEntries() {
    return (await supportsObject("ListObjectEntries")) ? listObjectEntries : undefined
  }

  function objectLookup(id: string, scope?: AbortSignal) {
    let cancelId: string | undefined
    return {
      cancel: async () => {
        if (!(await supports("CancelOperation"))) throw new Error("Object operation cancellation unavailable")
        cancelId ??= randomUUID()
        const result = await sendV5(adminV5.CancelOperation, {
          id,
          scope,
          body: JSON.stringify({ requestId: cancelId }),
        })
        if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length)
          throw new Error("Invalid object cancellation")
      },
      read: async () => {
        if (!(await supports("GetOperation"))) throw new Error("Object operation lookup unavailable")
        return sendV5(adminV5.GetOperation, { id, scope })
      },
      results: async (query: URLSearchParams) => {
        if (!(await supports("ListOperationResults"))) throw new Error("Object operation results unavailable")
        return sendV5(adminV5.ListOperationResults, { id, query, scope })
      },
    }
  }

  async function listObjectOperations(bucket?: string, pageToken?: string, request?: AbortSignal) {
    if (bucket !== undefined && !validBucket(bucket)) throw new Error("Invalid operation bucket")
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const offer = enabled.includes("ListOperations") ? await capabilities() : undefined
    if (
      !offer ||
      (!advertised(offer, "ListOperations") &&
        !(bucket === undefined && offer.features?.includes("OBJECT_UPLOAD_HISTORY")))
    )
      throw new Error("Object operation history unavailable")
    const page = { pageSize: 20, pageToken }
    const query = pageQuery(page)
    query.set("target", bucket === undefined ? "objectUploads" : "buckets/" + bucket)
    const result = await sendV5(adminV5.ListOperations, { query, scope })
    checkPage(page, result.operations.length, result.nextPageToken)
    return objectOperations(result, bucket, (id) =>
      objectJob("operations/" + id, bucket!, undefined, objectLookup(id, scope)),
    )
  }

  async function objectSubmitter(method: "CreateObjectTransfer" | "CreateObjectDeletion", kv = false) {
    const deletion = method === "CreateObjectDeletion"
    const available = async () => {
      if (!enabled.includes(method)) return false
      const offer = await capabilities()
      const has = (name: AdminMethod) => enabled.includes(name) && advertised(offer, name)
      if (!(kv ? has(method) : objectAvailable(offer, method))) return false
      if (!has("GetOperation") || (deletion && !has("ListOperationResults")))
        throw new Error("Object operation lookup unavailable")
      return true
    }
    if (!(await available())) return
    return async (bucket: string, body: string, scope?: AbortSignal) => {
      scope?.throwIfAborted()
      if (!(await available())) throw new Error("Object operation capability changed")
      scope?.throwIfAborted()
      const requestId = randomUUID()
      const id = (deletion ? "object-deletion-" : "object-transfer-") + requestId
      return objectJob("operations/" + id, bucket, JSON.parse(body), {
        write: () => {
          const options = { bucket, body, query: new URLSearchParams({ requestId }), scope }
          return kv ? sendV5(adminV5[method], options) : objects.request(method, options)
        },
        ...objectLookup(id, scope),
      })
    }
  }

  async function getObjectTransfer() {
    const submit = await objectSubmitter("CreateObjectTransfer")
    if (submit)
      return async (input: CreateObjectTransferRequest) => submit(input.destination.bucket, transferBody(input))
  }

  async function getObjectDeletion() {
    const submit = await objectSubmitter("CreateObjectDeletion")
    if (submit)
      return async (bucket: string, input: CreateObjectDeletionRequest) => submit(bucket, deletionBody(bucket, input))
  }

  async function getKvEntryDeletion(
    bucket: string,
    keys: string[],
    bindingEtag: string | undefined,
    request: AbortSignal,
  ) {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    const submit = await objectSubmitter("CreateObjectDeletion", true)
    scope.throwIfAborted()
    if (!submit) return undefined
    if (!validCacheBucket(bucket)) throw new Error("Invalid KV bucket")
    const body = kvDeletionBody(keys, bindingEtag)
    let used = false
    return async () => {
      if (used) throw new Error("KV selection already submitted")
      used = true
      return submit(bucket, body, scope)
    }
  }

  async function getObjectZipDownload(hasPrefixes = false): Promise<ObjectZipCreator | undefined> {
    if (!(await supportsObject("CreateObjectZipDownload")) || !(await supportsObject("ReadObjectDownload")))
      return undefined
    return async (selection) => {
      const payload = objectZipSelection(selection)
      if (!hasPrefixes && payload.prefixes?.length) throw new Error("ZIP selection changed")
      const body = JSON.stringify({ ...payload, delivery: "ADMIN_MEDIA" })
      const requestId = randomUUID()
      const ticket = await objects.request("CreateObjectZipDownload", {
        query: new URLSearchParams({ requestId }),
        body,
      })
      return objectZipArtifact(requestId, ticket)
    }
  }

  async function getPoolMaintenance(request: AbortSignal) {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    if (!(await supports("GetPoolMaintenance"))) return undefined
    return readMaintenance(await sendV5(adminV5.GetPoolMaintenance, { scope }))
  }

  // Select once, before dispatch. A later capability change cannot switch a page,
  // a cursor or an in-progress operation back to the native management workflow.
  async function selectPoolReads(view: PoolView | undefined, rebalance: boolean): Promise<PoolReads | undefined> {
    if (!(view && enabled.includes("ListPools")) && !(rebalance && enabled.includes("GetRebalance"))) return undefined
    const offer = await capabilities()
    const available = (name: AdminMethod) => enabled.includes(name) && advertised(offer, name)
    async function scopeFor(request: AbortSignal, name: AdminMethod) {
      const scope = AbortSignal.any([signal, request])
      scope.throwIfAborted()
      if (!(await supports(name, name === "ListPools" ? view : undefined)))
        throw new Error("Pool read capability changed")
      return scope
    }
    const reads: PoolReads = {}
    const movement = poolMovement(available, supports, sendV5, signal)
    if (rebalance && available("GetRebalance")) {
      if (movement.rebalanceControls) reads.rebalanceControls = movement.rebalanceControls
      reads.getRebalance = async (request) =>
        readRebalance(await sendV5(adminV5.GetRebalance, { scope: await scopeFor(request, "GetRebalance") }))
    }
    if (view && enabled.includes("ListPools") && advertised(offer, "ListPools", view)) {
      reads.listPools = async (page, request) => {
        const query = poolQuery(view, page)
        const scope = await scopeFor(request, "ListPools")
        return readPoolPage(view, page, await sendV5(adminV5.ListPools, { scope, query }))
      }
      if (view === "OPERATIONS") {
        reads.supportsPoolReload = advertised(offer, "ReloadPools")
        if (movement.decommissionControls) reads.decommissionControls = movement.decommissionControls
      }
      const complete = (current: GetApiCapabilitiesResponse) =>
        view === "OPERATIONS" &&
        advertised(current, "ListPools", view) &&
        [...fileActions, "GetOperation" as const].every((name) => enabled.includes(name) && advertised(current, name))
      if (complete(offer)) {
        async function post(name: (typeof fileActions)[number], body: object, request: AbortSignal) {
          const scope = AbortSignal.any([signal, request])
          scope.throwIfAborted()
          if (!complete(await capabilities())) throw new Error("Pool maintenance capability changed")
          return sendV5(adminV5[name], { body: JSON.stringify(body), scope })
        }
        reads.fileExpansion = fileExpansion({
          list: reads.listPools,
          check: (config, request) => post("CheckPoolConfig", { config }, request),
          enter: (body, request) => post("EnterPoolMaintenance", body, request),
          exit: (body, request) => post("ExitPoolMaintenance", body, request),
          preflight: (body, request) => post("PreflightPoolReload", body, request),
          reload: (body, request) => post("ReloadPools", body, request),
          read: async (id, request) =>
            sendV5(adminV5.GetOperation, { id, scope: await scopeFor(request, "GetOperation") }),
        })
      }
      if (available("GetPool")) {
        reads.getPool = async (id, request) => {
          const scope = await scopeFor(request, "GetPool")
          return readPool(await sendV5(adminV5.GetPool, { id, scope }), id)
        }
      }
      if (available("ListDecommissions")) {
        reads.listDecommissions = async (page, request) => {
          const query = pageQuery(page)
          if (page.pool !== undefined) {
            poolId(page.pool)
            query.set("pool", page.pool)
          }
          const scope = await scopeFor(request, "ListDecommissions")
          return readDecommissions(page, await sendV5(adminV5.ListDecommissions, { scope, query }))
        }
      }
    }
    return reads.listPools || reads.getRebalance ? reads : undefined
  }

  async function getBucketHourlyLifecycle(bucket: string) {
    if (!validBucket(bucket)) throw new Error("Invalid lifecycle bucket")
    if (!(await supports("GetHourlyLifecycle"))) return null
    return readHourlyResource(bucket, await sendV5(adminV5.GetHourlyLifecycle, { bucket }))
  }

  async function putBucketHourlyLifecycle(bucket: string, revision: string, rules: HourlyLifecycleRule[]) {
    if (!validBucket(bucket)) throw new Error("Invalid lifecycle bucket")
    if (!(await supports("UpdateHourlyLifecycle"))) throw new Error("Hourly lifecycle unavailable")
    const body = hourlyResourceBody(bucket, revision, rules)
    const query = new URLSearchParams({ updateMask: "rules", requestId: randomUUID() })
    try {
      return readHourlyResource(bucket, await sendV5(adminV5.UpdateHourlyLifecycle, { bucket, body, query }))
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (signal.aborted || (status && status < 500 && status !== 408)) throw error
      throw Object.assign(new Error("Hourly lifecycle update unconfirmed"), { status, unconfirmedHourlyWrite: true })
    }
  }

  async function getBucketLifecycle(bucket: string, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!enabled.includes("GetBucketLifecycle")) return undefined
    const offer = await capabilities()
    if (!advertised(offer, "GetBucketLifecycle")) return undefined
    if (!validBucket(bucket)) throw new Error("Invalid lifecycle bucket")
    const result = bucketLifecycle(bucket, await sendV5(adminV5.GetBucketLifecycle, { bucket, scope }))
    const canContinue = (current: GetApiCapabilitiesResponse) =>
      candidatePaging(current, "GetBucketLifecycle", "ListTiers", "BASIC")
    async function nextTiers(pageToken: string) {
      scope.throwIfAborted()
      if (!pageToken || !canContinue(await capabilities())) throw new Error("Tier capability changed")
      const query = new URLSearchParams({ view: "BASIC", pageToken })
      return tierChoicePage(await sendV5(adminV5.ListTiers, { scope, query }))
    }
    return {
      ...result,
      canSaveRule: enabled.includes("SaveBucketLifecycleRule") && advertised(offer, "SaveBucketLifecycleRule"),
      canRemoveRule: enabled.includes("RemoveBucketLifecycleRule") && advertised(offer, "RemoveBucketLifecycleRule"),
      nextTiers: canContinue(offer) ? nextTiers : undefined,
    }
  }

  async function saveBucketLifecycleRule(bucket: string, body: SaveBucketLifecycleRuleRequest) {
    if (!validBucket(bucket) || !(await supports("SaveBucketLifecycleRule")))
      throw new Error("Lifecycle saving is unavailable")
    return bucketLifecycle(
      bucket,
      await sendV5(adminV5.SaveBucketLifecycleRule, { bucket, body: JSON.stringify(body) }),
    )
  }

  async function removeBucketLifecycleRule(bucket: string, body: RemoveBucketLifecycleRuleRequest) {
    if (!validBucket(bucket) || !(await supports("RemoveBucketLifecycleRule")))
      throw new Error("Lifecycle removal is unavailable")
    return bucketLifecycle(
      bucket,
      await sendV5(adminV5.RemoveBucketLifecycleRule, { bucket, body: JSON.stringify(body) }),
    )
  }

  async function listTiersWithStats(page: DirectoryQuery, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supports("ListTiers", "WITH_STATS"))) return undefined
    const query = directoryQuery(page)
    query.set("view", "WITH_STATS")
    return tierStatsPage(page, await sendV5(adminV5.ListTiers, { scope, query }))
  }

  async function getTierStats() {
    if (!(await supports("GetTierStats"))) return undefined
    return tierInventory(await sendV5(adminV5.GetTierStats))
  }

  async function createTier(provider: TierProviderType, input: TierFormValues) {
    if (!(await supports("CreateTier"))) return undefined
    const query = new URLSearchParams({ tierId: input.name, requestId: randomUUID() })
    const body = JSON.stringify(createTierBody(provider, input))
    await saveTier(input.name, provider, () => sendV5(adminV5.CreateTier, { query, body }), "Create Failed")
    return true
  }

  async function prepareTierUpdate(name: string, provider: string, revision?: string): Promise<TierEditor | undefined> {
    if (!(await supports("UpdateTier"))) return undefined
    const etag = tierRevision(revision)
    const json = provider === "gcs"
    return {
      name,
      json,
      async save(credentials) {
        const hasJson = "creds" in credentials
        if (json !== hasJson) throw new TierChangeError("Update Failed")
        const body = JSON.stringify(tierCredentialsBody(name, etag, credentials))
        const query = new URLSearchParams({ updateMask: "credentials", requestId: randomUUID() })
        await saveTier(name, provider, () => sendV5(adminV5.UpdateTier, { id: name, query, body }), "Update Failed")
      },
    }
  }

  async function deleteTier(name: string, revision?: string) {
    if (!(await supports("DeleteTier"))) return undefined
    if (!(await supports("GetOperation"))) throw new TierChangeError("Delete Failed")
    const requestId = randomUUID()
    const query = new URLSearchParams({ etag: tierRevision(revision), requestId })
    return tierOperationOnce(
      requestId,
      () => sendV5(adminV5.DeleteTier, { id: directoryId(name), query }),
      (id) => sendV5(adminV5.GetOperation, { id }),
    )
  }

  async function getTransitionJob(id: string) {
    if (!(await supports("GetTransitionJob"))) return undefined
    return transitionJob(id, await sendV5(adminV5.GetTransitionJob, { id: transitionJobId(id) }))
  }

  async function createTransitionJob(input: ManualTransitionRunOptions) {
    if (!(await supports("CreateTransitionJob"))) return undefined
    const request = transitionRequest(input)
    const body = JSON.stringify(request)
    const query = new URLSearchParams({ requestId: randomUUID() })
    const submit = async (): Promise<TransitionView> => {
      try {
        const value = await sendV5(adminV5.CreateTransitionJob, { query, body })
        const job = transitionJob(transitionJobId(value.name.slice("transitionJobs/".length)), value)
        if (job.bucket !== request.bucket) throw new Error("Unexpected transition bucket")
        return { ...job, tier: request.tier, dry_run: request.dryRun ?? false }
      } catch (error) {
        const failure = tierWriteError(error, "Transition job failed")
        if (failure.message !== tierWriteUnconfirmed) throw failure
        throw new UnconfirmedTransitionStart(async () => {
          if (!(await supports("CreateTransitionJob"))) throw new TierChangeError("Transition job failed")
          return submit()
        })
      }
    }
    return submit()
  }

  async function cancelTransitionJob(id: string, current?: TransitionView) {
    if (!(await supports("CancelTransitionJob"))) return undefined
    transitionJobId(id)
    if (current?.job_id && current.job_id !== id) throw new TierChangeError("Unable to load transition job")
    const job = current?.[transitionRevision] ? current : await getTransitionJob(id)
    if (!job?.[transitionRevision] || (current?.bucket && current.bucket !== job.bucket))
      throw new TierChangeError("Unable to load transition job")
    if (job.status !== "running" || job.cancel_requested) return job
    const body = JSON.stringify({ etag: job[transitionRevision], requestId: randomUUID() })
    try {
      const result = transitionJob(id, await sendV5(adminV5.CancelTransitionJob, { id, body }))
      if (result.bucket !== job.bucket || (result.status === "running" && !result.cancel_requested))
        throw new Error("Unexpected cancellation receipt")
      return result
    } catch (error) {
      throw tierWriteError(error, "Unable to cancel transition job")
    }
  }

  async function getTierDeletionCheck(
    tier: string,
  ): Promise<(GetTierDeletionCheckResponse & { retryCleanup?: TierCleanupAction | null }) | undefined> {
    if (!(await supports("GetTierDeletionCheck"))) return undefined
    const retry = await supports("RetryTierCleanup")
    if (retry && !(await supports("GetOperation"))) return undefined
    const check: GetTierDeletionCheckResponse = await sendV5(adminV5.GetTierDeletionCheck, { id: tier })
    if (!retry) return check
    const retryCleanup = prepareTierCleanup(
      tier,
      check,
      (body) => sendV5(adminV5.RetryTierCleanup, { id: tier, body: JSON.stringify(body) }),
      (id) => sendV5(adminV5.GetOperation, { id }),
      randomUUID,
    )
    return { ...check, retryCleanup }
  }

  async function getBucketMigration(bucket: string, revision?: MigrationRevision) {
    if (!(await supports("GetBucketMigration"))) return undefined
    if (!validBucket(bucket)) throw new Error("Invalid migration bucket")
    return migrationEditor(bucket, revision, await sendV5(adminV5.GetBucketMigration, { bucket }))
  }

  async function getBucketMigrationStatus(
    bucket: string,
    view: "BASIC" | "MANAGEMENT",
  ): Promise<GetBucketMigrationStatusResponse | undefined> {
    if (!(await supports("GetBucketMigrationStatus", view))) return undefined
    if (!validBucket(bucket)) throw new Error("Invalid migration bucket")
    return sendV5(adminV5.GetBucketMigrationStatus, { bucket, query: new URLSearchParams({ view }) })
  }

  async function updateBucketMigration(
    bucket: string,
    config: OnDemandMigrationConfig,
    validateOnly: boolean,
    revision?: MigrationRevision,
  ) {
    if (!(await supports("UpdateBucketMigration"))) return undefined
    if (!validBucket(bucket)) throw new Error("Invalid migration bucket")
    const input = migrationUpdate(bucket, config, revision)
    const query = new URLSearchParams({ updateMask: "enabled,source,credentials,filter,policy" })
    if (validateOnly) query.set("validateOnly", "true")
    else query.set("requestId", randomUUID())
    const result = await sendV5(adminV5.UpdateBucketMigration, { bucket, query, body: JSON.stringify(input) })
    return migrationSaved(input, revision, result, validateOnly)
  }

  async function resetBucketMigration(bucket: string, revision?: MigrationRevision) {
    if (!(await supports("ResetBucketMigration"))) return undefined
    if (!validBucket(bucket)) throw new Error("Invalid migration bucket")
    const body = JSON.stringify({ etag: migrationEtag(bucket, revision, "configEtag"), requestId: randomUUID() })
    const result = await sendV5(adminV5.ResetBucketMigration, { bucket, body })
    if (!result || typeof result !== "object" || Array.isArray(result) || Object.keys(result).length)
      throw new Error("Invalid migration reset response")
    return true
  }

  async function getBucketBackfill(bucket: string, runId: string, incarnation: string) {
    if (!(await supports("GetBucketBackfill"))) return undefined
    if (!validBucket(bucket) || !runId || !incarnation) throw new Error("Invalid migration backfill binding")
    return backfillProgress(bucket, runId, await sendV5(adminV5.GetBucketBackfill, { bucket }), incarnation)
  }

  async function startBucketBackfill(
    bucket: string,
    input: OnDemandMigrationBackfillRequest,
    revision?: MigrationRevision,
  ) {
    if (!(await supports("StartBucketBackfill"))) return undefined
    const skip = input.skip_existing ?? "always"
    if (!validBucket(bucket) || !["always", "etag_or_size"].includes(skip))
      throw new Error("Invalid migration backfill request")
    const requestId = randomUUID()
    const body = JSON.stringify({
      etag: migrationEtag(bucket, revision, "statusEtag"),
      prefix: input.prefix,
      skipExisting: skip === "always",
      dryRun: input.dry_run,
      requestId,
    })
    const result = await sendV5(adminV5.StartBucketBackfill, { bucket, body })
    return backfillStarted(bucket, requestId, revision, result)
  }

  async function cancelBucketBackfill(bucket: string, runId: string, incarnation?: string) {
    if (!(await supports("CancelBucketBackfill"))) return undefined
    if (!validBucket(bucket) || !runId) throw new Error("Invalid migration backfill binding")
    const result = await sendV5(adminV5.CancelBucketBackfill, { bucket, body: JSON.stringify({ runId }) })
    return cancelledBackfill(bucket, runId, result, incarnation)
  }

  async function getOperation(name: string, request?: AbortSignal) {
    if (!(await supports("GetOperation"))) return undefined
    const id = replicationOperationId(name)
    const scope = request ? AbortSignal.any([signal, request]) : signal
    return replicationOperation(name, await sendV5(adminV5.GetOperation, { id, scope }))
  }

  async function saveBucketReplicationRule(
    bucket: string,
    input: SaveBucketReplicationRuleRequest,
    request?: AbortSignal,
  ) {
    if (!enabled.includes("SaveBucketReplicationRule") || !enabled.includes("GetOperation")) return undefined
    const offer = await capabilities()
    if (!advertised(offer, "SaveBucketReplicationRule") || !advertised(offer, "GetOperation")) return undefined
    const { targetPatch, targetEtag, confirmSharedChange } = input.destination
    if (
      (targetPatch !== undefined || targetEtag !== undefined || confirmSharedChange !== undefined) &&
      !offer.features?.includes("SHARED_TARGET_CONFIRMATION")
    )
      throw new Error("Replication target capability changed")
    if (!validBucket(bucket) || !validEtag(input.etag)) throw new Error("Invalid replication rule revision")
    const name = `operations/save-replication-rule-${input.requestId}`
    replicationOperationId(name)
    const scope = request ? AbortSignal.any([signal, request]) : signal
    const receipt = await sendV5(adminV5.SaveBucketReplicationRule, { bucket, body: JSON.stringify(input), scope })
    return replicationOperation(name, receipt, bucket)
  }

  async function getBucketReplicationSnapshot(bucket: string, request: AbortSignal) {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    if (!enabled.includes("GetBucketReplication")) return undefined
    const offer = await capabilities()
    if (!advertised(offer, "GetBucketReplication")) return undefined
    const saveEnabled = enabled.includes("SaveBucketReplicationRule") && enabled.includes("GetOperation")
    if (saveEnabled && (!advertised(offer, "SaveBucketReplicationRule") || !advertised(offer, "GetOperation")))
      return undefined
    if (!validBucket(bucket)) throw new Error("Invalid replication bucket")
    const result = bucketReplicationSnapshot(bucket, await sendV5(adminV5.GetBucketReplication, { bucket, scope }))
    const canContinue = (current: GetApiCapabilitiesResponse) =>
      candidatePaging(current, "GetBucketReplication", "ListReplicationTargets")
    async function nextTargets(pageToken: string) {
      scope.throwIfAborted()
      if (!pageToken || !canContinue(await capabilities())) throw new Error("Replication target capability changed")
      const query = new URLSearchParams({ pageToken })
      const page = await sendV5(adminV5.ListReplicationTargets, { bucket, query, scope })
      return replicationTargetPage(bucket, page, pageToken)
    }
    async function deleteTarget(arn: string, etag: string) {
      scope.throwIfAborted()
      if (!validEtag(etag)) throw new Error("Invalid replication target revision")
      await sendV5(adminV5.DeleteReplicationTarget, { bucket, id: arn, query: new URLSearchParams({ etag }), scope })
    }
    const canDeleteTarget = enabled.includes("DeleteReplicationTarget") && advertised(offer, "DeleteReplicationTarget")
    const canRemove =
      enabled.includes("RemoveBucketReplicationRule") && advertised(offer, "RemoveBucketReplicationRule")
    const canSave = saveEnabled && validEtag(result.ruleEtag)
    const saveRule: SaveReplicationRule = async (draft, requestId) => {
      const etag = result.ruleEtag
      if (!validEtag(etag)) throw new Error("Replication rule revision is unavailable")
      const operationScope = AbortSignal.any([scope, AbortSignal.timeout(30_000)])
      let receipt = await saveBucketReplicationRule(bucket, { ...draft, etag, requestId }, operationScope)
      if (!receipt) throw new Error("Replication save capability changed")
      while (!receipt.done) {
        const current = await getOperation(receipt.name, operationScope)
        if (!current) throw new Error("Replication operation capability changed")
        receipt = replicationOperation(receipt.name, current, bucket)
        if (!receipt.done) await new Promise((resolve) => setTimeout(resolve, 500))
      }
      if (!receipt.response) throw new Error(receipt.error?.message ?? "Replication save failed")
      return receipt.response.state
    }
    async function removeRule(ruleId: string) {
      scope.throwIfAborted()
      const etag = result.ruleEtag
      if (!validEtag(etag) || !result.rules.some((rule) => rule.ruleId === ruleId && rule.readOnly === false))
        throw new Error("Replication rule removal is unavailable")
      const change: RemoveBucketReplicationRuleResponse = await sendV5(adminV5.RemoveBucketReplicationRule, {
        bucket,
        body: JSON.stringify({ ruleId, etag }),
        scope,
      })
      if (
        change?.ruleId !== ruleId ||
        !["SUCCEEDED", "PARTIAL"].includes(change.state) ||
        !Array.isArray(change.steps) ||
        !change.steps.some((step) => step?.step === "REMOVE_RULE" && step.state === "SUCCEEDED")
      )
        throw new Error("Invalid replication change result")
      return change
    }
    return {
      ...result,
      nextTargets: canContinue(offer) ? nextTargets : undefined,
      canUpdateTarget: canSave && offer.features?.includes("SHARED_TARGET_CONFIRMATION") === true,
      removeRule: canRemove ? removeRule : undefined,
      deleteTarget: canDeleteTarget ? deleteTarget : undefined,
      saveRule: canSave ? saveRule : undefined,
    }
  }

  async function getBucketNotifications(bucket: string, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!enabled.includes("GetBucketNotifications")) return undefined
    const offer = await capabilities()
    if (!advertised(offer, "GetBucketNotifications")) return undefined
    if (!validBucket(bucket)) throw new Error("Invalid notification bucket")
    const result = bucketNotifications(bucket, await sendV5(adminV5.GetBucketNotifications, { bucket, scope }))
    // A write response can add a target cursor even if the initial page was the last one.
    const canContinue = (current: GetApiCapabilitiesResponse) =>
      candidatePaging(current, "GetBucketNotifications", "ListNotificationTargets", "ARN")
    const more =
      (result.targets.data?.nextPageToken || (result.targets.state === "AVAILABLE" && result.rules.canEdit)) &&
      canContinue(offer)
    async function nextTargets(pageToken: string) {
      scope.throwIfAborted()
      if (!pageToken || !canContinue(await capabilities())) throw new Error("Notification target capability changed")
      const query = new URLSearchParams({ view: "ARN", pageToken })
      const page: ListNotificationTargetsResponse = await sendV5(adminV5.ListNotificationTargets, { query, scope })
      return notificationTargets(page.notificationTargets, page.nextPageToken, pageToken)
    }
    return {
      ...result,
      canSaveRule: enabled.includes("SaveBucketNotificationRule") && advertised(offer, "SaveBucketNotificationRule"),
      canRemoveRule:
        enabled.includes("RemoveBucketNotificationRule") && advertised(offer, "RemoveBucketNotificationRule"),
      nextTargets: more ? nextTargets : undefined,
    }
  }

  async function saveBucketNotificationRule(bucket: string, body: SaveBucketNotificationRuleRequest) {
    if (!validBucket(bucket) || !(await supports("SaveBucketNotificationRule")))
      throw new Error("Notification rule saving is unavailable")
    return bucketNotifications(
      bucket,
      await sendV5(adminV5.SaveBucketNotificationRule, { bucket, body: JSON.stringify(body) }),
    )
  }

  async function removeBucketNotificationRule(bucket: string, body: RemoveBucketNotificationRuleRequest) {
    if (!validBucket(bucket) || !(await supports("RemoveBucketNotificationRule")))
      throw new Error("Notification rule removal is unavailable")
    return bucketNotifications(
      bucket,
      await sendV5(adminV5.RemoveBucketNotificationRule, { bucket, body: JSON.stringify(body) }),
    )
  }

  async function getBucketSettings(bucket: string, view: "all" | "kv" | "navigation", request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!enabled.includes("GetBucketSettings")) return undefined
    const offer = await capabilities()
    if (!advertised(offer, "GetBucketSettings")) return undefined
    if (view === "navigation" && !offer.features?.includes("BUCKET_SETTINGS_NAVIGATION")) return undefined
    if (!validBucket(bucket)) throw new Error("Invalid settings bucket")
    const query =
      view === "kv"
        ? new URLSearchParams([
            ["sections", "policy"],
            ["sections", "tags"],
          ])
        : view === "navigation"
          ? new URLSearchParams({ view: "NAVIGATION" })
          : undefined
    const settings = bucketSettings(bucket, view, await sendV5(adminV5.GetBucketSettings, { bucket, query, scope }))
    if (view === "navigation" && settings.view === "all" && settings.writeOnly && !(await quotaEditOffer(offer)))
      throw Object.assign(new Error("Access denied"), { status: 403 })
    const writable = canWriteBucketSettings(offer)
    const tagRevision = writable ? settings.tagRevision : undefined
    const policyRevision =
      writable && offer.features?.includes("BUCKET_SETTINGS_POLICY_WRITE") ? settings.policyRevision : undefined
    return settings.view === "kv"
      ? { ...settings, tagRevision, policyRevision }
      : {
          ...settings,
          tagRevision,
          policyRevision,
          corsEtag: writable && supportsCorsWrites(offer) ? settings.corsEtag : undefined,
          objectLockEtag: canPatchBucketSettings(offer, "BUCKET_SETTINGS_OBJECT_LOCK_WRITE")
            ? settings.objectLockEtag
            : undefined,
          versioningEtag: canPatchBucketSettings(offer, "BUCKET_SETTINGS_VERSIONING_WRITE")
            ? settings.versioningEtag
            : undefined,
          encryptionRevision:
            writable && offer.features?.includes("BUCKET_SETTINGS_ENCRYPTION_WRITE")
              ? settings.encryptionRevision
              : undefined,
        }
  }

  function canWriteBucketSettings(offer: GetApiCapabilitiesResponse) {
    return bucketSettingsWriteMethods.every((method) => enabled.includes(method) && advertised(offer, method))
  }

  function canPatchBucketSettings(offer: GetApiCapabilitiesResponse, feature: string) {
    return (
      offer.features?.includes(feature) === true &&
      (["GetBucketSettings", "UpdateBucketSettings"] as const).every(
        (method) => enabled.includes(method) && advertised(offer, method),
      )
    )
  }

  function supportsCorsWrites(offer: GetApiCapabilitiesResponse) {
    return offer.features?.includes("BUCKET_SETTINGS_CORS_WRITE") === true
  }

  async function getBucketCorsSettings(bucket: string, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !(await supports("GetBucketSettings"))) throw new Error("Bucket CORS is unavailable")
    const query = new URLSearchParams({ sections: "cors" })
    return readBucketCorsSettings(bucket, await sendV5(adminV5.GetBucketSettings, { bucket, query, scope }))
  }

  async function saveBucketCors(
    bucket: string,
    etag: string,
    config: BucketCorsConfiguration | null,
    request?: AbortSignal,
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !validEtag(etag)) throw new Error("Invalid bucket CORS revision")
    const offer = await capabilities()
    if (!canWriteBucketSettings(offer) || !supportsCorsWrites(offer))
      throw new Error("Bucket CORS editing is unavailable")
    const cors = config ? bucketCorsDocument(normalizeBucketCorsConfig(config)) : null
    const result: UpdateBucketSettingsResponse | ClearBucketSettingResponse = cors
      ? await sendV5(adminV5.UpdateBucketSettings, {
          bucket,
          query: new URLSearchParams({ updateMask: "cors" }),
          body: JSON.stringify({
            name: `buckets/${bucket}/settings`,
            etag,
            cors,
          } satisfies UpdateBucketSettingsRequest),
          scope,
        })
      : await sendV5(adminV5.ClearBucketSetting, {
          bucket,
          body: JSON.stringify({ section: "cors", etag } satisfies ClearBucketSettingRequest),
          scope,
        })
    const saved = readBucketCorsSettings(bucket, result)
    if (
      "etag" in saved &&
      (saved.etag === etag || JSON.stringify(saved.config && bucketCorsDocument(saved.config)) !== JSON.stringify(cors))
    )
      throw new Error("Could not confirm saved bucket CORS")
    return saved
  }

  async function getBucketEncryptionSettings(bucket: string, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !(await supports("GetBucketSettings")))
      throw new Error("Bucket encryption is unavailable")
    const query = new URLSearchParams({ sections: "encryption" })
    return readBucketEncryptionSettings(bucket, await sendV5(adminV5.GetBucketSettings, { bucket, query, scope }))
  }

  async function saveBucketEncryption(
    bucket: string,
    etag: string,
    encryption: BucketEncryptionWrite | null,
    request?: AbortSignal,
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !validEtag(etag)) throw new Error("Invalid bucket encryption revision")
    const offer = await capabilities()
    if (!canWriteBucketSettings(offer) || !offer.features?.includes("BUCKET_SETTINGS_ENCRYPTION_WRITE"))
      throw new Error("Bucket encryption editing is unavailable")
    const result: UpdateBucketSettingsResponse | ClearBucketSettingResponse = encryption
      ? await sendV5(adminV5.UpdateBucketSettings, {
          bucket,
          query: new URLSearchParams({ updateMask: "encryption" }),
          body: JSON.stringify({
            name: `buckets/${bucket}/settings`,
            etag,
            encryption,
          } satisfies UpdateBucketSettingsRequest),
          scope,
        })
      : await sendV5(adminV5.ClearBucketSetting, {
          bucket,
          body: JSON.stringify({ section: "encryption", etag } satisfies ClearBucketSettingRequest),
          scope,
        })
    const saved = readBucketEncryptionSettings(bucket, result)
    if ("etag" in saved) {
      const rules = saved.writable?.rules
      const matches = encryption
        ? rules?.length === encryption.rules.length &&
          encryption.rules.every((rule, index) => {
            const stored = rules[index]
            return (
              stored.sseAlgorithm === rule.sseAlgorithm &&
              (stored.kmsMasterKeyId === rule.kmsMasterKeyId ||
                (index === 0 && rule.sseAlgorithm === "aws:kms" && !rule.kmsMasterKeyId && !!stored.kmsMasterKeyId)) &&
              stored.bucketKeyEnabled === rule.bucketKeyEnabled &&
              JSON.stringify(stored.blockedEncryptionTypes) === JSON.stringify(rule.blockedEncryptionTypes)
            )
          })
        : saved.state === "NOT_CONFIGURED"
      if (saved.etag === etag || !matches) throw new Error("Could not confirm saved bucket encryption")
    }
    return saved
  }

  async function getBucketPolicySettings(bucket: string, requireBinding: boolean, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !(await supports("GetBucketSettings"))) throw new Error("Bucket policy is unavailable")
    const query = new URLSearchParams({ sections: "policy" })
    return readBucketPolicySettings(
      bucket,
      await sendV5(adminV5.GetBucketSettings, { bucket, query, scope }),
      requireBinding,
    )
  }

  async function saveBucketPolicy(
    bucket: string,
    revision: BucketPolicyRevision,
    policy: string | null,
    request?: AbortSignal,
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const { etag, bindingEtag } = revision
    if (!validBucket(bucket) || !validEtag(etag) || (bindingEtag !== undefined && !validEtag(bindingEtag)))
      throw new Error("Invalid bucket policy revision")
    const offer = await capabilities()
    if (!canWriteBucketSettings(offer) || !offer.features?.includes("BUCKET_SETTINGS_POLICY_WRITE"))
      throw new Error("Bucket policy editing is unavailable")
    let result: UpdateBucketSettingsResponse | ClearBucketSettingResponse
    if (policy !== null) {
      const document: unknown = JSON.parse(policy)
      if (!document || typeof document !== "object" || Array.isArray(document)) throw new Error("Invalid bucket policy")
      const fields = JSON.stringify({ name: `buckets/${bucket}/settings`, etag, bindingEtag })
      // Keep the JSON token sequence for the same server-side validation used by S3.
      result = await sendV5(adminV5.UpdateBucketSettings, {
        bucket,
        query: new URLSearchParams({ updateMask: "policy" }),
        body: `${fields.slice(0, -1)},"policy":${policy}}`,
        scope,
      })
    } else {
      result = await sendV5(adminV5.ClearBucketSetting, {
        bucket,
        body: JSON.stringify({ section: "policy", etag, bindingEtag } satisfies ClearBucketSettingRequest),
        scope,
      })
    }
    const saved = readBucketPolicySettings(bucket, result, bindingEtag !== undefined)
    if (
      "revision" in saved &&
      (saved.revision.etag === etag ||
        saved.revision.bindingEtag !== bindingEtag ||
        saved.state !== (policy === null ? "NOT_CONFIGURED" : "AVAILABLE"))
    )
      throw new Error("Could not confirm saved bucket policy")
    return saved
  }

  async function getBucketObjectLockSettings(bucket: string, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !(await supports("GetBucketSettings"))) throw new Error("Object Lock is unavailable")
    const query = new URLSearchParams({ sections: "objectLock" })
    return readBucketObjectLockSettings(bucket, await sendV5(adminV5.GetBucketSettings, { bucket, query, scope }))
  }

  async function saveBucketObjectLock(
    bucket: string,
    etag: string,
    defaultRetention: BucketDefaultRetention | undefined,
    request?: AbortSignal,
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !validEtag(etag)) throw new Error("Invalid object lock revision")
    if (!canPatchBucketSettings(await capabilities(), "BUCKET_SETTINGS_OBJECT_LOCK_WRITE"))
      throw new Error("Object Lock editing is unavailable")
    const body = {
      name: `buckets/${bucket}/settings`,
      etag,
      objectLock: { enabled: true, defaultRetention },
    } satisfies UpdateBucketSettingsRequest
    const result: UpdateBucketSettingsResponse = await sendV5(adminV5.UpdateBucketSettings, {
      bucket,
      query: new URLSearchParams({ updateMask: "objectLock" }),
      body: JSON.stringify(body),
      scope,
    })
    const saved = readBucketObjectLockSettings(bucket, result)
    if (saved.state === "NOT_CONFIGURED") throw new Error("Could not confirm saved Object Lock settings")
    if (saved.state === "AVAILABLE") {
      const retention = saved.configuration.ObjectLockConfiguration.Rule?.DefaultRetention
      if (
        saved.etag === etag ||
        retention?.Mode !== defaultRetention?.mode ||
        retention?.Days !== defaultRetention?.days ||
        retention?.Years !== defaultRetention?.years
      )
        throw new Error("Could not confirm saved Object Lock settings")
    }
    return saved
  }

  async function getBucketVersioningSettings(bucket: string, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !(await supports("GetBucketSettings"))) throw new Error("Versioning is unavailable")
    return readBucketVersioningSettings(
      bucket,
      await sendV5(adminV5.GetBucketSettings, {
        bucket,
        query: new URLSearchParams({ sections: "versioning" }),
        scope,
      }),
    )
  }

  async function saveBucketVersioning(
    bucket: string,
    etag: string,
    versioning: BucketVersioningStatus,
    request?: AbortSignal,
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !validEtag(etag)) throw new Error("Invalid versioning revision")
    if (!canPatchBucketSettings(await capabilities(), "BUCKET_SETTINGS_VERSIONING_WRITE"))
      throw new Error("Versioning editing is unavailable")
    const body = { name: `buckets/${bucket}/settings`, etag, versioning } satisfies UpdateBucketSettingsRequest
    const result = await sendV5(adminV5.UpdateBucketSettings, {
      bucket,
      query: new URLSearchParams({ updateMask: "versioning" }),
      body: JSON.stringify(body),
      scope,
    })
    const saved = readBucketVersioningSettings(bucket, result)
    if (
      saved.state === "NOT_CONFIGURED" ||
      (saved.state === "AVAILABLE" && (saved.etag === etag || saved.versioning.Status.toUpperCase() !== versioning))
    )
      throw new Error("Could not confirm saved versioning settings")
    return saved
  }

  async function getBucketTagSettings(bucket: string, requireBinding: boolean, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!validBucket(bucket) || !(await supports("GetBucketSettings"))) throw new Error("Bucket tags are unavailable")
    const query = new URLSearchParams({ sections: "tags" })
    return readBucketTagSettings(
      bucket,
      await sendV5(adminV5.GetBucketSettings, { bucket, query, scope }),
      requireBinding,
    )
  }

  async function saveBucketTags(bucket: string, revision: BucketTagRevision, tags: CacheTag[], request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const { etag, bindingEtag } = revision
    if (!validBucket(bucket) || !validEtag(etag) || (bindingEtag !== undefined && !validEtag(bindingEtag)))
      throw new Error("Invalid bucket tag revision")
    if (!validTags(tags)) throw new Error("Invalid bucket tag set")
    if (
      !bucketSettingsWriteMethods.every((method) => enabled.includes(method)) ||
      !canWriteBucketSettings(await capabilities())
    )
      throw new Error("Bucket tag editing is unavailable")
    const result: UpdateBucketSettingsResponse | ClearBucketSettingResponse = tags.length
      ? await sendV5(adminV5.UpdateBucketSettings, {
          bucket,
          query: new URLSearchParams({ updateMask: "tags" }),
          body: JSON.stringify({
            name: `buckets/${bucket}/settings`,
            etag,
            bindingEtag,
            tags: tags.map(({ Key, Value }) => ({ key: Key, value: Value })),
          } satisfies UpdateBucketSettingsRequest),
          scope,
        })
      : await sendV5(adminV5.ClearBucketSetting, {
          bucket,
          body: JSON.stringify({ section: "tags", etag, bindingEtag } satisfies ClearBucketSettingRequest),
          scope,
        })
    if (Object.keys(result?.sections ?? {}).some((section) => section !== "tags"))
      throw new Error("Unexpected bucket settings in tag response")
    const saved = readBucketTagSettings(bucket, result, bindingEtag !== undefined)
    if ("revision" in saved) {
      const expected = new Map(tags.map(({ Key, Value }) => [Key, Value]))
      if (
        saved.revision.etag === etag ||
        saved.revision.bindingEtag !== bindingEtag ||
        saved.tags.length !== expected.size ||
        saved.tags.some(({ Key, Value }) => expected.get(Key) !== Value)
      )
        throw new Error("Could not confirm saved bucket tags")
    }
    return saved
  }

  async function inspectObject(
    bucket: string,
    input: InspectObjectRequest & { sections?: ("metadata" | "tags" | "retention" | "legalHold")[] },
    request?: AbortSignal,
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!enabled.includes("InspectObject")) return undefined
    const offer = await capabilities()
    if (!objectAvailable(offer, "InspectObject")) return undefined
    const selector = { object: input.object, ...(input.versionId !== undefined && { versionId: input.versionId }) }
    const body = objectRequestBody(bucket, {
      ...selector,
      ...(input.sections && { sections: input.sections }),
      includeActions: true,
    })
    const editable = objectAvailable(offer, "ModifyObjectTags")
    return inspection(
      selector,
      await objects.request("InspectObject", { bucket, body, scope }),
      editable
        ? async (change) => {
            scope.throwIfAborted()
            const body = objectRequestBody(bucket, { ...change, requestId: randomUUID() })
            return objects.request("ModifyObjectTags", { bucket, body, scope })
          }
        : undefined,
      !!input.sections,
    )
  }

  async function searchObjectVersions(bucket: string, input: SearchObjectVersionsRequest, request?: AbortSignal) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (!(await supportsObject("SearchObjectVersions"))) {
      if (input.pageToken !== undefined) throw new Error("Version listing capability changed")
      return undefined
    }
    const body = objectRequestBody(bucket, {
      object: input.object,
      includeActions: true,
      pageSize: input.pageSize,
      pageToken: input.pageToken,
    })
    return versionPage(input, await objects.request("SearchObjectVersions", { bucket, body, scope }))
  }

  async function getRunningStatus(sections: StatusSection[], request: AbortSignal) {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    const selected = sections.map((section) => statusMethods[section])
    const snapshotEnabled = enabled.includes("GetClusterSnapshot")
    const singleRead = sections.length === 1 && sections[0] !== "system"
    const canNegotiate =
      (snapshotEnabled || singleRead) && selected.length > 0 && selected.every((method) => enabled.includes(method))
    const advertised = canNegotiate ? await capabilities() : undefined
    scope.throwIfAborted()
    const result = await readRunningStatus(sections, {
      advertised:
        advertised && selected.every((method) => advertised.methods.includes(method)) ? advertised : undefined,
      snapshotEnabled,
      read: (route, query) => sendV5(route, { query, scope }),
    })
    scope.throwIfAborted()
    return result
  }

  async function getSystemInfo(
    request?: AbortSignal,
    options?: { includeInventory?: boolean; suppress403Redirect?: boolean },
  ) {
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    // Site replication only needs the deployment ID. The quick navigator and alerts need node inventory.
    if (options?.includeInventory === false) {
      if (await supports("GetCluster")) return clusterIdentity(await sendV5(adminV5.GetCluster, { scope }))
      throw new Error("Cluster information unavailable")
    }
    const { system } = await getRunningStatus(["system"], scope)
    scope.throwIfAborted()
    if (!system?.value) throw new Error("Cluster information unavailable")
    return system.value
  }

  async function getKvOverview(
    engine: Pick<KvClient, "placement">,
    bucket: string,
    includeSample: boolean,
    request?: AbortSignal,
  ): Promise<KvOverview> {
    if (!validCacheBucket(bucket)) throw new Error("Invalid bucket name")
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    const supported = await supports("GetKvOverview")
    scope.throwIfAborted()
    if (supported) {
      const query = includeSample ? new URLSearchParams({ includeSample: "true" }) : undefined
      return readKvOverview(bucket, includeSample, await sendV5(adminV5.GetKvOverview, { bucket, query, scope }))
    }
    const placement = await assertKvBinding(engine, bucket, scope)
    scope.throwIfAborted()
    return { placement }
  }

  async function verifyKvEntryRead(
    engine: Pick<KvClient, "placement" | "verify">,
    bucket: string,
    key: string,
    bindingEtag: string | undefined,
    request?: AbortSignal,
  ): Promise<{ state: "readable" | "missing"; bytesVerified?: bigint }> {
    if (!validCacheBucket(bucket) || typeof key !== "string" || !validEntryKey(key))
      throw new Error("Invalid KV target")
    if (bindingEtag !== undefined && !validEtag(bindingEtag)) throw new Error("Invalid KV binding")
    const scope = request ? AbortSignal.any([signal, request]) : signal
    scope.throwIfAborted()
    if (bindingEtag !== undefined && (await supports("VerifyKvEntryRead"))) {
      const input: VerifyKvEntryReadRequest = { key, bindingEtag }
      const body = JSON.stringify(input)
      if (new TextEncoder().encode(body).length > 16 * 1024) throw new Error("KV verification exceeds 16 KiB")
      const result: VerifyKvEntryReadResponse = await sendV5(adminV5.VerifyKvEntryRead, { bucket, body, scope })
      if (result?.state === "MISSING" && Object.keys(result).length === 1) return { state: "missing" }
      if (result?.state === "READABLE" && Object.keys(result).length === 2)
        return { state: "readable", bytesVerified: parseUint64(result.bytesVerified) }
      throw new Error("Invalid KV read verification")
    }

    // Only the native flow needs a separate binding check. The v5 service checks the binding before and after the read.
    scope.throwIfAborted()
    await assertKvBinding(engine, bucket, scope)
    scope.throwIfAborted()
    const state = await engine.verify(bucket, key, scope)
    scope.throwIfAborted()
    return { state }
  }

  const getRuntimeCapabilities = shareRead(async (): Promise<RuntimeCapabilitiesNormalization> => {
    if (await supports("GetRuntimeCapabilities")) {
      return { capabilities: readRuntimeFeatures(await sendV5(adminV5.GetRuntimeCapabilities)) }
    }
    throw new Error("Runtime capabilities unavailable")
  })

  const getServerLicense = shareRead(async () => {
    if (!(await supports("GetServerLicense"))) return null
    return readServerLicense(await sendV5(adminV5.GetServerLicense))
  })

  const getReleaseInfo = shareRead(async () => {
    if (await supports("GetReleaseInfo")) return readReleaseInfo(await sendV5(adminV5.GetReleaseInfo))
    throw new Error("Release information unavailable")
  })

  // Keep the protocol and revision bound to the latest read in this session.
  let currentSwitches: ModuleSwitchSnapshot | undefined
  let switchRead = 0
  const getModuleSwitches = shareRead(async () => {
    currentSwitches = undefined
    switchRead++
    if (await supports("GetModuleSwitches")) {
      const writable = await supports("UpdateModuleSwitches", undefined, "MODULE_CONVERGENCE")
      currentSwitches = readModuleSwitches(await sendV5(adminV5.GetModuleSwitches), writable)
    } else throw new Error("Module switches unavailable")
    return currentSwitches
  })

  async function saveModuleSwitches(snapshot: ModuleSwitchSnapshot, changes: ModuleSwitchPayload) {
    signal.throwIfAborted()
    const { notify_enabled, audit_enabled } = changes
    if (
      !currentSwitches ||
      snapshot !== currentSwitches ||
      typeof notify_enabled !== "boolean" ||
      typeof audit_enabled !== "boolean" ||
      (snapshot.notify_source === "env" && notify_enabled !== snapshot.notify_enabled) ||
      (snapshot.audit_source === "env" && audit_enabled !== snapshot.audit_enabled)
    )
      throw new Error("Module switches are read-only or require a refresh")
    if (snapshot.v5) {
      const request = moduleSwitchUpdate(snapshot, changes)
      const read = switchRead
      currentSwitches = undefined
      if (
        !(await supports("GetModuleSwitches")) ||
        !(await supports("UpdateModuleSwitches", undefined, "MODULE_CONVERGENCE")) ||
        read !== switchRead
      )
        throw new Error("Module switches require a refresh")
      const query = new URLSearchParams({ updateMask: "switches", requestId: randomUUID() })
      const value = await sendV5(adminV5.UpdateModuleSwitches, { query, body: JSON.stringify(request) })
      const result = readUpdatedModuleSwitches(value, request)
      if (read === switchRead && !("readDenied" in result)) currentSwitches = result
      return result
    }
    throw new Error("Module switches require a refresh")
  }

  const loadSiteHealth = shareRead(() =>
    sendV5(adminV5.GetSiteReplication, { query: new URLSearchParams({ view: "HEALTH" }) }),
  )

  // Pin one transport for preflight, conditional writes and readback.
  async function selectSiteBindings() {
    if (!(await supports("GetSiteAdminEndpoint"))) throw new Error("Site registration unavailable")
    const writable = await supports("RegisterSiteAdminEndpoint")
    const identity = await supports("GetCluster")
    return {
      async localDeployment() {
        if (!identity) throw new Error("Site identity unavailable")
        return clusterIdentity(await sendV5(adminV5.GetCluster)).deploymentId
      },
      async readBinding(deploymentId: string) {
        return sendV5(adminV5.GetSiteAdminEndpoint, { query: new URLSearchParams({ deploymentId }) })
      },
      async registerBinding(input: RegisterSiteAdminEndpointRequest) {
        if (!writable) throw new Error("Site registration unavailable")
        return sendV5(adminV5.RegisterSiteAdminEndpoint, { body: JSON.stringify(input) })
      },
    }
  }

  async function getSiteRepairOperation(id: string, request: AbortSignal): Promise<GetOperationResponse> {
    const scope = AbortSignal.any([signal, request])
    scope.throwIfAborted()
    if (!(await supports("GetOperation"))) throw new Error("Site repair operation unavailable")
    return sendV5(adminV5.GetOperation, { id: "repair-site-replication-" + directoryId(id), scope })
  }

  async function getSiteOverview(view: "BASIC" | "HEALTH" = "HEALTH") {
    if (!enabled.includes("GetSiteReplication")) return undefined
    const offer = await capabilities()
    const health = advertised(offer, "GetSiteReplication", "HEALTH")
    const basic = advertised(offer, "GetSiteReplication", "BASIC")
    if (!health && !basic) return undefined
    const combined = health && (view === "HEALTH" || !basic)
    const topology = withSiteActions(
      readSiteOverview(
        combined
          ? await loadSiteHealth()
          : await sendV5(adminV5.GetSiteReplication, { query: new URLSearchParams({ view: "BASIC" }) }),
        combined && view === "HEALTH",
      ),
      (method) => enabled.includes(method) && advertised(offer, method),
      sendV5,
    )
    if (
      view === "HEALTH" &&
      topology.enabled &&
      enabled.includes("GetSiteReplicationStatus") &&
      advertised(offer, "GetSiteReplicationStatus")
    ) {
      const overview = combined ? topology : withSiteStatus(topology, await sendV5(adminV5.GetSiteReplicationStatus))
      const canPage = (current: GetApiCapabilitiesResponse) =>
        current.features?.includes("SITE_DRIFT_PAGING") === true &&
        advertised(current, "GetSiteReplication") &&
        advertised(current, "GetSiteReplicationStatus")
      if (overview.health && canPage(offer)) {
        return {
          ...overview,
          details: siteStatusReader(overview, async (query) => {
            if (!canPage(await capabilities())) throw new Error("Site status capability changed")
            return sendV5(adminV5.GetSiteReplicationStatus, { query })
          }),
        }
      }
      return overview
    }
    return topology
  }

  const getSiteResync = siteResyncReader(
    () => supports("GetSiteResync"),
    (id, query) => sendV5(adminV5.GetSiteResync, { id, query }),
    {
      async create(peer) {
        if (!(await supports("CreateSiteResync"))) return undefined
        const query = new URLSearchParams({ requestId: randomUUID() })
        return sendV5(adminV5.CreateSiteResync, { query, body: JSON.stringify({ site: "replicationSites/" + peer }) })
      },
      canCancel: () => supports("CancelSiteResync"),
      cancel: (id, etag) =>
        sendV5(adminV5.CancelSiteResync, { id, body: JSON.stringify({ etag, requestId: randomUUID() }) }),
    },
  )

  async function getKms(): Promise<KmsServiceStatusResponse> {
    if (await supports("GetKms")) return readKms(await sendV5(adminV5.GetKms))
    throw new Error("KMS unavailable")
  }

  async function getKmsConfig(): Promise<KmsConfigResponse> {
    if (await supports("GetKmsConfig")) return readKmsConfig(await sendV5(adminV5.GetKmsConfig))
    throw new Error("KMS unavailable")
  }

  async function getKmsStatus(): Promise<KmsDetailedStatusResponse> {
    if (await supports("GetKmsStatus")) return readKmsStatus(await sendV5(adminV5.GetKmsStatus))
    throw new Error("KMS unavailable")
  }

  function updateKmsDefault(keyId: string, etag: string) {
    if (!validKmsRevision(etag)) throw new KmsDefaultUnavailable()
    const query = new URLSearchParams({ updateMask: "defaultKey", requestId: randomUUID() })
    const body = JSON.stringify({ name: "kms/config", etag, defaultKey: keyId } satisfies UpdateKmsConfigRequest)
    return submitKmsChange(signal, async () => {
      const value: UpdateKmsConfigResponse = await sendV5(adminV5.UpdateKmsConfig, { query, body })
      const config = readKmsConfig(value)
      if (config.default_key_id !== keyId || !validKmsRevision(value.etag))
        throw new Error("Invalid KMS default key receipt")
      return { state: "APPLIED", keyId, configEtag: value.etag }
    })
  }

  async function createKmsKey(input: KmsCreateKeyRequest, setDefault?: { etag?: string }) {
    if (!(await supports("CreateKmsKey"))) return undefined
    if (
      setDefault &&
      (!validKmsRevision(setDefault.etag) || !(await supports("GetKms")) || !(await supports("UpdateKmsConfig")))
    ) {
      throw new KmsDefaultUnavailable()
    }
    if (input.key_usage !== undefined && input.key_usage !== "EncryptDecrypt") throw new Error("Invalid key usage")
    const query = new URLSearchParams({ requestId: randomUUID() })
    const body = JSON.stringify({
      keyUsage: "ENCRYPT_DECRYPT",
      description: input.description,
      tags: input.tags && Object.entries(input.tags).map(([key, value]) => ({ key, value })),
      defaultConfigEtag: setDefault?.etag,
    } satisfies CreateKmsKeyRequest)
    return submitKmsChange(signal, async () => {
      const value = await sendV5(adminV5.CreateKmsKey, { query, body })
      const result = readCreatedKmsKey(value, Boolean(setDefault))
      if (result.state !== "FAILED") return result
      return { ...result, assign: (etag) => updateKmsDefault(result.keyId, etag) }
    })
  }

  const storageUnitRevision =
    /^"storageUnits-(?:unconfigured|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"$/
  function storageUnits(value: GetStorageUnitsResponse, writable: boolean) {
    if (
      value?.name !== "storageUnits" ||
      (value.mode !== "BINARY" && value.mode !== "DECIMAL") ||
      typeof value.canUpdate !== "boolean" ||
      !validEtag(value.etag) ||
      (writable && value.canUpdate && !storageUnitRevision.test(value.etag))
    )
      throw new Error("Invalid storage unit configuration response")
    return {
      mode: value.mode === "BINARY" ? "binary" : "decimal",
      can_update: writable && value.canUpdate,
      ...(writable && value.canUpdate && { etag: value.etag }),
    }
  }

  async function getStorageUnits() {
    if (!(await supports("GetStorageUnits"))) throw new Error("Storage units unavailable")
    const writable = await supports("UpdateStorageUnits")
    return storageUnits(await sendV5(adminV5.GetStorageUnits), writable)
  }

  async function updateStorageUnits(mode: StorageUnitSystem, etag?: string) {
    signal.throwIfAborted()
    if (mode !== "binary" && mode !== "decimal") throw new Error("Invalid storage unit mode")
    if (etag !== undefined) {
      if (
        !storageUnitRevision.test(etag) ||
        !(await supports("GetStorageUnits")) ||
        !(await supports("UpdateStorageUnits"))
      )
        throw new Error("Storage units require a refresh")
      const query = new URLSearchParams({ updateMask: "mode", requestId: randomUUID() })
      const body = JSON.stringify({
        name: "storageUnits",
        mode: mode === "binary" ? "BINARY" : "DECIMAL",
        etag,
      } satisfies UpdateStorageUnitsRequest)
      const result = storageUnits(await sendV5(adminV5.UpdateStorageUnits, { query, body }), true)
      if (result.mode !== mode) throw new Error("Unconfirmed storage unit change")
      return result
    }
    throw new Error("Storage units require a refresh")
  }

  async function load(bucket: string) {
    signal.throwIfAborted()
    if (!validBucket(bucket)) throw new Error("Invalid quota bucket")
    if (await supports("GetBucketQuota", "FULL"))
      return readQuota(bucket, await sendV5(adminV5.GetBucketQuota, { bucket }))
    throw new Error("Bucket quota unavailable")
  }

  async function getBucketQuota(bucket: string) {
    const existing = pending.get(bucket)
    if (existing) return existing
    const request = load(bucket)
    pending.set(bucket, request)
    try {
      return await request
    } finally {
      pending.delete(bucket)
    }
  }

  async function getBucketProvisioner() {
    const methods = ["ProvisionBucket", "ResumeBucketProvisioning", "GetOperation"] as const
    if (!methods.every((method) => enabled.includes(method))) return
    const available = async () => {
      const offer = await capabilities()
      return methods.every((method) => advertised(offer, method))
    }
    if (!(await available())) return
    return bucketProvisioner(
      available,
      async (body, setup) => {
        return sendV5(setup ? adminV5.ResumeBucketProvisioning : adminV5.ProvisionBucket, { id: setup, body })
      },
      async (id) => {
        if (!(await supports("GetOperation"))) throw new Error("Bucket operation lookup unavailable")
        return sendV5(adminV5.GetOperation, { id })
      },
    )
  }

  async function quotaEditOffer(current?: GetApiCapabilitiesResponse) {
    if (
      !enabled.includes("GetBucketQuota") ||
      !enabled.includes("UpdateBucketQuota") ||
      !enabled.includes("ClearBucketQuota")
    )
      return
    const offer = current ?? (await capabilities())
    if (
      advertised(offer, "GetBucketQuota", "CONFIG") &&
      advertised(offer, "UpdateBucketQuota") &&
      advertised(offer, "ClearBucketQuota")
    )
      return offer
  }

  async function supportsBucketQuotaEdits() {
    return Boolean(await quotaEditOffer())
  }

  async function getBucketQuotaConfig(bucket: string) {
    if (!validBucket(bucket) || !(await supportsBucketQuotaEdits())) throw new Error("Quota editing is unavailable")
    const query = new URLSearchParams({ view: "CONFIG" })
    const value: GetBucketQuotaResponse = await sendV5(adminV5.GetBucketQuota, { bucket, query })
    if (value?.usageState !== "UNKNOWN") throw new Error("Invalid quota configuration response")
    return readQuota(bucket, value)
  }

  async function saveBucketQuota(bucket: string, etag: string, limit: bigint | null) {
    if (!validBucket(bucket) || !validEtag(etag)) throw new Error("Invalid quota revision")
    const limitBytes = limit?.toString()
    if (limitBytes !== undefined) parseUint64(limitBytes, true)

    // The caller may explicitly replay only this submission, using this session and original revision.
    async function submit(previousId?: string): Promise<QuotaReceipt> {
      const offer = await quotaEditOffer()
      const replayable = offer?.features?.includes("BUCKET_QUOTA_REQUEST_ID")
      if (!offer || (previousId && !replayable)) throw new Error("Quota editing is unavailable")
      const requestId = previousId ?? (replayable ? randomUUID() : undefined)
      const query = new URLSearchParams({ updateMask: "limitBytes" })
      if (requestId) query.set("requestId", requestId)
      try {
        const result: UpdateBucketQuotaResponse | ClearBucketQuotaResponse =
          limitBytes === undefined
            ? await sendV5(adminV5.ClearBucketQuota, {
                bucket,
                body: JSON.stringify({ etag, requestId } satisfies ClearBucketQuotaRequest),
              })
            : await sendV5(adminV5.UpdateBucketQuota, {
                bucket,
                query,
                body: JSON.stringify({
                  name: `buckets/${bucket}/quota`,
                  etag,
                  limitBytes,
                } satisfies UpdateBucketQuotaRequest),
              })
        const quota = readQuota(bucket, result)
        const reloadState = result.reloadState
        if (
          quota.quota !== limit ||
          quota.etag === etag ||
          !["COMPLETE", "INCOMPLETE", "UNKNOWN"].includes(reloadState)
        )
          throw new Error("Invalid quota mutation response")
        return { quota, reloadState }
      } catch (error) {
        const status = (error as { status?: number })?.status
        if (!requestId || signal.aborted || (status && status < 500)) throw error
        throw new UnconfirmedQuotaWrite(error, () => submit(requestId))
      }
    }
    return submit()
  }

  return {
    getScannerProgress,
    getScannerConfig,
    updateScannerConfig,
    getHealJob,
    accountChanges: accountChanges(supports, sendV5),
    getAccountSession: useAccount ? getAccountSession : undefined,
    getAccountInfo: useAccount ? getAccountInfo : undefined,
    getAccountAdminStatus: enabled.includes("GetAccountAdminStatus") ? getAccountAdminStatus : undefined,
    checkAccountPermissions: enabled.includes("CheckAccountPermissions") ? checkAccountPermissions : undefined,
    checkVectorKeys,
    queryVectorsByKey,
    listAuditTargets: targetReader("ListAuditTargets"),
    listNotificationTargets: targetReader("ListNotificationTargets"),
    listTargetSubscriptions: targetSubscriptions(supports, sendV5, signal),
    listUsers,
    getUserCreator,
    getUserForEdit,
    async getIamActions(): Promise<IamActions> {
      if (!enabled.length) return Object.assign(() => false, { hasFeature: () => false })
      const offer = await capabilities()
      return Object.assign(
        (method: AdminMethod, view?: string) => enabled.includes(method) && advertised(offer, method, view),
        { hasFeature: (feature: string) => offer.features?.includes(feature) === true },
      )
    },
    hasUserDisable: async () => (await supports("DisableUser")) && (await supports("GetUser", "DETAIL")),
    listServiceAccounts: directoryReader(serviceAccountDirectory),
    listUserServiceAccounts,
    ...serviceAccountClient(supports, sendV5, signal, accessKeyId),
    listAccessKeys,
    getAccessKey,
    searchAccessKeys,
    getTemporaryAccount,
    getUserPolicyPreview,
    listGroups: directoryReader(groupDirectory),
    prepareGroupCreation,
    prepareGroupDeletion,
    listPolicies: directoryReader(policyDirectory),
    getUserForView,
    listIdentityProviders,
    getOidcRuntime,
    getIdentityProvider,
    ...oidcClient(supports, sendV5, getIdentityProvider),
    ...iamBatchClient(supports, sendV5, signal),
    ...policyWrites(supports, sendV5, signal),
    ...iamArchiveClient(supports, sendV5, endpoint, transport, signal, (url) => errorHandler.handle401(url)),
    getGroupForView,
    getGroupForEdit,
    getPolicyForView,
    objects,
    listBucketSummaries,
    getObjectZipDownload,
    getObjectTransfer,
    getObjectDeletion,
    listObjectOperations,
    getKvEntryDeletion,
    selectObjectEntries,
    getBucketSettings,
    getBucketTagSettings,
    saveBucketTags,
    getBucketCorsSettings,
    saveBucketCors,
    getBucketEncryptionSettings,
    saveBucketEncryption,
    getBucketPolicySettings,
    saveBucketPolicy,
    getBucketObjectLockSettings,
    saveBucketObjectLock,
    getBucketVersioningSettings,
    saveBucketVersioning,
    getBucketMigration,
    getBucketMigrationStatus,
    updateBucketMigration,
    resetBucketMigration,
    getBucketBackfill,
    startBucketBackfill,
    supportsBucketBackfillCancellation: () => supports("CancelBucketBackfill"),
    cancelBucketBackfill,
    getOperation,
    saveBucketReplicationRule,
    getBucketReplicationSnapshot,
    getBucketNotifications,
    saveBucketNotificationRule,
    removeBucketNotificationRule,
    getBucketLifecycle,
    getBucketHourlyLifecycle,
    putBucketHourlyLifecycle,
    saveBucketLifecycleRule,
    removeBucketLifecycleRule,
    listTiersWithStats,
    getTierStats,
    getTransitionJob,
    createTransitionJob,
    cancelTransitionJob,
    getTierDeletionCheck,
    createTier,
    prepareTierUpdate,
    deleteTier,
    getPoolMaintenance,
    selectPoolReads: enabled.includes("ListPools") || enabled.includes("GetRebalance") ? selectPoolReads : undefined,
    inspectObject,
    searchObjectVersions,
    getRunningStatus,
    getSystemInfo,
    getBucketQuota,
    getBucketProvisioner,
    getBucketQuotaConfig,
    saveBucketQuota,
    supportsBucketQuotaEdits,
    getKvOverview,
    verifyKvEntryRead,
    getModuleSwitches,
    saveModuleSwitches,
    getStorageUnits,
    getKms,
    getKmsConfig,
    createKmsKey,
    ...kmsKeyClient(supports, sendV5, invalidateDiscovery),
    ...kmsBackupClient(
      supports,
      sendV5,
      endpoint,
      transport,
      signal,
      (url) => errorHandler.handle401(url),
      invalidateDiscovery,
    ),
    ...kmsLocalBackupClient(supports, sendV5, invalidateDiscovery),
    ...kmsRekeyClient(supports, sendV5),
    getSiteResync,
    createSiteResync: getSiteResync.create,
    cancelSiteResync: getSiteResync.cancel,
    hasSiteWrite: (method: SiteWriteMethod) => supports(method),
    getSiteOverview,
    getSiteRepairOperation,
    selectSiteBindings,
    getKmsStatus,
    updateStorageUnits,
    getRuntimeCapabilities,
    getReleaseInfo,
    getServerLicense,
  }
}
export type AdminClient = ReturnType<typeof createAdminClient>
export type UserStatusEditor = NonNullable<Awaited<ReturnType<AdminClient["getUserForEdit"]>>>["editor"]
export type UserCreator = NonNullable<Awaited<ReturnType<AdminClient["getUserCreator"]>>>
export type GroupEditor = NonNullable<Awaited<ReturnType<AdminClient["getGroupForEdit"]>>>["editor"]
export type BucketLifecycleRead = NonNullable<Awaited<ReturnType<AdminClient["getBucketLifecycle"]>>>
