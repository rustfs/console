// Historical account usage consumer from v0.1.54. No SDK or network transport.
"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { SortingState } from "@tanstack/react-table"
import { useLegacyReader } from "@/tests/fixtures/legacy/usage"
import { usePermissions } from "@/hooks/use-permissions"
import { loadBucketPolicyStatuses } from "@/lib/bucket-policy-status"
import type { BucketOrder, BucketRow, BucketView } from "@/lib/admin-listings"
import { normalizeDateToIso } from "@/lib/safe-date"

const emptyRows: BucketRow[] = []

interface Options {
  view: BucketView
  search?: string
  enabled?: boolean
  manualEntry?: boolean
  pageSize?: number
}

interface Result {
  scope: object
  request: { filter: string; sort: BucketOrder; revision: number }
  rows: BucketRow[]
  admin: boolean
  next?: string
  policyLoading?: boolean
  created?: string
  error?: "request" | "denied" | "endpoint"
}

export function useBucketPage({ view, search = "", enabled = true, manualEntry = false, pageSize = 50 }: Options) {
  const { listBuckets, forceOnMount, getBucketPolicyStatus } = useLegacyReader()
  const { checkAction, permissionServiceStatus, hasFetchedPolicy, fetchUserPolicy, userPolicy, sessionIdentity } =
    usePermissions()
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
    () => ({ ready, checks, manualEntry, listBuckets, view, pageSize, policy, checkAction }),
    [ready, checks, manualEntry, listBuckets, view, pageSize, policy, checkAction],
  )
  const active = result?.scope === scope ? result : undefined
  const local = active?.admin === false && !active.error
  // A denied list still permits manual entry. Retry only on refresh or a new permission scope.
  const denied = manualEntry && active?.error === "denied" && active.request.revision === revision
  const filter = local || denied ? active.request.filter : search.trim()
  const sort = local ? active.request.sort : orderBy
  const cursorScope = useMemo(() => ({ scope, filter, sort }), [scope, filter, sort])
  const [position, setPosition] = useState<{ cursorScope: object; tokens: string[] }>()
  const tokens = position?.cursorScope === cursorScope ? position.tokens : undefined
  const permitted = useRef<object | null>(null)
  const token = tokens?.at(-1)
  const request = useMemo(() => ({ scope, filter, sort, token, revision }), [scope, filter, sort, token, revision])
  const pending = enabled && (!ready || active?.request !== request)

  useEffect(() => {
    if (!scope.ready) return
    const controller = new AbortController()
    const signal = controller.signal
    const force = forceOnMount || request.revision > 0
    const load = async () => {
      // Let the permission provider retire the previous identity before starting discovery.
      await Promise.resolve()
      if (signal.aborted) return
      if (
        (scope.manualEntry || (scope.view === "FULL" && scope.checks)) &&
        permitted.current !== scope &&
        !(await scope.checkAction("s3:ListAllMyBuckets"))
      ) {
        if (!signal.aborted) setResult({ scope, request, admin: false, rows: [], error: "denied" })
        return
      }
      if (signal.aborted) return
      permitted.current = scope
      const { Buckets } = await scope.listBuckets(force ? { force: true } : undefined)
      if (signal.aborted) return
      const rows = (Buckets ?? [])
        .flatMap((item) =>
          item.Name ? [{ Name: item.Name, CreationDate: normalizeDateToIso(item.CreationDate) }] : [],
        )
        .sort((a, b) => a.Name.localeCompare(b.Name))
      const native = { scope, request, rows, admin: false }
      const loadPolicies = scope.view === "FULL" && rows.length > 0
      setResult({ ...native, policyLoading: loadPolicies })
      if (scope.view !== "FULL") return
      // SESSION intentionally has no bucket usage. Never poll or refresh it for row sizes.
      if (force && !sessionIdentity) await fetchUserPolicy()
      if (signal.aborted || !loadPolicies) return
      const policyMap = await loadBucketPolicyStatuses(
        rows.map((row) => row.Name),
        async (bucket) => {
          if (scope.checks && !(await scope.checkAction("s3:GetBucketPolicyStatus", { bucket }))) return {}
          if (signal.aborted) return {}
          return getBucketPolicyStatus(bucket)
        },
      )
      if (!signal.aborted)
        setResult({ ...native, rows: rows.map((row) => ({ ...row, IsPublic: policyMap[row.Name] })) })
    }
    const fail = (err: unknown) => {
      if (signal.aborted) return
      const error = err as { status?: number; $metadata?: { httpStatusCode?: number } }
      const nativeStatus = error?.$metadata?.httpStatusCode
      const reason = (nativeStatus ?? error?.status) === 403 ? "denied" : nativeStatus === 404 ? "endpoint" : "request"
      if (reason === "denied") permitted.current = null
      setResult({ scope, request, admin: false, rows: [], error: reason })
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
  }, [scope, request, forceOnMount, fetchUserPolicy, getBucketPolicyStatus, sessionIdentity])

  const rows = active?.rows
  const polling = view === "FULL" && local && !!rows?.length && hasFetchedPolicy && !sessionIdentity
  useEffect(() => {
    if (!polling) return
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void fetchUserPolicy()
    }, 30000)
    return () => window.clearInterval(timer)
  }, [polling, fetchUserPolicy])

  const visible = useMemo(
    () =>
      local && search
        ? (rows?.filter((row) => row.Name.toLowerCase().includes(search.trim().toLowerCase())) ?? [])
        : (rows ?? []),
    [local, search, rows],
  )
  const move = (next: string[]) => setPosition({ cursorScope, tokens: next })
  const failed = !!active?.error
  const restart = failed || !!active?.created
  const refresh = useCallback(() => {
    if (restart) setPosition(undefined)
    setRevision((value) => value + 1)
  }, [restart])
  const next = restart ? undefined : active?.next
  return {
    rows: visible,
    allRows: rows ?? emptyRows,
    admin: !!active?.admin,
    error: active?.error,
    policyLoading: !!active?.policyLoading,
    pending,
    refresh,

    created: !pending ? active?.created : undefined,
    sorting: active?.admin ? { state: sorting, onChange: setSorting } : undefined,
    page: (tokens?.length ?? 0) + 1,
    previous: !restart && tokens?.length ? () => move(tokens.slice(0, -1)) : undefined,
    next: next && !tokens?.includes(next) ? () => move([...(tokens ?? []), next]) : undefined,
  }
}
