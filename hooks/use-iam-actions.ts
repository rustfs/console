"use client"

import { useAdmin } from "@/contexts/api-context"
import { useResource } from "./use-resource"

const unavailable = () => false

// This snapshot controls visibility only. The V5 client rechecks capabilities before writes.
export function useIamActions(enabled = true) {
  const admin = useAdmin()
  const { data, error, loading, reload } = useResource(enabled ? admin.getIamActions : null)
  return {
    has: data ?? unavailable,
    hasFeature: data?.hasFeature ?? unavailable,
    retry: error ? reload : undefined,
    loading,
  }
}
