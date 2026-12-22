import assert from "node:assert/strict"
import test from "node:test"
import { deriveRebalanceDisplayState, normalizePoolsOverview, normalizeRebalanceStatus } from "@/lib/pool-operations"
import { formatQuotaUsageDisplay } from "@/lib/bucket-quota-display"
import { ApiClient } from "@/lib/api-client"

const simpleFormatBytes = (bytes?: number | null) => {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "-"
  if (bytes === 0) return "0 B"
  return `${bytes} B`
}

test("reports a drained or empty pool (usedSize=0, currentSize=totalSize) as 0% used instead of 100% full", () => {
  // Exact Rust `AdminPoolStatus` wire shape after pool decommission drains all objects:
  // `total_size` = capacity, `current_size` = free bytes (= total_size), `used_size` = 0, `used` = 0.
  const overview = normalizePoolsOverview({
    pools: [
      {
        id: 0,
        cmdline: "http://node{1...4}:9000/data/rustfs{1...4}",
        totalSize: 1099511627776,
        currentSize: 1099511627776,
        usedSize: 0,
        used: 0,
        status: "Decommissioned",
        decommissionStatus: "Complete",
        rebalanceStatus: "Inactive",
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
        status: "Active",
        decommissionStatus: "None",
        rebalanceStatus: "Inactive",
      },
    ],
  })

  const drained = overview.pools[0]!
  assert.equal(drained.used, 0)
  assert.equal(drained.available, 1099511627776)
  assert.equal(drained.usagePercent, 0)

  const active = overview.pools[1]!
  assert.equal(active.used, 549755813888)
  assert.equal(active.available, 549755813888)
  assert.equal(active.usagePercent, 50)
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

test("preserves stopping state and per-pool lastError from RebalanceAdminStatus wire payloads", () => {
  // Exact Rust `RebalanceAdminStatus` JSON emitted while stop is in flight:
  // pool.status is still "Active", pool.stopping is true, and stopPropagation.pendingTerminalReload is true.
  const stoppingStatus = normalizeRebalanceStatus({
    id: "4d7f3e40-8b4d-4d67-9c12-123456789abc",
    pools: [
      {
        id: 0,
        status: "Active",
        stopping: true,
        used: 0.42,
        lastError: null,
        cleanupWarnings: { count: 0 },
        progress: { bytes: 4096, objects: 4, versions: 4, eta: 10, elapsed: 5 },
      },
      {
        id: 1,
        status: "",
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
  assert.equal(deriveRebalanceDisplayState(stoppingStatus, "supported"), "stopping")

  // Exact Rust `RebalanceAdminStatus` JSON when a pool worker records `lastError` without top-level `message`:
  const failedPoolStatus = normalizeRebalanceStatus({
    id: "4d7f3e40-8b4d-4d67-9c12-123456789def",
    pools: [
      {
        id: 0,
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

  assert.equal(failedPoolStatus.message, "quorum write failed on target pool 1")
  assert.equal(deriveRebalanceDisplayState(failedPoolStatus, "supported"), "failed")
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
