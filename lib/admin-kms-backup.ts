import forge from "node-forge"
import type { ApiClient, ApiTransport } from "./api-client"
import {
  adminV5,
  type AbortKmsRestoreRequest,
  type AbortKmsRestoreResponse,
  type CreateKmsBackupRequest,
  type CreateKmsRestoreRequest,
  type CreateUploadRequest,
  type CreateUploadResponse,
  type GetKmsBackupStatusResponse,
  type ValidateKmsRestoreRequest,
  type ValidateKmsRestoreResponse,
  type WriteUploadResponse,
} from "./admin-v5-contract"
import { validKmsRevision } from "./admin-kms"
import { parseUint64 } from "./admin-values"
import { randomUUID } from "./functions"
import { isValidKmsBundleName, KMS_BACKUP_ARCHIVE_MAX_BYTES, parseKmsRestoreId } from "./sse/kms-backup"
import type {
  KmsBackupCapabilities,
  KmsBackupReadinessState,
  KmsBackupResponse,
  KmsBackupStatusResponse,
  KmsRestoreAbortResponse,
  KmsRestoreOperation,
  KmsRestoreRequest,
  KmsRestoreValidationIssue,
  KmsRestoreValidationResult,
} from "@/types/kms"

export const kmsBackupMethods = [
  "GetKmsBackupStatus",
  "CreateKmsBackup",
  "ValidateKmsRestore",
  "CreateKmsRestore",
  "AbortKmsRestore",
] as const satisfies readonly (keyof typeof adminV5)[]

const backupRequirements = ["CreateKmsBackup", "DownloadArtifact", "GetOperation"] as const
const validateRestoreRequirements = ["CreateUpload", "WriteUpload", "ValidateKmsRestore"] as const
const createRestoreRequirements = ["CreateKmsRestore", "GetOperation", "AbortKmsRestore"] as const
const abortRestoreRequirements = ["AbortKmsRestore", "GetOperation"] as const

type Method = (typeof kmsBackupMethods)[number] | "CreateUpload" | "WriteUpload" | "DownloadArtifact" | "GetOperation"

type Send = (
  route: (typeof adminV5)[Method],
  options?: { id?: string; body?: string; query?: URLSearchParams; scope?: AbortSignal },
) => Promise<unknown>

const READINESS_STATES = new Set<KmsBackupReadinessState>(["NOT_CONFIGURED", "UNSUPPORTED", "UNAVAILABLE", "READY"])
const HEX64 = /^[0-9a-f]{64}$/
const KMS_UPLOAD_NAME = /^uploads\/kms-restore-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const RESTORE_CONFLICT_POLICY = "RESTORE_INTO_EMPTY_TARGET" as const

export const maxKmsBackupArchiveSize = KMS_BACKUP_ARCHIVE_MAX_BYTES

export class KmsRestoreUnconfirmed extends Error {
  readonly operation: string
  readonly restoreId: string
  readonly check: () => Promise<KmsRestoreOperation | null>

  constructor(operation: string, restoreId: string, check: () => Promise<KmsRestoreOperation | null>) {
    super("KMS restore status unavailable")
    this.operation = operation
    this.restoreId = restoreId
    this.check = check
  }
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid KMS backup response")
}

function validRevision(value: unknown): value is string {
  return validKmsRevision(value) && value === value.toLowerCase()
}

function record(value: unknown): Record<string, unknown> {
  requireValid(value && typeof value === "object" && !Array.isArray(value))
  return value as Record<string, unknown>
}

function safePositiveSize(value: unknown) {
  const bytes = Number(parseUint64(value, true))
  requireValid(Number.isSafeInteger(bytes) && bytes <= maxKmsBackupArchiveSize)
  return bytes
}

function sha256(buffer: ArrayBuffer) {
  const hash = forge.md.sha256.create()
  const bytes = new Uint8Array(buffer)
  // Keep binary strings below the argument limit, including on insecure HTTP origins.
  for (let i = 0; i < bytes.length; i += 32768) hash.update(String.fromCharCode(...bytes.subarray(i, i + 32768)))
  return hash.digest().toHex()
}

async function mediaError(response: Response) {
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

function parseRestoreOperation(raw: unknown, restoreId: string): KmsRestoreOperation {
  const operation = record(raw)
  const expectedName = `operations/create-kms-restore-${restoreId}`
  const expectedTarget = `kmsRestores/${restoreId}`
  const metadata = record(operation.metadata)
  requireValid(
    operation.name === expectedName &&
      metadata.target === expectedTarget &&
      metadata.cancelable === false &&
      metadata.resultsAvailable === false,
  )
  const state = metadata.state
  if (state === "SUCCEEDED" || state === "PARTIAL") {
    requireValid(operation.done === true && operation.error === undefined)
    const response = record(operation.response)
    const progress = record(response.progress)
    const expectedProgress = state === "SUCCEEDED" ? "COMPLETED" : "INCOMPLETE"
    requireValid(
      response.name === expectedTarget && progress.state === expectedProgress && validRevision(response.etag),
    )
    return {
      restore_id: restoreId,
      operation: expectedName,
      state,
      progress_state: expectedProgress,
      etag: response.etag,
    }
  }
  if (state === "FAILED" || state === "CANCELLED") {
    const error = record(operation.error)
    requireValid(
      operation.done === true &&
        operation.response === undefined &&
        typeof error.code === "number" &&
        typeof error.message === "string" &&
        Array.isArray(error.details),
    )
    return {
      restore_id: restoreId,
      operation: expectedName,
      state,
      message: error.message,
    }
  }
  requireValid(
    state === "UNKNOWN" &&
      operation.done === false &&
      operation.response === undefined &&
      operation.error === undefined,
  )
  return {
    restore_id: restoreId,
    operation: expectedName,
    state: "UNKNOWN",
  }
}

export function kmsBackupClient(
  supports: (method: Method) => Promise<boolean>,
  send: Send,
  api: Pick<ApiClient, "resolveUrl">,
  transport: ApiTransport,
  signal: AbortSignal,
  unauthorized: (url: string) => Promise<void>,
  onStateChange?: () => void,
) {
  async function available(methods: readonly Method[]) {
    for (const method of methods) if (!(await supports(method))) return false
    return true
  }

  async function transfer(path: string, bytes?: ArrayBuffer, digest?: string) {
    const url = api.resolveUrl(path)
    const scope = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
    scope.throwIfAborted()
    const response = await transport.fetch(url, {
      method: bytes ? "PUT" : "GET",
      signal: scope,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      ...(bytes && { body: bytes }),
      headers:
        bytes && digest
          ? { Accept: "application/json", "Content-Type": "application/octet-stream", "X-Amz-Content-Sha256": digest }
          : { Accept: "application/zip" },
    })
    scope.throwIfAborted()
    if (response.status === 401) await unauthorized(url)
    if (!response.ok) throw await mediaError(response)
    requireValid(
      response.status === 200 &&
        response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() ===
          (bytes ? "application/json" : "application/zip"),
    )
    return response
  }

  async function getKmsBackupCapabilities(): Promise<KmsBackupCapabilities> {
    return {
      status: await supports("GetKmsBackupStatus"),
      backup: await available(backupRequirements),
      validateRestore: await available(validateRestoreRequirements),
      restore: await available(createRestoreRequirements),
      abortRestore: await available(abortRestoreRequirements),
    }
  }

  async function getKmsBackupStatus(): Promise<KmsBackupStatusResponse | undefined> {
    if (!(await supports("GetKmsBackupStatus"))) return undefined
    const value = (await send(adminV5.GetKmsBackupStatus)) as GetKmsBackupStatusResponse
    requireValid(
      value?.name === "kms/backupStatus" && typeof value.state === "string" && READINESS_STATES.has(value.state),
    )
    return { state: value.state }
  }

  async function createKmsBackup(backupId?: string): Promise<KmsBackupResponse | undefined> {
    if (!(await available(backupRequirements))) return undefined
    if (backupId !== undefined) requireValid(isValidKmsBundleName(backupId))
    const requestId = randomUUID()
    const body: CreateKmsBackupRequest = backupId !== undefined ? { backupId } : {}
    const operation = record(
      await send(adminV5.CreateKmsBackup, {
        query: new URLSearchParams({ requestId }),
        body: JSON.stringify(body),
      }),
    )
    const metadata = record(operation.metadata)
    requireValid(
      operation.name === "operations/create-kms-backup-" + requestId &&
        operation.done === true &&
        metadata.target === "kmsBackups" &&
        metadata.state === "SUCCEEDED" &&
        operation.error === undefined,
    )
    const response = record(operation.response)
    requireValid(typeof response.name === "string" && response.name.startsWith("kmsBackups/"))
    const resolvedBackupId = response.name.slice("kmsBackups/".length)
    requireValid(
      isValidKmsBundleName(resolvedBackupId) &&
        (backupId === undefined || resolvedBackupId === backupId) &&
        typeof response.deploymentIdentity === "string" &&
        response.deploymentIdentity.trim().length > 0 &&
        typeof response.manifestDigest === "string" &&
        HEX64.test(response.manifestDigest) &&
        typeof response.artifactCount === "number" &&
        Number.isSafeInteger(response.artifactCount) &&
        response.artifactCount > 0,
    )
    parseUint64(response.snapshotGeneration)
    const artifact = record(response.artifact)
    const artifactId = "kms-backup-" + requestId
    const size = safePositiveSize(artifact.sizeBytes)
    requireValid(
      artifact.name === "artifacts/" + artifactId &&
        artifact.mediaType === "application/zip" &&
        typeof artifact.sha256 === "string" &&
        HEX64.test(artifact.sha256) &&
        typeof artifact.expireTime === "string" &&
        Date.parse(artifact.expireTime) > Date.now(),
    )
    const download = await transfer(adminV5.DownloadArtifact.path.replace("{artifact}", artifactId))
    requireValid(
      download.headers
        .get("Cache-Control")
        ?.split(",")
        .some((value) => value.trim().toLowerCase() === "no-store") &&
        download.headers.get("Content-Length") === String(size),
    )
    const bytes = await download.arrayBuffer()
    signal.throwIfAborted()
    requireValid(bytes.byteLength === size && sha256(bytes) === artifact.sha256)
    return {
      backup_id: resolvedBackupId,
      snapshot_generation: response.snapshotGeneration as string,
      deployment_identity: response.deploymentIdentity,
      artifact_count: response.artifactCount,
      manifest_digest: response.manifestDigest,
      operation: operation.name,
      artifact: {
        name: artifact.name,
        size_bytes: size,
        sha256: artifact.sha256,
        expire_time: artifact.expireTime,
      },
      archive: new Blob([bytes], { type: "application/zip" }),
    }
  }

  async function validateKmsRestore(
    file: File,
    observedGeneration?: string,
  ): Promise<KmsRestoreValidationResult | undefined> {
    if (!(await available(validateRestoreRequirements))) return undefined
    requireValid(file.size > 0 && file.size <= maxKmsBackupArchiveSize)
    if (observedGeneration !== undefined) parseUint64(observedGeneration)
    const bytes = await file.arrayBuffer()
    signal.throwIfAborted()
    requireValid(bytes.byteLength === file.size)
    const digest = sha256(bytes)
    const requestId = randomUUID()
    const uploadSegment = "kms-restore-" + requestId
    const binding: CreateUploadRequest = {
      purpose: "KMS_RESTORE",
      target: "kmsRestores",
      sizeBytes: String(file.size),
      sha256: digest,
    }
    const upload = (await send(adminV5.CreateUpload, {
      query: new URLSearchParams({ requestId }),
      body: JSON.stringify(binding),
    })) as CreateUploadResponse
    requireValid(
      upload?.name === "uploads/" + uploadSegment &&
        upload.state === "PENDING" &&
        upload.purpose === binding.purpose &&
        upload.target === binding.target &&
        upload.sha256 === digest &&
        upload.sizeBytes === binding.sizeBytes &&
        Date.parse(upload.expireTime) > Date.now(),
    )
    const writeResponse = await transfer(adminV5.WriteUpload.path.replace("{upload}", uploadSegment), bytes, digest)
    const stored = (await writeResponse.json()) as WriteUploadResponse
    signal.throwIfAborted()
    requireValid(
      stored?.name === upload.name &&
        stored.state === "READY" &&
        stored.sha256 === digest &&
        stored.sizeBytes === binding.sizeBytes,
    )
    const payload: ValidateKmsRestoreRequest = {
      upload: upload.name,
      ...(observedGeneration !== undefined && { observedGeneration }),
    }
    const result = (await send(adminV5.ValidateKmsRestore, {
      body: JSON.stringify(payload),
    })) as ValidateKmsRestoreResponse
    requireValid(typeof result?.valid === "boolean" && Array.isArray(result.issues))
    const issues: KmsRestoreValidationIssue[] = result.issues.map((entry) => {
      requireValid(
        entry &&
          typeof entry.field === "string" &&
          entry.field.trim().length > 0 &&
          typeof entry.reason === "string" &&
          entry.reason.trim().length > 0 &&
          (entry.message === undefined || typeof entry.message === "string"),
      )
      return {
        field: entry.field,
        reason: entry.reason,
        ...(entry.message !== undefined ? { message: entry.message } : {}),
      }
    })
    if (!result.valid) {
      requireValid(issues.length > 0 && result.planId === undefined)
      return { valid: false, upload: upload.name, issues }
    }
    requireValid(
      issues.length === 0 &&
        typeof result.planId === "string" &&
        HEX64.test(result.planId) &&
        typeof result.expireTime === "string" &&
        Date.parse(result.expireTime) > Date.now() &&
        Array.isArray(result.changes),
    )
    const backupChange = result.changes.find(
      (change) => change?.field === "confirmBackupId" && change.reason === "BACKUP_ID",
    )
    const generationChange = result.changes.find(
      (change) => change?.field === "observedGeneration" && change.reason === "OBSERVED_GENERATION",
    )
    const policyChange = result.changes.find(
      (change) => change?.field === "confirmConflictPolicy" && change.reason === "CONFLICT_POLICY",
    )
    requireValid(
      typeof backupChange?.message === "string" &&
        isValidKmsBundleName(backupChange.message) &&
        typeof generationChange?.message === "string" &&
        policyChange?.message === RESTORE_CONFLICT_POLICY,
    )
    parseUint64(generationChange.message)
    if (observedGeneration !== undefined) requireValid(generationChange.message === observedGeneration)
    return {
      valid: true,
      upload: upload.name,
      plan_id: result.planId,
      expire_time: result.expireTime,
      backup_id: backupChange.message,
      observed_generation: generationChange.message,
      conflict_policy: RESTORE_CONFLICT_POLICY,
      issues: [],
    }
  }

  async function readRestoreOperation(restoreId: string): Promise<KmsRestoreOperation | null> {
    requireValid(await supports("GetOperation"))
    let result: unknown
    try {
      result = await send(adminV5.GetOperation, { id: "create-kms-restore-" + restoreId })
    } catch (error) {
      // A failed admission can leave no receipt. A proxy 404 or a failed discovery is inconclusive.
      const failure = error as { status?: number; code?: string; reason?: string }
      if (failure?.status === 404 && failure.code === "NOT_FOUND" && failure.reason === "NOT_FOUND") return null
      throw error
    }
    const parsed = parseRestoreOperation(result, restoreId)
    if (parsed.state !== "UNKNOWN") onStateChange?.()
    return parsed
  }

  async function getKmsRestoreOperation(restoreOrOperation: string): Promise<KmsRestoreOperation | undefined> {
    if (!(await supports("GetOperation"))) return undefined
    const restoreId = parseKmsRestoreId(restoreOrOperation)
    requireValid(restoreId !== null)
    const result = await send(adminV5.GetOperation, { id: "create-kms-restore-" + restoreId })
    return parseRestoreOperation(result, restoreId)
  }

  async function createKmsRestore(request: KmsRestoreRequest): Promise<KmsRestoreOperation | undefined> {
    if (!(await available(createRestoreRequirements))) return undefined
    requireValid(
      KMS_UPLOAD_NAME.test(request.upload) &&
        HEX64.test(request.plan_id) &&
        Date.parse(request.expire_time) > Date.now() &&
        isValidKmsBundleName(request.confirm_backup_id) &&
        request.confirm_conflict_policy === RESTORE_CONFLICT_POLICY,
    )
    parseUint64(request.observed_generation)
    const requestId = randomUUID()
    const operation = "operations/create-kms-restore-" + requestId
    const body: CreateKmsRestoreRequest = {
      upload: request.upload,
      planId: request.plan_id,
      observedGeneration: request.observed_generation,
      confirmBackupId: request.confirm_backup_id,
      confirmConflictPolicy: request.confirm_conflict_policy,
    }
    let parsed: KmsRestoreOperation
    try {
      const response = await send(adminV5.CreateKmsRestore, {
        query: new URLSearchParams({ requestId }),
        body: JSON.stringify(body),
      })
      parsed = parseRestoreOperation(response, requestId)
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (signal.aborted || (typeof status === "number" && status >= 400 && status < 500 && status !== 408)) {
        throw error
      }
      throw new KmsRestoreUnconfirmed(operation, requestId, () => readRestoreOperation(requestId))
    }
    onStateChange?.()
    return parsed
  }

  async function abortKmsRestore(
    restoreOrOperation: string,
    confirmTargetKeyDir: string,
    etag: string,
  ): Promise<KmsRestoreAbortResponse | undefined> {
    if (!(await available(abortRestoreRequirements))) return undefined
    const restoreId = parseKmsRestoreId(restoreOrOperation)
    requireValid(
      restoreId !== null &&
        typeof confirmTargetKeyDir === "string" &&
        confirmTargetKeyDir.trim().length > 0 &&
        !/\p{Cc}/u.test(confirmTargetKeyDir) &&
        validRevision(etag),
    )
    const body: AbortKmsRestoreRequest = {
      confirmTargetKeyDir,
      etag,
      requestId: randomUUID(),
    }
    const result = (await send(adminV5.AbortKmsRestore, {
      id: restoreId,
      body: JSON.stringify(body),
    })) as AbortKmsRestoreResponse
    requireValid(
      result?.name === "kmsRestores/" + restoreId &&
        result.progress?.state === "CANCELED" &&
        validRevision(result.etag) &&
        result.etag !== etag,
    )
    onStateChange?.()
    return {
      restore_id: restoreId,
      target_key_dir: confirmTargetKeyDir,
      state: "CANCELED",
      etag: result.etag,
      aborted: true,
    }
  }

  return {
    getKmsBackupCapabilities,
    getKmsBackupStatus,
    createKmsBackup,
    validateKmsRestore,
    createKmsRestore,
    getKmsRestoreOperation,
    abortKmsRestore,
  }
}
