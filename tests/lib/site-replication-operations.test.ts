import test from "node:test"
import assert from "node:assert/strict"
import { dashboardActions } from "../../lib/console-permissions"
import {
  normalizeResyncResponse,
  resyncActivity,
  removalProblem,
  sitePermissions,
} from "../../lib/site-replication-operations"

const fixture = {
  opType: "status",
  resyncId: "job-1",
  status: "success",
  state: "running",
  totalBuckets: 5,
  pendingBuckets: 2,
  runningBuckets: 1,
  completedBuckets: 2,
  canceledBuckets: 0,
  failedBuckets: 0,
  replicatedBytes: 0,
  failedBytes: 0,
  replicatedObjects: 0,
  failedObjects: 0,
  buckets: [],
  errorDetail: "",
}

test("resync retains v3 continuation and historical markers, and rounds native progress without number coercion", () => {
  const page = normalizeResyncResponse({ truncated: true, nextContinuationToken: "token" })
  assert.equal(page.hasMoreBuckets, true)
  assert.equal(page.nextContinuationToken, "token")
  assert.equal(page.nextCursor, undefined)
  const historical = normalizeResyncResponse({ isTruncated: true, nextMarker: "older" })
  assert.equal(historical.hasMoreBuckets, true)
  assert.equal(historical.nextCursor, "older")
  assert.equal(
    resyncActivity({ ...fixture, totalBuckets: 18446744073709551615n, completedBuckets: 18446744073709551614n })
      .percent,
    99,
  )
})

test("a repair operator has a route to their status without access to the topology or mutations", () => {
  const action = "admin:SiteReplicationOperation"
  assert.ok(dashboardActions("/site-replication")?.includes(action))
  assert.deepEqual(
    sitePermissions((name) => name === action),
    {
      canReadRepairs: true,
      canReadSites: false,
      canManageSites: false,
      canRemoveSites: false,
      canResyncSites: false,
    },
  )
})

test("read and resync permissions do not include add or remove", () => {
  const grants = ["admin:SiteReplicationInfo", "admin:SiteReplicationResync"]
  assert.deepEqual(
    sitePermissions((action) => grants.includes(action)),
    {
      canReadRepairs: false,
      canReadSites: true,
      canResyncSites: true,
      canManageSites: false,
      canRemoveSites: false,
    },
  )
})

test("a site add operator without info access can only submit the blank form", () => {
  assert.deepEqual(
    sitePermissions((action) => action === "admin:SiteReplicationAdd"),
    {
      canReadRepairs: false,
      canReadSites: false,
      canResyncSites: false,
      canManageSites: true,
      canRemoveSites: false,
    },
  )
})

test("remove is scoped to a readable group and never implies add or resync", () => {
  assert.equal(sitePermissions((action) => action === "admin:SiteReplicationRemove").canRemoveSites, false)
  const grants = ["admin:SiteReplicationInfo", "admin:SiteReplicationRemove"]
  assert.deepEqual(
    sitePermissions((action) => grants.includes(action)),
    {
      canReadRepairs: false,
      canReadSites: true,
      canResyncSites: false,
      canManageSites: false,
      canRemoveSites: true,
    },
  )
})

test("per-bucket failures do not turn active or canceling jobs into terminal results", () => {
  const failures = [{ bucket: "photos", status: "conflict", errorDetail: "still owned by another job" }]
  for (const state of ["pending", "running", "canceling"]) {
    const result = resyncActivity({ ...fixture, status: "failed", state, buckets: failures, failedBuckets: 1 })
    assert.deepEqual(result, { running: true, hasFailures: true, failures, percent: 40 })
  }
  for (const state of ["canceled", "completed", "failed"]) {
    assert.equal(resyncActivity({ ...fixture, state }).running, false)
  }
  assert.equal(resyncActivity({ ...fixture, state: "completed", failedObjects: 1 }).hasFailures, true)
})

test("resync completion needs a nonzero and consistent bucket total", () => {
  for (const totalBuckets of [0, 1, NaN]) {
    assert.equal(resyncActivity({ ...fixture, totalBuckets }).percent, null)
  }
  assert.equal(resyncActivity({ ...fixture, completedBuckets: 5 }).percent, 100)
})

test("a partial, empty, or failed removal never reports success", () => {
  assert.equal(removalProblem({ status: "Partial", errorDetail: "not delivered" }), "not delivered")
  assert.equal(removalProblem({ status: "Partial", errorDetail: "" }), "Partial")
  assert.equal(removalProblem({ status: "", errorDetail: "" }), "")
  assert.equal(removalProblem({ status: "failed", errorDetail: "" }), "failed")
  assert.equal(
    removalProblem({
      status: "Requested site(s) were removed from cluster replication successfully.",
      errorDetail: "",
    }),
    null,
  )
})
