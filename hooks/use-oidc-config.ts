"use client"

import { useCallback } from "react"
import { useAdmin } from "@/contexts/api-context"
import { readOidcDirectory } from "@/lib/oidc-directory"
import type { OidcConfigProvider, SaveOidcConfigPayload, ValidateOidcConfigPayload } from "@/types/oidc"

export function useOidcConfig() {
  const admin = useAdmin()

  const getOidcConfig = useCallback(
    (signal: AbortSignal) => readOidcDirectory(admin.listIdentityProviders, () => admin.getOidcRuntime(signal), signal),
    [admin],
  )

  const saveOidcConfig = useCallback(
    async (providerId: string, payload: SaveOidcConfigPayload, current: OidcConfigProvider | null) => {
      const saved = current
        ? await admin.updateOidcProvider(current, payload)
        : await admin.createOidcProvider(providerId, payload)
      if (saved) return { success: true, message: "", restart_required: true }
      throw new Error("OIDC operation unavailable")
    },
    [admin],
  )

  const deleteOidcConfig = useCallback(
    async (current: OidcConfigProvider) => {
      if (await admin.deleteOidcProvider(current)) return { success: true, message: "", restart_required: true }
      throw new Error("OIDC operation unavailable")
    },
    [admin],
  )

  const validateOidcConfig = useCallback(
    async (payload: ValidateOidcConfigPayload) => {
      const result = await admin.validateOidcProvider(payload)
      if (result) return { ...result, message: "" }
      throw new Error("OIDC operation unavailable")
    },
    [admin],
  )

  return {
    getOidcConfig,
    getOidcProviderForEdit: admin.getOidcProviderForEdit,
    saveOidcConfig,
    deleteOidcConfig,
    validateOidcConfig,
  }
}
