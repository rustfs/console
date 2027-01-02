"use client"

import { useCallback, useEffect, useMemo, useState } from "react"

type Loader<T> = (signal: AbortSignal) => Promise<T>
export function useResource<T>(load: Loader<T> | null) {
  const [revision, setRevision] = useState(0)
  const request = useMemo(() => ({ load, revision }), [load, revision])
  const [result, setResult] = useState<{ request: typeof request; data?: T; error?: unknown }>()
  useEffect(() => {
    if (!request.load) return
    const controller = new AbortController()
    const { signal } = controller
    request.load(signal).then(
      (data) => {
        if (!signal.aborted) setResult({ request, data })
      },
      (error) => {
        if (!signal.aborted) setResult({ request, error })
      },
    )
    return () => controller.abort()
  }, [request])
  const current = result?.request === request ? result : undefined
  const reload = useCallback(() => setRevision((v) => v + 1), [])
  const replace = useCallback(
    (data: T) => {
      setResult((previous) => (previous?.request === request ? { request, data } : previous))
    },
    [request],
  )
  return { data: current?.data, error: current?.error, loading: !!load && !current, reload, replace }
}
