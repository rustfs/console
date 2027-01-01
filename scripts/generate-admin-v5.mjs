// Usage: node scripts/generate-admin-v5.mjs <path to rustfs/src/admin/openapi.v5.json> [--check]
import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { format, resolveConfig } from "prettier"

const spec = JSON.parse(await readFile(process.argv[2], "utf8"))
const output = new URL("../lib/admin-v5-contract.ts", import.meta.url)
assert.equal(spec.openapi, "3.1.0")
assert.equal(spec.servers[0].url, "/rustfs/admin/v5")

// A heal result is either a count or rows. A row identifies a bucket alone or a complete object.
const healWindow = spec.components.schemas.HealJob.properties.resultWindow
const healRow = healWindow.properties.items.items
assert.deepEqual(healWindow.required, ["minSeq", "nextSeq", "truncated"])
assert.deepEqual(healWindow.oneOf, [{ required: ["items"] }, { required: ["returnedCount"] }])
assert.deepEqual(healRow.oneOf, [
  { required: ["bucket"], maxProperties: 1 },
  { required: ["bucket", "object", "versionId", "objectSize"] },
])

function healResultType(schema) {
  assert.equal(schema.additionalProperties, false)
  const common = schema.required ?? []
  const fields = Object.keys(schema.properties)
  assert.deepEqual(
    fields.sort(),
    [...new Set([...common, ...schema.oneOf.flatMap((choice) => choice.required)])].sort(),
  )
  return schema.oneOf
    .map(({ required }) => {
      const keys = [...common, ...required]
      const members = fields.map((key) =>
        keys.includes(key) ? `${key}: ${typeOf(schema.properties[key])}` : `${key}?: never`,
      )
      return `{ ${members.join("; ")} }`
    })
    .join(" | ")
}

// Cross-field validation stays in the adapter.
function typeOf(schema) {
  if (schema === healWindow || schema === healRow) return healResultType(schema)
  if (schema.$ref) return typeOf(spec.components.schemas[schema.$ref.split("/").at(-1)])
  if (!schema.type && schema.allOf) return schema.allOf.map((part) => `(${typeOf(part)})`).join(" & ")
  const options = schema.anyOf ?? schema.oneOf
  if (!schema.type && options) return options.map(typeOf).join(" | ")
  if (Array.isArray(schema.type))
    return schema.type.map((type) => typeOf(type === "object" ? { ...schema, type } : { type })).join(" | ")
  if (schema.type === "null") return "null"
  if ("const" in schema) return JSON.stringify(schema.const)
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ")
  if (schema.type === "string" || schema.type === "boolean") return schema.type
  if (schema.type === "integer" || schema.type === "number") return "number"
  if (schema.type === "array") return `Array<${typeOf(schema.items)}>`
  if (Object.keys(schema).length === 1 && schema.required?.length) {
    return `Record<${schema.required.map((name) => JSON.stringify(name)).join(" | ")}, unknown>`
  }
  assert.equal(schema.type, "object", `Unsupported contract schema: ${JSON.stringify(schema)}`)
  if (!schema.properties || Object.keys(schema.properties).length === 0) {
    if (schema.additionalProperties === false) return "Record<string, never>"
    return `Record<string, ${schema.additionalProperties && schema.additionalProperties !== true ? typeOf(schema.additionalProperties) : "unknown"}>`
  }
  const fields = Object.entries(schema.properties).map(([name, field]) => {
    const optional = schema.required?.includes(name) ? "" : "?"
    return `${JSON.stringify(name)}${optional}: ${typeOf(field)}`
  })
  return `{ ${fields.join("; ")} }`
}

const diagnosticReads = [
  "GetHealSummary",
  "GetReplacementRecovery",
  "GetObjectDataCache",
  "GetProfilingStatus",
  "GetTlsDiagnostics",
]
function assertRequestId(schema) {
  assert.equal(schema.type, "string")
  assert.equal(schema.pattern, "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
}

function assertOptionalBodyId(schema) {
  assert.ok(!schema.required.includes("requestId"))
  assertRequestId(schema.properties.requestId)
}

const replicationWrites = {
  CreateReplicationTarget: "BucketReplicationTarget",
  UpdateReplicationTarget: "BucketReplicationTarget",
  CreateSiteResync: "SiteResync",
  CancelSiteResync: "SiteResync",
  AddReplicationSites: "Operation",
  RemoveReplicationSites: "Operation",
  RepairSiteReplication: "Operation",
  UpdateSiteReplication: "SiteReplication",
  EditSiteReplicationState: "SiteReplication",
  UpdateReplicationSite: "UpdatedReplicationSite",
  RotateSiteServiceAccount: "Operation",
  CreateReplicationDiff: "Operation",
  RepairLegacyReplicaMetadata: "Operation",
  RepairReplicaMetadata: "Receipt",
  RepairReplicaTags: "Receipt",
  CreateBucketMetadataExport: "Operation",
  CreateBucketMetadataImport: "Operation",
  CreateTransitionJob: "TransitionJob",
  CancelTransitionJob: "TransitionJob",
  CreateBatchJob: "BatchJob",
  CancelBatchJob: "Receipt",
  ReconcileTransitionState: "Operation",
  ReconcileTransitionTransaction: "Operation",
  RetryTransitionRecovery: "Operation",
  AbandonRemoteCleanup: "RecoveryResult",
}
const nodeHealRequests = {
  RefreshNodeHealResponsibility: "RefreshHealResponsibility",
  RecheckNodeHealResponsibility: "RecheckHealResponsibility",
  AcceptNodeHealUnverifiedRisk: "AcceptHealUnverifiedRisk",
}
const maintenancePosts = {
  CheckPoolConfig: ["config"],
  EnterPoolMaintenance: ["pools", "etag", "reason"],
  ExitPoolMaintenance: ["maintenanceId", "etag"],
  PreflightPoolReload: ["config", "etag"],
  ReloadPools: ["planId", "etag", "requestId"],
  RestartNode: ["etag", "reason"],
  StopNode: ["etag", "reason"],
  FreezeNode: ["etag", "reason"],
  UnfreezeNode: ["etag", "reason"],
  FlushObjectDataCache: ["scope"],
  CreateSpeedTest: ["kind", "duration", "concurrency"],
  ForceUnlock: ["etag", "reason"],
  RefreshHealResponsibility: ["expectedRevision"],
  RecheckHealResponsibility: ["expectedRevision", "expectedBucketIncarnationId"],
  AcceptHealUnverifiedRisk: [
    "expectedRevision",
    "expectedBucketIncarnationId",
    "acknowledgeUnverifiedDataRisk",
    "reason",
    "reference",
  ],
  ResetScannerCycle: ["etag", "reason"],
  ResetScannerUsage: ["etag", "reason", "validateOnly"],
  CreateDecommission: ["pools", "etag"],
  CancelDecommission: ["etag"],
  ClearDecommission: ["etag"],
  StartRebalance: [],
  CreateDiagnosticReport: ["sections"],
  CreateProfile: ["kind", "duration"],
  StopProfile: ["etag"],
  CreateHealJob: [],
  CancelHealJob: ["etag"],
  DiscardDeleteResidue: ["expectedFingerprint"],
}
const maintenanceOperations = [
  "ReloadPools",
  "ResetScannerCycle",
  "ResetScannerUsage",
  "StartRebalance",
  "CreateDiagnosticReport",
  "StopProfile",
  "FlushObjectDataCache",
  "CreateSpeedTest",
]
const observationLists = ["ListLogEntries", "ListTraceEntries", "ListMetricSamples"]
const selfServiceWrites = {
  ChangeAccountPassword: ["/account:changePassword", "ChangeAccountPasswordRequest", "PasswordChange"],
  EnrollAccountMfa: ["/account/mfa:enroll", "EnrollAccountMfaRequest", "MfaEnrollment"],
  ActivateAccountMfa: ["/account/mfa:activate", "AccountMfaCodeRequest", "RecoveryCodes"],
  DisableAccountMfa: ["/account/mfa:disable", "AccountMfaProofRequest", "Empty"],
  RegenerateMfaRecoveryCodes: ["/account/mfa:regenerateRecoveryCodes", "AccountMfaCodeRequest", "RecoveryCodes"],
}
const kmsKeyWrites = {
  UpdateKmsKey: "",
  AddKmsKeyTags: ":addTags",
  RemoveKmsKeyTags: ":removeTags",
  EnableKmsKey: ":enable",
  DisableKmsKey: ":disable",
  ScheduleKmsKeyDeletion: ":scheduleDeletion",
  CancelKmsKeyDeletion: ":cancelDeletion",
  RotateKmsKey: ":rotate",
}
const kmsControls = {
  ConfigureKms: ["/kms:configure", ["configuration", "etag", "requestId"], "Kms"],
  ReconfigureKms: ["/kms:reconfigure", ["configuration", "etag", "requestId"], "Kms"],
  StartKms: ["/kms:start", [], "Kms"],
  StopKms: ["/kms:stop", ["etag"], "Kms"],
  ReloadKms: ["/kms:reload", ["etag"], "Operation"],
  ClearKmsCache: ["/kms:clearCache", [], "Receipt"],
  DestroyKmsKey: ["/kmsKeys/{key}:destroy", ["etag", "confirmKeyId"], "Empty"],
  GenerateDataKey: ["/kmsKeys/{key}:generateDataKey", ["keySpec"], "DataKey"],
  RekeyKms: ["/kms:rekey", ["buckets"], "Operation"],
}
const serviceAccountWrites = {
  CreateServiceAccount: ["/serviceAccounts", ["parent", "secretKey"], "ServiceAccount"],
  IssueServiceAccount: ["/serviceAccounts:issue", ["parent"], "IssuedAccount"],
  UpdateServiceAccount: ["/serviceAccounts/{serviceAccount}", ["name", "etag"], "ServiceAccount"],
  RotateServiceAccountSecret: [
    "/serviceAccounts/{serviceAccount}:rotateSecret",
    ["etag", "newSecretKey"],
    "ServiceAccount",
  ],
}
const localKmsBackups = {
  GetKmsLocalBackupStatus: "/kms/localBackupStatus",
  CreateKmsLocalBackup: "/kmsLocalBackups",
  ValidateKmsLocalRestore: "/kmsLocalRestores:validate",
  CreateKmsLocalRestore: "/kmsLocalRestores",
  AbortKmsLocalRestore: "/kmsLocalRestores:abort",
}
const identityAndRecoveryWrites = {
  UpdateConfiguration: ["/configuration", ["name", "etag", "sections"], "Configuration"],
  RestoreConfigRevision: ["/configRevisions/{revision}:restore", ["etag", "validateOnly"], "Operation"],
  PurgeConfigRevisions: ["/configRevisions:purge", ["revisions", "etag", "confirm"], "Receipt"],
  SetUserAccess: ["/users/{user}:setAccess", ["etag"], "User"],
  CreateIamImport: ["/iamImports", ["upload", "validateOnly"], "Operation"],
  CreateInspectionArchive: ["/inspectionArchives", ["targets", "encryptionKeyRef"], "Operation"],
  PublishTlsCertificate: [
    "/tlsCertificate:publish",
    ["resourceId", "expectedTargetRevision", "issuanceId", "upload"],
    "Operation",
  ],
  CreatePluginRun: ["/pluginDelegations/{delegation}/runs", ["idempotencyKey", "object"], "PluginRun"],
  CancelPluginRun: ["/pluginDelegations/{delegation}/runs/{run}:cancel", [], "PluginRun"],
  ReplayPluginRun: ["/pluginDelegations/{delegation}/runs/{run}:replay", ["idempotencyKey", "deadline"], "PluginRun"],
  CreateIdentityProvider: [
    "/identityProviders",
    ["providerType", "settings"],
    "IdentityProvider",
    "IdentityProviderInput",
  ],
  UpdateIdentityProvider: ["/identityProviders/{provider}", ["name", "etag"], "IdentityProvider"],
  ValidateIdentityProvider: [
    "/identityProviders:validate",
    ["providerType", "settings"],
    "Validation",
    "IdentityProviderInput",
  ],
  RevokeIdentityProviderTokens: ["/identityProviders/{provider}:revokeTokens", ["etag", "reason"], "Receipt"],
  BatchReplacePolicyBindings: ["/policyBindings:batchReplace", ["requests", "requestId"], "Operation"],
  BatchDeleteUsers: ["/users:batchDelete", ["requests", "requestId"], "Operation"],
  BatchDeleteServiceAccounts: ["/serviceAccounts:batchDelete", ["requests", "requestId"], "Operation"],
  CreateKmsBackup: ["/kmsBackups", [], "Operation"],
  ValidateKmsRestore: ["/kmsRestores:validate", ["upload"], "Validation"],
  CreateKmsRestore: [
    "/kmsRestores",
    ["upload", "planId", "observedGeneration", "confirmBackupId", "confirmConflictPolicy"],
    "Operation",
  ],
  AbortKmsRestore: ["/kmsRestores/{restore}:abort", ["confirmTargetKeyDir", "etag"], "KmsRestore"],
  CreatePluginDelegation: ["/pluginDelegations", ["restrictions"], "PluginDelegation"],
  RevokePluginDelegation: ["/pluginDelegations/{delegation}:revoke", ["revision"], "Empty"],
  IssuePluginAttempt: [
    "/pluginDelegations/{delegation}:issueAttempt",
    ["tenant", "runId", "attemptId", "revision", "deployment", "input", "outputBucket", "outputPrefix", "ttl"],
    "AttemptCredentials",
  ],
}
const operationNames = [
  "GetConfigurationDirectives",
  "UpdateConfigurationDirectives",
  "InspectDeleteResidue",
  "CreateIntegrityJobFromManifest",
  "GetApiCapabilities",
  "GetOperation",
  "ListOperations",
  "ListOperationResults",
  "CancelOperation",
  "CreateUpload",
  "GetUpload",
  "DeleteUpload",
  "WriteUpload",
  "CreateIamExport",
  "GetArtifact",
  "DownloadArtifact",
  "GetBucketQuota",
  "UpdateBucketQuota",
  "ClearBucketQuota",
  "CheckBucketQuota",
  "MigrateQuotaProtocol",
  "RecoverOrphanedBucket",
  "ProvisionBucket",
  "ResumeBucketProvisioning",
  "GetAccount",
  "GetAccountAdminStatus",
  "GetAccountMfa",
  ...Object.keys(selfServiceWrites),
  "BeginMfaChallenge",
  "GetAccountUsage",
  "CheckAccountPermissions",
  "ListPools",
  "GetPool",
  "GetPoolMaintenance",
  ...Object.keys(maintenancePosts),
  ...Object.keys(nodeHealRequests),
  "ListHealResponsibilities",
  "ListNodeHealResponsibilities",
  "GetNodeHealResponsibility",
  "GetTopLocks",
  "ListLocks",
  "GetHealJob",
  "ListDeleteResidues",
  "GetDeleteResidue",
  ...observationLists,
  "ListDecommissions",
  "GetRebalance",
  "GetBackgroundHeal",
  ...diagnosticReads,
  "GetScanner",
  "GetScannerProgress",
  "GetScannerConfig",
  "UpdateScannerConfig",
  "GetExpiryStatus",
  "GetUsageRecoveryIntent",
  "GetSiteResync",
  "GetSiteReplication",
  "GetSiteReplicationStatus",
  "GetSiteReplicationMetadata",
  "GetSiteAdminEndpoint",
  "RegisterSiteAdminEndpoint",
  "GetSiteRepairStatus",
  "GetSiteRemovalCapabilities",
  "TestSiteNetwork",
  "GetKms",
  "GetKmsStatus",
  "GetKmsConfig",
  "ListKmsKeys",
  "GetKmsKey",
  "CreateKmsKey",
  ...Object.keys(kmsKeyWrites),
  ...Object.keys(kmsControls),
  "GetGatewayKeyInventory",
  "UpdateKmsConfig",
  "GetKmsBackupStatus",
  ...Object.keys(localKmsBackups),
  "GetTlsCertificate",
  "GetKmsRekeyStatus",
  "GetStorageUnits",
  "UpdateStorageUnits",
  "GetModuleSwitches",
  "UpdateModuleSwitches",
  "GetConfigSection",
  "UpdateConfigSection",
  "ResetConfigSection",
  "GetConfigSchema",
  "GetConfiguration",
  "ListConfigRevisions",
  "ListUsers",
  "GetUser",
  "CreateUser",
  "ResetUserSecret",
  "ResetUserMfa",
  "EnableUser",
  "DisableUser",
  "DeleteUser",
  "GetUserMfa",
  "ListServiceAccounts",
  "GetServiceAccount",
  ...Object.keys(serviceAccountWrites),
  "DeleteServiceAccount",
  "ListAccessKeys",
  "GetAccessKey",
  "SearchAccessKeys",
  "RevokeAccessKeySessions",
  "GetTemporaryAccount",
  "GetOidcRuntime",
  "ListIdentityProviders",
  "GetIdentityProvider",
  "DeleteIdentityProvider",
  "GetPluginDelegation",
  "ListPluginRuns",
  "GetPluginRun",
  "ListPluginRunEvents",
  ...Object.keys(identityAndRecoveryWrites),
  "ListGroups",
  "CreateGroup",
  "GetGroup",
  "DeleteGroup",
  "AddGroupMembers",
  "RemoveGroupMembers",
  "BatchModifyGroupMembers",
  "EnableGroup",
  "DisableGroup",
  "ListPolicies",
  "GetPolicy",
  "CreatePolicy",
  "UpdatePolicy",
  "DeletePolicy",
  "SearchPolicyBindings",
  "AttachPolicies",
  "DetachPolicies",
  "ReplacePolicyBindings",
  "ListExtensions",
  "ListExtensionInstances",
  "ListPlugins",
  "ListPluginInstances",
  "GetPluginInstance",
  "CreatePluginInstance",
  "UpdatePluginInstance",
  "DeletePluginInstance",
  "ListAuditTargets",
  "CreateAuditTarget",
  "UpdateAuditTarget",
  "DeleteAuditTarget",
  "ListNotificationTargets",
  "CreateNotificationTarget",
  "UpdateNotificationTarget",
  "DeleteNotificationTarget",
  "ListTargetSubscriptions",
  "GetBucketMigration",
  "UpdateBucketMigration",
  "ResetBucketMigration",
  "GetBucketMigrationStatus",
  "GetBucketBackfill",
  "StartBucketBackfill",
  "CancelBucketBackfill",
  "GetBucketReplication",
  "SaveBucketReplicationRule",
  "RemoveBucketReplicationRule",
  "ListReplicationTargets",
  "DeleteReplicationTarget",
  ...Object.keys(replicationWrites),
  "GetBucketNotifications",
  "SaveBucketNotificationRule",
  "RemoveBucketNotificationRule",
  "GetBucketLifecycle",
  "GetHourlyLifecycle",
  "UpdateHourlyLifecycle",
  "GetBucketUsage",
  "GetIntegrityReadiness",
  "GetBucketIntegrityInventory",
  "GetIntegrityJob",
  "CreateIntegrityJob",
  "PauseIntegrityJob",
  "ResumeIntegrityJob",
  "CancelIntegrityJob",
  "GetBucketDurability",
  "UpdateBucketDurability",
  "ResetBucketDurability",
  "GetBucketEtagConfig",
  "UpdateBucketEtagConfig",
  "ResetBucketEtagConfig",
  "SaveBucketLifecycleRule",
  "RemoveBucketLifecycleRule",
  "ListTiers",
  "CreateTier",
  "UpdateTier",
  "DeleteTier",
  "ClearTiers",
  "RetryTierCleanup",
  "CancelTierMutation",
  "GetTierDeletionCheck",
  "GetTierStats",
  "VerifyTier",
  "GetLatestTierMutation",
  "GetTierMutation",
  "GetTransitionJob",
  "ListBatchJobs",
  "GetBatchJob",
  "GetBatchJobStatus",
  "GetTransitionTransaction",
  "GetTransitionState",
  "ListRecoveryRecords",
  "GetRecoveryRecord",
  "ExportRecoveryRecord",
  "GetReplicationMetrics",
  "ListReplicationFailures",
  "GetLegacyReplicaMetadata",
  "GetKvOverview",
  "VerifyKvEntryRead",
  "GetBucketQuotaStats",
  "GetRuntimeCapabilities",
  "GetReleaseInfo",
  "GetServerLicense",
  "ImportServerLicense",
  "GetCluster",
  "GetClusterSnapshot",
  "GetStorage",
  "GetDataUsage",
  "GetHealthReport",
  "ListBucketSummaries",
  "DeleteBucket",
  "ListObjectEntries",
  "GetBucketSettings",
  "UpdateBucketSettings",
  "ClearBucketSetting",
  "InspectObject",
  "ModifyObjectTags",
  "CreateObjectZipDownload",
  "CreateObjectDeletion",
  "CreateObjectTransfer",
  "SearchObjectVersions",
  "CheckVectorKeys",
  "QueryVectorsByKey",
]

const httpMethods = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"])
const openApiOperationNames = []
for (const [path, item] of Object.entries(spec.paths)) {
  for (const [method, operation] of Object.entries(item)) {
    if (!httpMethods.has(method)) continue
    assert.ok(
      typeof operation?.operationId === "string" && operation.operationId,
      `Missing operationId for ${method} ${path}`,
    )
    openApiOperationNames.push(operation.operationId)
  }
}
assert.deepEqual(
  openApiOperationNames.sort(),
  [...operationNames].sort(),
  "Admin v5 operation inventory differs from OpenAPI",
)

// The Console uses the default projection. DETAIL is a separate wire representation,
// not a union that permits unpaged fields in a paginated response.
const detailViews = {
  ListExtensions: ["ListExtensionsResponse", "ExtensionsDetail"],
  ListMetricSamples: ["ListMetricSamplesResponse", "HttpMetricsDetail"],
  ListPools: ["ListPoolsResponse", "PoolDetailSnapshot"],
  ListDecommissions: ["ListDecommissionsResponse", "PoolDetailSnapshot"],
  ListHealResponsibilities: ["ListHealResponsibilitiesResponse", "HealObservation", "limit", "cursor", "active"],
  GetNodeHealResponsibility: ["HealResponsibility", "HealObservation", "requestId"],
  ListDeleteResidues: ["ListDeleteResiduesResponse", "DeleteResidueInventoryPage", "bucket", "cursor", "limit"],
  DiscardDeleteResidue: [null, "DeleteResidueInspection"],
  GetHealSummary: ["HealSummary", "HealSummaryDetail"],
  GetScanner: ["Scanner", "ScannerDetail"],
  GetCluster: ["Cluster", "ClusterDetail"],
  GetStorage: ["Storage", "StorageDetail"],
  GetClusterSnapshot: ["ClusterSnapshot", "ClusterSnapshotDetail"],
  GetDataUsage: ["DataUsage", "DataUsageDetail"],
  GetAccountUsage: ["AccountUsage", "AccountUsageDetail"],
  GetHealthReport: ["HealthReport", "HealthReportDetail"],
  GetIntegrityReadiness: ["IntegrityReadiness", "IntegrityReadinessDetail"],
  GetBucketIntegrityInventory: [
    "IntegrityInventory",
    "IntegrityInventoryDetail",
    "keyMarker",
    "versionMarker",
    "limit",
  ],
  GetIntegrityJob: ["IntegrityJob", "IntegrityJobDetail"],
  GetTransitionJob: ["TransitionJob", "TransitionJobDetail"],
  GetReplicationMetrics: ["ReplicationMetrics", "ReplicationMetricsDetail"],
  ListReplicationFailures: ["ListReplicationFailuresResponse", "ReplicationFailuresDetail"],
}

function defaultOperation(operation) {
  const name = operation.operationId
  if (!detailViews[name]) return operation
  const [summary, detail, ...fields] = detailViews[name]
  const view = operation.parameters.find((p) => p.in === "query" && p.name === "view")
  assert.ok(view?.schema.enum.includes("DETAIL") && !view.required && view.schema.default !== "DETAIL")
  const selectors = ["view", ...fields]
  const extra = operation.parameters.filter((p) => p.in === "query" && selectors.includes(p.name))
  assert.deepEqual(
    extra.map((p) => p.name),
    selectors,
  )
  assert.ok(extra.every((p) => !p.required))
  const parameters = operation.parameters.filter((p) => !extra.includes(p))
  const choices = operation.responses["200"].content["application/json"].schema.oneOf
  assert.deepEqual(choices, [
    summary ? { $ref: "#/components/schemas/" + summary } : { type: "object", additionalProperties: false },
    { $ref: "#/components/schemas/" + detail },
  ])
  types.push(`export type ${name}DetailResponse = ${typeOf(choices[1])}`)
  return { ...operation, parameters }
}

const routes = {}
const types = []
const bucketConfigPaths = {
  BucketDurability: "durability",
  BucketEtagConfig: "etagConfig",
  HourlyLifecycle: "hourlyLifecycle",
}
const groupActions = {
  AddGroupMembers: "addMembers",
  RemoveGroupMembers: "removeMembers",
  EnableGroup: "enable",
  DisableGroup: "disable",
}
for (const name of operationNames) {
  const configPath = bucketConfigPaths[name.replace(/^(Get|Update|Reset)/, "")]
  const configUpdate = configPath && name.startsWith("Update")
  const configReset = configPath && name.startsWith("Reset")
  const groupAction = groupActions[name]
  const objectPost = name === "InspectObject" || name === "SearchObjectVersions" || name === "ModifyObjectTags"
  const zip = name === "CreateObjectZipDownload"
  const objectJob = name === "CreateObjectDeletion" || name === "CreateObjectTransfer"
  const migrationUpdate = name === "UpdateBucketMigration"
  const migrationReset = name === "ResetBucketMigration"
  const startBackfill = name === "StartBucketBackfill"
  const vectorPost = name === "CheckVectorKeys" || name === "QueryVectorsByKey"
  const kvPost = name === "VerifyKvEntryRead"
  const accessKeyAction = name === "SearchAccessKeys" || name === "RevokeAccessKeySessions"
  const mfaChallenge = name === "BeginMfaChallenge"
  const selfServiceWrite = selfServiceWrites[name]
  const kmsKeyWrite = name in kmsKeyWrites
  const quotaUpdate = name === "UpdateBucketQuota"
  const quotaClear = name === "ClearBucketQuota"
  const quotaCheck = name === "CheckBucketQuota"
  const integrityCreate = name === "CreateIntegrityJob"
  const integrityControl = ["PauseIntegrityJob", "ResumeIntegrityJob", "CancelIntegrityJob"].includes(name)
  const verifyTier = name === "VerifyTier"
  const tierWrite = name === "CreateTier" || name === "UpdateTier"
  const tierDelete = name === "DeleteTier"
  const tierOperation = tierDelete || name === "ClearTiers" || name === "RetryTierCleanup"
  const mutationPath = name === "GetTierMutation" || name === "CancelTierMutation"
  const exportRecovery = name === "ExportRecoveryRecord"
  const recoverBucket = name === "RecoverOrphanedBucket"
  const reportOperation = name === "MigrateQuotaProtocol" || name === "TestSiteNetwork"
  const setup = name === "ProvisionBucket" || name === "ResumeBucketProvisioning"
  const settingsUpdate = name === "UpdateBucketSettings"
  const settingsClear = name === "ClearBucketSetting"
  const lifecycleWrite = name === "SaveBucketLifecycleRule" || name === "RemoveBucketLifecycleRule"
  const notificationWrite = name === "SaveBucketNotificationRule" || name === "RemoveBucketNotificationRule"
  const replicationRemove = name === "RemoveBucketReplicationRule"
  const replicationSave = name === "SaveBucketReplicationRule"
  const operationCancel = name === "CancelOperation"
  const backfillCancel = name === "CancelBucketBackfill"
  const emptyDelete = [
    "DeleteGroup",
    "DeletePolicy",
    "DeletePluginInstance",
    "DeleteUser",
    "DeleteServiceAccount",
    "DeleteIdentityProvider",
    "DeleteAuditTarget",
    "DeleteNotificationTarget",
  ].includes(name)
  const statusWrite = name === "EnableUser" || name === "DisableUser"
  const createTarget = name === "CreateAuditTarget" || name === "CreateNotificationTarget"
  const updateTarget = name === "UpdateAuditTarget" || name === "UpdateNotificationTarget"
  const bindingDelta = name === "AttachPolicies" || name === "DetachPolicies"
  const bindingWrite = bindingDelta || name === "ReplacePolicyBindings"
  const bucketDelete = name === "DeleteBucket"
  const targetDelete = name === "DeleteReplicationTarget"
  const writeResponse = replicationWrites[name]
  const writePatch = writeResponse && name.startsWith("Update")
  const preferenceUpdate = name === "UpdateModuleSwitches" || name === "UpdateStorageUnits"
  const createUpload = name === "CreateUpload"
  const deleteUpload = name === "DeleteUpload"
  const writeUpload = name === "WriteUpload"
  const createIamExport = name === "CreateIamExport"
  const downloadArtifact = name === "DownloadArtifact"
  const maintenanceName = nodeHealRequests[name] ?? name
  const usesPost =
    name === "ImportServerLicense" ||
    maintenanceName in maintenancePosts ||
    (writeResponse && !writePatch) ||
    name === "CreateKmsKey" ||
    (kmsKeyWrite && name !== "UpdateKmsKey") ||
    name in kmsControls ||
    (name in localKmsBackups && name !== "GetKmsLocalBackupStatus") ||
    (name in serviceAccountWrites && name !== "UpdateServiceAccount") ||
    (name in identityAndRecoveryWrites && name !== "UpdateIdentityProvider" && name !== "UpdateConfiguration") ||
    name === "CreateTier" ||
    name === "CancelTierMutation" ||
    name === "ClearTiers" ||
    name === "RetryTierCleanup" ||
    exportRecovery ||
    quotaCheck ||
    reportOperation ||
    recoverBucket ||
    integrityCreate ||
    name === "CreateIntegrityJobFromManifest" ||
    integrityControl ||
    verifyTier ||
    configReset ||
    objectJob ||
    migrationReset ||
    startBackfill ||
    zip ||
    setup ||
    objectPost ||
    vectorPost ||
    kvPost ||
    accessKeyAction ||
    name === "SearchPolicyBindings" ||
    bindingWrite ||
    name === "CreatePluginInstance" ||
    statusWrite ||
    name === "CreateUser" ||
    name === "ResetUserSecret" ||
    name === "ResetUserMfa" ||
    name === "ResetConfigSection" ||
    createTarget ||
    selfServiceWrite ||
    mfaChallenge ||
    quotaClear ||
    settingsClear ||
    lifecycleWrite ||
    notificationWrite ||
    replicationRemove ||
    replicationSave ||
    backfillCancel ||
    operationCancel ||
    createUpload ||
    createIamExport ||
    groupAction ||
    name === "BatchModifyGroupMembers" ||
    name === "CreateGroup" ||
    name === "CreatePolicy" ||
    name === "CheckAccountPermissions"
  const verb =
    writeUpload ||
    name === "RegisterSiteAdminEndpoint" ||
    name === "UpdateConfigurationDirectives" ||
    name === "UpdateScannerConfig"
      ? "put"
      : bucketDelete || targetDelete || deleteUpload || tierDelete || emptyDelete
        ? "delete"
        : quotaUpdate ||
            settingsUpdate ||
            migrationUpdate ||
            configUpdate ||
            name === "UpdateConfigSection" ||
            name === "UpdateKmsConfig" ||
            name === "UpdateKmsKey" ||
            name === "UpdateServiceAccount" ||
            name === "UpdateIdentityProvider" ||
            name === "UpdateConfiguration" ||
            name === "UpdatePolicy" ||
            name === "UpdatePluginInstance" ||
            updateTarget ||
            preferenceUpdate ||
            name === "UpdateTier" ||
            writePatch
          ? "patch"
          : usesPost
            ? "post"
            : "get"
  const entries = Object.entries(spec.paths).filter(([, item]) => item[verb]?.operationId === name)
  assert.equal(entries.length, 1, `Missing or ambiguous ${verb} for ${name}`)
  const [[path, entry]] = entries
  const operation = defaultOperation(entry[verb])
  const bucket =
    !!configPath ||
    quotaCheck ||
    recoverBucket ||
    integrityCreate ||
    name === "CreateIntegrityJobFromManifest" ||
    integrityControl ||
    name === "GetBucketIntegrityInventory" ||
    name === "GetBucketUsage" ||
    name === "GetIntegrityJob" ||
    name === "CreateObjectDeletion" ||
    migrationUpdate ||
    migrationReset ||
    startBackfill ||
    quotaUpdate ||
    quotaClear ||
    settingsUpdate ||
    settingsClear ||
    lifecycleWrite ||
    notificationWrite ||
    replicationRemove ||
    replicationSave ||
    backfillCancel ||
    bucketDelete ||
    targetDelete ||
    writeResponse === "BucketReplicationTarget" ||
    name === "RepairReplicaMetadata" ||
    name === "RepairReplicaTags" ||
    kvPost ||
    objectPost ||
    [
      "GetBucketQuota",
      "GetBucketQuotaStats",
      "GetKvOverview",
      "ListObjectEntries",
      "GetBucketSettings",
      "GetBucketMigration",
      "GetBucketMigrationStatus",
      "GetBucketBackfill",
      "GetBucketReplication",
      "ListReplicationTargets",
      "GetBucketNotifications",
      "GetBucketLifecycle",
    ].includes(name)
  const resource = {
    ListTargetSubscriptions: "target",
    GetOperation: "operation",
    ResumeBucketProvisioning: "setup",
    ListOperationResults: "operation",
    CancelOperation: "operation",
    GetUpload: "upload",
    DeleteUpload: "upload",
    WriteUpload: "upload",
    GetArtifact: "artifact",
    DownloadArtifact: "artifact",
    GetPool: "pool",
    RestartNode: "node",
    StopNode: "node",
    FreezeNode: "node",
    UnfreezeNode: "node",
    ForceUnlock: "lock",
    ListNodeHealResponsibilities: "node",
    GetNodeHealResponsibility: "responsibility",
    RefreshHealResponsibility: "responsibility",
    RecheckHealResponsibility: "responsibility",
    AcceptHealUnverifiedRisk: "responsibility",
    CancelDecommission: "decommission",
    ClearDecommission: "decommission",
    GetHealJob: "job",
    CancelHealJob: "job",
    GetDeleteResidue: "residue",
    DiscardDeleteResidue: "residue",
    GetSiteResync: "resync",
    CancelSiteResync: "resync",
    UpdateReplicationSite: "site",
    GetUsageRecoveryIntent: "intent",
    GetTierDeletionCheck: "tier",
    VerifyTier: "tier",
    GetLatestTierMutation: "tier",
    GetTierMutation: "tier",
    UpdateTier: "tier",
    DeleteTier: "tier",
    RetryTierCleanup: "tier",
    CancelTierMutation: "tier",
    GetTransitionJob: "job",
    CancelTransitionJob: "job",
    GetBatchJob: "job",
    GetBatchJobStatus: "job",
    CancelBatchJob: "job",
    GetTransitionTransaction: "transaction",
    ReconcileTransitionTransaction: "transaction",
    GetRecoveryRecord: "record",
    ExportRecoveryRecord: "record",
    RetryTransitionRecovery: "record",
    AbandonRemoteCleanup: "record",
    GetUser: "user",
    ResetUserSecret: "user",
    ResetUserMfa: "user",
    GetConfigSection: "section",
    RestoreConfigRevision: "revision",
    SetUserAccess: "user",
    UpdateConfigSection: "section",
    ResetConfigSection: "section",
    GetConfigSchema: "schema",
    EnableUser: "user",
    DisableUser: "user",
    DeleteUser: "user",
    GetUserMfa: "user",
    GetServiceAccount: "serviceAccount",
    UpdateServiceAccount: "serviceAccount",
    DeleteServiceAccount: "serviceAccount",
    RotateServiceAccountSecret: "serviceAccount",
    GetAccessKey: "key",
    GetTemporaryAccount: "temporaryAccount",
    GetGroup: "group",
    DeleteGroup: "group",
    AddGroupMembers: "group",
    RemoveGroupMembers: "group",
    EnableGroup: "group",
    DisableGroup: "group",
    GetPolicy: "policy",
    UpdatePolicy: "policy",
    DeletePolicy: "policy",
    GetPluginInstance: "instance",
    UpdatePluginInstance: "instance",
    DeletePluginInstance: "instance",
    UpdateAuditTarget: "target",
    DeleteAuditTarget: "target",
    UpdateNotificationTarget: "target",
    DeleteNotificationTarget: "target",
    StopProfile: "profile",
    GetKmsKey: "key",
    UpdateKmsKey: "key",
    AddKmsKeyTags: "key",
    RemoveKmsKeyTags: "key",
    EnableKmsKey: "key",
    DisableKmsKey: "key",
    ScheduleKmsKeyDeletion: "key",
    CancelKmsKeyDeletion: "key",
    RotateKmsKey: "key",
    DestroyKmsKey: "key",
    GenerateDataKey: "key",
    GetIdentityProvider: "provider",
    UpdateIdentityProvider: "provider",
    DeleteIdentityProvider: "provider",
    RevokeIdentityProviderTokens: "provider",
    AbortKmsRestore: "restore",
    GetPluginDelegation: "delegation",
    RevokePluginDelegation: "delegation",
    IssuePluginAttempt: "delegation",
    CreatePluginRun: "delegation",
    ListPluginRuns: "delegation",
    GetPluginRun: "run",
    ListPluginRunEvents: "run",
    CancelPluginRun: "run",
    ReplayPluginRun: "run",
  }[maintenanceName]
  const parameter = bucket ? "bucket" : resource
  if (vectorPost) {
    const action = name === "CheckVectorKeys" ? "checkKeys" : "queryByKey"
    assert.equal(path, "/vectorBuckets/{vectorBucket}/indexes/{index}/vectors:" + action)
    for (const id of ["vectorBucket", "index"]) {
      const segment = operation.parameters.find((p) => p.in === "path" && p.name === id)
      assert.equal(segment?.required, true)
      assert.equal(segment.schema.type, "string")
      assert.equal(segment.schema.minLength, 3)
      assert.equal(segment.schema.maxLength, 63)
    }
  } else if (resource === "run") {
    assert.deepEqual(path.match(/\{[^}]+\}/g), ["{delegation}", "{run}"])
    assert.deepEqual(
      operation.parameters.filter((p) => p.in === "path" && p.required).map((p) => p.name),
      ["delegation", "run"],
    )
    assert.equal(operation.parameters.find((p) => p.name === "run").schema.format, "uuid")
  } else if (resource === "responsibility" && (name in nodeHealRequests || name === "GetNodeHealResponsibility")) {
    assert.deepEqual(path.match(/\{[^}]+\}/g), ["{node}", "{responsibility}"])
    const node = operation.parameters.find((p) => p.in === "path" && p.name === "node")
    assert.equal(node?.required, true)
    assert.equal(node.schema.pattern, "^[0-9a-f]{64}$")
  } else {
    const segments =
      targetDelete || name === "UpdateReplicationTarget"
        ? ["{bucket}", "{target}"]
        : name === "GetIntegrityJob" || integrityControl
          ? ["{bucket}", "{job}"]
          : mutationPath
            ? ["{tier}", "{mutation}"]
            : parameter
              ? ["{" + parameter + "}"]
              : []
    assert.deepEqual(path.match(/\{[^}]+\}/g) ?? [], segments)
  }
  if (resource) {
    const key = operation.parameters.find((p) => p.in === "path" && p.name === resource)
    assert.equal(key?.required, true)
    assert.equal(key.schema.type, "string")
    if (name === "ListNodeHealResponsibilities") assert.equal(key.schema.pattern, "^(?:[0-9a-f]{64}|-)$")
    if (resource === "decommission" || resource === "lock") assert.equal(key.schema.pattern, "^[0-9a-f]{64}$")
    if (resource === "responsibility") assert.equal(key.schema.format, "uuid")
    if (resource === "profile") assertRequestId(key.schema)
  }
  if (name === "GetConfigSchema" || name === "ListConfigRevisions" || resource === "section") {
    const listing = name === "ListConfigRevisions"
    const update = name === "UpdateConfigSection"
    const schema = name === "GetConfigSchema"
    const reset = name === "ResetConfigSection"
    assert.equal(
      path,
      listing
        ? "/configRevisions"
        : schema
          ? "/configSchemas/{schema}"
          : "/configSections/{section}" + (reset ? ":reset" : ""),
    )
    const queries = operation.parameters.filter((p) => p.in === "query")
    assert.deepEqual(
      queries.map((p) => p.name),
      listing ? ["filter", "pageSize", "pageToken"] : update ? ["updateMask", "requestId"] : [],
    )
    if (update) {
      assert.equal(queries[0].required, true)
      assert.ok(!queries[1].required)
      assertRequestId(queries[1].schema)
    }
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/" + (listing ? "ListConfigRevisionsResponse" : schema ? "ConfigSchema" : "ConfigSection"),
    )
  }
  if (configPath) {
    assert.equal(path, "/buckets/{bucket}/" + configPath + (configReset ? ":reset" : ""))
    const queries = operation.parameters.filter((parameter) => parameter.in === "query")
    assert.deepEqual(
      queries.map((parameter) => parameter.name),
      configUpdate ? ["updateMask", "requestId"] : [],
    )
    if (configUpdate) {
      assert.equal(queries[0].required, true)
      assert.equal(queries[0].schema.const, configPath === "hourlyLifecycle" ? "rules" : "mode")
      assert.ok(!queries[1].required)
      assert.equal(queries[1].schema.format, "uuid")
    }
  }
  if (
    name === "GetIntegrityJob" ||
    integrityControl ||
    name === "GetTransitionJob" ||
    name === "CancelTransitionJob" ||
    name === "GetTransitionTransaction" ||
    name === "ReconcileTransitionTransaction" ||
    mutationPath
  ) {
    const id = mutationPath ? "mutation" : parameter === "transaction" ? "transaction" : "job"
    const key = operation.parameters.find((parameter) => parameter.in === "path" && parameter.name === id)
    assert.equal(key.required, true)
    assert.equal(key.schema.format, "uuid")
  }
  const batchJob = {
    ListBatchJobs: ["/batchJobs", "ListBatchJobsResponse"],
    CreateBatchJob: ["/batchJobs", "BatchJob"],
    GetBatchJob: ["/batchJobs/{job}", "BatchJob"],
    GetBatchJobStatus: ["/batchJobs/{job}/status", "Progress"],
    CancelBatchJob: ["/batchJobs/{job}:cancel", "Receipt"],
  }[name]
  if (batchJob) {
    assert.equal(path, batchJob[0])
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/" + batchJob[1],
    )
    if (resource === "job") {
      assert.equal(operation.parameters.length, 1)
      assertRequestId(operation.parameters[0].schema)
    }
    if (verb === "get") assert.equal(operation.requestBody, undefined)
  }
  const queryFields = {
    ListBatchJobs: ["filter", "pageSize", "pageToken"],
    ListKmsKeys: ["filter", "pageSize", "pageToken", "deleteRevisionFor"],
    GetTierStats: ["tier"],
    GetTransitionState: ["bucket", "object", "versionId"],
    ListRecoveryRecords: ["protocol", "filter", "pageSize", "pageToken"],
    GetReplicationMetrics: ["bucket", "target"],
    ListReplicationFailures: ["bucket", "filter", "pageSize", "pageToken"],
    GetLegacyReplicaMetadata: ["bucket", "prefix"],
  }[name]
  if (queryFields) {
    assert.equal(operation.requestBody, undefined)
    assert.deepEqual(
      operation.parameters.map((p) => [p.name, p.in, !!p.required, p.schema.type]),
      queryFields.map((key) => [
        key,
        "query",
        name === "GetLegacyReplicaMetadata" && key === "bucket",
        key === "pageSize" ? "integer" : "string",
      ]),
    )
  }
  if (name === "GetTopLocks") {
    assert.equal(path, "/topLocks")
    assert.deepEqual(operation.parameters, [
      {
        name: "count",
        in: "query",
        required: false,
        schema: { type: "integer", minimum: 1, maximum: 10000, default: 1000 },
      },
    ])
  }
  if (name === "GetBucketIntegrityInventory" || name === "GetBucketUsage") {
    const usage = name === "GetBucketUsage"
    assert.equal(path, usage ? "/buckets/{bucket}/usage" : "/buckets/{bucket}/integrityInventory")
    const queries = operation.parameters.filter((p) => p.in === "query")
    assert.deepEqual(
      queries.map((p) => p.name),
      usage ? ["view", "prefix", "maxEntries"] : ["prefix"],
    )
    assert.ok(queries.every((p) => !p.required))
    assert.equal(queries.find((p) => p.name === "prefix").schema.maxLength, 1024)
    if (usage) {
      assert.deepEqual(queries[0].schema, { type: "string", enum: ["BASIC", "DETAIL"] })
      assert.deepEqual(queries[2].schema, { type: "integer", minimum: 1, maximum: 10000, default: 1000 })
    }
  }
  if (name === "GetSiteAdminEndpoint" || name === "RegisterSiteAdminEndpoint") {
    assert.equal(path, "/siteReplication/adminEndpoint")
    if (verb === "get") {
      assert.deepEqual(
        operation.parameters.map((p) => [p.name, p.in, p.required]),
        [["deploymentId", "query", true]],
      )
      assert.equal(operation.requestBody, undefined)
    } else {
      assert.equal(operation.requestBody.required, true)
      assert.equal(
        operation.requestBody.content["application/json"].schema.$ref,
        "#/components/schemas/RegisterSiteAdminEndpointRequest",
      )
    }
  }
  if (name === "GetHealthReport") {
    const scope = operation.parameters.find((p) => p.in === "query" && p.name === "scope")
    assert.deepEqual(scope?.schema.enum, ["NODE", "STORAGE"])
    assert.equal(scope.schema.default, "NODE")
    assert.ok(!scope.required)
  }
  if (name === "GetIntegrityReadiness") {
    assert.equal(path, "/integrityReadiness")
    assert.deepEqual(operation.parameters ?? [], [])
  }
  if (
    name === "GetSiteReplicationMetadata" ||
    name === "GetSiteRepairStatus" ||
    name === "GetSiteRemovalCapabilities"
  ) {
    const parameters = operation.parameters ?? []
    assert.deepEqual(
      parameters.map((p) => [p.name, p.in, !!p.required, p.schema.type]),
      name === "GetSiteRemovalCapabilities" ? [] : [["site", "query", false, "string"]],
    )
    assert.equal(operation.requestBody, undefined)
  }
  if (name === "GetScannerProgress" || name === "GetScannerConfig" || name === "UpdateScannerConfig") {
    const progress = name === "GetScannerProgress"
    assert.equal(path, progress ? "/scanner/progress" : "/scanner/config")
    assert.deepEqual(operation.parameters ?? [], [])
    if (verb === "get") assert.equal(operation.requestBody, undefined)
    const response = operation.responses["200"].content["application/json"].schema
    assert.equal(
      response.$ref,
      progress ? "#/components/schemas/ScannerProgress" : "#/components/schemas/ScannerConfig",
    )
  }
  if (diagnosticReads.includes(name)) {
    assert.equal(operation.requestBody, undefined)
    const parameters = operation.parameters ?? []
    if (name === "GetReplacementRecovery" || name === "GetObjectDataCache") {
      assert.equal(parameters.length, name === "GetReplacementRecovery" ? 3 : 1)
      const view = parameters[0]
      assert.equal(view.name, "view")
      assert.equal(view.in, "query")
      assert.ok(!view.required)
      assert.deepEqual(view.schema, { type: "string", enum: ["BASIC", "DETAIL"], default: "BASIC" })
    } else assert.deepEqual(parameters, [])
    if (name === "GetReplacementRecovery") {
      const filters = new Map(parameters.filter((p) => p.in === "query" && !p.required).map((p) => [p.name, p.schema]))
      assert.deepEqual(filters.get("pool"), { type: "string", pattern: "^pools/[0-9a-f]{64}$" })
      assert.deepEqual(filters.get("set"), { type: "integer", minimum: 0 })
    }
    if (name === "GetProfilingStatus") {
      const status = spec.components.schemas.ProfilingStatus
      assert.deepEqual(status.properties.state.enum, ["NOT_SUPPORTED", "IDLE", "RUNNING", "STOPPED"])
      assert.ok(!status.required.includes("profile"))
    }
  }
  if (
    observationLists.includes(name) ||
    [
      "ListDeleteResidues",
      "GetHealJob",
      "ListHealResponsibilities",
      "ListNodeHealResponsibilities",
      "ListLocks",
    ].includes(name)
  ) {
    assert.equal(operation.requestBody, undefined)
    const queries = operation.parameters.filter((p) => p.in === "query")
    if (name === "GetHealJob") {
      assert.deepEqual(queries[0].schema.enum, ["AUTOMATIC", "REPAIR", "EXECUTION"])
      assert.equal(queries[1].schema.pattern, "^(0|[1-9][0-9]{0,19})$")
    }
    const fields = observationLists.includes(name)
      ? ["startTime", "endTime", "filter"]
      : name === "GetHealJob"
        ? ["view", "afterSequence", "bucket", "object", "versionId"]
        : ["filter"]
    assert.deepEqual(
      queries.map((p) => p.name),
      [...fields, "pageSize", "pageToken"],
    )
    assert.ok(queries.every((p) => !p.required && p.schema.type === (p.name === "pageSize" ? "integer" : "string")))
  }
  if (name === "ListPools" || name === "ListDecommissions" || name === "GetSiteResync") {
    const parameters = new Map(entry[verb].parameters.filter((p) => p.in === "query").map((p) => [p.name, p.schema]))
    assert.equal(parameters.get("pageToken")?.type, "string")
    assert.equal(parameters.get("pageSize")?.type, "integer")
    assert.equal(parameters.get("pageSize").default, 50)
    if (name === "ListPools") {
      assert.deepEqual(parameters.get("view")?.enum, ["BASIC", "OPERATIONS", "DETAIL"])
      assert.equal(parameters.get("view").default, "BASIC")
      assert.equal(parameters.get("filter")?.type, "string")
    } else if (name === "ListDecommissions") {
      assert.deepEqual(parameters.get("view")?.enum, ["BASIC", "DETAIL"])
      assert.equal(parameters.get("view").default, "BASIC")
      assert.equal(parameters.get("pool")?.type, "string")
    }
  }
  if (name === "GetSiteReplication" || name === "GetSiteReplicationStatus") {
    const overview = name === "GetSiteReplication"
    assert.equal(path, overview ? "/siteReplication" : "/siteReplication/status")
    assert.equal(operation.requestBody, undefined)
    assert.ok(operation.parameters.every((p) => p.in === "query" && !p.required))
    const fields = new Map(operation.parameters.map((p) => [p.name, p.schema]))
    if (overview) {
      assert.deepEqual([...fields.keys()], ["view"])
      assert.deepEqual(fields.get("view").enum, ["BASIC", "HEALTH"])
      assert.equal(fields.get("view").default, "BASIC")
    } else {
      const filters = ["site", "bucket", "policy", "user", "group"]
      assert.deepEqual([...fields.keys()], [...filters, "pageSize", "pageToken"])
      for (const key of [...filters, "pageToken"]) assert.equal(fields.get(key).type, "string")
      assert.equal(fields.get("pageSize").type, "integer")
      assert.equal(fields.get("pageSize").default, 50)
    }
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      overview ? "#/components/schemas/SiteReplication" : "#/components/schemas/SiteStatus",
    )
  }
  if (name === "GetUser" || name === "GetServiceAccount") {
    const view = operation.parameters.find((p) => p.in === "query" && p.name === "view")
    assert.deepEqual(
      view?.schema.enum,
      name === "GetUser" ? ["BASIC", "DETAIL", "ACCESS"] : ["BASIC", "WITH_PARENT_POLICY"],
    )
    assert.equal(view.schema.default, "BASIC")
  }
  if (name === "GetKmsKey") {
    const queries = operation.parameters.filter((p) => p.in === "query")
    assert.deepEqual(
      queries.map((p) => [p.name, !!p.required]),
      [["includeImpact", false]],
    )
    assert.deepEqual(queries[0].schema, { type: "boolean", default: false })
  }
  if (name === "GetOidcRuntime") {
    assert.equal(path, "/oidcRuntime")
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/OidcRuntime")
  }
  if (name === "GetKmsConfig") {
    assert.deepEqual(
      operation.parameters.map((p) => [p.name, p.schema.enum]),
      [["view", ["REVISION_ONLY"]]],
    )
    assert.deepEqual(operation.responses["200"].content["application/json"].schema.oneOf[1].required, ["etag"])
  }
  if (name === "ListIdentityProviders") {
    const parameters = new Map(operation.parameters.filter((p) => p.in === "query").map((p) => [p.name, p.schema]))
    assert.deepEqual(parameters.get("providerType")?.enum, ["OIDC", "LDAP"])
    assert.equal(parameters.get("pageToken")?.type, "string")
    assert.equal(parameters.get("pageSize")?.type, "integer")
    assert.equal(parameters.get("pageSize").default, 50)
  }
  if (
    [
      "ListUsers",
      "ListGroups",
      "ListPolicies",
      "ListExtensions",
      "ListExtensionInstances",
      "ListPlugins",
      "ListPluginInstances",
      "ListAuditTargets",
      "ListNotificationTargets",
      "ListTargetSubscriptions",
      "ListServiceAccounts",
      "ListReplicationTargets",
    ].includes(name)
  ) {
    const parameters = new Map(operation.parameters.filter((p) => p.in === "query").map((p) => [p.name, p.schema]))
    for (const key of ["filter", "pageToken"]) assert.equal(parameters.get(key)?.type, "string")
    assert.equal(parameters.get("pageSize")?.type, "integer")
    assert.equal(parameters.get("pageSize").default, 50)
    if (name === "ListTargetSubscriptions") {
      assert.equal(path, "/notificationTargets/{target}/subscriptions")
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/ListTargetSubscriptionsResponse",
      )
      assert.deepEqual(spec.components.schemas.Subscription.required, ["name", "bucket", "events"])
    }
    if (name === "ListServiceAccounts") assert.equal(parameters.get("parent")?.type, "string")
    if (name === "ListUsers") assert.deepEqual(parameters.get("orderBy")?.enum, ["name", "name asc", "name desc"])
    else assert.equal(parameters.has("orderBy"), false)
    if (name === "ListAuditTargets" || name === "ListNotificationTargets") {
      assert.equal(parameters.get("includeModuleState")?.type, "boolean")
      assert.equal(parameters.get("includeModuleState").default, false)
      if (name === "ListNotificationTargets") {
        assert.deepEqual(parameters.get("view")?.enum, ["FULL", "ARN", "ONLINE"])
        assert.equal(parameters.get("view").default, "FULL")
      }
    }
  }
  if (name === "ListTiers") {
    const entry = spec.components.schemas.TierListEntry
    assert.ok(!entry.required.includes("etag"))
    assert.equal(entry.properties.etag.type, "string")
  }
  if (tierOperation || exportRecovery) {
    for (const code of exportRecovery ? ["200"] : ["200", "202"]) {
      assert.equal(operation.responses[code].content["application/json"].schema.$ref, "#/components/schemas/Operation")
    }
  }
  if (tierDelete || emptyDelete) {
    assert.equal(operation.requestBody, undefined)
    assert.deepEqual(
      operation.parameters.map((p) => [p.name, p.in, p.required]),
      [
        [resource, "path", true],
        ["etag", "query", true],
        ...(tierDelete ? [["force", "query", undefined]] : []),
        ["requestId", "query", false],
      ],
    )
    if (tierDelete) {
      assert.equal(operation.parameters[2].schema.type, "boolean")
      assert.equal(operation.parameters[2].schema.default, false)
    }
    if (emptyDelete) {
      assertRequestId(operation.parameters[2].schema)
      assert.equal(
        operation.parameters[1].schema.pattern,
        name === "DeleteServiceAccount" || name === "DeleteIdentityProvider"
          ? '^"[a-f0-9]{64}"$'
          : '^"[0-9a-fA-F]{64}"$',
      )
      assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Empty")
    }
  } else if (bucketDelete) {
    assert.equal(path, "/buckets/{bucket}")
    assert.equal(operation.requestBody, undefined)
    assert.deepEqual(
      operation.parameters.map(({ name, in: where, required }) => [name, where, required]),
      [
        ["bucket", "path", true],
        ["etag", "query", true],
        ["requestId", "query", false],
      ],
    )
    assert.equal(operation.parameters[1].schema.$ref, "#/components/schemas/Etag")
    assertRequestId(operation.parameters[2].schema)
    assert.deepEqual(operation.responses["200"].content["application/json"].schema, {
      type: "object",
      additionalProperties: false,
    })
  } else if (targetDelete) {
    assert.equal(path, "/buckets/{bucket}/replicationTargets/{target}")
    assert.equal(operation.requestBody, undefined)
    assert.deepEqual(
      operation.parameters.map(({ name, in: where, required }) => [name, where, required]),
      [
        ["bucket", "path", true],
        ["target", "path", true],
        ["etag", "query", true],
        ["requestId", "query", false],
      ],
    )
    assertRequestId(operation.parameters[3].schema)
    assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
  } else if (verifyTier) {
    assert.equal(path, "/tiers/{tier}:verify")
    assert.equal(operation.requestBody, undefined)
  } else if (name === "GetPluginDelegation") {
    assert.equal(path, "/pluginDelegations/{delegation}")
    assert.equal(operation.requestBody, undefined)
    assert.deepEqual(
      operation.parameters.map((p) => p.name),
      ["delegation"],
    )
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/PluginDelegation",
    )
  } else if (["GetConfiguration", "ListPluginRuns", "GetPluginRun", "ListPluginRunEvents"].includes(name)) {
    const [route, queries, result] = {
      GetConfiguration: ["/configuration", [], "Configuration"],
      ListPluginRuns: [
        "/pluginDelegations/{delegation}/runs",
        ["filter", "pageSize", "pageToken"],
        "ListPluginRunsResponse",
      ],
      GetPluginRun: ["/pluginDelegations/{delegation}/runs/{run}", [], "PluginRun"],
      ListPluginRunEvents: [
        "/pluginDelegations/{delegation}/runs/{run}/events",
        ["pageSize", "pageToken"],
        "ListPluginRunEventsResponse",
      ],
    }[name]
    assert.equal(path, route)
    assert.equal(operation.requestBody, undefined)
    assert.deepEqual(
      (operation.parameters ?? []).filter((p) => p.in === "query").map((p) => p.name),
      queries,
    )
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/" + result)
  } else if (name in localKmsBackups) {
    assert.equal(path, localKmsBackups[name])
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/" + name + "Response",
    )
    const parameters = operation.parameters ?? []
    const write = verb === "post" && name !== "ValidateKmsLocalRestore"
    assert.deepEqual(
      parameters.map(({ name, in: location, required }) => [name, location, required]),
      write ? [["requestId", "query", true]] : [],
    )
    if (write) assertRequestId(parameters[0].schema)
    if (verb === "get") assert.equal(operation.requestBody, undefined)
    else {
      assert.equal(operation.requestBody.required, true)
      const request = operation.requestBody.content["application/json"].schema
      assert.equal(request.$ref, "#/components/schemas/" + name + "Request")
      const schema = spec.components.schemas[name + "Request"]
      assert.equal(schema.additionalProperties, false)
      const required = {
        CreateKmsLocalBackup: [],
        ValidateKmsLocalRestore: ["bundle"],
        CreateKmsLocalRestore: ["bundle", "confirmBackupId", "confirmConflictPolicy", "planId"],
        AbortKmsLocalRestore: ["confirmTargetKeyDir"],
      }
      assert.deepEqual(schema.required ?? [], required[name])
      if (name === "CreateKmsLocalRestore") {
        assert.equal(schema.properties.confirmConflictPolicy.const, "restore-into-empty-target")
        assert.deepEqual(
          schema.properties.planId,
          spec.components.schemas.ValidateKmsLocalRestoreResponse.properties.planId,
        )
      }
      types.push(`export type ${name}Request = ${typeOf(request)}`)
    }
  } else if (name in identityAndRecoveryWrites) {
    const [route, fields, result, input = name + "Request"] = identityAndRecoveryWrites[name]
    assert.equal(path, route)
    assert.equal(operation.requestBody.required, fields.length !== 0)
    const request = operation.requestBody.content["application/json"].schema
    assert.equal(request.$ref, "#/components/schemas/" + input)
    const schema = spec.components.schemas[input]
    assert.equal(schema.additionalProperties, false)
    assert.deepEqual(schema.required ?? [], fields)
    const queries = (operation.parameters ?? []).filter((p) => p.in === "query")
    const expected =
      {
        CreateIdentityProvider: [
          ["providerId", true],
          ["requestId", false],
        ],
        UpdateIdentityProvider: [
          ["updateMask", true],
          ["requestId", false],
        ],
        CreatePluginDelegation: [["requestId", false]],
        UpdateConfiguration: [
          ["updateMask", true],
          ["requestId", false],
        ],
        CreatePluginRun: [
          ["instanceId", true],
          ["requestId", false],
        ],
        CreateIamImport: [["requestId", false]],
        CreateInspectionArchive: [["requestId", false]],
        CreateKmsBackup: [["requestId", false]],
        CreateKmsRestore: [["requestId", false]],
      }[name] ?? []
    assert.deepEqual(
      queries.map((p) => [p.name, !!p.required]),
      expected,
    )
    if (queries.length) assertRequestId(queries.at(-1).schema)
    if (name === "SetUserAccess") {
      assert.equal(schema.properties.requestId.format, "uuid")
      for (const key of ["policies", "addGroups", "removeGroups"]) {
        assert.equal(schema.properties[key].maxItems, 100)
        assert.equal(schema.properties[key].uniqueItems, true)
      }
      assert.equal(spec.components.schemas.User.properties.accessEtag.$ref, "#/components/schemas/Etag")
    }
    if (name === "CreateIamImport") {
      assert.deepEqual(schema.else.required, ["planId"])
      assert.equal(operation.responses["202"].content["application/json"].schema.$ref, "#/components/schemas/Operation")
    }
    if (name.startsWith("Batch")) {
      assert.equal(schema.properties.requests.maxItems, 100)
      assert.equal(schema.properties.requests.minItems, 1)
    }
    if (input === "IdentityProviderInput" || name === "UpdateIdentityProvider") {
      assert.equal(schema.properties.credentials.writeOnly, true)
      const provider = spec.components.schemas.IdentityProvider.properties
      assert.equal(provider.credentials, undefined)
      assert.equal(provider.etag.type, "string")
    }
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/" + result)
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (name === "GetGatewayKeyInventory") {
    assert.equal(path, "/gatewayKeyInventory")
    assert.equal(operation.requestBody, undefined)
    assert.deepEqual(
      operation.parameters.map((p) => [p.name, p.in, !!p.required, p.schema]),
      [
        ["bucket", "query", false, { type: "string", minLength: 3, maxLength: 63 }],
        ["maxFindings", "query", false, { type: "integer", minimum: 1, maximum: 10000, default: 1000 }],
      ],
    )
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/GatewayKeyInventory",
    )
  } else if (name in kmsControls || name in serviceAccountWrites) {
    const [route, required, result] = kmsControls[name] ?? serviceAccountWrites[name]
    assert.equal(path, route)
    assert.equal(operation.requestBody.required, required.length !== 0)
    const request = operation.requestBody.content["application/json"].schema
    const input =
      name === "ReconfigureKms"
        ? "ConfigureKmsRequest"
        : name === "StopKms" || name === "ReloadKms"
          ? "KmsServiceEtagRequest"
          : name + "Request"
    assert.equal(request.$ref, "#/components/schemas/" + input)
    const schema = spec.components.schemas[input]
    assert.equal(schema.additionalProperties, false)
    assert.deepEqual(schema.required ?? [], required)
    const queries = (operation.parameters ?? []).filter((p) => p.in === "query")
    const update = name === "UpdateServiceAccount"
    assert.deepEqual(
      queries.map((p) => [p.name, p.required]),
      update
        ? [
            ["updateMask", true],
            ["requestId", false],
          ]
        : name === "CreateServiceAccount"
          ? [["requestId", false]]
          : [],
    )
    if (queries.length) assertRequestId(queries.at(-1).schema)
    if (update) {
      assert.equal(
        queries[0].schema.pattern,
        "^(policy|expireTime|description|displayName|enabled)(,(policy|expireTime|description|displayName|enabled))*$",
      )
      assert.equal(schema.properties.secretKey, undefined)
    }
    if (name in kmsControls && !resource) assertRequestId(schema.properties.requestId)
    else assert.equal(schema.properties.requestId, undefined)
    if (name === "CreateServiceAccount") assert.equal(schema.properties.secretKey.writeOnly, true)
    if (name === "RotateServiceAccountSecret") assert.equal(schema.properties.newSecretKey.writeOnly, true)
    if (name === "IssueServiceAccount") {
      assert.equal(schema.properties.secretKey, undefined)
      assert.deepEqual(spec.components.schemas.IssuedAccount.required, ["serviceAccount", "secretKey"])
      assert.equal(spec.components.schemas.ServiceAccount.properties.secretKey, undefined)
    }
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/" + result)
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (selfServiceWrite) {
    const [route, input, result] = selfServiceWrite
    assert.equal(path, route)
    assert.equal(operation.parameters, undefined)
    assert.equal(operation.requestBody.required, true)
    const request = operation.requestBody.content["application/json"].schema
    assert.equal(request.$ref, "#/components/schemas/" + input)
    const schema = spec.components.schemas[input]
    assert.equal(schema.additionalProperties, false)
    const fields =
      name === "ChangeAccountPassword"
        ? ["currentSecretKey", "newSecretKey"]
        : name === "EnrollAccountMfa" || name === "DisableAccountMfa"
          ? ["currentSecretKey", "code"]
          : ["code"]
    assert.deepEqual(Object.keys(schema.properties).sort(), [...fields].sort())
    assert.deepEqual([...(schema.required ?? [])].sort(), name === "EnrollAccountMfa" ? [] : [...fields].sort())
    for (const field of fields) {
      assert.equal(schema.properties[field].type, "string")
      assert.equal(schema.properties[field].writeOnly, true)
    }
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/" + result)
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (mfaChallenge) {
    assert.equal(path, "/account:beginMfaChallenge")
    assert.equal(operation.requestBody, undefined)
    assert.equal(operation.parameters, undefined)
  } else if (groupAction) {
    assert.equal(path, "/groups/{group}:" + groupAction)
    assert.equal(operation.parameters.length, 1)
    assert.equal(operation.requestBody.required, true)
    const request = operation.requestBody.content["application/json"].schema
    const schema = name.endsWith("Members") ? "GroupMembersRequest" : "GroupStatusRequest"
    assert.equal(request.$ref, "#/components/schemas/" + schema)
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Group")
    assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (setup) {
    const resume = name === "ResumeBucketProvisioning"
    assert.equal(path, resume ? "/bucketSetups/{setup}:resume" : "/buckets:provision")
    assert.equal(operation.parameters?.length ?? 0, resume ? 1 : 0)
    if (resume) assert.equal(operation.parameters[0].schema.format, "uuid")
    assert.equal(operation.requestBody.required, true)
    const request = operation.requestBody.content["application/json"].schema
    assert.equal(request.$ref, "#/components/schemas/" + name + "Request")
    const body = spec.components.schemas[name + "Request"]
    assert.ok(body.required.includes("requestId"))
    assert.equal(body.properties.requestId.format, "uuid")
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Operation")
    assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (name === "BatchModifyGroupMembers") {
    assert.equal(path, "/groups:batchModifyMembers")
    assert.equal(operation.parameters, undefined)
    assert.equal(operation.requestBody.required, true)
    const request = operation.requestBody.content["application/json"].schema
    assert.equal(request.$ref, "#/components/schemas/BatchModifyGroupMembersRequest")
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Operation")
    assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (name === "CreateGroup") {
    assert.equal(path, "/groups")
    assert.deepEqual(
      operation.parameters.map(({ name, in: where, required }) => [name, where, required]),
      [["groupId", "query", true]],
    )
    assert.equal(operation.requestBody.required, true)
    const request = operation.requestBody.content["application/json"].schema
    assert.equal(request.$ref, "#/components/schemas/CreateGroupRequest")
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Group")
    assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (createUpload) {
    assert.equal(path, "/uploads")
    assert.equal(operation.requestBody.required, true)
    const request = operation.requestBody.content["application/json"].schema
    assert.equal(request.$ref, "#/components/schemas/UploadBinding")
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (createIamExport) {
    assert.equal(path, "/iamExports")
    assert.equal(operation.requestBody.required, true)
    const request = operation.requestBody.content["application/json"].schema
    assert.equal(request.$ref, "#/components/schemas/CreateIamExportRequest")
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Operation")
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (deleteUpload) {
    assert.equal(path, "/uploads/{upload}")
    assert.equal(operation.requestBody, undefined)
    assert.ok(
      operation.parameters.some(({ name, in: where, required }) => name === "etag" && where === "query" && required),
    )
  } else if (writeUpload) {
    assert.equal(path, "/uploads/{upload}")
    assert.deepEqual(operation.servers, [{ url: "/rustfs/admin/media/v5" }])
    assert.equal(operation.requestBody.required, true)
    assert.deepEqual(operation.requestBody.content, {
      "application/octet-stream": { schema: { type: "string", format: "binary" } },
    })
    assert.equal(operation.responses["default"].$ref, "#/components/responses/Error")
    types.push(`export type ${name}Request = Uint8Array`)
  } else if (operationCancel) {
    assert.equal(path, "/operations/{operation}:cancel")
    assert.ok(!operation.requestBody.required)
    const request = operation.requestBody.content["application/json"].schema
    assert.equal(request.additionalProperties, false)
    assert.equal(request.properties.requestId.format, "uuid")
    assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  } else if (verb !== "get") {
    assert.equal(operation.requestBody.required, true)
    const request = operation.requestBody.content["application/json"].schema
    const sharedRequest = {
      CreateIntegrityJobFromManifest: "IntegrityManifest",
      EnableUser: "UserStatusRequest",
      DisableUser: "UserStatusRequest",
      EnableKmsKey: "ChangeKmsKeyStateRequest",
      DisableKmsKey: "ChangeKmsKeyStateRequest",
      CancelKmsKeyDeletion: "ChangeKmsKeyStateRequest",
      RotateKmsKey: "ChangeKmsKeyStateRequest",
      CreateAuditTarget: "CreateTargetRequest",
      CreateNotificationTarget: "CreateTargetRequest",
      UpdateAuditTarget: "UpdateTargetRequest",
      UpdateNotificationTarget: "UpdateTargetRequest",
    }[name]
    const schemaName =
      resource === "node"
        ? "NodeControlRequest"
        : resource === "decommission"
          ? "ControlDecommissionRequest"
          : integrityControl
            ? "ControlIntegrityJobRequest"
            : name === "CreateReplicationTarget"
              ? "ReplicationTargetWrite"
              : name === "UpdateHourlyLifecycle"
                ? "HourlyLifecycleResource"
                : bindingDelta
                  ? "PolicyBindingDelta"
                  : (sharedRequest ?? maintenanceName + "Request")
    if (!accessKeyAction) assert.equal(request.$ref, "#/components/schemas/" + schemaName)
    const schema = accessKeyAction ? request : spec.components.schemas[schemaName]
    if (settingsClear || lifecycleWrite || backfillCancel || replicationRemove || name === "ModifyObjectTags") {
      assert.deepEqual(
        operation.parameters.map((p) => [p.name, p.in]),
        [["bucket", "path"]],
      )
      if (!settingsClear) assertOptionalBodyId(schema)
    }
    if (name === "CreateIntegrityJobFromManifest") {
      assert.equal(path, "/buckets/{bucket}/integrityJobs:createFromManifest")
      assert.deepEqual(schema.required, ["mode", "items", "bytes_per_second", "max_object_bytes"])
    } else if (name === "UpdateScannerConfig") {
      assert.equal(schema.additionalProperties, false)
      assert.equal(schema.minProperties, 1)
      assert.deepEqual(Object.keys(schema.properties).sort(), [
        "disk_io_budget_bytes_per_sec",
        "disk_io_budget_iops",
        "max_concurrent_disk_scans",
        "max_concurrent_set_scans",
        "speed",
        "walkers_per_disk",
      ])
    } else if (name === "UpdateConfigurationDirectives") {
      assert.equal(path, "/configuration/directives")
      assert.deepEqual(schema.required, ["mode", "directives", "etag"])
    } else if (maintenanceName in maintenancePosts) {
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required ?? [], maintenancePosts[maintenanceName])
      const queries = (operation.parameters ?? []).filter((p) => p.in === "query")
      if (
        ["CreateHealJob", "CreateDecommission", "CreateDiagnosticReport", "CreateSpeedTest", "CreateProfile"].includes(
          name,
        )
      ) {
        assert.deepEqual(
          queries.map((p) => [p.name, p.required ?? false]),
          [["requestId", false]],
        )
        assertRequestId(queries[0].schema)
        assert.equal(schema.properties.requestId, undefined)
        if (name === "CreateProfile") {
          assert.deepEqual(schema.properties.kind.enum, ["THREADS"])
          assert.equal(schema.properties.duration.pattern, "^([1-9]|[12][0-9]|30)s$")
        }
        if (name === "CreateSpeedTest") {
          assert.deepEqual(schema.properties.kind.enum, ["DRIVE", "NET"])
          assert.equal(schema.properties.concurrency.const, 1)
          assert.equal(schema.properties.target.pattern, "^peer-[1-9][0-9]*$")
        }
        if (name === "CreateDecommission") assert.equal(schema.properties.pools.items.pattern, "^pools/[0-9a-f]{64}$")
        if (name === "CreateDiagnosticReport")
          assert.deepEqual(schema.properties.sections.items.enum, ["STORAGE", "MEMORY"])
      } else {
        assert.deepEqual(queries, [])
        if (name === "CheckPoolConfig" || name === "PreflightPoolReload") {
          assert.equal(schema.properties.config.$ref, "#/components/schemas/PoolConfig")
          assert.equal(
            operation.responses["200"].content["application/json"].schema.$ref,
            "#/components/schemas/Validation",
          )
        } else if (name === "ReloadPools") {
          assertRequestId(schema.properties.requestId)
          const maintenance = spec.components.schemas.PoolMaintenance
          assert.ok(!maintenance.required.includes("controlProtocol"))
          assert.ok(!maintenance.required.includes("activeVolumes"))
          assert.equal(maintenance.properties.activeVolumes.type, "array")
          assert.equal(maintenance.properties.activeVolumes.items.type, "string")
          assert.deepEqual(maintenance.properties.controlProtocol.enum, ["V3", "V5"])
          assert.equal(
            operation.responses["202"].content["application/json"].schema.$ref,
            "#/components/schemas/Operation",
          )
          assert.ok(
            spec.components.schemas.Operation.properties.response.oneOf.some(
              (type) => type.$ref === "#/components/schemas/Storage",
            ),
          )
        } else if (name === "StartRebalance") assertRequestId(schema.properties.requestId)
        else assertOptionalBodyId(schema)
      }
      const response = operation.responses["200"].content["application/json"].schema
      if (resource === "node" || resource === "lock") {
        assert.equal(response.$ref, "#/components/schemas/Receipt")
      } else if (name === "CreateProfile") {
        assert.equal(response.$ref, "#/components/schemas/Profile")
      } else if (maintenanceOperations.includes(name)) {
        if (name === "StopProfile") assert.equal(schema.properties.etag.pattern, '^"[0-9a-fA-F]{64}"$')
        assert.equal(response.$ref, "#/components/schemas/Operation")
      } else if (resource === "responsibility") {
        assert.equal(response.$ref, "#/components/schemas/HealResponsibility")
        assert.equal(schema.properties.expectedRevision.pattern, "^[0-9a-f]{64}$")
        if (maintenanceName !== "RefreshHealResponsibility")
          assert.equal(schema.properties.expectedBucketIncarnationId.format, "uuid")
        if (maintenanceName === "AcceptHealUnverifiedRisk")
          assert.equal(schema.properties.acknowledgeUnverifiedDataRisk.const, true)
      } else if (name === "CreateDecommission" || name === "CancelDecommission") {
        assert.equal(response.$ref, "#/components/schemas/Decommission")
      } else if (name === "ClearDecommission") {
        assert.deepEqual(response, { type: "object", additionalProperties: false })
      }
    } else if (configUpdate || configReset) {
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(
        schema.required,
        configReset ? ["etag"] : ["name", "etag", configPath === "hourlyLifecycle" ? "rules" : "mode"],
      )
      assert.equal(schema.properties.etag.$ref, "#/components/schemas/Etag")
      if (configReset) assert.equal(schema.properties.requestId.format, "uuid")
    } else if (writeResponse) {
      for (const code of operation.responses["202"] ? ["200", "202"] : ["200"]) {
        assert.equal(
          operation.responses[code].content["application/json"].schema.$ref,
          "#/components/schemas/" + writeResponse,
        )
      }
      assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
      const target = writeResponse === "BucketReplicationTarget"
      const queries = (operation.parameters ?? []).filter((p) => p.in === "query")
      assert.deepEqual(
        queries.map((p) => [p.name, !!p.required, p.schema.format ?? p.schema.type]),
        [
          ...(writePatch ? [["updateMask", true, "string"]] : []),
          ...(target || name === "CreateBatchJob" ? [["validateOnly", false, "boolean"]] : []),
          ...(writePatch || name.startsWith("Create") ? [["requestId", false, "uuid"]] : []),
        ],
      )
      if (name === "CreateReplicationTarget") {
        assert.deepEqual(schema.allOf[1].required, ["source", "credentials"])
      } else {
        assert.equal(schema.additionalProperties, false)
        if (writePatch) assert.ok(schema.required.includes("name") && schema.required.includes("etag"))
        else if (name === "RetryTransitionRecovery" || name === "AbandonRemoteCleanup") assertOptionalBodyId(schema)
        else if (!name.startsWith("Create")) assert.equal(schema.properties.requestId.format, "uuid")
        if (name === "CreateBatchJob") {
          assert.equal(queries[0].schema.default, false)
          assertRequestId(queries[1].schema)
          assert.deepEqual(schema.required, ["kind", "specification"])
          assert.deepEqual(schema.properties.kind.enum, ["REPLICATE"])
          assert.equal(schema.properties.specification.$ref, "#/components/schemas/BatchReplicationSpec")
          assert.deepEqual(spec.components.schemas.BatchReplicationSpec.required, ["bucket", "targetArn"])
        } else if (name === "CancelBatchJob") {
          assert.deepEqual(schema.required, ["etag"])
          assert.equal(schema.properties.etag.pattern, '^"[0-9a-fA-F]{64}"$')
          assertOptionalBodyId(schema)
        } else if (name === "CreateTransitionJob") {
          assert.deepEqual(schema.required, ["bucket", "mode"])
          assert.deepEqual(schema.properties.mode.enum, ["ASYNC"])
          assert.deepEqual(schema.properties.maxObjects, {
            type: "integer",
            minimum: 1,
            maximum: 100000,
            default: 10000,
          })
          assert.equal(schema.properties.dryRun.type, "boolean")
        } else if (name === "CancelTransitionJob") {
          assert.deepEqual(schema.required, ["etag"])
          assert.equal(schema.properties.etag.$ref, "#/components/schemas/Etag")
        }
      }
    } else if (bindingWrite) {
      assert.deepEqual(operation.parameters ?? [], [])
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, ["principal", "policies", "etag"])
      assert.equal(schema.properties.requestId.format, "uuid")
      assert.equal(schema.properties.etag.pattern, '^"[0-9a-fA-F]{64}"$')
      assert.equal(schema.properties.policies.minItems, bindingDelta ? 1 : 0)
      assert.equal(schema.properties.policies.maxItems, 100)
      assert.equal(schema.properties.policies.uniqueItems, true)
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/PolicyBinding",
      )
    } else if (name === "UpdateConfigSection" || name === "ResetConfigSection") {
      assert.equal(schema.additionalProperties, false)
      if (name === "UpdateConfigSection") {
        assert.deepEqual(schema.required, ["name", "etag"])
        assert.equal(schema.properties.secrets.writeOnly, true)
      } else {
        assert.deepEqual(schema.required, ["etag", "keys"])
        assert.equal(schema.properties.keys.uniqueItems, true)
        assertOptionalBodyId(schema)
      }
    } else if (name === "ResetUserMfa") {
      assert.equal(path, "/users/{user}:resetMfa")
      assert.equal(operation.parameters.length, 1)
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, ["etag", "reason"])
      assert.equal(schema.properties.etag.pattern, '^"[0-9a-fA-F]{64}"$')
      assert.equal(schema.properties.reason.minLength, 1)
      assert.equal(schema.properties.reason.maxLength, 512)
      assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Empty")
    } else if (name === "CreateUser" || name === "ResetUserSecret") {
      const create = name === "CreateUser"
      assert.equal(path, create ? "/users" : "/users/{user}:resetSecret")
      assert.deepEqual(
        operation.parameters.map((p) => [p.name, p.in, p.required]),
        create
          ? [
              ["userId", "query", true],
              ["requestId", "query", false],
            ]
          : [["user", "path", true]],
      )
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, create ? ["secretKey"] : ["newSecretKey", "etag"])
      assert.equal(schema.properties[create ? "secretKey" : "newSecretKey"].writeOnly, true)
      if (create) {
        assertRequestId(operation.parameters[1].schema)
        assert.equal(schema.properties.initialAccess.$ref, "#/components/schemas/InitialAccess")
        const initial = spec.components.schemas.InitialAccess
        assert.equal(initial.additionalProperties, false)
        assert.deepEqual(Object.keys(initial.properties).sort(), ["groups", "policies"])
        for (const property of Object.values(initial.properties)) {
          assert.equal(property.type, "array")
          assert.equal(property.items.type, "string")
          assert.equal(property.maxItems, 100)
          assert.equal(property.uniqueItems, true)
        }
        assert.equal(spec.components.schemas.ApiCapabilities.properties.features.items.type, "string")
      } else {
        assert.equal(schema.properties.etag.pattern, '^"[0-9a-fA-F]{64}"$')
        assertOptionalBodyId(schema)
        assert.equal(spec.components.schemas.PasswordChange.properties.etag.pattern, schema.properties.etag.pattern)
      }
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/" + (create ? "User" : "PasswordChange"),
      )
    } else if (statusWrite) {
      assert.equal(path, name === "EnableUser" ? "/users/{user}:enable" : "/users/{user}:disable")
      assert.deepEqual(
        operation.parameters.map((p) => p.name),
        ["user"],
      )
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, ["etag"])
      assert.equal(schema.properties.etag.pattern, '^"[0-9a-fA-F]{64}"$')
      assertOptionalBodyId(schema)
      assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/User")
    } else if (
      ["CreatePluginInstance", "UpdatePluginInstance", "CreatePolicy", "UpdatePolicy"].includes(name) ||
      createTarget ||
      updateTarget
    ) {
      const create = verb === "post"
      const plugin = name.endsWith("PluginInstance")
      const identifier = createTarget ? "targetId" : plugin ? "instanceId" : "policyId"
      const queries = operation.parameters.filter((p) => p.in === "query")
      assert.deepEqual(
        queries.map((p) => [p.name, p.required]),
        [
          [create ? identifier : "updateMask", true],
          ["requestId", false],
        ],
      )
      assertRequestId(queries[1].schema)
      assert.equal(schema.additionalProperties, false)
      if (!create) assert.equal(schema.properties.etag.pattern, '^"[0-9a-fA-F]{64}"$')
      const response = operation.responses["200"].content["application/json"].schema
      if (createTarget || updateTarget) {
        const target = name.endsWith("AuditTarget") ? "AuditTarget" : "NotificationTarget"
        assert.equal(response.$ref, "#/components/schemas/" + target)
        assert.deepEqual(schema.required, create ? ["kind", "settings"] : ["name", "etag"])
        assert.equal(schema.properties.settings.additionalProperties.type, "string")
        assert.equal(schema.properties.credentials.writeOnly, true)
        assert.equal(schema.properties.credentials.items.$ref, "#/components/schemas/Tag")
        assert.equal(spec.components.schemas[target].properties.credentials, undefined)
      } else if (plugin) {
        assert.equal(response.$ref, "#/components/schemas/PluginInstance")
        assert.deepEqual(schema.required, create ? ["plugin", "keyValues"] : ["name", "etag"])
        assert.equal(schema.properties.secrets.writeOnly, true)
        assert.equal(spec.components.schemas.PluginInstance.properties.secrets, undefined)
        if (!create)
          assert.deepEqual(queries[0].schema.enum, ["keyValues", "secrets", "keyValues,secrets", "secrets,keyValues"])
      } else {
        assert.equal(response.$ref, "#/components/schemas/Policy")
        assert.deepEqual(schema.required, create ? ["document"] : ["name", "etag", "document"])
        assert.equal(schema.properties.document.type, "object")
        if (!create) assert.deepEqual(queries[0].schema.enum, ["document"])
      }
    } else if (preferenceUpdate) {
      const units = name === "UpdateStorageUnits"
      const field = units ? "mode" : "switches"
      assert.equal(path, units ? "/storageUnits" : "/moduleSwitches")
      assert.deepEqual(
        operation.parameters.map((p) => [p.name, p.in, p.required]),
        [
          ["updateMask", "query", true],
          ["requestId", "query", false],
        ],
      )
      assert.deepEqual(operation.parameters[0].schema.enum, [field])
      assertRequestId(operation.parameters[1].schema)
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual([...schema.required].sort(), ["etag", field, "name"].sort())
      assert.equal(schema.properties.name.const, path.slice(1))
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/" + name.slice(6),
      )
      if (units) assert.deepEqual(schema.properties.mode.enum, ["BINARY", "DECIMAL"])
      else {
        assert.equal(schema.properties.switches.minItems, 1)
        assert.equal(schema.properties.switches.maxItems, 2)
        assert.deepEqual(spec.components.schemas.SwitchInput.required, ["module", "enabled"])
        assert.deepEqual(spec.components.schemas.SwitchInput.properties.module.enum, ["NOTIFY", "AUDIT"])
        assert.deepEqual(spec.components.schemas.ModuleSwitches.properties.reloadState.enum, [
          "COMPLETE",
          "INCOMPLETE",
          "UNKNOWN",
        ])
      }
    } else if (kmsKeyWrite) {
      assert.equal(path, "/kmsKeys/{key}" + kmsKeyWrites[name])
      assert.equal(schema.additionalProperties, false)
      assert.equal(schema.properties.etag.pattern, '^"[0-9a-f]{64}"$')
      const rotate = name === "RotateKmsKey"
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        rotate ? "#/components/schemas/Operation" : "#/components/schemas/KmsKey",
      )
      if (name === "UpdateKmsKey") {
        assert.deepEqual(schema.required, ["name", "etag", "description"])
        assert.deepEqual(
          operation.parameters.slice(1).map((p) => [p.name, p.in, p.required]),
          [
            ["updateMask", "query", true],
            ["requestId", "query", false],
          ],
        )
        assert.equal(operation.parameters[1].schema.const, "description")
        assertRequestId(operation.parameters[2].schema)
      } else {
        assert.equal(operation.parameters.length, 1)
        assertOptionalBodyId(schema)
        if (name === "ScheduleKmsKeyDeletion") {
          assert.deepEqual(schema.required, ["etag", "pendingWindowInDays"])
          assert.deepEqual(schema.properties.pendingWindowInDays, { type: "integer", minimum: 7, maximum: 30 })
        } else if (name === "AddKmsKeyTags" || name === "RemoveKmsKeyTags") {
          const field = name === "AddKmsKeyTags" ? "tags" : "tagKeys"
          assert.deepEqual(schema.required, ["etag", field])
          assert.equal(schema.properties[field].minItems, 1)
          assert.equal(schema.properties[field].maxItems, 50)
        } else {
          assert.deepEqual(schema.required, ["etag"])
        }
        if (rotate) {
          const responses = spec.components.schemas.Operation.properties.response.oneOf
          assert.ok(responses.some((part) => part.$ref === "#/components/schemas/KmsKey"))
        }
      }
    } else if (name === "CreateKmsKey" || name === "UpdateKmsConfig") {
      const create = name === "CreateKmsKey"
      assert.equal(path, create ? "/kmsKeys" : "/kms/config")
      assert.deepEqual(
        operation.parameters.map((p) => [p.name, p.in, !!p.required]),
        create
          ? [["requestId", "query", true]]
          : [
              ["updateMask", "query", true],
              ["requestId", "query", false],
            ],
      )
      assert.equal(
        operation.parameters.find((p) => p.name === "requestId").schema.pattern,
        "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
      )
      assert.equal(schema.additionalProperties, false)
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        create ? "#/components/schemas/KmsKey" : "#/components/schemas/KmsConfig",
      )
      if (create) {
        assert.ok(schema.properties.keyUsage.enum.includes("ENCRYPT_DECRYPT"))
        assert.deepEqual(schema.properties.tags.items.required, ["key", "value"])
        assert.equal(schema.properties.defaultConfigEtag.pattern, '^"[0-9a-fA-F]{64}"$')
        assert.deepEqual(spec.components.schemas.DefaultAssignment.properties.state.enum, ["APPLIED", "FAILED"])
        assert.equal(
          spec.components.schemas.KmsKey.properties.defaultAssignment.$ref,
          "#/components/schemas/DefaultAssignment",
        )
      } else {
        assert.deepEqual(schema.required, ["name", "etag", "defaultKey"])
        assert.equal(operation.parameters[0].schema.const, "defaultKey")
        assert.equal(schema.properties.etag.pattern, '^"[0-9a-fA-F]{64}"$')
        assert.equal(schema.properties.defaultKey.type, "string")
      }
    } else if (tierWrite) {
      const create = name === "CreateTier"
      assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Tier")
      const parameters = operation.parameters.filter((p) => p.in === "query")
      assert.deepEqual(
        parameters.map((p) => [p.name, p.required]),
        create
          ? [
              ["tierId", true],
              ["validateOnly", false],
              ["requestId", false],
            ]
          : [
              ["updateMask", true],
              ["requestId", false],
            ],
      )
      assert.deepEqual(schema.required, create ? ["source", "credentials"] : ["name", "etag"])
      assert.equal(schema.properties.credentials.$ref, "#/components/schemas/TierCredentials")
      assert.equal(spec.components.schemas.TierCredentials.writeOnly, true)
      assert.equal(spec.components.schemas.Tier.properties.credentials, undefined)
      if (!create) assert.ok(parameters[0].schema.enum.includes("credentials"))
    } else if (tierOperation || name === "CancelTierMutation" || exportRecovery) {
      const fields = {
        ClearTiers: ["tiers", "confirm"],
        RetryTierCleanup: ["mutationId", "etag"],
        CancelTierMutation: ["etag"],
        ExportRecoveryRecord: ["observationReceipt"],
      }
      assert.deepEqual(schema.required, fields[name])
      assert.equal(schema.additionalProperties, false)
    } else if (integrityCreate || integrityControl) {
      assert.equal(schema.additionalProperties, false)
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/IntegrityJob",
      )
      if (integrityCreate) {
        assert.deepEqual(schema.required, ["mode"])
        assert.equal(schema.properties.mode.const, "AUDIT")
        const queries = operation.parameters.filter((p) => p.in === "query")
        assert.deepEqual(
          queries.map((p) => [p.name, p.required, p.schema.format]),
          [["requestId", false, "uuid"]],
        )
      } else {
        assert.deepEqual(schema.required, ["etag"])
        assert.equal(schema.properties.etag.$ref, "#/components/schemas/Etag")
        assert.equal(schema.properties.requestId.format, "uuid")
      }
    } else if (quotaCheck) {
      assert.deepEqual(schema.required, ["operationSize"])
      assert.equal(schema.properties.operationSize.type, "string")
    } else if (recoverBucket) {
      assert.deepEqual(schema.required, ["expectedIncarnationId"])
      assert.equal(schema.properties.expectedIncarnationId.format, "uuid")
      assert.equal(schema.properties.requestId.format, "uuid")
    } else if (reportOperation) {
      const migration = name === "MigrateQuotaProtocol"
      assert.deepEqual(
        schema.required,
        migration ? ["buckets", "targetProtocol", "validateOnly"] : ["sites", "duration"],
      )
      assert.equal(schema.properties.requestId.format, "uuid")
      if (migration) assert.equal(schema.properties.targetProtocol.const, 2)
      for (const code of migration ? ["200", "202"] : ["200"]) {
        assert.equal(
          operation.responses[code].content["application/json"].schema.$ref,
          "#/components/schemas/Operation",
        )
      }
    } else if (objectJob) {
      const deletion = name === "CreateObjectDeletion"
      assert.equal(path, deletion ? "/buckets/{bucket}/objectDeletions" : "/objectTransfers")
      const parameters = operation.parameters.filter((p) => p.in === "query")
      assert.deepEqual(
        parameters.map((p) => [p.name, p.required, p.schema.format]),
        [["requestId", true, "uuid"]],
      )
      for (const code of ["200", "202"])
        assert.equal(
          operation.responses[code].content["application/json"].schema.$ref,
          "#/components/schemas/Operation",
        )
      if (deletion) {
        assert.deepEqual(
          schema.oneOf.map((item) => item.properties.scope.const),
          ["EXACT", "EXACT", "PREFIX", "SELECTION"],
        )
        for (const part of schema.oneOf) {
          assert.ok(part.required.includes("confirm"))
          assert.equal(part.properties.confirm.const, true)
          assert.ok(!part.required.includes("bindingEtag"))
          if (part.properties.scope.const === "SELECTION")
            assert.equal(part.properties.bindingEtag.$ref, "#/components/schemas/Etag")
          else assert.equal(part.properties.bindingEtag, undefined)
        }
        assert.equal(schema.oneOf[3].properties.objects.maxItems, 1000)
      } else {
        assert.deepEqual(schema.required, ["source", "destination", "mode"])
        assert.deepEqual(schema.properties.mode.enum, ["COPY", "MOVE"])
        assert.equal(schema.properties.expectedSourceContentEtag.type, "string")
      }
    } else if (migrationUpdate || migrationReset || startBackfill) {
      assert.equal(
        path,
        "/buckets/{bucket}/" + (migrationUpdate ? "migration" : migrationReset ? "migration:reset" : "backfill:start"),
      )
      assert.deepEqual(schema.required, migrationUpdate ? ["name", "etag"] : ["etag"])
      const requestId = migrationUpdate
        ? operation.parameters.find((p) => p.name === "requestId").schema
        : schema.properties.requestId
      assert.equal(requestId.format, "uuid")
      if (startBackfill)
        assert.equal(
          operation.responses["202"].content["application/json"].schema.$ref,
          "#/components/schemas/Operation",
        )
    } else if (quotaUpdate || quotaClear) {
      assert.equal(path, quotaUpdate ? "/buckets/{bucket}/quota" : "/buckets/{bucket}/quota:clear")
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, quotaUpdate ? ["name", "etag", "limitBytes"] : ["etag"])
      const mask = operation.parameters.find((parameter) => parameter.in === "query" && parameter.name === "updateMask")
      assert.equal(mask?.required, quotaUpdate ? true : undefined)
      const requestId = operation.parameters.find(
        (parameter) => parameter.in === "query" && parameter.name === "requestId",
      )
      assert.equal(Boolean(requestId), quotaUpdate)
      assert.equal(requestId?.required ?? false, false)
      assert.equal("requestId" in schema.properties, quotaClear)
      const id = quotaUpdate ? requestId.schema : schema.properties.requestId
      assert.equal(id.type, "string")
      assert.equal(id.format, "uuid")
      assert.equal(id.pattern, "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
      assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
    } else if (settingsUpdate || settingsClear) {
      assert.equal(path, settingsUpdate ? "/buckets/{bucket}/settings" : "/buckets/{bucket}/settings:clear")
      const [tags, cors, encryption, policy, objectLock, versioning] = schema.oneOf.map(
        ({ $ref }) => spec.components.schemas[$ref.split("/").at(-1)],
      )
      assert.equal(schema.oneOf.length, settingsUpdate ? 6 : 4)
      const mask = operation.parameters.find((parameter) => parameter.in === "query" && parameter.name === "updateMask")
      assert.equal(tags.additionalProperties, false)
      assert.equal(cors.additionalProperties, false)
      assert.equal(encryption.additionalProperties, false)
      assert.equal(policy.additionalProperties, false)
      assert.equal(tags.properties.bindingEtag.$ref, "#/components/schemas/Etag")
      assert.equal(cors.properties.bindingEtag, undefined)
      assert.equal(encryption.properties.bindingEtag, undefined)
      assert.equal(policy.properties.bindingEtag.$ref, "#/components/schemas/Etag")
      if (settingsUpdate) {
        const queries = operation.parameters.filter((p) => p.in === "query")
        assert.deepEqual(
          queries.map((p) => [p.name, p.required]),
          [
            ["updateMask", true],
            ["requestId", false],
          ],
        )
        assertRequestId(queries[1].schema)
        for (const body of [tags, cors, encryption, policy, objectLock, versioning])
          assert.equal(body.properties.requestId, undefined)
        assert.equal(mask?.required, true)
        assert.deepEqual(mask.schema.enum, ["tags", "cors", "encryption", "policy", "objectLock", "versioning"])
        assert.equal(objectLock.additionalProperties, false)
        assert.deepEqual(objectLock.required, ["name", "etag", "objectLock"])
        assert.equal(objectLock.properties.objectLock.$ref, "#/components/schemas/BucketSettingsObjectLock")
        assert.equal(objectLock.properties.bindingEtag, undefined)
        assert.equal(versioning.additionalProperties, false)
        assert.deepEqual(versioning.required, ["name", "etag", "versioning"])
        assert.deepEqual(versioning.properties.versioning.enum, ["ENABLED", "SUSPENDED"])
        assert.equal(versioning.properties.bindingEtag, undefined)
        assert.deepEqual(tags.required, ["name", "etag", "tags"])
        assert.deepEqual(cors.required, ["name", "etag", "cors"])
        assert.equal(cors.properties.cors.$ref, "#/components/schemas/BucketCors")
        assert.deepEqual(encryption.required, ["name", "etag", "encryption"])
        assert.equal(encryption.properties.encryption.$ref, "#/components/schemas/BucketEncryptionWrite")
        assert.deepEqual(policy.required, ["name", "etag", "policy"])
        assert.equal(policy.properties.policy.type, "object")
      } else {
        assert.equal(mask, undefined)
        for (const body of [tags, cors, encryption, policy]) assertOptionalBodyId(body)
        assert.deepEqual(tags.required, ["section", "etag"])
        assert.deepEqual(cors.required, ["section", "etag"])
        assert.equal(tags.properties.section.const, "tags")
        assert.equal(cors.properties.section.const, "cors")
        assert.deepEqual(encryption.required, ["section", "etag"])
        assert.equal(encryption.properties.section.const, "encryption")
        assert.deepEqual(policy.required, ["section", "etag"])
        assert.equal(policy.properties.section.const, "policy")
      }
      assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/BucketSettings",
      )
    } else if (lifecycleWrite) {
      const saving = name === "SaveBucketLifecycleRule"
      assert.equal(path, "/buckets/{bucket}/lifecycle:" + (saving ? "saveRule" : "removeRule"))
      assert.equal(request.$ref, "#/components/schemas/" + name + "Request")
      assert.deepEqual(schema.required, saving ? ["kind", "intent", "etag", "rule"] : ["kind", "ruleId", "etag"])
      assert.deepEqual(schema.properties.kind.enum, ["STANDARD", "HOURLY"])
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/BucketLifecycle",
      )
    } else if (notificationWrite) {
      const saving = name === "SaveBucketNotificationRule"
      assert.equal(path, "/buckets/{bucket}/notifications:" + (saving ? "saveRule" : "removeRule"))
      assert.equal(request.$ref, "#/components/schemas/" + name + "Request")
      assert.deepEqual(schema.required, saving ? ["intent", "rule", "etag"] : ["ruleId", "etag"])
      assert.equal(schema.additionalProperties, false)
      if (saving) assert.deepEqual(schema.properties.intent.enum, ["CREATE", "UPDATE"])
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/BucketNotifications",
      )
    } else if (name === "SearchPolicyBindings") {
      assert.equal(path, "/policyBindings:search")
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.properties.provider.enum, ["builtin", "ldap"])
      assert.equal(schema.properties.provider.default, "builtin")
      assert.equal(schema.properties.pageToken.type, "string")
      assert.equal(schema.properties.pageSize.type, "integer")
      for (const key of ["principals", "policies"]) {
        assert.equal(schema.properties[key].minItems, 1)
        assert.equal(schema.properties[key].maxItems, 100)
      }
      assert.deepEqual(spec.components.schemas.PolicyBinding.required, ["principal", "policies", "etag"])
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/SearchPolicyBindingsResponse",
      )
    } else if (name === "RevokeAccessKeySessions") {
      assert.equal(path, "/accessKeys:revokeSessions")
      assert.deepEqual(schema.required, ["provider", "parent"])
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.properties.provider.enum, ["builtin", "ldap", "openid"])
      assert.equal(schema.properties.parent.minLength, 1)
      const result = operation.responses["200"].content["application/json"].schema
      assert.deepEqual(result.required, ["revokedCount"])
      assert.equal(result.properties.revokedCount.type, "string")
      assert.equal(result.properties.revokedCount.pattern, "^[0-9]+$")
    } else if (name === "SearchAccessKeys") {
      assert.equal(path, "/accessKeys:search")
      assert.deepEqual(schema.required, ["provider", "principals"])
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.properties.kind.enum, ["SERVICE_ACCOUNT", "STS"])
    } else if (zip) {
      assert.equal(path, "/objectZipDownloads")
      assert.deepEqual(schema.required, ["bucket"])
      assert.equal(schema.additionalProperties, false)
      assert.equal(schema.properties.objects.items.$ref, "#/components/schemas/SelectionItem")
      assert.equal(schema.properties.prefixes.items.pattern, "/$")
      assert.deepEqual(
        schema.anyOf.map((part) => part.required),
        [["objects"], ["prefixes"]],
      )
      assert.deepEqual(
        operation.parameters.map(({ name, in: where, required, schema }) => [name, where, !!required, schema.format]),
        [["requestId", "query", false, "uuid"]],
      )
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/ZipDownload",
      )
    } else if (name === "ModifyObjectTags") {
      assert.equal(path, "/buckets/{bucket}/objects:modifyTags")
      assert.deepEqual(schema.required, ["object", "etag"])
      assert.equal(schema.additionalProperties, false)
      assert.equal(schema.properties.etag.$ref, "#/components/schemas/Etag")
      assert.equal(schema.properties.object.maxLength, 1024)
      assert.equal(schema.properties.upsert.maxItems, 10)
      assert.equal(schema.properties.remove.maxItems, 10)
      assert.deepEqual(
        schema.anyOf.map((part) => part.required),
        [["upsert"], ["remove"]],
      )
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/ObjectTags",
      )
    } else if (objectPost) {
      assert.deepEqual(schema.required, ["object"])
      assert.equal(schema.properties.object.type, "string")
      assert.equal(schema.properties.object.maxLength, 1024)
      if (name === "SearchObjectVersions") assert.equal(schema.properties.pageSize.default, 50)
    } else if (backfillCancel) {
      assert.equal(path, "/buckets/{bucket}/backfill:cancel")
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, ["runId"])
      assert.equal(schema.properties.runId.format, "uuid")
      assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/BucketBackfill",
      )
    } else if (replicationSave) {
      assert.equal(path, "/buckets/{bucket}/replication:saveRule")
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, ["intent", "requestId", "etag", "rule", "destination"])
      assert.equal(schema.properties.requestId.format, "uuid")
      assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
      assert.equal(operation.responses["202"].content["application/json"].schema.$ref, "#/components/schemas/Operation")
    } else if (replicationRemove) {
      assert.equal(path, "/buckets/{bucket}/replication:removeRule")
      assert.equal(schema.additionalProperties, false)
      assert.deepEqual(schema.required, ["ruleId", "etag"])
      assert.equal(operation.responses["409"].$ref, "#/components/responses/Error")
      assert.equal(
        operation.responses["200"].content["application/json"].schema.$ref,
        "#/components/schemas/ReplicationChange",
      )
    } else if (kvPost) {
      assert.equal(path, "/buckets/{bucket}/kvEntries:verifyRead")
      assert.deepEqual(schema.required, ["key", "bindingEtag"])
      assert.equal(schema.additionalProperties, false)
      assert.equal(schema.properties.bindingEtag.$ref, "#/components/schemas/Etag")
      assert.equal(schema.properties.key.minLength, 1)
      assert.equal(schema.properties.key.maxLength, 1024)
      const response = operation.responses["200"].content["application/json"].schema
      assert.equal(response.$ref, "#/components/schemas/KvReadResult")
      const results = spec.components.schemas.KvReadResult.oneOf
      assert.deepEqual(
        results.map((result) => result.properties.state.enum),
        [["READABLE"], ["MISSING"]],
      )
      assert.deepEqual(
        results.map((result) => result.required),
        [["state", "bytesVerified"], ["state"]],
      )
      assert.ok(results.every((result) => result.additionalProperties === false))
      assert.equal(results[0].properties.bytesVerified.type, "string")
    } else if (name === "QueryVectorsByKey") {
      assert.deepEqual(schema.required, ["key", "topK"])
      assert.equal(schema.additionalProperties, false)
      const { key, topK, filter, text, pageSize, pageToken } = schema.properties
      assert.equal(key.minLength, 1)
      assert.equal(key.maxLength, 1024)
      assert.equal(topK.minimum, 1)
      assert.equal(topK.maximum, 10000)
      assert.equal(filter.minProperties, 1)
      assert.equal(text.$ref, "#/components/schemas/TextClause")
      assert.equal(pageSize.default, 50)
      assert.equal(pageToken.maxLength, 16384)
      const response = operation.responses["200"].content["application/json"].schema
      assert.equal(response.$ref, "#/components/schemas/VectorMatches")
      const results = spec.components.schemas.VectorMatches
      assert.deepEqual(results.required, ["matches", "distanceMetric"])
      assert.equal(results.properties.matches.maxItems, 500)
      assert.equal(results.properties.matches.items.$ref, "#/components/schemas/VectorMatch")
      const match = spec.components.schemas.VectorMatch
      assert.deepEqual(match.required, ["key"])
      assert.equal(match.additionalProperties, false)
      assert.deepEqual(match.properties.distance.oneOf, [{ type: "number" }, { type: "string", enum: ["Infinity"] }])
    } else if (vectorPost) {
      assert.deepEqual(schema.required, ["keys"])
      assert.equal(schema.additionalProperties, false)
      const keys = schema.properties.keys
      assert.equal(keys.minItems, 1)
      assert.equal(keys.maxItems, 500)
      assert.equal(keys.uniqueItems, true)
      assert.deepEqual(keys.items, { type: "string", minLength: 1, maxLength: 1024 })
      const response = operation.responses["200"].content["application/json"].schema
      assert.equal(response.$ref, "#/components/schemas/VectorKeyCheck")
      const check = spec.components.schemas.VectorKeyCheck
      assert.deepEqual(check.required, ["present"])
      assert.equal(check.additionalProperties, false)
      assert.equal(check.properties.present.minItems, 1)
      assert.equal(check.properties.present.maxItems, 500)
      assert.equal(check.properties.present.items.type, "boolean")
    } else if (name === "ImportServerLicense") {
      assert.equal(path, "/serverLicense:import")
      assert.deepEqual(schema.required, ["license"])
      assert.equal(schema.additionalProperties, false)
      assert.equal(schema.properties.license.writeOnly, true)
      assert.equal(schema.properties.license.maxLength, 65536)
    } else if (name === "RegisterSiteAdminEndpoint") {
      assert.deepEqual(schema.required, [
        "dataEndpoint",
        "adminEndpoint",
        "expectedDeploymentId",
        "expectedRevision",
        "accessKey",
        "secretKey",
      ])
      assert.equal(schema.additionalProperties, false)
      assert.equal(schema.properties.secretKey.writeOnly, true)
    } else {
      assert.deepEqual(schema.required, ["checks"])
      assert.equal(schema.properties.checks.minItems, 1)
      assert.equal(schema.properties.checks.maxItems, 128)
      const fields = spec.components.schemas.PermissionCheck.properties
      for (const key of ["ifMatch", "ifNoneMatch"]) assert.deepEqual(fields[key].type, ["string", "null"])
      assert.ok(fields.copySource.anyOf.some((part) => part.type === "null"))
      assert.deepEqual(spec.components.schemas.PermissionDecision.properties.decision.enum, [
        "ALLOWED",
        "DENIED",
        "UNKNOWN",
      ])
    }
    types.push(`export type ${name}Request = ${typeOf(request)}`)
  }
  if (name === "GetOperation") {
    assert.equal(path, "/operations/{operation}")
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/Operation")
  }
  if (name === "ListOperations" || name === "ListOperationResults") {
    const list = name === "ListOperations"
    assert.equal(path, list ? "/operations" : "/operations/{operation}/results")
    const schema = list ? "OperationList" : "OperationResultList"
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, `#/components/schemas/${schema}`)
  }
  if (name === "GetAccount") {
    const view = operation.parameters.find((p) => p.in === "query" && p.name === "view")
    assert.deepEqual(view?.schema.enum, ["BASIC", "SESSION"])
    assert.equal(view.schema.default, "BASIC")
  }
  if (name === "GetBucketNotifications") {
    assert.equal(path, "/buckets/{bucket}/notifications")
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/BucketNotifications",
    )
    const { BucketNotifications, SubscriptionRule, NotificationRule, TargetChoice } = spec.components.schemas
    assert.deepEqual(BucketNotifications.required, ["name", "rules", "module", "targets"])
    assert.equal(BucketNotifications.properties.targetChoices.maxItems, 50)
    assert.equal(BucketNotifications.properties.nextTargetPageToken.type, "string")
    assert.deepEqual(SubscriptionRule.required, ["ruleId", "rule", "readOnly"])
    assert.equal(SubscriptionRule.properties.readOnly.type, "boolean")
    assert.deepEqual(NotificationRule.properties.kind.enum, ["QUEUE", "TOPIC", "LAMBDA"])
    assert.deepEqual(TargetChoice.required, ["name", "arn", "selectable"])
  }
  if (name === "GetBucketMigrationStatus") {
    const view = operation.parameters.find((parameter) => parameter.name === "view")
    assert.deepEqual(view?.schema.enum, ["BASIC", "MANAGEMENT"])
    assert.equal(view.schema.default, "BASIC")
  }
  if (name === "GetBucketLifecycle") {
    assert.equal(path, "/buckets/{bucket}/lifecycle")
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/BucketLifecycle",
    )
    const { BucketLifecycle } = spec.components.schemas
    assert.deepEqual(BucketLifecycle.properties.sections.required, ["standard", "hourly", "versioning", "tiers"])
    assert.equal(BucketLifecycle.properties.tierChoices.maxItems, 50)
  }
  if (name === "ListTiers") {
    assert.equal(path, "/tiers")
    assert.equal(operation.responses["200"].content["application/json"].schema.$ref, "#/components/schemas/TierList")
    assert.deepEqual(operation.parameters.find(({ name }) => name === "view")?.schema.enum, ["BASIC", "WITH_STATS"])
  }
  if (name === "GetTierDeletionCheck") {
    assert.equal(path, "/tiers/{tier}/deletionCheck")
    assert.equal(
      operation.responses["200"].content["application/json"].schema.$ref,
      "#/components/schemas/TierDeletionCheck",
    )
  }
  if (name === "GetBucketSettings") {
    const settings = spec.components.schemas.BucketSettings
    const view = operation.parameters.find((p) => p.in === "query" && p.name === "view")
    assert.equal(view.required, false)
    assert.deepEqual(view.schema.enum, ["NAVIGATION"])
    const navigation = settings.properties.navigation
    assert.ok(!settings.required.includes("navigation"))
    assert.equal(navigation.uniqueItems, true)
    assert.deepEqual(navigation.items.enum, ["OBJECTS", "EVENTS", "LIFECYCLE", "REPLICATION"])
    const actions = settings.properties.allowedActions
    assert.ok(!settings.required.includes("allowedActions"))
    assert.equal(actions.type, "array")
    assert.equal(actions.uniqueItems, true)
    assert.equal(actions.items.type, "string")
    const sections = operation.parameters.find((p) => p.in === "query" && p.name === "sections")
    assert.equal(sections?.style, "form")
    assert.equal(sections.explode, true)
    assert.equal(sections.schema.uniqueItems, true)
    assert.deepEqual(sections.schema.items.enum, [
      "policy",
      "encryption",
      "cors",
      "tags",
      "objectLock",
      "versioning",
      "quota",
    ])
  }
  if (name === "GetKvOverview") {
    const sample = operation.parameters.find(
      (parameter) => parameter.in === "query" && parameter.name === "includeSample",
    )
    assert.equal(sample?.schema.type, "boolean")
    assert.equal(sample?.schema.default, false)
  }
  if (name === "GetClusterSnapshot") {
    const sections = operation.parameters.find((parameter) => parameter.in === "query" && parameter.name === "sections")
    assert.equal(sections?.style, "form")
    assert.equal(sections.explode, true)
    assert.equal(sections.schema.type, "array")
    assert.deepEqual(sections.schema.items.enum, ["system", "usage", "storage"])
    assert.deepEqual(sections.schema.default, ["system"])
  }
  if (name === "ListBucketSummaries" || name === "ListObjectEntries") {
    const parameters = new Map(operation.parameters.filter((p) => p.in === "query").map((p) => [p.name, p.schema]))
    const listings = name === "ListBucketSummaries"
    if (listings) assert.deepEqual(parameters.get("kind")?.enum, ["GENERAL", "TABLE", "VECTOR"])
    const queryNames = listings
      ? ["view", "kind", "prefix", "filter", "orderBy"]
      : ["prefix", "delimiter", "deletedView", "search"]
    for (const key of [...queryNames, "pageToken"]) assert.equal(parameters.get(key)?.type, "string")
    assert.equal(parameters.get("pageSize")?.type, "integer")
    assert.equal(parameters.get("pageSize").default, 50)
    const view = parameters.get(listings ? "view" : "deletedView")
    assert.deepEqual(view.enum, listings ? ["BASIC", "FULL", "CATALOG"] : ["HIDE", "SHOW", "ONLY"])
    assert.equal(view.default, listings ? "FULL" : "HIDE")
  }
  if (downloadArtifact) {
    assert.equal(path, "/{artifact}")
    assert.deepEqual(operation.servers, [{ url: "/rustfs/admin/media/v5/artifacts" }])
    assert.deepEqual(operation.responses["200"].content, {
      "application/vnd.rustfs.inspect-archive.v1": { schema: { type: "string", format: "binary" } },
      "application/zip": { schema: { type: "string", format: "binary" } },
      "application/json": { schema: { type: "object" } },
    })
    assert.equal(operation.responses.default.$ref, "#/components/responses/Error")
    routes[name] = { method: "GET", path: operation.servers[0].url + path }
    types.push("export type DownloadArtifactResponse = Uint8Array | Record<string, unknown>")
    continue
  }
  const base = writeUpload ? operation.servers[0].url : spec.servers[0].url
  if (!writeUpload) assert.equal(operation.servers, undefined)
  routes[name] = { method: verb.toUpperCase(), path: base + path }
  const status = name === "CreateIntegrityJobFromManifest" ? "201" : replicationSave || startBackfill ? "202" : "200"
  const response = operation.responses[status].content["application/json"].schema
  const schema = detailViews[name] ? response.oneOf[0] : response
  const responseType =
    setup ||
    replicationSave ||
    startBackfill ||
    objectJob ||
    reportOperation ||
    tierOperation ||
    exportRecovery ||
    writeResponse === "Operation" ||
    name === "RotateKmsKey" ||
    name === "ReloadKms" ||
    name === "RekeyKms" ||
    identityAndRecoveryWrites[name]?.[2] === "Operation" ||
    maintenanceOperations.includes(name) ||
    name === "BatchModifyGroupMembers"
      ? "GetOperationResponse"
      : settingsUpdate || settingsClear
        ? "GetBucketSettingsResponse"
        : typeOf(schema)
  types.push(`export type ${name}Response = ${responseType}`)
}
const source = [
  "// Generated by scripts/generate-admin-v5.mjs from the RustFS Admin OpenAPI contract.",
  `export const adminV5 = ${JSON.stringify(routes)} as const`,
  ...types,
].join("\n\n")
const generated = await format(source, { ...(await resolveConfig(output)), parser: "typescript" })
if (process.argv.includes("--check")) {
  assert.equal(await readFile(output, "utf8"), generated, "Regenerate the Admin v5 client contract")
} else {
  await writeFile(output, generated)
}
