"use client"

import { useLayoutEffect, useRef } from "react"

// The workspace remounts on bucket or account changes. Invalidate pending
// preflight checks and navigation callbacks before the next workspace opens.
export function useOperationSignal() {
  const controller = useRef<AbortController | null>(null)
  useLayoutEffect(() => {
    const current = new AbortController()
    controller.current = current
    return () => current.abort()
  }, [])
  return () => controller.current?.signal
}
