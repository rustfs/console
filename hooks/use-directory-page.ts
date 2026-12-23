"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import type { SortingState } from "@tanstack/react-table"
import type { DirectoryPage, DirectoryQuery } from "@/lib/admin-directory"

interface Options {
  enabled: boolean
  search: string
  sortByName?: boolean
}

type Page<Row, Metadata> = DirectoryPage<Row> & { metadata?: Metadata }

interface Result<Row, Metadata> extends Page<Row, Metadata> {
  legacy?: boolean
  scope: object
  request: DirectoryQuery & { revision: number }
  error?: boolean
}

export function useDirectoryPage<Row, Metadata = undefined>(
  read: (query: DirectoryQuery, request: AbortSignal) => Promise<Page<Row, Metadata> | undefined>,
  { enabled, search, sortByName = false }: Options,
) {
  const [result, setResult] = useState<Result<Row, Metadata>>()
  const [position, setPosition] = useState<{ scope: object; tokens: string[] }>()
  const [sorting, setSorting] = useState<SortingState>([{ id: "accessKey", desc: false }])
  const [revision, setRevision] = useState(0)
  const scope = useMemo(() => ({ enabled, read }), [enabled, read])
  const active = result?.scope === scope ? result : undefined
  // The original v3 lists are complete. Keep their local search and sorting without another fetch.
  const local = active?.request.revision === revision && !active.server && !active.error
  const filter = local ? active.request.search : search.trim()
  const orderBy = sortByName ? (sorting[0]?.desc ? "name desc" : "name") : undefined
  const cursor = useMemo(() => ({ scope, filter, orderBy }), [scope, filter, orderBy])
  const tokens = position?.scope === cursor ? position.tokens : undefined
  const request = useMemo<DirectoryQuery & { revision: number }>(
    () => ({ pageSize: 50, search: filter, orderBy, pageToken: tokens?.at(-1), revision }),
    [filter, orderBy, tokens, revision],
  )
  const pending = enabled && active?.request !== request

  useEffect(() => {
    if (!scope.enabled) return
    const controller = new AbortController()
    const { signal } = controller
    const load = async () => {
      try {
        const page = await scope.read(request, signal)
        if (signal.aborted) return
        // Only a pre-dispatch capability decision may select a separate legacy loader.
        if (page === undefined) {
          if (tokens?.length) throw new Error("Directory capability changed")
          setResult({ scope, request, server: false, rows: [], legacy: true })
          return
        }
        if (page.nextPageToken && tokens?.includes(page.nextPageToken)) throw new Error("Repeated directory cursor")
        setResult({ ...page, scope, request })
      } catch {
        if (!signal.aborted) setResult({ scope, request, server: false, rows: [], error: true })
      }
    }
    const timer = window.setTimeout(() => void load(), request.search && !tokens ? 250 : 0)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [scope, request, tokens])

  // Mutations can invalidate a cursor. Retry only after an explicit action and restart at page one.
  const refresh = useCallback(() => {
    setPosition(undefined)
    setRevision((value) => value + 1)
  }, [])
  const rows = useMemo(() => (!pending && active ? active.rows : []), [active, pending])
  const error = !pending && !!active?.error
  const next = active?.nextPageToken
  return {
    rows,
    pending,
    error,
    refresh,
    metadata: pending ? undefined : active?.metadata,
    legacy: !!active?.legacy,
    server: !!active?.server,
    sorting: active?.server && sortByName ? { state: sorting, onChange: setSorting } : undefined,
    page: (tokens?.length ?? 0) + 1,
    previous: !error && tokens?.length ? () => setPosition({ scope: cursor, tokens: tokens.slice(0, -1) }) : undefined,
    next: next ? () => setPosition({ scope: cursor, tokens: [...(tokens ?? []), next] }) : undefined,
  }
}
