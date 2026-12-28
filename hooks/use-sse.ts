"use client"

import { useCallback } from "react"
import { useAdmin, useApi } from "@/contexts/api-context"
import { buildImmediateKeyDeletionRequest } from "@/lib/sse/key-deletion"
import type {
  KmsBackupRequest,
  KmsBackupResponse,
  KmsBackupStatusResponse,
  KmsCancelDeletionRequest,
  KmsConfigPayload,
  KmsCreateKeyRequest,
  KmsCreateKeyResponse,
  KmsDeleteKeyOptions,
  KmsKeyDetailResponse,
  KmsKeyLifecycleResponse,
  KmsKeyListResponse,
  KmsKeyMarker,
  KmsKeyMetadataMutationResponse,
  KmsMutationResponse,
  KmsRekeyJobSnapshot,
  KmsRekeyStartRequest,
  KmsRestoreAbortRequest,
  KmsRestoreAbortResponse,
  KmsRestoreDryRunRequest,
  KmsRestoreDryRunResponse,
  KmsRestoreReport,
  KmsRestoreRequest,
  KmsStartRequest,
} from "@/types/kms"

export class KmsKeyCreationUnconfirmed extends Error {}

export function useSSE() {
  const api = useApi()
  const admin = useAdmin()

  const getKMSStatus = useCallback(() => admin.getKms(), [admin])

  const configureKMS = useCallback(
    async (data: KmsConfigPayload): Promise<KmsMutationResponse> => {
      return (await api.post("/kms/configure", data, {
        suppress403Redirect: true,
        suppressBodyLogging: true,
      })) as KmsMutationResponse
    },
    [api],
  )

  const reconfigureKMS = useCallback(
    async (data: KmsConfigPayload): Promise<KmsMutationResponse> => {
      return (await api.post("/kms/reconfigure", data, {
        suppress403Redirect: true,
        suppressBodyLogging: true,
      })) as KmsMutationResponse
    },
    [api],
  )

  const startKMS = useCallback(
    async (data: KmsStartRequest = {}): Promise<KmsMutationResponse> => {
      // The start endpoint only accepts a stopped service. A forced restart is a distinct legacy operation.
      if (!data.force) {
        const result = await admin.startKms()
        if (result) return result
      }
      return (await api.post("/kms/start", data, { suppress403Redirect: true })) as KmsMutationResponse
    },
    [admin, api],
  )

  const stopKMS = useCallback(
    async (etag?: string): Promise<KmsMutationResponse> => {
      const result = await admin.stopKms(etag)
      if (result) return result
      return (await api.post("/kms/stop", {}, { suppress403Redirect: true })) as KmsMutationResponse
    },
    [admin, api],
  )

  const getConfiguration = useCallback(() => admin.getKmsConfig(), [admin])

  const clearCache = useCallback(async (): Promise<KmsMutationResponse> => {
    const result = await admin.clearKmsCache()
    if (result) return result
    return (await api.post("/kms/clear-cache", {}, { suppress403Redirect: true })) as KmsMutationResponse
  }, [admin, api])

  const getDetailedStatus = useCallback(() => admin.getKmsStatus(), [admin])

  const startRekey = useCallback(
    async (data: KmsRekeyStartRequest = {}): Promise<KmsRekeyJobSnapshot> => {
      const result = await admin.rekeyKms(data)
      if (result) return result
      return (await api.post("/kms/keys/rekey", data, { suppress403Redirect: true })) as KmsRekeyJobSnapshot
    },
    [admin, api],
  )

  const getRekeyStatus = useCallback(
    async (current?: KmsRekeyJobSnapshot): Promise<KmsRekeyJobSnapshot> => {
      // Keep polling the protocol and generation used for the displayed sweep.
      if (!current || current.operation) {
        const result = await admin.getKmsRekeyStatus(current?.operation)
        if (result === null) throw Object.assign(new Error("no rekey sweep has run"), { status: 404 })
        if (result) return result
      }
      const result = (await api.get("/kms/keys/rekey/status", {
        dedupe: false,
        suppress403Redirect: true,
      })) as KmsRekeyJobSnapshot
      if (current && result.job_id !== current.job_id) throw new Error("KMS rekey sweep changed")
      return result
    },
    [admin, api],
  )

  const cancelRekey = useCallback(
    async (current: KmsRekeyJobSnapshot): Promise<KmsRekeyJobSnapshot> => {
      if (current.operation) return admin.cancelKmsRekey(current)
      return (await api.post("/kms/keys/rekey/cancel", {}, { suppress403Redirect: true })) as KmsRekeyJobSnapshot
    },
    [admin, api],
  )

  const createKey = useCallback(
    async (data: KmsCreateKeyRequest, setDefault?: { etag?: string }) => {
      const result = await admin.createKmsKey(data, setDefault)
      if (result !== undefined) return result
      const requestData = {
        key_usage: data.key_usage || "EncryptDecrypt",
        description: data.description,
        tags: data.tags,
      }
      try {
        const response = (await api.post("/kms/keys", requestData, {
          suppress403Redirect: true,
        })) as KmsCreateKeyResponse
        return { state: "LEGACY", response } as const
      } catch (error) {
        if (typeof (error as { status?: number })?.status === "number") throw error
        throw new KmsKeyCreationUnconfirmed("Unconfirmed KMS key creation", { cause: error })
      }
    },
    [admin, api],
  )

  const getKeyDetails = useCallback(
    async (keyId: string, options: { impact?: boolean } = {}): Promise<KmsKeyDetailResponse> => {
      const detail = await admin.getKmsKey(keyId, options)
      if (detail) return detail
      const query = options.impact ? "?impact=true" : ""
      return (await api.get(`/kms/keys/${encodeURIComponent(keyId)}${query}`, {
        dedupe: false,
        suppress403Redirect: true,
      })) as KmsKeyDetailResponse
    },
    [api, admin],
  )

  const getKeyList = useCallback(
    async (params?: { limit?: number; marker?: KmsKeyMarker }): Promise<KmsKeyListResponse> => {
      const page = await admin.listKmsKeys(params)
      if (page) return page
      const queryParams = new URLSearchParams()
      if (params?.limit) queryParams.append("limit", params.limit.toString())
      if (params?.marker && typeof params.marker === "string") queryParams.append("marker", params.marker)
      const url = queryParams.toString() ? `/kms/keys?${queryParams}` : "/kms/keys"
      return (await api.get(url, { suppress403Redirect: true })) as KmsKeyListResponse
    },
    [api, admin],
  )

  const deleteKey = useCallback(
    async (keyId: string, options: KmsDeleteKeyOptions = {}): Promise<KmsMutationResponse> => {
      const queryParams = new URLSearchParams({ keyId: keyId })
      if (options.pending_window_in_days != null) {
        queryParams.append("pending_window_in_days", String(options.pending_window_in_days))
      }
      const url = `/kms/keys/delete?${queryParams.toString()}`
      return (await api.delete(url, { suppress403Redirect: true })) as KmsMutationResponse
    },
    [api],
  )

  const forceDeleteKey = useCallback(
    async (keyId: string, confirmKeyId: string): Promise<KmsMutationResponse> => {
      return (await api.delete("/kms/keys/delete", {
        body: buildImmediateKeyDeletionRequest(keyId, confirmKeyId),
        suppress403Redirect: true,
      })) as KmsMutationResponse
    },
    [api],
  )

  const cancelKeyDeletion = useCallback(
    async (request: string | KmsCancelDeletionRequest): Promise<KmsMutationResponse> => {
      const keyId = typeof request === "string" ? request : request.key_id
      const url = `/kms/keys/cancel-deletion?keyId=${encodeURIComponent(keyId)}`
      return (await api.post(
        url,
        { key_id: keyId },
        {
          suppress403Redirect: true,
        },
      )) as KmsMutationResponse
    },
    [api],
  )

  const rotateKey = useCallback(
    async (keyId: string): Promise<KmsKeyLifecycleResponse> => {
      return (await api.post(
        "/kms/keys/rotate",
        { key_id: keyId },
        { suppress403Redirect: true },
      )) as KmsKeyLifecycleResponse
    },
    [api],
  )

  const enableKey = useCallback(
    async (keyId: string): Promise<KmsKeyLifecycleResponse> => {
      return (await api.post(
        "/kms/keys/enable",
        { key_id: keyId },
        { suppress403Redirect: true },
      )) as KmsKeyLifecycleResponse
    },
    [api],
  )

  const disableKey = useCallback(
    async (keyId: string): Promise<KmsKeyLifecycleResponse> => {
      return (await api.post(
        "/kms/keys/disable",
        { key_id: keyId },
        { suppress403Redirect: true },
      )) as KmsKeyLifecycleResponse
    },
    [api],
  )

  const reloadKMS = useCallback(async (): Promise<KmsMutationResponse> => {
    return (await api.post("/kms/reload", {}, { suppress403Redirect: true })) as KmsMutationResponse
  }, [api])

  const updateKeyDescription = useCallback(
    async (keyId: string, description: string, etag?: string): Promise<KmsKeyMetadataMutationResponse> => {
      if (etag) {
        const result = await admin.updateKmsKey({ key_id: keyId, etag }, description)
        if (result) return result
      }
      return (await api.post(
        "/kms/keys/update-description",
        { key_id: keyId, description },
        { suppress403Redirect: true },
      )) as KmsKeyMetadataMutationResponse
    },
    [admin, api],
  )

  const addKeyTags = useCallback(
    async (keyId: string, tags: Record<string, string>, etag?: string): Promise<KmsKeyMetadataMutationResponse> => {
      if (etag) {
        const result = await admin.addKmsKeyTags(
          { key_id: keyId, etag },
          Object.entries(tags).map(([key, value]) => ({ key, value })),
        )
        if (result) return result
      }
      return (await api.post(
        "/kms/keys/tag",
        { key_id: keyId, tags },
        { suppress403Redirect: true },
      )) as KmsKeyMetadataMutationResponse
    },
    [admin, api],
  )

  const removeKeyTags = useCallback(
    async (keyId: string, tagKeys: string[], etag?: string): Promise<KmsKeyMetadataMutationResponse> => {
      if (etag) {
        const result = await admin.removeKmsKeyTags({ key_id: keyId, etag }, tagKeys)
        if (result) return result
      }
      return (await api.post(
        "/kms/keys/untag",
        { key_id: keyId, tag_keys: tagKeys },
        { suppress403Redirect: true },
      )) as KmsKeyMetadataMutationResponse
    },
    [admin, api],
  )

  const getKmsBackupStatus = useCallback(async (): Promise<KmsBackupStatusResponse> => {
    return (await api.get("/kms/backup", {
      dedupe: false,
      suppress403Redirect: true,
    })) as KmsBackupStatusResponse
  }, [api])

  const createKmsBackup = useCallback(
    async (backupId?: string): Promise<KmsBackupResponse> => {
      const request: KmsBackupRequest = backupId ? { backup_id: backupId } : {}
      return (await api.post("/kms/backup", request, { suppress403Redirect: true })) as KmsBackupResponse
    },
    [api],
  )

  const dryRunKmsRestore = useCallback(
    async (request: KmsRestoreDryRunRequest): Promise<KmsRestoreDryRunResponse> => {
      return (await api.post("/kms/restore/dry-run", request, {
        suppress403Redirect: true,
      })) as KmsRestoreDryRunResponse
    },
    [api],
  )

  const restoreKms = useCallback(
    async (request: KmsRestoreRequest): Promise<KmsRestoreReport> => {
      return (await api.post("/kms/restore", request, { suppress403Redirect: true })) as KmsRestoreReport
    },
    [api],
  )

  const abortKmsRestore = useCallback(
    async (confirmTargetKeyDir: string): Promise<KmsRestoreAbortResponse> => {
      return (await api.post(
        "/kms/restore/abort",
        { confirm_target_key_dir: confirmTargetKeyDir } satisfies KmsRestoreAbortRequest,
        { suppress403Redirect: true },
      )) as KmsRestoreAbortResponse
    },
    [api],
  )

  return {
    getKMSStatus,
    configureKMS,
    reconfigureKMS,
    startKMS,
    stopKMS,
    getConfiguration,
    clearCache,
    getDetailedStatus,
    startRekey,
    getRekeyStatus,
    cancelRekey,
    createKey,
    rotateKey,
    enableKey,
    disableKey,
    reloadKMS,
    updateKeyDescription,
    addKeyTags,
    removeKeyTags,
    getKmsBackupStatus,
    createKmsBackup,
    dryRunKmsRestore,
    restoreKms,
    abortKmsRestore,
    getKeyDetails,
    getKeyList,
    prepareKeyAction: admin.prepareKmsKeyAction,
    deleteKey,
    forceDeleteKey,
    cancelKeyDeletion,
  }
}
