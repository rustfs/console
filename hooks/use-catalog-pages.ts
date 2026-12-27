"use client"

import { useCallback, useEffect, useMemo, useState } from "react"

type Row = { namespace: string[]; name?: string }
type Page<T> = { items: T[]; nextPageToken?: string }

type State<T> = Page<T> & {
  scope: object
  cursors: string[]
  loading?: boolean
  error?: boolean
}

const empty: never[] = []

// Iceberg exposes cursors but no name filter. Search covers every page the user has opened.
export function useCatalogPages<T extends Row>(
  read: (token: string | undefined, signal: AbortSignal) => Promise<Page<T>>,
  enabled: boolean,
  active = true,
) {
  const [state, setState] = useState<State<T>>()
  const [revision, setRevision] = useState(0)
  const scope = useMemo(() => ({ read, enabled, revision }), [read, enabled, revision])
  const current = state?.scope === scope ? state : undefined
  const loading = enabled && active && (!current || !!current.loading)
  useEffect(() => {
    if (!loading) return
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      try {
        const page = await scope.read(current?.nextPageToken, signal)
        if (signal.aborted) return
        const cursors = current?.cursors ?? []
        if (page.nextPageToken && cursors.includes(page.nextPageToken)) throw new Error("Repeated catalog cursor")
        const items = [...(current?.items ?? []), ...page.items]
        const keys = new Set(items.map((row) => JSON.stringify([row.namespace, row.name])))
        if (keys.size !== items.length) throw new Error("Repeated catalog row")
        setState({
          scope,
          items,
          cursors: page.nextPageToken ? [...cursors, page.nextPageToken] : cursors,
          nextPageToken: page.nextPageToken,
        })
      } catch {
        if (!signal.aborted) setState({ scope, items: [], cursors: [], error: true })
      }
    }
    void load()
    return () => controller.abort()
  }, [current, loading, scope])

  const refresh = useCallback(() => setRevision((r) => r + 1), [])
  return {
    items: current?.items ?? empty,
    loading,
    error: !!current?.error,
    more: current?.nextPageToken ? () => setState({ ...current, loading: true }) : undefined,
    refresh,
  }
}
