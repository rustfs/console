import type {
  KmsBackupCapabilities,
  KmsLocalBackupResponse,
  KmsLocalBackupStatusResponse,
  KmsLocalRestoreAbortResponse,
  KmsLocalRestoreDryRunRequest,
  KmsLocalRestoreDryRunResponse,
  KmsLocalRestoreReport,
  KmsLocalRestoreRequest,
  KmsSanitizedConfig,
} from "@/types/kms"
import {
  adminV5,
  type AbortKmsLocalRestoreRequest,
  type AbortKmsLocalRestoreResponse,
  type CreateKmsLocalBackupRequest,
  type CreateKmsLocalBackupResponse,
  type CreateKmsLocalRestoreRequest,
  type CreateKmsLocalRestoreResponse,
  type GetKmsLocalBackupStatusResponse,
  type ValidateKmsLocalRestoreRequest,
  type ValidateKmsLocalRestoreResponse,
} from "./admin-v5-contract"
import { adminRequestHeaders } from "./admin-request-headers"
import { parseUint64 } from "./admin-values"
import { randomUUID } from "./functions"
import { isValidKmsBundleName, kmsLocalRestorePermitted } from "./sse/kms-backup"

export const kmsLocalBackupMethods = [
  "GetKmsLocalBackupStatus",
  "CreateKmsLocalBackup",
  "ValidateKmsLocalRestore",
  "CreateKmsLocalRestore",
  "AbortKmsLocalRestore",
] as const satisfies readonly (keyof typeof adminV5)[]

type Method = (typeof kmsLocalBackupMethods)[number]
type Send = (route: (typeof adminV5)[Method], options: { query?: URLSearchParams; body?: string }) => Promise<unknown>

function check(value: unknown): asserts value {
  if (!value) throw new Error("Invalid KMS backup or restore")
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function validPlan(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
}

function restoreInput({ bundle, observed_generation }: KmsLocalRestoreDryRunRequest): ValidateKmsLocalRestoreRequest {
  check(isValidKmsBundleName(bundle))
  if (observed_generation === undefined) return { bundle }
  parseUint64(observed_generation)
  return { bundle, observedGeneration: observed_generation }
}

function sanitizedConfig(
  config: NonNullable<ValidateKmsLocalRestoreResponse["configComparison"]>["bundle"],
): KmsSanitizedConfig {
  return {
    format_version: config.formatVersion,
    backend: config.backend,
    default_key_id: config.defaultKeyId,
    allow_insecure_dev_defaults: config.allowInsecureDevDefaults,
    timeout_secs: config.timeoutSecs,
    retry_attempts: config.retryAttempts,
    enable_cache: config.enableCache,
    backend_reference: {
      kind: config.backendReference.kind,
      key_dir: config.backendReference.keyDir,
      file_permissions: config.backendReference.filePermissions,
      master_key_configured: config.backendReference.masterKeyConfigured,
    },
  }
}

export function kmsLocalBackupClient(
  supports: (method: Method) => Promise<boolean>,
  send: Send,
  onStateChange?: () => void,
) {
  // One client per authenticated session and endpoint. Retain only the last
  // unconfirmed payload digest and request ID for each kind of local write.
  type Writes = {
    CreateKmsLocalBackup: CreateKmsLocalBackupResponse
    CreateKmsLocalRestore: CreateKmsLocalRestoreResponse
    AbortKmsLocalRestore: AbortKmsLocalRestoreResponse
  }
  const pending = new Map<keyof Writes, { digest: string; requestId: string }>()
  let deployment: string | undefined

  function observeDeployment(identity: string | null) {
    if (!text(identity)) return
    if (deployment && identity !== deployment) pending.clear()
    deployment = identity
  }

  async function read(method: Exclude<Method, keyof Writes>, input?: object) {
    if (!(await supports(method))) throw new Error("KMS operation unavailable")
    return send(adminV5[method], input ? { body: JSON.stringify(input) } : {})
  }

  async function write<M extends keyof Writes>(method: M, input: object) {
    if (!(await supports(method))) throw new Error("KMS operation unavailable")
    const body = JSON.stringify(input)
    const digest = adminRequestHeaders(adminV5[method].method, body)["X-Amz-Content-Sha256"]
    const previous = pending.get(method)
    const attempt = previous?.digest === digest ? previous : { digest, requestId: randomUUID() }
    pending.set(method, attempt)
    const confirm = () => {
      if (pending.get(method) === attempt) pending.delete(method)
    }
    try {
      const query = new URLSearchParams({ requestId: attempt.requestId })
      const result = (await send(adminV5[method], { body, query })) as Writes[M]
      // A successful HTTP status alone does not establish that the receipt matches.
      return { result, confirm }
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (status && ((status >= 400 && status < 500 && status !== 408) || status === 501)) confirm()
      throw error
    }
  }

  async function getKmsLocalBackupCapabilities(): Promise<KmsBackupCapabilities> {
    const validateRestore = await supports("ValidateKmsLocalRestore")
    const abortRestore = await supports("AbortKmsLocalRestore")
    return {
      status: await supports("GetKmsLocalBackupStatus"),
      backup: await supports("CreateKmsLocalBackup"),
      validateRestore,
      restore: validateRestore && abortRestore && (await supports("CreateKmsLocalRestore")),
      abortRestore,
    }
  }

  async function getKmsLocalBackupStatus(): Promise<KmsLocalBackupStatusResponse> {
    const status = (await read("GetKmsLocalBackupStatus")) as GetKmsLocalBackupStatusResponse
    check(["Running", "Configured", "NotConfigured", "Error"].includes(status?.serviceStatus))
    check(typeof status.backupKekConfigured === "boolean" && typeof status.exportSupported === "boolean")
    check(status.targetKeyDir === null || text(status.targetKeyDir))
    observeDeployment(status.deploymentIdentity)
    return {
      service_status: status.serviceStatus,
      backend: status.backend,
      responsibility: status.responsibility,
      export_supported: status.exportSupported,
      deployment_identity: status.deploymentIdentity,
      backup_root: status.backupRoot,
      backup_kek_configured: status.backupKekConfigured,
      backup_kek_id: status.backupKekId,
      backup_kek_version: status.backupKekVersion,
      target_key_dir: status.targetKeyDir,
      unavailable_reason: status.unavailableReason,
    }
  }

  async function createKmsLocalBackup(backupId?: string): Promise<KmsLocalBackupResponse> {
    check(backupId === undefined || isValidKmsBundleName(backupId))
    const input = { backupId } satisfies CreateKmsLocalBackupRequest
    const { result, confirm } = await write("CreateKmsLocalBackup", input)
    check(
      text(result?.backupId) && isValidKmsBundleName(result.backupId) && (!backupId || result.backupId === backupId),
    )
    parseUint64(result.snapshotGeneration)
    check(text(result.deploymentIdentity) && text(result.manifestDigest) && text(result.backupKekId))
    check(
      Number.isSafeInteger(result.artifactCount) &&
        result.artifactCount >= 0 &&
        Number.isSafeInteger(result.backupKekVersion) &&
        typeof result.sanitizedConfigIncluded === "boolean",
    )
    confirm()
    return {
      backup_id: result.backupId,
      snapshot_generation: result.snapshotGeneration,
      deployment_identity: result.deploymentIdentity,
      artifact_count: result.artifactCount,
      manifest_digest: result.manifestDigest,
      backup_kek_id: result.backupKekId,
      backup_kek_version: result.backupKekVersion,
      sanitized_config_included: result.sanitizedConfigIncluded,
    }
  }

  async function dryRunKmsLocalRestore(input: KmsLocalRestoreDryRunRequest): Promise<KmsLocalRestoreDryRunResponse> {
    const result = (await read("ValidateKmsLocalRestore", restoreInput(input))) as ValidateKmsLocalRestoreResponse
    const { report, configComparison, planId } = result
    check(
      Array.isArray(report?.blockers) && Array.isArray(report.conflicts) && Array.isArray(report.externalMismatches),
    )
    const preview = {
      backup_id: report.backupId,
      target_deployment_identity: report.targetDeploymentIdentity,
      blockers: report.blockers,
      conflicts: report.conflicts.map(({ keyId, kind, detail }) => ({ key_id: keyId, kind, detail })),
      external_mismatches: report.externalMismatches,
    }
    if (kmsLocalRestorePermitted(preview)) {
      check(text(preview.backup_id) && text(preview.target_deployment_identity) && validPlan(planId))
    }
    observeDeployment(preview.target_deployment_identity)
    return {
      plan_id: planId,
      report: preview,
      config_comparison: configComparison
        ? {
            identical: configComparison.identical,
            bundle: sanitizedConfig(configComparison.bundle),
            current: sanitizedConfig(configComparison.current),
          }
        : null,
    }
  }

  async function restoreLocalKms(requested: KmsLocalRestoreRequest): Promise<KmsLocalRestoreReport> {
    const { plan_id, confirm_backup_id, confirm_conflict_policy } = requested
    check(validPlan(plan_id) && text(confirm_backup_id) && confirm_conflict_policy === "restore-into-empty-target")
    const input = {
      ...restoreInput(requested),
      planId: plan_id,
      confirmBackupId: confirm_backup_id,
      confirmConflictPolicy: confirm_conflict_policy,
    } satisfies CreateKmsLocalRestoreRequest
    const { result, confirm } = await write("CreateKmsLocalRestore", input)
    check(
      result?.backupId === confirm_backup_id &&
        Array.isArray(result.restoredKeyIds) &&
        result.restoredKeyIds.every(text),
    )
    parseUint64(result.snapshotGeneration)
    check(typeof result.resumed === "boolean" && typeof result.saltRestored === "boolean")
    confirm()
    onStateChange?.()
    return {
      backup_id: result.backupId,
      snapshot_generation: result.snapshotGeneration,
      restored_key_ids: result.restoredKeyIds,
      salt_restored: result.saltRestored,
      resumed: result.resumed,
    }
  }

  async function abortKmsLocalRestore(confirmTargetKeyDir: string): Promise<KmsLocalRestoreAbortResponse> {
    check(text(confirmTargetKeyDir))
    const input = { confirmTargetKeyDir } satisfies AbortKmsLocalRestoreRequest
    const { result, confirm } = await write("AbortKmsLocalRestore", input)
    check(result?.targetKeyDir === confirmTargetKeyDir && result.aborted === true)
    confirm()
    onStateChange?.()
    return { target_key_dir: result.targetKeyDir, aborted: result.aborted }
  }

  return {
    getKmsLocalBackupCapabilities,
    getKmsLocalBackupStatus,
    createKmsLocalBackup,
    dryRunKmsLocalRestore,
    restoreLocalKms,
    abortKmsLocalRestore,
  }
}
