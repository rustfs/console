import {
  adminV5,
  type GetOperationResponse,
  type GetRebalanceResponse,
  type ListPoolsResponse,
  type CreateDecommissionResponse,
} from "./admin-v5-contract"
import { poolId, readDecommissions, readRebalance } from "./admin-pools"
import { canManageDecommission, canStartPoolMovement } from "./admin-pool-expansion"
import { validEtag } from "./admin-values"
import { randomUUID } from "./functions"

const rebalance = ["GetRebalance", "StartRebalance", "GetOperation", "CancelOperation"] as const
const retirement = ["ListPools", "CreateDecommission", "CancelDecommission", "ClearDecommission"] as const
export function poolMovementMethods(configured: string[]) {
  return [rebalance, retirement].flatMap((group) =>
    group.every((name) => configured.includes(name)) ? [...group] : [],
  )
}

type Method = (typeof rebalance)[number] | (typeof retirement)[number]
type Action = "create" | "cancel" | "clear"
type Send = (
  route: (typeof adminV5)[Method],
  options: { body?: string; id?: string; query?: URLSearchParams; scope: AbortSignal },
) => Promise<unknown>

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Cluster state changed. Review the configuration again.")
}

function operationId(name: string | undefined) {
  check(
    typeof name === "string" &&
      /^operations\/rebalance-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(name),
  )
  return name.slice("operations/".length)
}

function empty(value: unknown) {
  check(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
}

function operation(value: GetOperationResponse, expected?: string) {
  operationId(value?.name)
  check(!expected || value.name === expected)
  const meta = value.metadata
  check(meta?.target === "rebalance" && typeof meta.pendingTerminalReload === "boolean" && Array.isArray(meta.pools))
  const states = {
    RUNNING: "RUNNING",
    STOPPING: "STOPPING",
    CANCELLED: "STOPPED",
    SUCCEEDED: "COMPLETED",
    FAILED: "FAILED",
    UNKNOWN: "UNKNOWN",
  } as const
  check(Object.hasOwn(states, meta.state))
  const state = states[meta.state as keyof typeof states]
  check(value.done === (state === "STOPPED" || state === "COMPLETED" || state === "FAILED"))
  check(meta.cancelable === (state === "RUNNING"))
  if (state === "COMPLETED") {
    const result = readRebalance(value.response as GetRebalanceResponse)
    check(result.operation === value.name && result.state === state && value.error === undefined)
    return result
  }
  check(value.response === undefined && (value.done ? Number.isInteger(value.error?.code) : value.error === undefined))
  return readRebalance({
    name: "rebalance",
    state,
    operation: value.name,
    pools: meta.pools,
    pendingTerminalReload: meta.pendingTerminalReload,
  })
}

export function retirementAction(page: ListPoolsResponse, pool: string): Action | undefined {
  if (
    page.maintenanceStatus?.state !== "AVAILABLE" ||
    page.maintenanceStatus.stale ||
    !page.maintenance ||
    page.maintenance.active ||
    page.maintenance.pendingCommit ||
    page.decommissionStatus?.state !== "AVAILABLE" ||
    page.decommissionStatus.stale ||
    !validEtag(page.snapshotEtag)
  )
    return
  const row = page.pools.find((row) => row.name === pool)
  if (!row) return
  const job = row.decommission
  if (job) {
    if (job.pools.length !== 1 || job.pools[0] !== pool || !validEtag(job.etag)) return
    if (job.progress.state === "QUEUED" || job.progress.state === "RUNNING") return "cancel"
    if ((job.progress.state === "FAILED" || job.progress.state === "CANCELLED") && canManageDecommission(page))
      return "clear"
    return
  }
  if (
    row.state === "CONFIGURED" &&
    canStartPoolMovement(page) &&
    (page.nextPageToken ||
      page.pools.some((other) => other.name !== pool && other.state === "CONFIGURED" && !other.decommission))
  )
    return "create"
}

export function poolMovement(
  available: (method: Method) => boolean,
  supports: (method: Method, view?: string) => Promise<boolean>,
  send: Send,
  session: AbortSignal,
) {
  async function scopeFor(methods: readonly Method[], signal: AbortSignal) {
    const scope = AbortSignal.any([session, signal])
    scope.throwIfAborted()
    const enabled = await Promise.all(
      methods.map((method) => supports(method, method === "ListPools" ? "OPERATIONS" : undefined)),
    )
    check(enabled.every(Boolean))
    scope.throwIfAborted()
    return scope
  }
  const rebalanceControls = rebalance.every(available)
    ? {
        async start(signal: AbortSignal) {
          const scope = await scopeFor(rebalance, signal)
          const value = await send(adminV5.StartRebalance, { body: JSON.stringify({ requestId: randomUUID() }), scope })
          return operation(value as GetOperationResponse).operation!
        },
        async read(name: string, signal: AbortSignal) {
          const id = operationId(name)
          const scope = await scopeFor(["GetOperation"], signal)
          const run = operation((await send(adminV5.GetOperation, { id, scope })) as GetOperationResponse, name)
          if (run.state !== "STOPPING" && !run.pendingTerminalReload) return run
          // Propagation details live on the current run. Never attach a successor's state to this receipt.
          const current = readRebalance(
            (await send(adminV5.GetRebalance, {
              scope: await scopeFor(["GetRebalance"], signal),
            })) as GetRebalanceResponse,
          )
          check(current.operation === name)
          return current
        },
        async cancel(run: GetRebalanceResponse, signal: AbortSignal) {
          const id = operationId(run.operation)
          check(run.state === "RUNNING" && !run.pendingTerminalReload)
          const scope = await scopeFor(rebalance, signal)
          empty(await send(adminV5.CancelOperation, { id, scope, body: JSON.stringify({ requestId: randomUUID() }) }))
        },
      }
    : undefined
  const decommissionControls = retirement.every(available)
    ? {
        async submit(action: Action, page: ListPoolsResponse, pool: string, signal: AbortSignal) {
          poolId(pool)
          check(retirementAction(page, pool) === action)
          const selected = page.pools.find((row) => row.name === pool)?.decommission
          const requestId = randomUUID()
          const scope = await scopeFor(retirement, signal)
          let value: unknown
          if (action === "create") {
            value = await send(adminV5.CreateDecommission, {
              scope,
              query: new URLSearchParams({ requestId }),
              body: JSON.stringify({ pools: [pool], etag: page.snapshotEtag }),
            })
          } else {
            check(selected && /^decommissions\/[0-9a-f]{64}$/.test(selected.name))
            const id = selected.name.slice("decommissions/".length)
            const body = JSON.stringify({ etag: selected.etag, requestId })
            if (action === "clear") return empty(await send(adminV5.ClearDecommission, { id, body, scope }))
            value = await send(adminV5.CancelDecommission, { id, body, scope })
          }
          const record = value as CreateDecommissionResponse
          readDecommissions({ pageSize: 1, pool }, { decommissions: [record] })
          check(
            record.pools.length === 1 &&
              (!selected || (record.name === selected.name && record.progress.state === "CANCELLED")),
          )
        },
      }
    : undefined
  return { rebalanceControls, decommissionControls }
}
