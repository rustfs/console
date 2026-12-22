import assert from "node:assert/strict"
import test from "node:test"
import { transitionCounts, transitionLimit } from "../../lib/tier-transition"

test("transition reports keep matched, enqueued, completed and failed objects separate", () => {
  const report = {
    scanned: 25,
    eligible: 12,
    enqueued: 10,
    transition_completed: 7,
    transition_failed: 1,
    tier_failure: 2,
    skipped_not_transition: 3,
    skipped_tier: 2,
    skipped_delete_marker: 1,
    skipped_directory: 0,
    skipped_replication: 0,
    skipped_already_transitioned: 6,
    skipped_already_in_flight: 1,
    skipped_queue_full: 1,
    skipped_queue_closed: 0,
    skipped_queue_timeout: 1,
  }
  assert.deepEqual(transitionCounts(report), {
    scanned: 25,
    eligible: 12,
    enqueued: 10,
    transitioned: 7,
    failed: 1,
    tierFailures: 2,
    skipped: 15,
  })
  assert.equal(transitionCounts({ ...report, dry_run: true, dry_run_eligible: 5 }).eligible, 5)
  assert.equal(transitionCounts({ ...report, skipped_queue_timeout: undefined }).skipped, undefined)
  assert.equal(transitionCounts({ transitioned: 6 }).transitioned, 6)
  assert.equal(transitionCounts({ transition_completed: 0 }).transitioned, 0)
  assert.equal(transitionCounts({ scanned: 0 }).transitioned, undefined)
  assert.equal(transitionCounts().scanned, undefined)
})

test("the manual scan limit is validated against the server range", () => {
  assert.equal(transitionLimit("1"), 1)
  assert.equal(transitionLimit("100000"), 100000)
  for (const invalid of ["-1", "", "0", "1.1", "NaN", "100001", "100objects"])
    assert.equal(transitionLimit(invalid), undefined)
})
