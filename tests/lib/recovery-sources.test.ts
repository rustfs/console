import test from "node:test"
import assert from "node:assert/strict"
import { normalizeBackgroundHealActivity, normalizeScannerRecoveryObservation } from "../../lib/recovery-sources"

test("scanner observations keep local candidate, task, and notification counts distinct", () => {
  const scanner = normalizeScannerRecoveryObservation({
    enabled: true,
    heal_observation: {
      state: "active",
      sampled_at_unix_secs: 123,
      retained_pending_tasks: 3,
      retained_pending_candidates: 9,
      lost_completion_notifications: 0,
    },
  })
  assert.deepEqual(scanner, {
    enabled: true,
    observer: "active",
    sampledAt: 123_000,
    pendingTasks: 3,
    pendingCandidates: 9,
    lostNotifications: 0,
  })
})

test("scanner without a running observer does not fabricate zero counts or a sample date", () => {
  const response = {
    enabled: false,
    heal_observation: {
      state: "not_started",
      retained_pending_tasks: null,
      retained_pending_candidates: "0",
      lost_completion_notifications: -1,
      sampled_at_unix_secs: Number.MAX_SAFE_INTEGER,
    },
  }
  assert.equal(normalizeScannerRecoveryObservation({ enabled: true }), undefined)
  assert.deepEqual(normalizeScannerRecoveryObservation(response), {
    enabled: false,
    observer: "not_started",
    pendingTasks: undefined,
    pendingCandidates: undefined,
    lostNotifications: undefined,
    sampledAt: undefined,
  })
})

test("partial heal coverage retains source counts and prevents an idle cluster verdict", () => {
  const heal = normalizeBackgroundHealActivity({
    state: "idle",
    clusterStatusComplete: false,
    coverage: { expected: 4, responded: 1, unknown: 3, reasons: ["peer_status_unavailable"] },
    healOperations: {
      queueLength: 5,
      activeTasks: 0,
      retryingTasks: 7,
      queuedBySource: { scanner: 2, mrf: 3 },
      activeBySource: { scanner: 0 },
      retryingBySource: { readRepair: 7 },
    },
  })
  assert.equal(heal?.state, "unknown")
  assert.equal(heal?.scope, "partial")
  assert.deepEqual(heal?.coverage, { expected: 4, responded: 1 })
  assert.deepEqual(heal?.reasons, ["peer_status_unavailable"])
  assert.equal(heal?.queued, 5)
  assert.equal(heal?.retrying, 7)
  assert.deepEqual(heal?.sources, [
    { source: "scanner", queued: 2, active: 0, retrying: undefined },
    { source: "readRepair", queued: undefined, active: undefined, retrying: 7 },
    { source: "mrf", queued: 3, active: undefined, retrying: undefined },
  ])
})

test("idle requires both a complete flag and internally consistent node coverage", () => {
  const idle = { state: "idle", healQueueLength: 0, healActiveTasks: 0 }
  assert.equal(normalizeBackgroundHealActivity(idle)?.scope, "unknown")
  assert.equal(normalizeBackgroundHealActivity(idle)?.state, "unknown")
  assert.equal(normalizeBackgroundHealActivity(idle)?.active, 0)
  const complete = { clusterStatusComplete: true, coverage: { expected: 2, responded: 2, unknown: 0 } }
  assert.equal(normalizeBackgroundHealActivity({ ...idle, ...complete })?.scope, "complete")
  assert.equal(normalizeBackgroundHealActivity({ ...idle, ...complete })?.state, "idle")
  const malformed = { ...complete, coverage: { expected: 2, responded: 1, unknown: 0 } }
  assert.equal(normalizeBackgroundHealActivity({ ...idle, ...malformed })?.scope, "unknown")
  assert.equal(normalizeBackgroundHealActivity({ ...idle, ...malformed })?.state, "unknown")
})

test("confirmed activity remains visible when peers do not respond", () => {
  assert.equal(normalizeBackgroundHealActivity({ state: "active", clusterStatusComplete: false })?.state, "active")
  assert.equal(normalizeBackgroundHealActivity({ state: "andUnknown", clusterStatusComplete: false })?.state, "unknown")
  assert.equal(normalizeBackgroundHealActivity({ unauthorized: true }), undefined)
})
