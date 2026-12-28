"use client"

import { useCallback } from "react"
import { useAdmin } from "@/contexts/api-context"
import type {
  KmsConfigPayload,
  KmsCreateKeyRequest,
  KmsKeyDetailResponse,
  KmsKeyListResponse,
  KmsKeyMarker,
  KmsMutationResponse,
  KmsRekeyJobSnapshot,
  KmsRekeyStartRequest,
  KmsStartRequest,
} from "@/types/kms"

export function useSSE() {
  const admin = useAdmin()

  const getKMSStatus = useCallback(() => admin.getKms(), [admin])

  const configureKMS = useCallback(
    async (data: KmsConfigPayload, etag?: string): Promise<KmsMutationResponse> => {
      const result = await admin.configureKms("ConfigureKms", data, etag)
      if (result) return result
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const reconfigureKMS = useCallback(
    async (data: KmsConfigPayload, etag?: string): Promise<KmsMutationResponse> => {
      const result = await admin.configureKms("ReconfigureKms", data, etag)
      if (result) return result
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const startKMS = useCallback(
    async (data: KmsStartRequest = {}, etag?: string): Promise<KmsMutationResponse> => {
      const result = await admin.startKms(data.force, etag)
      if (result) return result
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const stopKMS = useCallback(
    async (etag?: string): Promise<KmsMutationResponse> => {
      const result = await admin.stopKms(etag)
      if (result) return result
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const getConfiguration = useCallback(() => admin.getKmsConfig(), [admin])

  const clearCache = useCallback(async (): Promise<KmsMutationResponse> => {
    const result = await admin.clearKmsCache()
    if (result) return result
    throw new Error("KMS operation unavailable")
  }, [admin])

  const getDetailedStatus = useCallback(() => admin.getKmsStatus(), [admin])

  const startRekey = useCallback(
    async (data: KmsRekeyStartRequest = {}): Promise<KmsRekeyJobSnapshot> => {
      const result = await admin.rekeyKms(data)
      if (result) return result
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const getRekeyStatus = useCallback(
    async (current?: KmsRekeyJobSnapshot): Promise<KmsRekeyJobSnapshot> => {
      // Keep polling the protocol and generation used for the displayed sweep.
      if (!current || current.operation) {
        const result = await admin.getKmsRekeyStatus(current?.operation)
        if (result === null) throw Object.assign(new Error("no rekey sweep has run"), { status: 404 })
        if (result) return result
      }
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const cancelRekey = useCallback(
    async (current: KmsRekeyJobSnapshot): Promise<KmsRekeyJobSnapshot> => {
      if (current.operation) return admin.cancelKmsRekey(current)
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const createKey = useCallback(
    async (data: KmsCreateKeyRequest, setDefault?: { etag?: string }) => {
      const result = await admin.createKmsKey(data, setDefault)
      if (result !== undefined) return result
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const getKeyDetails = useCallback(
    async (keyId: string): Promise<KmsKeyDetailResponse> => {
      const detail = await admin.getKmsKey(keyId)
      if (detail) return detail
      throw new Error("KMS operation unavailable")
    },
    [admin],
  )

  const getKeyList = useCallback(
    async (params?: { limit?: number; marker?: KmsKeyMarker }): Promise<KmsKeyListResponse> => {
      const page = await admin.listKmsKeys(params)
      if (page) return page
      throw new Error("KMS operation unavailable")
    },
    [admin],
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
    getKeyDetails,
    getKeyList,
    prepareKeyAction: admin.prepareKmsKeyAction,
  }
}
