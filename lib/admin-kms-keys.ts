import type {
  KmsConfigPayload,
  KmsKeyDetailResponse,
  KmsKeyImpactCompleteness,
  KmsKeyImpactReport,
  KmsKeyImpactScope,
  KmsKeyInfo,
  KmsKeyListResponse,
  KmsKeyMarker,
  KmsKeyReferenceKind,
  KmsMutationResponse,
} from "@/types/kms"
import { kmsKeyId, kmsKeySegment, readKms, validKmsRevision } from "./admin-kms"
import { readTags } from "./admin-values"
import { randomUUID } from "./functions"
import {
  adminV5,
  type ClearKmsCacheRequest,
  type ClearKmsCacheResponse,
  type DestroyKmsKeyRequest,
  type ConfigureKmsRequest,
  type ConfigureKmsResponse,
  type ReloadKmsRequest,
  type ReloadKmsResponse,
  type StartKmsRequest,
  type StartKmsResponse,
  type StopKmsRequest,
  type StopKmsResponse,
  type GetKmsKeyResponse,
  type ListKmsKeysResponse,
  type UpdateKmsKeyRequest,
  type AddKmsKeyTagsRequest,
  type RemoveKmsKeyTagsRequest,
  type EnableKmsKeyRequest,
  type ScheduleKmsKeyDeletionRequest,
  type RotateKmsKeyResponse,
} from "./admin-v5-contract"

const actions = {
  enable: "EnableKmsKey",
  disable: "DisableKmsKey",
  scheduleDelete: "ScheduleKmsKeyDeletion",
  forceDelete: "DestroyKmsKey",
  cancelDeletion: "CancelKmsKeyDeletion",
  rotate: "RotateKmsKey",
} as const

export const kmsKeyMethods = [
  "ConfigureKms",
  "ReconfigureKms",
  "StartKms",
  "StopKms",
  "ReloadKms",
  "ClearKmsCache",
  "ListKmsKeys",
  "GetKmsKey",
  "UpdateKmsKey",
  "AddKmsKeyTags",
  "RemoveKmsKeyTags",
  ...Object.values(actions),
] as const satisfies readonly (keyof typeof adminV5)[]

type Method = (typeof kmsKeyMethods)[number]
type Send = (
  route: (typeof adminV5)[Method],
  options: { id?: string; query?: URLSearchParams; body?: string },
) => Promise<unknown>
type Revision = { key_id: string; etag?: string }
type Action = keyof typeof actions
type Outcome = { state: "SUCCEEDED" } | { state: "RUNNING" | "UNKNOWN" | "FAILED"; operation: string }
export type KmsKeySubmission = (confirmKeyId?: string) => Promise<Outcome>

const states = {
  ENABLED: "Enabled",
  DISABLED: "Disabled",
  PENDING_DELETION: "PendingDeletion",
  PENDING_IMPORT: "PendingImport",
  DELETED: "Deleted",
  UNAVAILABLE: "Unavailable",
} as const
const usage = { ENCRYPT_DECRYPT: "EncryptDecrypt", SIGN_VERIFY: "SignVerify" }
const impactCompleteness = new Set<KmsKeyImpactCompleteness>(["exact", "observed-only", "unavailable"])
const impactScopes = new Set<KmsKeyImpactScope>([
  "bucket-default-encryption",
  "service-default-key",
  "object-envelopes",
  "in-progress-multipart-uploads",
])
const referenceKinds = new Set<KmsKeyReferenceKind>([
  "bucket-default-encryption",
  "service-default-key",
  "unreadable-source",
  "unreadable-resource",
])

function check(test: unknown): asserts test {
  if (!test) throw new Error("Invalid KMS key or revision")
}

function validRevision(value: unknown): value is string {
  return validKmsRevision(value) && value === value.toLowerCase()
}

function validScopes(value: unknown): value is KmsKeyImpactScope[] {
  return (
    Array.isArray(value) &&
    value.every((scope) => typeof scope === "string" && impactScopes.has(scope as KmsKeyImpactScope))
  )
}

function readImpact(value: unknown): KmsKeyImpactReport {
  check(value && typeof value === "object" && !Array.isArray(value))
  const row = value as Record<string, unknown>
  check(typeof row.completeness === "string" && impactCompleteness.has(row.completeness as KmsKeyImpactCompleteness))
  check(row.coverage && typeof row.coverage === "object" && !Array.isArray(row.coverage))
  const coverage = row.coverage as Record<string, unknown>
  const notScanned = coverage.notScanned === undefined ? coverage.not_scanned : coverage.notScanned
  check(validScopes(coverage.scanned) && validScopes(notScanned))
  check(Array.isArray(row.references))
  const references = row.references.map((entry) => {
    check(entry && typeof entry === "object" && !Array.isArray(entry))
    const reference = entry as Record<string, unknown>
    check(typeof reference.kind === "string" && referenceKinds.has(reference.kind as KmsKeyReferenceKind))
    check(typeof reference.id === "string" && reference.id.trim())
    check(reference.detail === undefined || typeof reference.detail === "string")
    return {
      kind: reference.kind as KmsKeyReferenceKind,
      id: reference.id,
      ...(typeof reference.detail === "string" ? { detail: reference.detail } : {}),
    }
  })
  return {
    completeness: row.completeness as KmsKeyImpactCompleteness,
    coverage: {
      scanned: coverage.scanned,
      not_scanned: notScanned,
    },
    references,
  }
}

function summary(row: GetKmsKeyResponse) {
  const id = kmsKeyId(row?.name)
  check(typeof row.state === "string" && Object.hasOwn(states, row.state))
  check(row.keyUsage === undefined || (typeof row.keyUsage === "string" && Object.hasOwn(usage, row.keyUsage)))
  check(row.description === undefined || typeof row.description === "string")
  return {
    key_id: id,
    status: states[row.state],
    description: row.description,
    usage: row.keyUsage && usage[row.keyUsage],
    tags:
      row.tags === undefined ? undefined : Object.fromEntries(readTags(row.tags).map((tag) => [tag.Key, tag.Value])),
  }
}

function keyTime(raw?: string) {
  if (raw === undefined) return
  check(
    typeof raw === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(raw) &&
      Number.isFinite(Date.parse(raw)),
  )
  return raw
}

function receipt(value: unknown, id: string, expected?: GetKmsKeyResponse["state"]) {
  const row = value as GetKmsKeyResponse
  check(
    kmsKeyId(row?.name) === id &&
      typeof row.state === "string" &&
      Object.hasOwn(states, row.state) &&
      validRevision(row.etag),
  )
  check(!expected || row.state === expected)
  if (expected === "PENDING_DELETION") check(keyTime(row.deleteTime))
  return { key_id: id, etag: row.etag }
}

function rotation(value: RotateKmsKeyResponse, id: string, requestId: string): Outcome {
  const operation = "operations/rotate-kms-key-" + requestId
  check(value?.name === operation && value.metadata?.target === "kmsKeys/" + kmsKeySegment(id))
  const { state } = value.metadata
  if (state === "RUNNING" || state === "UNKNOWN") {
    check(value.done === false && value.error === undefined && value.response === undefined)
    return { state, operation }
  }
  check(value.done === true)
  if (state === "FAILED") {
    check(value.error && value.response === undefined)
    return { state, operation }
  }
  check(state === "SUCCEEDED" && value.error === undefined)
  receipt(value.response, id, "ENABLED")
  return { state }
}

function checkTagKeys(keys: string[]) {
  check(keys.length > 0 && keys.length <= 50 && new Set(keys).size === keys.length)
  for (const key of keys)
    check(
      typeof key === "string" &&
        key.trim() &&
        key !== "name" &&
        !/\p{Cc}/u.test(key) &&
        new TextEncoder().encode(key).length <= 128,
    )
}

export function kmsKeyClient(supports: (method: Method) => Promise<boolean>, send: Send, onStateChange?: () => void) {
  const pendingPages = new Map<string, Promise<unknown>>()

  async function configureKms(method: "ConfigureKms" | "ReconfigureKms", data: KmsConfigPayload, etag?: string) {
    if (!(await supports(method))) return undefined
    check(validRevision(etag))
    if (data.backend_type === "Static") throw new Error("Unsupported KMS backend")
    const configuration =
      data.backend_type === "VaultKV2" || data.backend_type === "Vault"
        ? {
            ...data,
            namespace: data.namespace ?? undefined,
            kv_mount: data.kv_mount ?? undefined,
            key_path_prefix: data.key_path_prefix ?? undefined,
          }
        : data.backend_type === "VaultTransit"
          ? { ...data, namespace: data.namespace ?? undefined }
          : data
    const body = JSON.stringify({ configuration, etag, requestId: randomUUID() } satisfies ConfigureKmsRequest)
    const result = readKms((await send(adminV5[method], { body })) as ConfigureKmsResponse)
    check(
      result.status === (method === "ConfigureKms" ? "Configured" : "Running") &&
        result.service_etag &&
        result.backend_type === (data.backend_type === "Vault" ? "VaultKV2" : data.backend_type),
    )
    onStateChange?.()
    return { success: true }
  }

  async function startKms(force = false, etag?: string) {
    if (!(await supports("StartKms"))) return undefined
    if (force) check(validRevision(etag))
    const body = JSON.stringify({ requestId: randomUUID(), ...(force && { force, etag }) } satisfies StartKmsRequest)
    const result = readKms((await send(adminV5.StartKms, { body })) as StartKmsResponse)
    check(result.status === "Running" && result.service_etag)
    onStateChange?.()
    return { success: true }
  }

  async function stopKms(etag?: string) {
    if (!(await supports("StopKms"))) return undefined
    check(validRevision(etag))
    const body = JSON.stringify({ etag, requestId: randomUUID() } satisfies StopKmsRequest)
    const result = readKms((await send(adminV5.StopKms, { body })) as StopKmsResponse)
    check(result.status === "Configured" && result.service_etag)
    onStateChange?.()
    return { success: true }
  }

  async function reloadKms(etag?: string): Promise<KmsMutationResponse | undefined> {
    if (!(await supports("ReloadKms"))) return undefined
    check(validRevision(etag))
    const requestId = randomUUID()
    const body = JSON.stringify({ etag, requestId } satisfies ReloadKmsRequest)
    const value = (await send(adminV5.ReloadKms, { body })) as ReloadKmsResponse
    const expectedName = `operations/reload-kms-${requestId}-${etag.slice(1, -1)}`
    check(
      value?.name === expectedName &&
        value.done === true &&
        value.metadata?.target === "kms" &&
        value.metadata.cancelable === false &&
        value.metadata.resultsAvailable === false,
    )
    if (value.metadata.state === "FAILED") {
      check(
        value.response === undefined &&
          value.error &&
          typeof value.error.code === "number" &&
          typeof value.error.message === "string" &&
          Array.isArray(value.error.details),
      )
      return { success: false, message: value.error.message }
    }
    check((value.metadata.state === "SUCCEEDED" || value.metadata.state === "PARTIAL") && value.error === undefined)
    const publication = value.response
    check(
      publication &&
        typeof publication === "object" &&
        "name" in publication &&
        publication.name === "kms" &&
        "provider" in publication,
    )
    const published = readKms(publication)
    check(published.status === "Running" && validRevision(published.service_etag))
    onStateChange?.()
    return { success: true, partial: value.metadata.state === "PARTIAL" }
  }

  async function clearKmsCache() {
    if (!(await supports("ClearKmsCache"))) return undefined
    const body = JSON.stringify({ requestId: randomUUID() } satisfies ClearKmsCacheRequest)
    const result = (await send(adminV5.ClearKmsCache, { body })) as ClearKmsCacheResponse
    check(result?.accepted === true && (result.state === undefined || result.state === "CLEARED"))
    check(
      result.warnings === undefined ||
        (Array.isArray(result.warnings) && result.warnings.every((warning) => typeof warning === "string")),
    )
    return { success: !result.warnings?.length }
  }

  async function listKmsKeys({ limit, marker }: { limit?: number; marker?: KmsKeyMarker } = {}): Promise<
    KmsKeyListResponse | undefined
  > {
    if (typeof marker === "string") return undefined
    if (!(await supports("ListKmsKeys"))) {
      check(!marker)
      return undefined
    }
    const query = new URLSearchParams()
    if (limit !== undefined) query.set("pageSize", String(limit))
    if (marker) query.set("pageToken", marker.pageToken)
    const pageKey = query.toString()
    let request = pendingPages.get(pageKey)
    if (!request) {
      request = send(adminV5.ListKmsKeys, { query }).finally(() => pendingPages.delete(pageKey))
      pendingPages.set(pageKey, request)
    }
    const page = (await request) as ListKmsKeysResponse
    check(Array.isArray(page?.kmsKeys))
    const keys = page.kmsKeys.map(summary)
    const { unreadableKeyIds = [], nextPageToken } = page
    check(Array.isArray(unreadableKeyIds) && unreadableKeyIds.every((id) => typeof id === "string" && id.trim()))
    const ids = [...keys.map((key) => key.key_id), ...unreadableKeyIds]
    check(new Set(ids).size === ids.length)
    check(
      nextPageToken === undefined ||
        (typeof nextPageToken === "string" && nextPageToken.trim() && nextPageToken !== marker?.pageToken),
    )
    return {
      keys,
      truncated: !!nextPageToken,
      next_marker: nextPageToken ? { pageToken: nextPageToken } : null,
      unreadable_key_ids: unreadableKeyIds,
    }
  }

  async function getKmsKey(id: string, options: { impact?: boolean } = {}): Promise<KmsKeyDetailResponse | undefined> {
    if (!(await supports("GetKmsKey"))) return undefined
    const query = options.impact ? new URLSearchParams({ includeImpact: "true" }) : undefined
    const row = (await send(adminV5.GetKmsKey, query ? { id, query } : { id })) as GetKmsKeyResponse
    const { key_id, status, usage, description, tags } = summary(row)
    check(key_id === id && (row.etag === undefined || validRevision(row.etag)))
    check(row.origin === undefined || typeof row.origin === "string")
    check(row.keyManager === undefined || typeof row.keyManager === "string")
    const impact = row.impact === undefined || row.impact === null ? undefined : readImpact(row.impact)
    return {
      etag: row.etag,
      key_metadata: {
        key_id,
        key_state: status,
        key_usage: usage,
        description,
        tags,
        deletion_date: keyTime(row.deleteTime),
        ...(row.createTime === undefined ? {} : { creation_date: keyTime(row.createTime) }),
        ...(row.origin === undefined ? {} : { origin: row.origin }),
        ...(row.keyManager === undefined ? {} : { key_manager: row.keyManager }),
      },
      ...(impact ? { impact } : {}),
    }
  }

  // A deletion-only reader can request the selected key's revision without its metadata.
  // Never retry a refused detail read through this scope.
  async function deletionRevision(id: string) {
    check(await supports("ListKmsKeys"))
    const name = "kmsKeys/" + kmsKeySegment(id)
    const query = new URLSearchParams({ deleteRevisionFor: id })
    const page = (await send(adminV5.ListKmsKeys, { query })) as ListKmsKeysResponse
    check(Array.isArray(page?.kmsKeys) && page.kmsKeys.length === 1)
    check(page.nextPageToken === undefined && page.unreadableKeyIds === undefined)
    const [row] = page.kmsKeys
    check(row?.name === name && validRevision(row.etag))
    const { key_id, status } = summary(row)
    return { etag: row.etag, key_metadata: { key_id, key_state: status } }
  }

  // Select one read before confirmation and keep that revision for the entire dialog.
  async function prepareKmsKeyAction(
    action: Action,
    key: KmsKeyInfo,
    days: number,
    source: "detail" | "deleteRevision" = "detail",
  ): Promise<KmsKeySubmission | undefined> {
    const method = actions[action]
    if (!(await supports(method))) return undefined
    const id = key.key_id
    if (source === "deleteRevision")
      check(action === "scheduleDelete" || action === "cancelDeletion" || action === "forceDelete")
    const detail = source === "deleteRevision" ? await deletionRevision(id) : await getKmsKey(id)
    check(detail?.key_metadata && validRevision(detail.etag))
    check(detail.key_metadata.key_state === (key.status === "Active" ? "Enabled" : key.status))
    if (action === "forceDelete") {
      check(detail.key_metadata.key_state === "PendingDeletion")
      const etag = detail.etag
      let used = false
      return async (confirmKeyId) => {
        check(confirmKeyId === id && !used)
        used = true
        const body = JSON.stringify({ etag, confirmKeyId } satisfies DestroyKmsKeyRequest)
        const result = await send(adminV5.DestroyKmsKey, { id, body })
        check(result && typeof result === "object" && !Array.isArray(result) && !Object.keys(result).length)
        return { state: "SUCCEEDED" }
      }
    }
    const requestId = randomUUID()
    const base = { etag: detail.etag, requestId } satisfies EnableKmsKeyRequest
    if (action === "scheduleDelete") check(Number.isInteger(days) && days >= 7 && days <= 30)
    const body = JSON.stringify(
      action === "scheduleDelete"
        ? ({ ...base, pendingWindowInDays: days } satisfies ScheduleKmsKeyDeletionRequest)
        : base,
    )
    return async () => {
      const result = await send(adminV5[method], { id, body })
      if (action === "rotate") return rotation(result as RotateKmsKeyResponse, id, requestId)
      receipt(
        result,
        id,
        action === "disable" ? "DISABLED" : action === "scheduleDelete" ? "PENDING_DELETION" : "ENABLED",
      )
      return { state: "SUCCEEDED" }
    }
  }

  async function updateKmsKey({ key_id: id, etag }: Revision, description: string) {
    if (!(await supports("UpdateKmsKey"))) return undefined
    check(
      validRevision(etag) && typeof description === "string" && new TextEncoder().encode(description).length <= 8192,
    )
    const query = new URLSearchParams({ updateMask: "description", requestId: randomUUID() })
    const body = JSON.stringify({
      name: "kmsKeys/" + kmsKeySegment(id),
      etag,
      description,
    } satisfies UpdateKmsKeyRequest)
    return receipt(await send(adminV5.UpdateKmsKey, { id, query, body }), id)
  }

  async function addKmsKeyTags({ key_id: id, etag }: Revision, tags: AddKmsKeyTagsRequest["tags"]) {
    if (!(await supports("AddKmsKeyTags"))) return undefined
    check(validRevision(etag) && Array.isArray(tags))
    checkTagKeys(tags.map((t) => t.key))
    for (const { value } of tags)
      check(typeof value === "string" && !/\p{Cc}/u.test(value) && new TextEncoder().encode(value).length <= 256)
    const body = JSON.stringify({
      etag,
      tags: tags.map(({ key, value }) => ({ key, value })),
      requestId: randomUUID(),
    } satisfies AddKmsKeyTagsRequest)
    return receipt(await send(adminV5.AddKmsKeyTags, { id, body }), id)
  }

  async function removeKmsKeyTags({ key_id: id, etag }: Revision, tagKeys: string[]) {
    if (!(await supports("RemoveKmsKeyTags"))) return undefined
    check(validRevision(etag) && Array.isArray(tagKeys))
    checkTagKeys(tagKeys)
    const body = JSON.stringify({ etag, tagKeys, requestId: randomUUID() } satisfies RemoveKmsKeyTagsRequest)
    return receipt(await send(adminV5.RemoveKmsKeyTags, { id, body }), id)
  }

  return {
    configureKms,
    startKms,
    stopKms,
    reloadKms,
    clearKmsCache,
    listKmsKeys,
    getKmsKey,
    prepareKmsKeyAction,
    updateKmsKey,
    addKmsKeyTags,
    removeKmsKeyTags,
  }
}
