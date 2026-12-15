"use client"

import { useEffect, useMemo, useSyncExternalStore } from "react"
import { useApiReady } from "@/contexts/api-context"
import type { ApiClient } from "@/lib/api-client"
import { asRecoveryError, RecoveryClient, RecoveryError } from "@/lib/recovery"

const clients = new WeakMap<ApiClient, RecoveryClient>()

export function useRecoveryClient(): RecoveryClient | null {
  const { api, isReady } = useApiReady()
  return useMemo(() => {
    if (!api || !isReady) return null
    let client = clients.get(api)
    if (!client) {
      client = new RecoveryClient(api)
      clients.set(api, client)
    }
    return client
  }, [api, isReady])
}

interface ReadState<T> {
  data: T | null
  error: RecoveryError | null
  loading: boolean
  stale: boolean
}

interface ReadOptions {
  enabled: boolean
  identity: unknown
  pollIntervalMs?: number
  /** Manual pages opt out until their first explicit load. */
  auto?: boolean
  automatic?: () => boolean
  resume?: boolean
}

/** Each hook identity owns its observations, cancellation, and retry schedule. */
function readSession<T>(loader: (signal: AbortSignal) => Promise<T>, options: ReadOptions) {
  let state: ReadState<T> = { data: null, error: null, loading: false, stale: false }
  let flight: Promise<void> | null = null
  let controller: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let failures = 0
  let mounted = false
  let requested = options.auto !== false
  const listeners = new Set<() => void>()
  const visible = () => typeof document === "undefined" || document.visibilityState !== "hidden"
  const publish = (next: ReadState<T>) => {
    state = next
    for (const listener of listeners) listener()
  }
  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }
  const automatic = () =>
    (options.automatic?.() ?? true) &&
    (!state.error || ["network", "busy", "timeout", "cancelled"].includes(state.error.code))

  const cancel = () => {
    clearTimer()
    generation++
    controller?.abort()
    controller = null
    flight = null
    if (state.loading || state.data !== null) publish({ ...state, loading: false, stale: state.data !== null })
  }
  const refresh = (): Promise<void> => {
    if (!mounted || !options.enabled || !visible()) return Promise.resolve()
    if (flight) return flight
    clearTimer()
    requested = true
    const current = ++generation
    const request = new AbortController()
    controller = request
    publish({ ...state, loading: true, error: null, stale: state.data !== null })
    flight = Promise.resolve()
      .then(() => loader(request.signal))
      .then(
        (data) => {
          if (current !== generation || !mounted) return
          failures = 0
          publish({ data, error: null, loading: false, stale: false })
        },
        (error: unknown) => {
          if (current !== generation || !mounted) return
          failures = Math.min(failures + 1, 3)
          publish({ ...state, error: asRecoveryError(error), loading: false, stale: state.data !== null })
        },
      )
      .finally(() => {
        if (current !== generation || !mounted) return
        controller = null
        flight = null
        if (options.pollIntervalMs && visible() && automatic()) {
          timer = setTimeout(() => void refresh(), options.pollIntervalMs * 2 ** failures)
        }
      })
    return flight
  }
  const onVisibility = () => {
    if (!visible()) cancel()
    else if (requested && automatic() && options.resume !== false) void refresh()
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    snapshot: () => state,
    refresh,
    replace: (data: T) => {
      if (!mounted) return
      cancel()
      publish({ data, loading: false, error: null, stale: false })
    },
    invalidate: (error?: RecoveryError) => {
      cancel()
      if (error) publish({ ...state, error })
    },
    start: () => {
      mounted = true
      if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility)
      if (requested && automatic()) void refresh()
      return () => {
        mounted = false
        if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility)
        cancel()
      }
    },
  }
}

export function useRecoveryRead<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  { enabled, identity, pollIntervalMs, auto = true, resume = true }: ReadOptions,
) {
  const session = useMemo(
    () => readSession(loader, { enabled, identity, pollIntervalMs, auto, resume }),
    [loader, enabled, identity, pollIntervalMs, auto, resume],
  )
  const state = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot)
  useEffect(() => session.start(), [session])
  return { ...state, refresh: session.refresh, replace: session.replace, invalidate: session.invalidate }
}

export function createMrfWorkspace(client: RecoveryClient | null, enabled: boolean) {
  let topology: string | undefined
  let epoch = 0
  const invalidate = new Set<() => void>()
  const resetAll = (next: string) => {
    topology = next
    epoch++
    for (const reset of invalidate) reset()
  }

  const page = (kind: "summary" | "list" | "active") => {
    let cursor: string | undefined
    let requested: string | undefined
    let invalid = false
    const visited = new Set<string>()
    const automatic = () => kind === "summary" && !invalid && !cursor && !requested
    const session = readSession(
      async (signal) => {
        if (!enabled || !client) throw new RecoveryError("denied")
        const next = requested
        try {
          const result =
            kind === "summary"
              ? await client.mrfSummary(next, signal)
              : await client.mrfList(next, 100, signal, kind === "active")
          if (signal.aborted) throw new RecoveryError("cancelled")
          if (topology && topology !== result.topologyFingerprint) {
            resetAll(result.topologyFingerprint)
            throw new RecoveryError("topology")
          }
          topology = result.topologyFingerprint
          if (!next) visited.clear()
          if (result.nextCursor && visited.has(result.nextCursor)) throw new RecoveryError("pagination")
          if (next) visited.add(next)
          invalid = false
          cursor = next
          return result
        } catch (error) {
          if (!signal.aborted && asRecoveryError(error).code === "pagination") invalid = true
          throw error
        }
      },
      {
        enabled,
        identity: client,
        auto: kind === "summary",
        pollIntervalMs: kind === "summary" ? 15000 : undefined,
        automatic,
      },
    )
    invalidate.add(() => {
      invalid = true
      visited.clear()
      session.invalidate(new RecoveryError("topology"))
    })
    const load = async (next?: string) => {
      const state = session.snapshot()
      if (state.loading || (next && (invalid || next !== state.data?.nextCursor))) return
      requested = next
      await session.refresh()
    }
    const afterAction = () => {
      if (!session.snapshot().data && kind !== "summary") return
      session.invalidate()
      requested = invalid ? undefined : cursor
      void session.refresh()
    }
    return {
      session,
      load,
      afterAction,
      read: () => ({
        cursor: cursor ?? null,
        invalid,
        epoch,
        topology,
        load,
        refresh: invalid ? () => load() : session.refresh,
      }),
    }
  }
  return { summary: page("summary"), list: page("list"), active: page("active") }
}

type Workspace = ReturnType<typeof createMrfWorkspace>
export function usePageState(page: Workspace["summary"], visible: boolean) {
  const { session } = page
  const state = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot)
  useEffect(() => (visible ? session.start() : undefined), [session, visible])
  return { ...state, ...page.read() }
}

export type RecoveryPageState = ReturnType<typeof usePageState>

export function useMrfList({ enabled }: { enabled: boolean }) {
  const client = useRecoveryClient()
  const pages = useMemo(() => createMrfWorkspace(client, enabled), [client, enabled])
  return usePageState(pages.list, enabled)
}
