"use client"

import { useAdmin } from "@/contexts/api-context"
import { useResource } from "./use-resource"

export function useRuntimeCapabilities(enabled = true) {
  const { getRuntimeCapabilities } = useAdmin()
  const { data, error, loading, reload } = useResource(enabled ? getRuntimeCapabilities : null)
  return {
    capabilities: data?.capabilities ?? null,
    discoveryDenied: data?.discoveryDenied ?? false,
    isLoading: loading,
    error: error
      ? error instanceof Error && error.message
        ? error.message
        : "Replication capabilities are unavailable."
      : (data?.error ?? null),
    reload,
  }
}
