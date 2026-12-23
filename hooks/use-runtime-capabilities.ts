"use client"

import { useCallback, useEffect, useState } from "react"
import { replicationDiscoveryDenied } from "@/lib/bucket-replication-rules"
import { useApi } from "@/contexts/api-context"
import { normalizeRuntimeCapabilities, type RuntimeCapabilitiesSnapshot } from "@/lib/runtime-capabilities"
import { adminEndpoint } from "@/lib/admin-endpoint"

export function useRuntimeCapabilities() {
  const api = useApi()
  const [capabilities, setCapabilities] = useState<RuntimeCapabilitiesSnapshot | null>(null)
  const [discoveryDenied, setDiscoveryDenied] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const loadCapabilities = useCallback(async () => {
    setIsLoading(true)
    setDiscoveryDenied(false)
    setError(null)

    try {
      const response = await api.get(adminEndpoint(api.resolveUrl(""), "/v4/runtime/capabilities"), {
        suppress403Redirect: true,
      })
      const normalized = normalizeRuntimeCapabilities(response)
      setCapabilities(normalized.capabilities)
      setError(normalized.error ?? null)
    } catch (loadError) {
      setCapabilities(null)
      if (replicationDiscoveryDenied(loadError)) {
        setDiscoveryDenied(true)
        return
      }
      setError(
        loadError instanceof Error && loadError.message
          ? loadError.message
          : "Replication capabilities are unavailable.",
      )
    } finally {
      setIsLoading(false)
    }
  }, [api])

  useEffect(() => {
    void loadCapabilities()
  }, [loadCapabilities])

  return {
    capabilities,
    discoveryDenied,
    isLoading,
    error,
    reload: loadCapabilities,
  }
}
