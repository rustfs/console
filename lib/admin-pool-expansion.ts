import { randomUUID } from "./functions"
import { sameVolumes } from "./pool-expansion"
import { readMaintenance, type PoolPage } from "./admin-pools"
import { listingTimestamp, validEtag } from "./admin-values"
import type {
  CheckPoolConfigRequest,
  CheckPoolConfigResponse as Report,
  EnterPoolMaintenanceRequest,
  ExitPoolMaintenanceRequest,
  GetOperationResponse as Operation,
  GetPoolMaintenanceResponse as Window,
  ListPoolsResponse as Page,
  PreflightPoolReloadRequest,
  ReloadPoolsRequest,
} from "./admin-v5-contract"

export const fileActions = [
  "EnterPoolMaintenance",
  "ExitPoolMaintenance",
  "CheckPoolConfig",
  "PreflightPoolReload",
  "ReloadPools",
] as const

interface Actions {
  list(page: PoolPage, signal: AbortSignal): Promise<Page>
  enter(request: EnterPoolMaintenanceRequest, signal: AbortSignal): Promise<Window>
  exit(request: ExitPoolMaintenanceRequest, signal: AbortSignal): Promise<Window>
  check(config: CheckPoolConfigRequest["config"], signal: AbortSignal): Promise<Report>
  preflight(request: PreflightPoolReloadRequest, signal: AbortSignal): Promise<Report>
  reload(request: ReloadPoolsRequest, signal: AbortSignal): Promise<Operation>
  read(id: string, signal: AbortSignal): Promise<Operation>
}

function expect(ok: unknown): asserts ok {
  if (!ok) throw new Error("Cluster state changed. Review the configuration again.")
}

function current(page: Page) {
  const window = page.maintenance
  expect(page.maintenanceStatus?.state === "AVAILABLE" && !page.maintenanceStatus.stale && window)
  expect(validEtag(page.snapshotEtag) && page.pools.length)
  expect(!window.pendingCommit || window.active)
  return window
}

export function canStartPoolMovement(page: Page) {
  return movementReady(page, false)
}

export function canManageDecommission(page: Page) {
  return movementReady(page, true)
}

function movementReady(page: Page, allowCleanup: boolean) {
  const { decommissionStatus, rebalanceStatus, rebalance } = page
  if (decommissionStatus?.state !== "AVAILABLE" || decommissionStatus.stale || rebalanceStatus?.stale) return false
  // Decommission is independent of Rebalance. The server checks movement under the maintenance lock
  // even for operators who cannot read the run. A failed sample is not an authorization decision.
  if (
    rebalanceStatus?.state !== "PERMISSION_DENIED" &&
    (rebalanceStatus?.state !== "AVAILABLE" ||
      !rebalance ||
      rebalance.pendingTerminalReload ||
      ["UNKNOWN", "RUNNING", "STOPPING"].includes(rebalance.state))
  )
    return false
  return page.pools.every((pool) => {
    const state = pool.decommission?.progress.state
    // A failed or cancelled retirement blocks new movement until its record is cleared.
    const clearable = allowCleanup && (state === "FAILED" || state === "CANCELLED")
    return (
      !["UNKNOWN", "DECOMMISSIONING"].includes(pool.state) &&
      (pool.state !== "BLOCKED" || clearable) &&
      state !== "QUEUED" &&
      state !== "RUNNING" &&
      !["UNKNOWN", "RUNNING", "STOPPING"].includes(pool.rebalanceProgress?.state ?? "")
    )
  })
}

function validation(page: Page, value: Report, preflight = false) {
  expect(typeof value?.valid === "boolean" && value.etag === page.snapshotEtag && Array.isArray(value.issues))
  if (!preflight || !value.valid) expect(value.planId === undefined && value.expireTime === undefined)
  for (const findings of [value.issues, value.warnings ?? [], value.changes ?? []]) {
    expect(Array.isArray(findings))
    for (const item of findings) {
      expect(typeof item?.field === "string" && typeof item.reason === "string" && item.reason)
      expect(item.message === undefined || typeof item.message === "string")
    }
  }
  if (value.candidateVolumes !== undefined)
    expect(Array.isArray(value.candidateVolumes) && value.candidateVolumes.every((v) => typeof v === "string" && v))
  if (value.valid) {
    expect(!value.issues.length && value.candidateVolumes?.length)
    if (preflight) {
      expect(typeof value.planId === "string" && value.planId && listingTimestamp(value.expireTime))
      expect(Date.parse(value.expireTime!) > Date.now())
    }
  }
  return value
}

export function expandsPools(report?: Report) {
  return !!(report?.valid && report.changes?.length && report.changes.every((c) => c.reason === "ADD_POOL"))
}

const prefix = "operations/reload-pools-"
function reloadState(requestId: string, result: Operation) {
  expect(result?.name === prefix + requestId && result.metadata?.target === "storage")
  if (result.done === false) {
    expect(result.metadata.state === "RUNNING" && !result.error && !result.response)
    return "pending" as const
  }
  expect(result.done === true)
  if (result.error) {
    expect(result.metadata.state === "FAILED" && !result.response)
    return "failed" as const
  }
  const storage = result.response
  expect(result.metadata.state === "SUCCEEDED" && storage && "name" in storage && storage.name === "storage")
  expect("totalSets" in storage && Array.isArray(storage.totalSets) && storage.totalSets.length)
  expect(Array.isArray(storage.totalDrivesPerSet) && storage.totalDrivesPerSet.length === storage.totalSets.length)
  expect([...storage.totalSets, ...storage.totalDrivesPerSet].every((n) => Number.isSafeInteger(n) && n > 0))
  return "succeeded" as const
}

// An OPERATIONS snapshot and the maintenance lock have separate revisions.
export function fileExpansion(actions: Actions) {
  let enteredId: string | undefined
  // Only this client may use a plan it obtained for this exact lock and candidate.
  type Config = CheckPoolConfigRequest["config"]
  const candidates = new WeakMap<Report, { binding: string; config: Config }>()
  function remember(page: Page, report: Report, config: Config) {
    candidates.set(report, { binding: binding(page, report), config })
    return report
  }
  function consume(page: Page, report: Report) {
    const candidate = candidates.get(report)
    expect(candidate && candidate.binding === binding(page, report))
    candidates.delete(report)
    return candidate.config
  }
  function owns(window: Window): window is Window & { maintenanceId: string } {
    return (
      window.active &&
      window.mode === "EXPAND" &&
      window.pools.length > 0 &&
      typeof window.maintenanceId === "string" &&
      /^[a-f0-9]{64}$/.test(window.maintenanceId) &&
      (window.controlProtocol === "V5" ||
        (window.controlProtocol === undefined &&
          !window.pendingCommit &&
          !!enteredId &&
          window.maintenanceId === enteredId))
    )
  }

  function active(page: Page) {
    const window = current(page)
    expect(owns(window) && !window.pendingCommit)
    return window.maintenanceId
  }

  function binding(page: Page, report: Report) {
    return JSON.stringify([active(page), current(page).etag, page.snapshotEtag, report])
  }

  async function verify(page: Page, signal: AbortSignal, requireIdle = false) {
    if (requireIdle) expect(canStartPoolMovement(page))
    const before = current(page)
    const pools = new Set<string>()
    const tokens = new Set<string>()
    let pageToken: string | undefined
    do {
      const next = await actions.list({ pageSize: 50, pageToken, snapshotEtag: page.snapshotEtag }, signal)
      const after = current(next)
      if (requireIdle) expect(canStartPoolMovement(next))
      expect(next.snapshotEtag === page.snapshotEtag && after.etag === before.etag)
      expect(
        before.maintenanceId === after.maintenanceId &&
          before.active === after.active &&
          before.pendingCommit === after.pendingCommit,
      )
      expect(before.controlProtocol === after.controlProtocol && before.mode === after.mode)
      expect(sameVolumes(before.pools, after.pools))
      if (before.pendingCommit)
        expect(
          before.operation === after.operation && before.planId === after.planId && before.planEtag === after.planEtag,
        )
      for (const { name } of next.pools) {
        expect(!pools.has(name))
        pools.add(name)
      }
      pageToken = next.nextPageToken
      if (pageToken) {
        expect(!tokens.has(pageToken))
        tokens.add(pageToken)
      }
    } while (requireIdle && pageToken)
    return [...pools]
  }

  function operation(body: ReloadPoolsRequest, expireTime?: string) {
    const { requestId } = body
    let sent = false
    return {
      name: prefix + requestId,
      async submit(signal: AbortSignal) {
        expect(!sent && (!expireTime || Date.parse(expireTime) > Date.now()))
        sent = true
        return reloadState(requestId, await actions.reload(body, signal))
      },
      async status(signal: AbortSignal) {
        return reloadState(requestId, await actions.read("reload-pools-" + requestId, signal))
      },
    }
  }

  async function check(page: Page, signal: AbortSignal, volumes?: string[]) {
    active(page)
    let config: Config = { source: "FILE" }
    if (volumes !== undefined) {
      const geometry = page.pools[0]
      expect(geometry && volumes.length > 0 && volumes.every((entry) => entry && !/\s/.test(entry)))
      const { stripeWidth, standardParity, rrsParity } = geometry
      config = {
        source: "INLINE",
        pools: volumes.map((volume) => ({ endpoints: [volume], stripeWidth, standardParity, rrsParity })),
      }
    }
    const report = validation(page, await actions.check(config, signal))
    return remember(page, report, config)
  }

  return {
    owns,
    async enter(page: Page, reason: string, signal: AbortSignal) {
      const window = current(page)
      expect(!window.active && !window.pendingCommit && reason.trim())
      const pools = await verify(page, signal, true)
      const result = readMaintenance(
        await actions.enter(
          {
            pools,
            etag: window.etag,
            mode: "EXPAND",
            reason: reason.trim(),
            requestId: randomUUID(),
          },
          signal,
        ),
      )
      expect(result.active && result.mode === "EXPAND" && result.controlProtocol !== "V3" && !result.pendingCommit)
      expect(result.pools.length === pools.length && result.pools.every((id) => pools.includes(id)))
      expect(result.maintenanceId && /^[a-f0-9]{64}$/.test(result.maintenanceId))
      enteredId = result.maintenanceId
      return result.maintenanceId
    },
    check,
    async preflight(page: Page, checked: Report, signal: AbortSignal) {
      const maintenanceId = active(page)
      expect(expandsPools(checked) && checked.etag === page.snapshotEtag)
      const config = consume(page, checked)
      const result = validation(
        page,
        await actions.preflight(
          {
            config,
            etag: page.snapshotEtag!,
            maintenanceId,
          },
          signal,
        ),
        true,
      )
      if (result.valid) {
        expect(expandsPools(result) && sameVolumes(result.candidateVolumes!, checked.candidateVolumes!))
        remember(page, result, config)
      }
      return result
    },
    async prepare(page: Page, plan: Report, signal: AbortSignal) {
      const maintenanceId = active(page)
      expect(expandsPools(validation(page, plan, true)))
      const config = consume(page, plan)
      await verify(page, signal, true)
      const candidate = validation(page, await actions.check(config, signal))
      expect(expandsPools(candidate) && sameVolumes(candidate.candidateVolumes!, plan.candidateVolumes!))
      expect(Date.parse(plan.expireTime!) > Date.now())
      return operation(
        { maintenanceId, planId: plan.planId!, etag: plan.etag!, requestId: randomUUID() },
        plan.expireTime,
      )
    },
    async recover(page: Page, signal: AbortSignal) {
      const window = current(page)
      expect(window.active && window.controlProtocol === "V5" && window.mode === "EXPAND" && window.pendingCommit)
      const { maintenanceId, planId, planEtag, operation: name } = window
      expect(
        maintenanceId &&
          /^[a-f0-9]{64}$/.test(maintenanceId) &&
          typeof planId === "string" &&
          planId &&
          validEtag(planEtag),
      )
      expect(typeof name === "string" && name.startsWith(prefix))
      const requestId = name.slice(prefix.length)
      expect(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(requestId))
      await verify(page, signal)
      return operation({ maintenanceId, planId, etag: planEtag, requestId })
    },
    async exit(page: Page, signal: AbortSignal) {
      const maintenanceId = active(page)
      await verify(page, signal)
      const result = readMaintenance(
        await actions.exit({ maintenanceId, etag: page.maintenance!.etag, requestId: randomUUID() }, signal),
      )
      expect(!result.active && !result.pendingCommit)
      enteredId = undefined
    },
  }
}

export type FileExpansion = ReturnType<typeof fileExpansion>
export type PoolReload = Awaited<ReturnType<FileExpansion["prepare"]>>
