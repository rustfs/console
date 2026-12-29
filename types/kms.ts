export type KmsServiceStatus = "NotConfigured" | "Configured" | "Running" | "Error" | { Error: string }

export type KmsBackendType = "Local" | "Vault" | "VaultKV2" | "VaultTransit" | "Static" | "AWS"

export interface KmsCacheSummary {
  enable_metrics?: boolean
  enabled?: boolean
  max_keys?: number | null
  max_cached_keys?: number | null
  cache_ttl_seconds?: number | null
  ttl_seconds?: number | null
}

export interface KmsBackendSummary {
  backend_type?: string
  key_dir?: string | null
  file_permissions?: number | null
  has_master_key?: boolean | null
  address?: string | null
  auth_method_type?: string | null
  has_stored_credentials?: boolean | null
  namespace?: string | null
  mount_path?: string | null
  kv_mount?: string | null
  key_path_prefix?: string | null
  skip_tls_verify?: boolean | null
  has_custom_ca?: boolean | null
  has_client_identity?: boolean | null
  key_id?: string | null
  // AWS backend summary. The server reports only these non-credential settings:
  // AWS credentials come from its own provider chain and are never echoed back.
  region?: string | null
  endpoint_url?: string | null
}

// Capability matrix reported by newer servers. Older servers omit the whole
// object and individual flags, so every field must stay optional and absence
// must render as "unknown", never as false.
export interface KmsBackendCapabilities {
  encrypt?: boolean
  decrypt?: boolean
  generate_data_key?: boolean
  rotate?: boolean
  enable_disable?: boolean
  schedule_deletion?: boolean
  versioning?: boolean
  physical_delete?: boolean
  update_key_metadata?: boolean
  rewrap?: boolean
  production_supported?: boolean
}

// Read-only response of GET /kms/config.
export interface KmsConfigResponse {
  backend: string
  default_key_id?: string | null
  cache_enabled: boolean
  cache_max_keys: number
  cache_ttl_seconds: number
}

// Response of GET /kms/status (only available while KMS is running).
export interface KmsDetailedStatusResponse {
  backend_type?: string | null
  backend_status?: string | null
  cache_enabled?: boolean | null
  default_key_id?: string | null
  capabilities?: KmsBackendCapabilities | null
  checks?: { field: string; reason: string }[]
  cluster_config?: { consistent: boolean } | null
  cache_stats?: {
    hit_count: number | string
    miss_count: number | string
    entry_count?: number | string
    eviction_count?: number | string
  } | null
}

export interface KmsConfigSummary {
  backend_type?: KmsBackendType | null
  default_key_id?: string | null
  timeout_seconds?: number | null
  retry_attempts?: number | null
  enable_cache?: boolean | null
  max_cached_keys?: number | null
  cache_ttl_seconds?: number | null
  cache_summary?: KmsCacheSummary | null
  backend_summary?: KmsBackendSummary | null
}

export interface KmsServiceStatusResponse {
  status: KmsServiceStatus
  backend_type: KmsBackendType | null
  healthy: boolean | null
  service_etag?: string
  config_etag?: string
  config_summary: KmsConfigSummary | null
}

export interface KmsMutationResponse {
  success?: boolean
  partial?: boolean
  message?: string
  status?: string
}

export interface KmsStartRequest {
  force?: boolean
}

export interface KmsLocalConfigPayload {
  backend_type: "Local"
  key_dir: string
  file_permissions?: number
  allow_insecure_dev_defaults?: boolean
  default_key_id?: string
  timeout_seconds?: number
  retry_attempts?: number
  enable_cache?: boolean
  max_cached_keys?: number
  cache_ttl_seconds?: number
}

export interface KmsVaultTokenAuthMethod {
  Token: {
    token: string
  }
}

export interface KmsVaultConfigPayload {
  backend_type: "Vault"
  address: string
  auth_method: KmsVaultTokenAuthMethod
  namespace?: string | null
  mount_path: string
  kv_mount?: string | null
  key_path_prefix?: string | null
  skip_tls_verify?: boolean
  default_key_id?: string
  timeout_seconds?: number
  retry_attempts?: number
  enable_cache?: boolean
  max_cached_keys?: number
  cache_ttl_seconds?: number
}

export interface KmsVaultKV2ConfigPayload {
  backend_type: "VaultKV2"
  address: string
  auth_method: KmsVaultTokenAuthMethod
  namespace?: string | null
  mount_path: string
  kv_mount?: string | null
  key_path_prefix?: string | null
  skip_tls_verify?: boolean
  // Server-local PEM file paths. Older servers reject unknown fields, so only
  // include these keys when the user actually filled them in.
  ca_cert_path?: string
  client_cert_path?: string
  client_key_path?: string
  default_key_id?: string
  timeout_seconds?: number
  retry_attempts?: number
  enable_cache?: boolean
  max_cached_keys?: number
  cache_ttl_seconds?: number
}

export interface KmsVaultTransitConfigPayload {
  backend_type: "VaultTransit"
  address: string
  auth_method: KmsVaultTokenAuthMethod
  namespace?: string | null
  mount_path: string
  skip_tls_verify?: boolean
  // Server-local PEM file paths. Older servers reject unknown fields, so only
  // include these keys when the user actually filled them in.
  ca_cert_path?: string
  client_cert_path?: string
  client_key_path?: string
  default_key_id?: string
  timeout_seconds?: number
  retry_attempts?: number
  enable_cache?: boolean
  max_cached_keys?: number
  cache_ttl_seconds?: number
}

export interface KmsStaticConfigPayload {
  backend_type: "Static"
  key_id: string
  secret_key: string
  default_key_id?: string
  timeout_seconds?: number
  retry_attempts?: number
  enable_cache?: boolean
  max_cached_keys?: number
  cache_ttl_seconds?: number
}

export interface KmsAwsConfigPayload {
  backend_type: "AWS"
  // Required by the server and validated as non-empty. Credentials are not part
  // of this payload: the server resolves them from its AWS provider chain.
  region: string
  endpoint_url?: string
  allow_insecure_dev_defaults?: boolean
  default_key_id?: string
  timeout_seconds?: number
  retry_attempts?: number
  enable_cache?: boolean
  max_cached_keys?: number
  cache_ttl_seconds?: number
}

export type KmsConfigPayload =
  | KmsLocalConfigPayload
  | KmsVaultConfigPayload
  | KmsVaultKV2ConfigPayload
  | KmsVaultTransitConfigPayload
  | KmsStaticConfigPayload
  | KmsAwsConfigPayload

export interface KmsKeyInfo {
  key_id: string
  description?: string | null
  algorithm?: string | null
  usage?: string | null
  status?: string | null
  version?: number | null
  metadata?: Record<string, string> | null
  tags?: Record<string, string> | null
  created_at?: string | null
  rotated_at?: string | null
  created_by?: string | null
}

// Keep legacy key markers separate from opaque Admin API page tokens.
export type KmsKeyMarker = string | { pageToken: string }

export interface KmsKeyListResponse extends KmsMutationResponse {
  keys?: KmsKeyInfo[]
  truncated?: boolean
  next_marker?: KmsKeyMarker | null
  unreadable_key_ids?: string[]
}

export interface KmsCreateKeyRequest {
  key_usage?: string
  description?: string
  tags?: Record<string, string>
}

export interface KmsCreateKeyResponse extends KmsMutationResponse {
  key_id?: string
  key_metadata?: KmsKeyMetadata | null
}

export interface KmsKeyMetadata {
  key_id: string
  key_state?: "Enabled" | "Disabled" | "PendingDeletion" | "PendingImport" | "Unavailable" | string
  key_usage?: string | null
  description?: string | null
  creation_date?: string | null
  deletion_date?: string | null
  origin?: string | null
  key_manager?: string | null
  tags?: Record<string, string> | null
  metadata?: Record<string, string> | null
  algorithm?: string | null
  version?: number | null
}

export type KmsKeyImpactScope =
  | "bucket-default-encryption"
  | "service-default-key"
  | "object-envelopes"
  | "in-progress-multipart-uploads"

export type KmsKeyReferenceKind =
  | "bucket-default-encryption"
  | "service-default-key"
  | "unreadable-source"
  | "unreadable-resource"

export type KmsKeyImpactCompleteness = "exact" | "observed-only" | "unavailable"

export interface KmsKeyImpactReference {
  kind: KmsKeyReferenceKind
  id: string
  detail?: string
}

export interface KmsKeyImpactCoverage {
  scanned: KmsKeyImpactScope[]
  not_scanned: KmsKeyImpactScope[]
}

export interface KmsKeyImpactReport {
  key_id?: string
  completeness: KmsKeyImpactCompleteness
  coverage: KmsKeyImpactCoverage
  references: KmsKeyImpactReference[]
}

export interface KmsKeyDetailResponse extends KmsMutationResponse {
  key_metadata?: KmsKeyMetadata | null
  etag?: string
  impact?: KmsKeyImpactReport | null
}

export interface KmsKeyMetadataMutationResponse extends KmsMutationResponse {
  key_id?: string
  key_metadata?: KmsKeyMetadata | null
  etag?: string
}

export type KmsBackupReadinessState = "NOT_CONFIGURED" | "UNSUPPORTED" | "UNAVAILABLE" | "READY"

export interface KmsBackupStatusResponse {
  state: KmsBackupReadinessState
}

export interface KmsBackupCapabilities {
  status: boolean
  backup: boolean
  validateRestore: boolean
  restore: boolean
  abortRestore: boolean
}

export interface KmsBackupArtifact {
  name: string
  size_bytes: number
  sha256: string
  expire_time: string
}

export interface KmsBackupResponse {
  backup_id: string
  snapshot_generation: string
  deployment_identity: string
  artifact_count: number
  manifest_digest: string
  operation: string
  artifact: KmsBackupArtifact
  archive: Blob
}

export type KmsRestoreConflictPolicy = "RESTORE_INTO_EMPTY_TARGET"

export interface KmsRestoreValidationIssue {
  field: string
  reason: string
  message?: string
}

export type KmsRestoreValidationResult =
  | {
      valid: true
      upload: string
      plan_id: string
      expire_time: string
      backup_id: string
      observed_generation: string
      conflict_policy: KmsRestoreConflictPolicy
      issues: []
    }
  | {
      valid: false
      upload: string
      issues: KmsRestoreValidationIssue[]
    }

export interface KmsRestoreRequest {
  upload: string
  plan_id: string
  expire_time: string
  observed_generation: string
  confirm_backup_id: string
  confirm_conflict_policy: KmsRestoreConflictPolicy
}

export type KmsRestoreOperationState = "SUCCEEDED" | "PARTIAL" | "FAILED" | "CANCELLED" | "UNKNOWN"

export interface KmsRestoreOperation {
  restore_id: string
  operation: string
  state: KmsRestoreOperationState
  progress_state?: "COMPLETED" | "INCOMPLETE"
  etag?: string
  message?: string
}

export interface KmsRestoreAbortResponse {
  restore_id: string
  target_key_dir: string
  state: "CANCELED"
  etag: string
  aborted: true
}

export type KmsLocalBackupResponsibility = "full-material" | "reference-only" | "metadata-plus-external-root"

export interface KmsLocalBackupStatusResponse {
  service_status: string
  backend: string | null
  responsibility: KmsLocalBackupResponsibility | null
  export_supported: boolean
  deployment_identity: string | null
  backup_root: string | null
  backup_kek_configured: boolean
  backup_kek_id: string | null
  backup_kek_version: number | null
  target_key_dir: string | null
  unavailable_reason?: string | null
}

export interface KmsLocalBackupResponse {
  backup_id: string
  snapshot_generation: number | string
  deployment_identity: string
  artifact_count: number
  manifest_digest: string
  backup_kek_id: string
  backup_kek_version: number
  sanitized_config_included: boolean
}

export type KmsLocalRestoreBlockerCode =
  | "bundle-corrupted"
  | "bundle-truncated"
  | "unknown-format-version"
  | "wrong-backup-kek"
  | "missing-artifact"
  | "incomplete-bundle"
  | "unsupported-backend"
  | "deployment-mismatch"
  | "external-dependency-unavailable"

export interface KmsLocalRestoreBlocker {
  code: KmsLocalRestoreBlockerCode
  detail: string
}

export type KmsLocalRestoreConflictKind =
  | "key-already-exists"
  | "version-regression"
  | "generation-regression"
  | "state-regression"

export interface KmsLocalRestoreConflict {
  key_id: string
  kind: KmsLocalRestoreConflictKind
  detail: string
}

export interface KmsLocalRestoreExternalMismatch {
  dependency: string
  expected: string
  observed: string
}

export interface KmsLocalRestoreDryRunReport {
  backup_id: string
  target_deployment_identity: string
  blockers: KmsLocalRestoreBlocker[]
  conflicts: KmsLocalRestoreConflict[]
  external_mismatches: KmsLocalRestoreExternalMismatch[]
}

export interface KmsSanitizedConfig {
  format_version: number
  backend: string
  default_key_id?: string | null
  allow_insecure_dev_defaults: boolean
  timeout_secs: number
  retry_attempts: number
  enable_cache: boolean
  backend_reference: Record<string, unknown>
}

export interface KmsLocalRestoreConfigComparison {
  bundle: KmsSanitizedConfig
  current: KmsSanitizedConfig
  identical: boolean
}

export interface KmsLocalRestoreDryRunRequest {
  bundle: string
  observed_generation?: string
}

export interface KmsLocalRestoreDryRunResponse {
  plan_id?: string
  report: KmsLocalRestoreDryRunReport
  config_comparison?: KmsLocalRestoreConfigComparison | null
}

export type KmsLocalRestoreConflictPolicy = "restore-into-empty-target"

export interface KmsLocalRestoreRequest extends KmsLocalRestoreDryRunRequest {
  plan_id: string
  confirm_backup_id: string
  confirm_conflict_policy: KmsLocalRestoreConflictPolicy
}

export interface KmsLocalRestoreReport {
  backup_id: string
  snapshot_generation: number | string
  restored_key_ids: string[]
  salt_restored: boolean
  resumed: boolean
}

export interface KmsLocalRestoreAbortResponse {
  target_key_dir: string
  aborted: boolean
}

export interface KmsRekeyStartRequest {
  // Empty or missing means every bucket.
  buckets?: string[]
  prefix?: string
}

export type KmsRekeyJobState = "running" | "completed" | "cancelled"

// Legacy responses carry numbers. FULL rekey status preserves each uint64 count without rounding.
export interface KmsRekeyJobSnapshot {
  job_id: string
  operation?: string
  state: KmsRekeyJobState
  buckets: string[]
  current_bucket: string | null
  scanned: number | bigint
  rewrapped: number | bigint
  already_current: number | bigint
  not_applicable: number | bigint
  failed: number | bigint
}
