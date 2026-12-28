"use client"

import { createContext, useEffect, useMemo, useReducer, useState } from "react"
import { scheduleMicrotask } from "@/lib/schedule-microtask"
import type { AdminClient } from "@/lib/admin-client"

type Reader = AdminClient["getBucketSettings"]
type Settings = Extract<Awaited<ReturnType<Reader>>, { view: "all" }>
type Result = Settings | "legacy" | "denied" | "unavailable"

export const BucketSettingsRouteContext = createContext<
  | {
      bucket: string
      reader: Reader
      settings: Settings
      retry: () => void
    }
  | undefined
>(undefined)

// One response belongs to one active page and one signed client. Never prime the
// global permission cache with navigation hints or reuse them on a later visit.
export function useBucketSettingsRoute(bucket: string | null, reader?: Reader) {
  const [attempt, retry] = useReducer((n: number) => n + 1, 0)
  const scope = useMemo(() => (bucket && reader ? { bucket, reader, attempt } : undefined), [bucket, reader, attempt])
  const [settled, setSettled] = useState<{ scope: NonNullable<typeof scope>; result: Result }>()

  useEffect(() => {
    if (!scope) return
    const controller = new AbortController()
    const finish = (result: Result) => {
      if (!controller.signal.aborted) setSettled({ scope, result })
    }
    // A client switch invalidates the previous permission bootstrap in a layout
    // effect. Wait for that reset before dispatching for the new identity.
    scheduleMicrotask(() => {
      if (controller.signal.aborted) return
      void scope.reader(scope.bucket, "navigation", controller.signal).then(
        (value) => finish(value === undefined ? "legacy" : value.view === "all" ? value : "unavailable"),
        (error) => finish(error?.status === 403 ? "denied" : "unavailable"),
      )
    })
    return () => {
      controller.abort()
      setSettled(undefined)
    }
  }, [scope])

  const result = scope && settled?.scope === scope ? settled.result : "pending"
  const page = useMemo(
    () =>
      scope && typeof result === "object"
        ? { bucket: scope.bucket, reader: scope.reader, settings: result, retry }
        : undefined,
    [scope, result],
  )
  if (!scope || result === "legacy") return undefined
  return { page, pending: result === "pending", unavailable: result === "unavailable", retry }
}
