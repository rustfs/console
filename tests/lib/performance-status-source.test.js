import test from "node:test"
import assert from "node:assert/strict"
import { buildRunningStatusView, normalizeSystemInfo } from "../../lib/performance-data.ts"

const drive = { state: "ok", uuid: "first" }
const backend = { onlineDisks: 1, offlineDisks: 0, unknownDisks: 0, totalDrivesPerSet: [1], totalSets: [1] }
const node = { endpoint: "node1", state: "online", drives: [drive] }

function view(server = node, storage = backend) {
  return buildRunningStatusView(normalizeSystemInfo({ servers: [server], backend: storage }))
}

test("running status reports confirmed connectivity only, never inferring missing coverage", () => {
  assert.equal(view().health, "online")
  assert.equal(view(node, { ...backend, totalSets: [2] }).health, "unknown")
  assert.equal(view(node, { onlineDisks: 1 }).health, "unknown")
  assert.equal(view({ ...node, state: "initializing" }).health, "unknown")
  assert.equal(view({ ...node, state: "offline" }).health, "attention")
  assert.equal(view({ ...node, state: "degraded" }).health, "attention")
  assert.equal(view({ ...node, drives: [] }).health, "unknown")
  assert.equal(view({ ...node, drives: [{ state: "ok" }] }).health, "unknown")
  assert.equal(view({ ...node, drives: [{ ...drive, state: "offline" }] }).health, "attention")
  assert.equal(view({ ...node, drives: [{ ...drive, healing: true }] }).health, "unknown")
})

test("a drive with unconfirmed status is neither online nor offline", () => {
  const status = view({ ...node, drives: [{ state: "unknown" }] }, { ...backend, onlineDisks: 0, unknownDisks: 1 })
  assert.equal(status.health, "unknown")
  assert.equal(status.topology.expectedDrives, 1)
  assert.equal(status.topology.unreportedDrives, 0)
  assert.equal(status.serverSummary.offline, 0)
})

test("missing reports leave the online count unknown", () => {
  assert.equal(buildRunningStatusView({}).serverSummary, undefined)
  assert.equal(buildRunningStatusView({ servers: [] }).serverSummary, undefined)
  assert.equal(view(node, { ...backend, onlineDisks: 0.5 }).health, "unknown")
  assert.equal(view(node, { ...backend, onlineDisks: 1, totalSets: [2] }).topology.unreportedDrives, 1)
})
