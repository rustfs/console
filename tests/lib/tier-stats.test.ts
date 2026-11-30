import test from "node:test"
import assert from "node:assert/strict"
import { findTierStatsEntry, parseTierStatsResponse } from "../../lib/tier-stats"

test("parseTierStatsResponse parses v2 accounted inventory and rolling 24h transitions", () => {
  const snapshot = parseTierStatsResponse({
    contractVersion: 2,
    inventory: {
      status: "accounted",
      updatedAt: "2026-11-30T06:00:00Z",
    },
    activity: {
      status: "complete",
      nodesReporting: 4,
      nodesExpected: 4,
      unavailableNodes: [],
    },
    tiers: [
      {
        name: "COLD",
        type: "s3",
        inventory: { totalSize: 4096, numObjects: 5, numVersions: 7 },
        transitionsLast24h: { totalSize: 1024, numObjects: 2, numVersions: 3 },
        transitionsUpdatedAt: "2026-11-30T06:00:00Z",
      },
    ],
  })

  assert.ok(snapshot)
  assert.equal(snapshot.contractVersion, 2)
  assert.equal(snapshot.inventory.status, "accounted")
  assert.equal(snapshot.activity?.status, "complete")

  const entry = findTierStatsEntry(snapshot, "cold")
  assert.deepEqual(entry?.inventory, { totalSize: 4096, numObjects: 5, numVersions: 7 })
  assert.deepEqual(entry?.transitionsLast24h, { totalSize: 1024, numObjects: 2, numVersions: 3 })
})

test("parseTierStatsResponse omits inventory when status is not-accounted and keeps partial activity", () => {
  const snapshot = parseTierStatsResponse({
    contractVersion: 2,
    inventory: {
      status: "not-accounted",
      detail: "the persisted usage snapshot carries no per-tier accounting",
    },
    activity: {
      status: "partial",
      nodesReporting: 2,
      nodesExpected: 3,
      unavailableNodes: ["node-3:9000"],
    },
    tiers: [
      {
        name: "COLD",
        type: "s3",
        inventory: { totalSize: 999, numObjects: 1, numVersions: 1 },
        transitionsLast24h: { totalSize: 512, numObjects: 1, numVersions: 1 },
      },
    ],
  })

  assert.ok(snapshot)
  assert.equal(snapshot.inventory.status, "not-accounted")
  assert.equal(snapshot.activity?.status, "partial")
  assert.deepEqual(snapshot.activity?.unavailableNodes, ["node-3:9000"])

  const entry = findTierStatsEntry(snapshot, "COLD")
  assert.equal(entry?.inventory, undefined)
  assert.deepEqual(entry?.transitionsLast24h, { totalSize: 512, numObjects: 1, numVersions: 1 })
})

test("parseTierStatsResponse supports legacy v1 top-level map without fabricating inventory", () => {
  const snapshot = parseTierStatsResponse({
    COLD: { total_size: 2048, num_objects: 3, num_versions: 4 },
  })

  assert.ok(snapshot)
  assert.equal(snapshot.contractVersion, 1)
  assert.equal(snapshot.inventory.status, "not-accounted")

  const entry = findTierStatsEntry(snapshot, "cold")
  assert.equal(entry?.inventory, undefined)
  assert.deepEqual(entry?.transitionsLast24h, { totalSize: 2048, numObjects: 3, numVersions: 4 })
})

test("parseTierStatsResponse rejects malformed payloads", () => {
  assert.equal(parseTierStatsResponse(null), null)
  assert.equal(parseTierStatsResponse(["unexpected"]), null)
  assert.equal(parseTierStatsResponse({ contractVersion: 2, tiers: "bad" }), null)
})
