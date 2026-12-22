"use client"

import { useCallback } from "react"
import { useApi } from "@/contexts/api-context"
import { buildImmediateKeyDeletionRequest } from "@/lib/sse/key-deletion"
import type {
  KmsCancelDeletionRequest,
  KmsConfigPayload,
  KmsCreateKeyRequest,
  KmsCreateKeyResponse,
  KmsDeleteKeyOptions,
  KmsDetailedStatusResponse,
  KmsKeyDetailResponse,
  KmsKeyLifecycleResponse,
  KmsKeyListResponse,
  KmsMutationResponse,
  KmsRekeyJobSnapshot,
  KmsRekeyStartRequest,
  KmsServiceStatusResponse,
  KmsStartRequest,
} from "@/types/kms"

export function useSSE() {
  const api = useApi()

  const getKMSStatus = useCallback(async (): Promise<KmsServiceStatusResponse> => {
    return (await api.get("/kms/service-status", { suppress403Redirect: true })) as KmsServiceStatusResponse
  }, [api])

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
      return (await api.post("/kms/start", data, { suppress403Redirect: true })) as KmsMutationResponse
    },
    [api],
  )

  const stopKMS = useCallback(async (): Promise<KmsMutationResponse> => {
    return (await api.post("/kms/stop", {}, { suppress403Redirect: true })) as KmsMutationResponse
  }, [api])

  const getConfiguration = useCallback(async () => {
    return api.get("/kms/config", { suppress403Redirect: true }) as Promise<{
      backend: string
      default_key_id?: string | null
      cache_enabled: boolean
      cache_max_keys: number
      cache_ttl_seconds: number
    }>
  }, [api])

  const clearCache = useCallback(async (): Promise<KmsMutationResponse> => {
    return (await api.post("/kms/clear-cache", {}, { suppress403Redirect: true })) as KmsMutationResponse
  }, [api])

  const getDetailedStatus = useCallback(async (): Promise<KmsDetailedStatusResponse> => {
    return (await api.get("/kms/status", { suppress403Redirect: true })) as KmsDetailedStatusResponse
  }, [api])

  const startRekey = useCallback(
    async (data: KmsRekeyStartRequest = {}): Promise<KmsRekeyJobSnapshot> => {
      return (await api.post("/kms/keys/rekey", data, { suppress403Redirect: true })) as KmsRekeyJobSnapshot
    },
    [api],
  )

  const getRekeyStatus = useCallback(async (): Promise<KmsRekeyJobSnapshot> => {
    return (await api.get("/kms/keys/rekey/status", {
      dedupe: false,
      suppress403Redirect: true,
    })) as KmsRekeyJobSnapshot
  }, [api])

  const cancelRekey = useCallback(async (): Promise<KmsRekeyJobSnapshot> => {
    return (await api.post("/kms/keys/rekey/cancel", {}, { suppress403Redirect: true })) as KmsRekeyJobSnapshot
  }, [api])

  const createKey = useCallback(
    async (data: KmsCreateKeyRequest): Promise<KmsCreateKeyResponse> => {
      const requestData = {
        key_usage: data.key_usage || "EncryptDecrypt",
        description: data.description,
        tags: data.tags,
      }
      return (await api.post("/kms/keys", requestData, { suppress403Redirect: true })) as KmsCreateKeyResponse
    },
    [api],
  )

  const getKeyDetails = useCallback(
    async (keyId: string): Promise<KmsKeyDetailResponse> => {
      return (await api.get(`/kms/keys/${encodeURIComponent(keyId)}`, {
        suppress403Redirect: true,
      })) as KmsKeyDetailResponse
    },
    [api],
  )

  const getKeyList = useCallback(
    async (params?: { limit?: number; marker?: string }): Promise<KmsKeyListResponse> => {
      const queryParams = new URLSearchParams()
      if (params?.limit) queryParams.append("limit", params.limit.toString())
      if (params?.marker) queryParams.append("marker", params.marker)
      const url = queryParams.toString() ? `/kms/keys?${queryParams}` : "/kms/keys"
      return (await api.get(url, { suppress403Redirect: true })) as KmsKeyListResponse
    },
    [api],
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
      return (await api.post(url, typeof request === "string" ? {} : request, {
        suppress403Redirect: true,
      })) as KmsMutationResponse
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
    getKeyDetails,
    getKeyList,
    deleteKey,
    forceDeleteKey,
    cancelKeyDeletion,
  }
}
