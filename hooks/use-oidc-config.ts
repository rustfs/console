"use client"

import { useCallback } from "react"
import { useAdmin, useApi } from "@/contexts/api-context"
import type {
  DeleteOidcConfigResponse,
  OidcConfigProvider,
  OidcConfigResponse,
  SaveOidcConfigPayload,
  SaveOidcConfigResponse,
  ValidateOidcConfigPayload,
  ValidateOidcConfigResponse,
} from "@/types/oidc"

export function useOidcConfig() {
  const api = useApi()
  const admin = useAdmin()

  // Runtime activation, restart status and environment-only providers aren't
  // part of the persisted ConfigSection projection.
  const getOidcConfig = useCallback(async () => {
    return (await api.get("/oidc/config", { redirect: "error", suppress403Redirect: true })) as OidcConfigResponse
  }, [api])

  const saveOidcConfig = useCallback(
    async (providerId: string, payload: SaveOidcConfigPayload, current: OidcConfigProvider | null) => {
      const saved = current
        ? await admin.updateOidcProvider(current, payload)
        : await admin.createOidcProvider(providerId, payload)
      if (saved) return { success: true, message: "", restart_required: true }
      return (await api.put(`/oidc/config/${encodeURIComponent(providerId)}`, payload, {
        redirect: "error",
        suppress403Redirect: true,
        suppressBodyLogging: true,
      })) as SaveOidcConfigResponse
    },
    [api, admin],
  )

  const deleteOidcConfig = useCallback(
    async (current: OidcConfigProvider) => {
      if (await admin.deleteOidcProvider(current)) return { success: true, message: "", restart_required: true }
      const providerId = current.provider_id
      return (await api.delete(`/oidc/config/${encodeURIComponent(providerId)}`, {
        redirect: "error",
        suppress403Redirect: true,
      })) as DeleteOidcConfigResponse
    },
    [api, admin],
  )

  const validateOidcConfig = useCallback(
    async (payload: ValidateOidcConfigPayload) => {
      const result = await admin.validateOidcProvider(payload)
      if (result) return { ...result, message: "" }
      return (await api.post("/oidc/validate", payload, {
        redirect: "error",
        suppress403Redirect: true,
        suppressBodyLogging: true,
      })) as ValidateOidcConfigResponse
    },
    [api, admin],
  )

  return {
    getOidcConfig,
    getOidcProviderForEdit: admin.getOidcProviderForEdit,
    saveOidcConfig,
    deleteOidcConfig,
    validateOidcConfig,
  }
}
