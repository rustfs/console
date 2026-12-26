import { directoryId } from "./admin-directory"
import type {
  CreateTierRequest,
  CreateTierResponse,
  GetOperationResponse,
  UpdateTierRequest,
} from "./admin-v5-contract"
import type { TierFormValues, TierProviderType } from "./tier-config"

export const tierWriteUnconfirmed =
  "This operation may have taken effect. Refresh its status without submitting it again."
const stale = "Configuration changed. Refresh and try again."

export class TierChangeError extends Error {
  code?: string

  constructor(message: string, code?: string) {
    super(message)
    this.code = code
  }
}

export function tierChangeMessage(error: unknown, fallback: string, t: (key: string) => string) {
  return error instanceof TierChangeError ? t(error.message) : (error as Error)?.message || t(fallback)
}

export type TierCredentials = { accessKey: string; secretKey: string } | { creds: string }
export type TierEditor = { name: string; json: boolean; save: (credentials: TierCredentials) => Promise<void> }
export type TierDeletionConfirmation = { refresh: () => Promise<boolean> }

function resource(name: string) {
  return (
    "tiers/" +
    encodeURIComponent(directoryId(name)).replace(/[!'()*]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase())
  )
}

function revision(value: unknown): value is string {
  return typeof value === "string" && /^"[0-9a-f]{64}"$/.test(value)
}

export function tierRevision(value?: string) {
  if (!revision(value)) throw new TierChangeError(stale)
  return value
}

export function createTierBody(provider: TierProviderType, input: TierFormValues): CreateTierRequest {
  const { endpoint, bucket, prefix, region, storageClass, accessKey, secretKey, creds } = input
  const hasStorageClass = ["s3", "rustfs", "azure", "gcs"].includes(provider)
  if (!hasStorageClass && storageClass && storageClass !== "STANDARD")
    throw new TierChangeError("This provider does not support a custom storage class.")
  return {
    source: { provider, endpoint, bucket, prefix, region, ...(hasStorageClass && { options: { storageClass } }) },
    credentials: provider === "gcs" ? { creds } : { accessKey, secretKey },
  }
}

export function tierCredentialsBody(name: string, etag: string, input: TierCredentials): UpdateTierRequest {
  const credentials =
    "creds" in input ? { creds: input.creds } : { accessKey: input.accessKey, secretKey: input.secretKey }
  return { name: resource(name), etag, credentials }
}

// Never surface backend diagnostics from a request carrying credentials.
export function tierWriteError(error: unknown, fallback: string) {
  const { status, reason } = (error ?? {}) as { status?: number; reason?: string }
  if (!status || status >= 500 || status === 408) return new TierChangeError(tierWriteUnconfirmed)
  if (status === 401 || status === 403) return new TierChangeError("Access Denied")
  if (status === 412 || reason === "ETAG_MISMATCH") return new TierChangeError(stale)
  if (reason === "TIER_ALREADY_EXISTS") return new TierChangeError("A tier with this name already exists.")
  if (reason === "TIER_IN_USE") return new TierChangeError(fallback, "TierDeletionBlocked")
  return new TierChangeError(fallback)
}

export async function saveTier(
  name: string,
  provider: string,
  write: () => Promise<CreateTierResponse>,
  failure: "Create Failed" | "Update Failed",
) {
  const target = resource(name)
  const saved = await write().catch((error) => {
    throw tierWriteError(error, failure)
  })
  if (
    saved?.name !== target ||
    saved.state !== "ACTIVE" ||
    saved.source?.provider !== provider ||
    typeof saved.source.bucket !== "string" ||
    !saved.source.bucket ||
    saved.credentialsConfigured !== true ||
    !revision(saved.etag)
  )
    throw new TierChangeError(tierWriteUnconfirmed)
}

function deleted(id: string, operation: GetOperationResponse) {
  if (operation?.name !== "operations/" + id || operation.metadata?.target !== "tiers" || operation.done !== true)
    return false
  if (operation.error !== undefined) {
    if (!operation.error || operation.metadata.state !== "FAILED") return false
    if (operation.error.code === 10) throw new TierChangeError(stale)
    if (operation.error.code === 7) throw new TierChangeError("Access Denied")
    throw new TierChangeError("Delete Failed", operation.error.code === 9 ? "TierDeletionBlocked" : undefined)
  }
  const { response } = operation
  return (
    operation.metadata.state === "SUCCEEDED" &&
    !!response &&
    typeof response === "object" &&
    !Array.isArray(response) &&
    Object.keys(response).length === 0
  )
}

export async function deleteTierOnce(
  requestId: string,
  remove: () => Promise<GetOperationResponse>,
  read: (id: string) => Promise<GetOperationResponse>,
): Promise<true | TierDeletionConfirmation> {
  const id = "tier-change-" + requestId
  const receipt = await remove().catch((error) => {
    const failure = tierWriteError(error, "Delete Failed")
    if (failure.message !== tierWriteUnconfirmed) throw failure
  })
  if (receipt && deleted(id, receipt)) return true
  const refresh = async () => {
    const operation = await read(id).catch(() => undefined)
    return !!operation && deleted(id, operation)
  }
  return (await refresh()) || { refresh }
}
