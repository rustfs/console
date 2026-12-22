import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { act, createElement, useEffect } from "react"
import { createRoot } from "react-dom/client"
import { Window as HappyWindow } from "happy-dom"
import ts from "typescript"
import { deriveRebalanceDisplayState, normalizePoolsOverview, normalizeRebalanceStatus } from "@/lib/pool-operations"
import { formatQuotaUsageDisplay } from "@/lib/bucket-quota-display"
import { ApiClient } from "@/lib/api-client"
import type {
  hasStatusBody as HasStatusBody,
  usePoolOperations as UsePoolOperations,
} from "@/hooks/use-pool-operations"

const simpleFormatBytes = (bytes?: number | null) => {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "-"
  if (bytes === 0) return "0 B"
  return `${bytes} B`
}

const poolOpsApiKey = Symbol.for("wire-contract-stability-use-api")

function loadUsePoolOperationsModule() {
  const source = ts.transpileModule(
    readFileSync(new URL("../../hooks/use-pool-operations.ts", import.meta.url), "utf8"),
    {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    },
  ).outputText
  const apiStub = `data:text/javascript,${encodeURIComponent(
    `export function useApi() { return globalThis[Symbol.for("wire-contract-stability-use-api")] }`,
  )}`
  const poolOpsUrl = new URL("../../lib/pool-operations.ts", import.meta.url).href
  const rewritten = source.replace(/from "([^"]+)"/g, (_match, specifier: string) => {
    if (specifier === "@/contexts/api-context") return `from "${apiStub}"`
    if (specifier === "@/lib/pool-operations") return `from "${poolOpsUrl}"`
    return `from "${import.meta.resolve(specifier)}"`
  })
  return import(`data:text/javascript,${encodeURIComponent(rewritten)}`) as Promise<{
    hasStatusBody: typeof HasStatusBody
    usePoolOperations: typeof UsePoolOperations
  }>
}

test("reports a drained or empty pool (usedSize=0, currentSize=totalSize) as 0% used instead of 100% full", () => {
  // Exact Rust `DefaultAdminUsecase::pool_list_item_from_status` (`AdminPoolStatus`) wire shape:
  // lowercase `status: "decommissioned"`, `decommissionStatus: "complete"`, `rebalanceStatus: "none"`.
  const overview = normalizePoolsOverview({
    pools: [
      {
        id: 0,
        cmdline: "http://node{1...4}:9000/data/rustfs{1...4}",
        totalSize: 1099511627776,
        currentSize: 1099511627776,
        usedSize: 0,
        used: 0,
        status: "decommissioned",
        decommissionStatus: "complete",
        rebalanceStatus: "none",
        decommissionInfo: {
          totalSize: 1099511627776,
          currentSize: 1099511627776,
          startSize: 549755813888,
          complete: true,
        },
      },
      {
        id: 1,
        cmdline: "http://node{5...8}:9000/data/rustfs{1...4}",
        totalSize: 1099511627776,
        currentSize: 549755813888,
        usedSize: 549755813888,
        used: 0.5,
        status: "active",
        decommissionStatus: "none",
        rebalanceStatus: "none",
      },
    ],
  })

  const drained = overview.pools[0]!
  assert.equal(drained.used, 0)
  assert.equal(drained.available, 1099511627776)
  assert.equal(drained.usagePercent, 0)
  assert.equal(drained.status, "decommissioned")
  assert.equal(drained.decommissionStatus, "complete")

  const active = overview.pools[1]!
  assert.equal(active.used, 549755813888)
  assert.equal(active.available, 549755813888)
  assert.equal(active.usagePercent, 50)
  assert.equal(active.status, "active")
})

test("preserves legacy decommissionInfo.currentSize fallback only when both usedSize and used are omitted", () => {
  const overview = normalizePoolsOverview({
    pools: [
      {
        id: 0,
        decommissionInfo: {
          totalSize: 1000,
          currentSize: 250,
        },
      },
    ],
  })

  assert.equal(overview.pools[0]!.used, 250)
  assert.equal(overview.pools[0]!.available, 750)
  assert.equal(overview.pools[0]!.usagePercent, 25)
})

test("preserves stopping state and surfaces only failed-pool lastError without masking by internal notes", () => {
  // Exact Rust `RebalanceAdminStatus` JSON emitted while stop is in flight (`RebalStatus`: "Started" | "None"):
  const stoppingStatus = normalizeRebalanceStatus({
    id: "4d7f3e40-8b4d-4d67-9c12-123456789abc",
    pools: [
      {
        id: 0,
        status: "Started",
        stopping: true,
        used: 0.42,
        lastError: "deferred transient rebalance entry failure: hot-bucket/key-1",
        cleanupWarnings: { count: 0 },
        progress: { bytes: 4096, objects: 4, versions: 4, eta: 10, elapsed: 5 },
      },
      {
        id: 1,
        status: "None",
        stopping: false,
        used: 0.18,
        lastError: null,
        cleanupWarnings: { count: 0 },
        progress: null,
      },
    ],
    stoppedAt: null,
    stopPropagation: {
      pendingTerminalReload: true,
      failedPeers: [],
      terminalReloadFailedPeers: [],
    },
  })

  assert.equal(stoppingStatus.pools[0]!.rebalanceStatus, "stopping")
  assert.equal(stoppingStatus.status, "stopping")
  assert.equal(stoppingStatus.message, undefined)
  assert.equal(deriveRebalanceDisplayState(stoppingStatus, "supported"), "stopping")

  // Multi-pool cluster where Pool 0 has an internal deferred note on "Started", Pool 1 has raw JSON
  // stop-propagation note on "Stopped", and Pool 2 actually failed with `RebalStatus::Failed`:
  // non-failing pools must never mask Pool 2's actionable failure message.
  const multiPoolFailed = normalizeRebalanceStatus({
    id: "4d7f3e40-8b4d-4d67-9c12-123456789def",
    pools: [
      {
        id: 0,
        status: "Started",
        stopping: false,
        used: 0.4,
        lastError: "deferred rebalance source cleanup conflict: archive/obj-9",
        cleanupWarnings: { count: 1 },
        progress: { bytes: 1024, objects: 1, versions: 1, eta: 5, elapsed: 2 },
      },
      {
        id: 1,
        status: "Stopped",
        stopping: false,
        used: 0.3,
        lastError: 'rebalance stop propagation incomplete: {"failed_peers":["node2:9000"]}',
        cleanupWarnings: { count: 0 },
        progress: null,
      },
      {
        id: 2,
        status: "Failed",
        stopping: false,
        used: 0.5,
        lastError: "quorum write failed on target pool 1",
        cleanupWarnings: { count: 0 },
        progress: null,
      },
    ],
    stoppedAt: null,
    stopPropagation: {
      pendingTerminalReload: false,
      failedPeers: [],
      terminalReloadFailedPeers: [],
    },
  })

  assert.equal(multiPoolFailed.pools[0]!.rebalanceStatus, "Started")
  assert.equal(multiPoolFailed.pools[1]!.rebalanceStatus, "Stopped")
  assert.equal(multiPoolFailed.pools[2]!.rebalanceStatus, "Failed")
  assert.equal(multiPoolFailed.message, "quorum write failed on target pool 1")
  assert.equal(deriveRebalanceDisplayState(multiPoolFailed, "supported"), "failed")

  // Even when a legacy payload omits `status`, internal deferred / stop-propagation notes must not
  // misclassify the pool as failed.
  const internalNoteWithoutStatus = normalizeRebalanceStatus({
    id: "4d7f3e40-8b4d-4d67-9c12-123456789000",
    pools: [
      {
        id: 0,
        status: "",
        stopping: false,
        used: 0.25,
        lastError: "deferred transient rebalance entry failure: bucket/key",
        cleanupWarnings: { count: 0 },
        progress: null,
      },
    ],
  })
  assert.equal(internalNoteWithoutStatus.pools[0]!.rebalanceStatus, "")
  assert.equal(internalNoteWithoutStatus.message, undefined)
})

test("returns null from pool control mutations on empty-body 200 OK while normalizing populated status payloads", async () => {
  const { hasStatusBody, usePoolOperations } = await loadUsePoolOperationsModule()

  assert.equal(hasStatusBody(null), false)
  assert.equal(hasStatusBody(undefined), false)
  assert.equal(hasStatusBody(""), false)
  assert.equal(hasStatusBody({}), false)
  assert.equal(hasStatusBody([]), false)
  assert.equal(hasStatusBody({ status: "Stopped" }), true)

  let nextResponseFactory: () => Response = () => new Response(null, { status: 200 })
  const client = new ApiClient({
    fetch: async () => nextResponseFactory(),
  } as never)
  ;(globalThis as Record<symbol, unknown>)[poolOpsApiKey] = client

  const win = new HappyWindow()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevAct = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT
  globalThis.document = win.document as unknown as Document
  globalThis.window = win as unknown as Window & typeof globalThis
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

  const opsRef: { current: ReturnType<typeof UsePoolOperations> | null } = { current: null }
  function Harness() {
    const current = usePoolOperations()
    useEffect(() => {
      opsRef.current = current
    }, [current])
    return null
  }

  const container = win.document.createElement("div")
  const root = createRoot(container as unknown as Element)
  try {
    await act(async () => {
      root.render(createElement(Harness))
    })
    const ops = opsRef.current
    assert.ok(ops, "usePoolOperations hook should mount")

    // Empty-body 200 OK responses from Rust POST endpoints must resolve to `null` so callers keep live progress.
    assert.equal(await ops.stopRebalance(), null)
    assert.equal(await ops.startDecommission("0"), null)
    assert.equal(await ops.cancelDecommission("0"), null)
    assert.equal(await ops.clearDecommission("0"), null)

    // Non-empty JSON status bodies still normalize cleanly.
    nextResponseFactory = () =>
      new Response(
        JSON.stringify({
          id: "rebal-1",
          pools: [{ id: 0, status: "Stopped", stopping: false, used: 0.2 }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )
    const stopped = await ops.stopRebalance()
    assert.ok(stopped)
    assert.equal(stopped!.id, "rebal-1")
    assert.equal(stopped!.pools[0]!.rebalanceStatus, "Stopped")
  } finally {
    await act(async () => {
      root.unmount()
    })
    delete (globalThis as Record<symbol, unknown>)[poolOpsApiKey]
    globalThis.document = prevDoc
    globalThis.window = prevWin
    ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevAct
  }
})

test("distinguishes unknown quota usage (size: null) from confirmed zero (size: 0)", () => {
  // Unmeasured hot bucket with 10 GiB quota: Rust `GET /quota/{bucket}` returns `size: null`.
  assert.equal(formatQuotaUsageDisplay(null, 10_737_418_240, simpleFormatBytes), "-")
  assert.equal(formatQuotaUsageDisplay(undefined, 10_737_418_240, simpleFormatBytes), "-")

  // Confirmed empty bucket with 10 GiB quota: `size: 0` renders explicit `0 B (0.0%)`.
  assert.equal(formatQuotaUsageDisplay(0, 10_737_418_240, simpleFormatBytes), "0 B (0.0%)")
  assert.equal(formatQuotaUsageDisplay(5_368_709_120, 10_737_418_240, simpleFormatBytes), "5368709120 B (50.0%)")
})

test("bypasses in-flight GET deduplication when dedupe: false is specified (preventing stale pre-mutation accountinfo)", async () => {
  let callCount = 0
  const resolvers: Array<(payload: Record<string, unknown>) => void> = []
  const fakeApi = {
    fetch: async () => {
      callCount += 1
      const seq = callCount
      const payload = await new Promise<Record<string, unknown>>((resolve) => {
        resolvers.push(resolve)
      })
      return new Response(JSON.stringify({ seq, ...payload }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    },
  }
  const client = new ApiClient(fakeApi as never)

  // Default GET requests share an in-flight promise; explicit `dedupe: false` forces a fresh network read.
  const backgroundPoll = client.get("/accountinfo?view=snapshot", { suppress403Redirect: true })
  const postMutationRefresh = client.get("/accountinfo?view=snapshot", {
    suppress403Redirect: true,
    dedupe: false,
  })

  assert.equal(callCount, 2, "dedupe: false must issue a fresh GET instead of reusing pre-mutation poll")
  resolvers[1]!({ buckets: [{ name: "fresh-after-create" }] })
  resolvers[0]!({ buckets: [] })

  const fresh = (await postMutationRefresh) as { seq: number; buckets: Array<{ name: string }> }
  const stale = (await backgroundPoll) as { seq: number; buckets: Array<{ name: string }> }
  assert.equal(fresh.seq, 2)
  assert.deepEqual(fresh.buckets, [{ name: "fresh-after-create" }])
  assert.equal(stale.seq, 1)
})
