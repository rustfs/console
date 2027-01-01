"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import type { SortingState } from "@tanstack/react-table"
import { useAdmin } from "@/contexts/api-context"
import { usePermissions } from "@/hooks/use-permissions"
import type { BucketKind, BucketOrder, BucketRow, BucketView } from "@/lib/admin-listings"

const emptyRows: BucketRow[] = []

interface Options {
  kind?: Exclude<BucketKind, "VECTOR">
  allowS3?: boolean
  view: BucketView
  search?: string
  enabled?: boolean
  manualEntry?: boolean
  pageSize?: number
}

interface Result {
  kind?: BucketKind
  unfilteredFallback?: boolean
  scope: object
  request: { filter: string; sort: BucketOrder; revision: number }
  rows: BucketRow[]
  admin: boolean
  next?: string
  policyLoading?: boolean
  created?: string
  error?: "request" | "denied" | "endpoint"
}

export function useBucketPage({
  view,
  kind,
  allowS3 = true,
  search = "",
  enabled = true,
  manualEntry = false,
  pageSize = 50,
}: Options) {
  const { listBucketSummaries } = useAdmin()
  const { checkAction, permissionServiceStatus, hasFetchedPolicy, userPolicy, sessionIdentity } = usePermissions()
  const checks = permissionServiceStatus !== "unsupported"
  const ready = enabled && (!checks || hasFetchedPolicy)
  const [result, setResult] = useState<Result>()
  const [revision, setRevision] = useState(0)
  const [sorting, setSorting] = useState<SortingState>([])
  const column = sorting[0]
  const orderBy: BucketOrder =
    column?.id === "CreationDate"
      ? column.desc
        ? "createTime desc"
        : "createTime"
      : column?.desc
        ? "name desc"
        : "name"

  // Permission refreshes can replace the snapshot with an equivalent policy.
  const policy = JSON.stringify(userPolicy)
  const scope = useMemo(
    () => ({
      ready,
      checks,
      manualEntry,
      listBucketSummaries,
      view,
      kind,
      allowS3,
      pageSize,
      policy,
      sessionIdentity,
      checkAction,
    }),
    [
      ready,
      checks,
      manualEntry,
      listBucketSummaries,
      view,
      kind,
      allowS3,
      pageSize,
      policy,
      sessionIdentity,
      checkAction,
    ],
  )
  const active = result?.scope === scope ? result : undefined
  // A failed list still permits manual entry. Retry only on refresh or a new permission scope.
  const manual = manualEntry && active?.error && active.request.revision === revision
  const filter = manual ? active.request.filter : search.trim()
  const sort = orderBy
  const cursorScope = useMemo(() => ({ scope, filter, sort }), [scope, filter, sort])
  const [position, setPosition] = useState<{ cursorScope: object; tokens: string[]; kind?: BucketKind }>()
  const tokens = position?.cursorScope === cursorScope ? position.tokens : undefined
  const token = tokens?.at(-1)
  const pageKind = token ? position?.kind : scope.kind
  const request = useMemo(() => ({ scope, filter, sort, token, revision }), [scope, filter, sort, token, revision])
  const pending = enabled && (!ready || active?.request !== request)

  useEffect(() => {
    if (!scope.ready) return
    const controller = new AbortController()
    const signal = controller.signal
    const load = async () => {
      // Let the permission provider retire the previous identity before starting discovery.
      await Promise.resolve()
      if (signal.aborted) return
      const page = await scope.listBucketSummaries(
        {
          view: scope.view,
          kind: pageKind,
          allowS3: scope.allowS3,
          pageSize: scope.pageSize,
          pageToken: request.token,
          search: request.filter,
          orderBy: request.sort,
        },
        signal,
        // Reuse the navigation permission hint. The server authorizes every page.
        () => scope.checkAction("admin:GetTableBucket", { bucket: "" }, false),
      )
      if (signal.aborted) return
      setResult({
        scope,
        request,
        admin: !!page,
        kind: page?.kind,
        unfilteredFallback: !!scope.kind && !!page && !page.kind,
        rows: page?.rows ?? emptyRows,
        next: page?.nextPageToken,
      })
    }
    const fail = (err: unknown) => {
      if (signal.aborted) return
      const error = err as { status?: number; $metadata?: { httpStatusCode?: number } }
      const nativeStatus = error?.$metadata?.httpStatusCode
      const reason = (nativeStatus ?? error?.status) === 403 ? "denied" : nativeStatus === 404 ? "endpoint" : "request"
      // A failed search keeps the last effective mode within this permission and listing scope.
      setResult((current) => ({
        scope,
        request,
        admin: false,
        rows: [],
        error: reason,
        unfilteredFallback: current?.scope === scope && current.unfilteredFallback,
      }))
    }
    if (request.filter) {
      const timer = window.setTimeout(() => void load().catch(fail), 250)
      return () => {
        window.clearTimeout(timer)
        controller.abort()
      }
    }
    void load().catch(fail)
    return () => controller.abort()
  }, [scope, request, pageKind])

  const rows = active?.rows
  const move = (next: string[]) => setPosition({ cursorScope, tokens: next, kind: active?.kind })
  const failed = !!active?.error
  const restart = failed || !!active?.created
  const refresh = useCallback(() => {
    if (restart) setPosition(undefined)
    setRevision((value) => value + 1)
  }, [restart])
  function recordProvisioned(bucket: string) {
    setResult((current) => {
      if (!current || current.request !== request || current.error || view !== "FULL") return current
      if (current.admin && !bucket.includes(filter.toLowerCase())) return current
      // Provisioning confirms the name only. No list generation or metadata survives a recreation.
      const row: BucketRow = { Name: bucket, CreationDate: "", deleteBucket: null }
      const rows = current.rows.filter((item) => item.Name !== bucket)
      // Cursors are bound to the old listing. Show a separate link when the position is unknown.
      if (current.admin && (token || current.next || rows.length >= pageSize || sort.startsWith("createTime")))
        return { ...current, rows, created: bucket }
      rows.push(row)
      rows.sort((a, b) => (a.Name < b.Name ? -1 : a.Name > b.Name ? 1 : 0))
      if (sort === "name desc") rows.reverse()
      return { ...current, rows }
    })
  }
  const next = restart ? undefined : active?.next
  return {
    rows: rows ?? emptyRows,
    allRows: rows ?? emptyRows,
    admin: !!active?.admin,
    kind: active?.kind,
    unfilteredFallback: active?.unfilteredFallback,
    error: active?.error,
    policyLoading: !!active?.policyLoading,
    pending,
    refresh,
    recordProvisioned,
    created: !pending ? active?.created : undefined,
    sorting: active?.admin ? { state: sorting, onChange: setSorting } : undefined,
    page: (tokens?.length ?? 0) + 1,
    previous: !restart && tokens?.length ? () => move(tokens.slice(0, -1)) : undefined,
    next: next && !tokens?.includes(next) ? () => move([...(tokens ?? []), next]) : undefined,
  }
}
