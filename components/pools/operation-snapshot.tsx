"use client"

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Page } from "@/components/page"
import { EnterpriseSupportPrompt } from "@/components/enterprise/entry"
import { PageHeader } from "@/components/page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useAdmin } from "@/contexts/api-context"
import { usePermissions } from "@/hooks/use-permissions"
import { usePoolMovement } from "@/hooks/use-pool-movement"
import { useResource } from "@/hooks/use-resource"
import type { AdminClient } from "@/lib/admin-client"
import { useDialogController } from "@/lib/feedback/dialog"
import { canManageDecommission, canStartPoolMovement } from "@/lib/admin-pool-expansion"
import type { PoolPage, PoolReads } from "@/lib/admin-pools"
import type { ListDecommissionsResponse, ListPoolsResponse } from "@/lib/admin-v5-contract"
import { FileExpansionPanel } from "./file-expansion"
import {
  Maintenance,
  PoolFacts,
  PoolRows,
  RebalanceState,
  Retirement,
  RunDetails,
  SectionValue,
} from "./operation-details"

const titles = { expand: "Pool Expansion", decommission: "Pool Decommission", rebalance: "Rebalance" } as const
type Mode = keyof typeof titles
type BoundaryProps = { mode: Mode; children: ReactNode }
type Cursor = PoolPage & { previous?: ListPoolsResponse["pools"] }
const pageSize = 50

function Problem({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = useTranslation()
  const denied = !!error && typeof error === "object" && "status" in error && error.status === 403
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      {denied ? t("Access Denied") : t("Some resources could not be loaded.")}
      {retry && (
        <Button variant="outline" size="sm" onClick={retry}>
          {t("Retry")}
        </Button>
      )}
    </div>
  )
}

// Only this boundary can mount the native workflow. It never receives rows,
// cursors, confirmations, or revisions from the read-only projection.
export function PoolReadBoundary({ mode, children }: BoundaryProps) {
  const { selectPoolReads } = useAdmin()
  if (!selectPoolReads) return children
  return (
    <SelectReads mode={mode} select={selectPoolReads}>
      {children}
    </SelectReads>
  )
}

function SelectReads({
  mode,
  children,
  select,
}: BoundaryProps & { select: NonNullable<AdminClient["selectPoolReads"]> }) {
  const { t } = useTranslation()
  const { canAccessPath, hasPendingChecks } = usePermissions()
  const pools = mode !== "rebalance" || canAccessPath("/pool-expand")
  const pending = !pools && hasPendingChecks("/pool-expand")
  const load = useCallback(() => select(pools ? "OPERATIONS" : undefined, mode === "rebalance"), [select, pools, mode])
  const { data, error, loading, reload } = useResource(pending ? null : load)
  const [management, setManagement] = useState<PoolReads>()
  if (pending || loading) return <p role="status">{t("Loading…")}</p>
  if (error) return <Problem error={error} retry={reload} />
  if (!data || management === data) return children
  return <Snapshot reads={data} mode={mode} manage={() => setManagement(data)} />
}

type SnapshotProps = { reads: PoolReads; mode: Mode; manage: () => void }

function Snapshot(props: SnapshotProps) {
  const { t } = useTranslation()
  const { reads, mode } = props
  const [pages, setPages] = useState<Cursor[]>([{ pageSize }])
  const page = pages[pages.length - 1]
  const list = reads.listPools
  const load = useCallback((signal: AbortSignal) => list!(page, signal), [list, page])
  const { data, loading, error, reload } = useResource(list ? load : null)
  const refresh = () => setPages([{ pageSize }])
  // Cursors are bound to a single snapshot. Keep previously seen pools for movement
  // checks without showing them again on the current page.
  const movementPage = useMemo(
    () =>
      data && pages.length > 1 ? { ...data, pools: [...pages.flatMap((p) => p.previous ?? []), ...data.pools] } : data,
    [data, pages],
  )
  if (loading || error)
    return (
      <Page>
        <PageHeader>
          <h1 className="text-2xl font-bold">{t(titles[mode])}</h1>
        </PageHeader>
        {loading ? <p role="status">{t("Loading…")}</p> : <Problem error={error} retry={refresh} />}
      </Page>
    )
  const next = data?.nextPageToken
  return (
    <SnapshotContent {...props} page={data} movementPage={movementPage} refresh={refresh} reload={reload}>
      {list && (
        <div className="flex flex-wrap justify-end gap-2">
          {pages.length > 1 && (
            <Button variant="outline" onClick={() => setPages(pages.slice(0, -1))}>
              {t("Previous Page")}
            </Button>
          )}
          {next &&
            (pages.some((p) => p.pageToken === next) ? (
              <Problem error retry={refresh} />
            ) : (
              <Button
                variant="outline"
                onClick={() =>
                  setPages([
                    ...pages,
                    { pageSize, pageToken: next, snapshotEtag: data.snapshotEtag, previous: data.pools },
                  ])
                }
              >
                {t("Next Page")}
              </Button>
            ))}
        </div>
      )}
    </SnapshotContent>
  )
}

type DrillDown = { pool: string } | { records: true; pageToken?: string }

function SnapshotContent({
  reads,
  mode,
  manage,
  page,
  movementPage,
  refresh,
  reload,
  children,
}: SnapshotProps & {
  page?: ListPoolsResponse
  movementPage?: ListPoolsResponse
  refresh: () => void
  reload: () => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  const { canAction, checkAction } = usePermissions()
  const action = mode === "rebalance" ? "admin:Rebalance" : "admin:Decommission"
  const allowed = canAction(action)
  const [entering, setChecking] = useState(false)
  const [denied, setDenied] = useState(false)
  const [fileOpen, setFileOpen] = useState(false)
  const [detail, setDetail] = useState<DrillDown>()
  const [tracking, setTracking] = useState(false)
  const [editing, setEditing] = useState(false)
  const [operation, setOperation] = useState<string>()
  const controls =
    mode === "rebalance" ? reads.rebalanceControls : mode === "decommission" ? reads.decommissionControls : undefined
  const direct = !page || tracking
  const lookup = useCallback(
    (signal: AbortSignal) => reads.rebalanceControls!.read(operation!, signal),
    [reads, operation],
  )
  const run = useResource(operation ? lookup : direct && reads.getRebalance ? reads.getRebalance : null)
  const follow = (name: string) => {
    if (operation === name) run.reload()
    else setOperation(name)
  }
  const movement = usePoolMovement({ reads, mode, page: movementPage, run: run.data, follow, refresh })
  const checking = entering || movement.busy
  const summary = direct ? run.data : page.rebalance
  const showTask = !!reads.getRebalance && !!summary && !page?.rebalanceStatus?.stale
  const moving =
    showTask && (summary?.state === "RUNNING" || summary?.state === "STOPPING" || summary?.pendingTerminalReload)
  const retiring =
    mode === "decommission" &&
    !page?.decommissionStatus?.stale &&
    page?.pools.some((row) => {
      const state = row.decommission?.progress.state
      return state === "RUNNING" || state === "QUEUED"
    })
  const confirming = useDialogController().dialogs.some((dialog) => dialog.open)
  const { reload: reloadRun } = run
  const currentRun = reads.rebalanceControls && run.data?.operation
  useEffect(() => {
    if (detail || checking || confirming || movement.error || (!moving && !retiring)) return
    const timeout = setTimeout(() => {
      if (retiring) reload()
      else if (currentRun && !operation) setOperation(currentRun)
      else if (direct) reloadRun()
      else setTracking(true)
    }, 5000)
    return () => clearTimeout(timeout)
  }, [detail, checking, confirming, movement.error, moving, retiring, direct, currentRun, operation, reload, reloadRun])

  const loadDetail = useCallback(
    async (signal: AbortSignal) => {
      if (detail && "pool" in detail && reads.getPool) return reads.getPool(detail.pool, signal)
      if (detail && "records" in detail && reads.listDecommissions)
        return reads.listDecommissions({ pageSize, pageToken: detail.pageToken }, signal)
    },
    [detail, reads],
  )
  const record = useResource(detail ? loadDetail : null)
  const maintenance = page?.maintenance && !page.maintenanceStatus?.stale
  const records = page?.decommissionStatus?.state === "AVAILABLE" && !page.decommissionStatus.stale
  const safePools = !page || (page.pools.length > 0 && maintenance && (mode === "expand" || records))
  const safeRun =
    mode !== "rebalance" || (summary && summary.state !== "UNKNOWN" && (direct || !page?.rebalanceStatus?.stale))
  const safeMovement =
    !page ||
    mode === "rebalance" ||
    (mode === "expand"
      ? page.maintenance?.active || canStartPoolMovement(page)
      : retiring || canManageDecommission(page))
  const canManage = allowed && safePools && safeRun && safeMovement && !denied && !detail && !run.error
  const lock = page?.maintenance
  const file = mode === "expand" ? reads.fileExpansion : undefined
  const managedFile = !!(file && lock && file.owns(lock))
  const showFile = managedFile || (fileOpen && !lock?.active)
  const offerExpansionHelp =
    mode === "expand" &&
    canManage &&
    !showFile &&
    !checking &&
    lock?.active === false &&
    !lock.pendingCommit &&
    summary &&
    summary.state !== "FAILED"
  // Do not hand a v5 plan, or a window of unknown origin on a dual-protocol server, to the native wizard.
  const allowNative =
    mode !== "expand" ||
    !lock?.active ||
    lock.controlProtocol === "V3" ||
    (!reads.supportsPoolReload && !lock.controlProtocol)
  const showControls = canManage && editing && !movement.error
  const rebalance = showControls && mode === "rebalance" ? movement.rebalance() : undefined
  function refetch() {
    movement.clearError()
    setEditing(false)
    setOperation(undefined)
    if (page) refresh()
    else reloadRun()
  }
  async function enter() {
    if (!canManage || checking) return
    setChecking(true)
    if (await checkAction(action).catch(() => false)) {
      if (!controls) return manage()
      setEditing(true)
      if (mode === "rebalance") setTracking(true)
      setChecking(false)
    } else {
      setDenied(true)
      setChecking(false)
    }
  }
  return (
    <Page>
      <PageHeader
        actions={
          <>
            <Button variant="outline" disabled={checking || run.loading} onClick={refetch}>
              {t("Refresh")}
            </Button>
            {canManage && file && !showFile && !lock?.active && (
              <Button variant="outline" disabled={checking} onClick={() => setFileOpen(true)}>
                {t("Read config file")}
              </Button>
            )}
            {rebalance && (
              <Button disabled={checking} onClick={rebalance.confirm}>
                {rebalance.label}
              </Button>
            )}
            {canManage && !editing && allowNative && !showFile && (
              <Button disabled={checking} onClick={() => void enter()}>
                {t("Manage")}
              </Button>
            )}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t(titles[mode])}</h1>
        {!showControls && (
          <Badge variant="outline">
            {canManage && showFile
              ? lock?.pendingCommit
                ? t("Commit pending")
                : t("Server Config File")
              : t("Read only")}
          </Badge>
        )}
      </PageHeader>
      {movement.error && (
        <p role="alert" className="text-sm text-destructive">
          {movement.error}
        </p>
      )}
      {denied && <p role="alert">{t("Access Denied")}</p>}
      {canManage && page && file && showFile && (
        <FileExpansionPanel page={page} client={file} refresh={refresh} close={() => setFileOpen(false)} />
      )}
      <dl className="grid gap-4 border-y py-4 text-sm sm:grid-cols-3">
        {page && (
          <>
            <div>
              <dt className="mb-1 text-muted-foreground">{t("Maintenance")}</dt>
              <dd>
                <Maintenance page={page} />
              </dd>
            </div>
            <div>
              <dt className="mb-1 text-muted-foreground">{t("Decommission")}</dt>
              <dd>
                <SectionValue status={page.decommissionStatus} />
                {mode === "decommission" && records && reads.listDecommissions && (
                  <Button variant="link" size="sm" disabled={checking} onClick={() => setDetail({ records: true })}>
                    {t("Details")}
                  </Button>
                )}
              </dd>
            </div>
          </>
        )}
        <div>
          <dt className="mb-1 text-muted-foreground">{t("Rebalance")}</dt>
          <dd>
            {run.loading ? (
              <span role="status">{t("Loading…")}</span>
            ) : run.error ? (
              <Problem error={run.error} retry={reloadRun} />
            ) : (
              <RebalanceState status={direct ? undefined : page.rebalanceStatus} run={summary} />
            )}
            {showTask && !direct && (
              <Button variant="link" size="sm" disabled={checking} onClick={() => setTracking(true)}>
                {t("Details")}
              </Button>
            )}
          </dd>
        </div>
      </dl>
      {run.data?.operation && reads.rebalanceControls && (
        <p className="font-mono text-xs break-all">{run.data.operation}</p>
      )}
      {run.data && <RunDetails run={run.data} />}
      {detail && (
        <section className="min-w-0 space-y-3 text-sm" aria-label={t("Details")}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="min-w-0 font-medium break-all">
              {"pool" in detail ? detail.pool : t("Current Pool Decommission Status")}
            </h2>
            <Button variant="outline" size="sm" onClick={() => setDetail(undefined)}>
              {t("Close")}
            </Button>
          </div>
          {record.loading && <span role="status">{t("Loading…")}</span>}
          {!!record.error && <Problem error={record.error} retry={record.reload} />}
          {record.data &&
            ("decommissions" in record.data ? (
              <RecordDetails page={record.data} next={(token) => setDetail({ records: true, pageToken: token })} />
            ) : (
              <PoolFacts row={record.data} />
            ))}
        </section>
      )}
      {page && (
        <PoolRows
          page={page}
          showProgress={!direct}
          action={
            showControls && mode === "decommission"
              ? (name) => {
                  const command = movement.retirement(name)
                  return (
                    command && (
                      <Button
                        className="min-h-11 w-fit max-w-full whitespace-normal sm:min-h-0"
                        size="sm"
                        variant="outline"
                        disabled={checking}
                        onClick={command.confirm}
                      >
                        {command.label}
                      </Button>
                    )
                  )
                }
              : undefined
          }
          onDetails={reads.getPool && !checking ? (pool) => setDetail({ pool }) : undefined}
        />
      )}
      {!checking && children}
      {offerExpansionHelp && <EnterpriseSupportPrompt source="expand" />}
    </Page>
  )
}

function RecordDetails({ page, next }: { page: ListDecommissionsResponse; next: (token: string) => void }) {
  const { t } = useTranslation()
  const token = page.nextPageToken
  return (
    <>
      {page.decommissions.length === 0 && <p>{t("No Data")}</p>}
      {page.decommissions.map((record) => (
        <div key={record.name} className="space-y-1">
          <code className="text-xs break-all">{record.name}</code>
          {record.pools.map((pool) => (
            <p key={pool} className="font-mono text-xs break-all">
              {pool}
            </p>
          ))}
          <Retirement record={record} />
        </div>
      ))}
      {token && (
        <Button variant="outline" onClick={() => next(token)}>
          {t("Next Page")}
        </Button>
      )}
    </>
  )
}
