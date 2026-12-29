import assert from "node:assert/strict"
import test from "node:test"
import {
  parseHourlyLifecycle,
  getHourlyLifecycleError,
  isPositiveLifecycleHours,
  MAX_LIFECYCLE_HOURS,
  toHourlyLifecycleRow,
} from "../../lib/hourly-lifecycle"
import { getLifecycleActions, lifecycleRowKey } from "../../lib/lifecycle-display"

const revision = "8d176cc2-30c1-43ff-9d47-e33a08ab4a42"
const rule = {
  id: "cache",
  status: "Enabled" as const,
  hours: 6,
  filter: { prefix: "runner/", objectSizeGreaterThan: 0 },
}

test("hourly lifecycle rejects duplicate rules and distinguishes empty settings from access errors", () => {
  const empty = { version: 1, revision, rules: [] }
  assert.deepEqual(parseHourlyLifecycle(empty), empty)
  assert.throws(() => parseHourlyLifecycle({ ...empty, rules: [rule, rule] }), /Invalid hourly lifecycle configuration/)
  assert.equal(getHourlyLifecycleError({ status: 403 }), "forbidden")
  assert.equal(getHourlyLifecycleError({ status: 404, code: "NoSuchBucket" }), "failed")
  assert.equal(getHourlyLifecycleError({ status: 501, code: "NotImplemented" }), "unsupported")
})

test("hourly lifecycle enforces the server's duration range and distinguishes revision and cluster errors", () => {
  assert.equal(isPositiveLifecycleHours(0), false)
  assert.equal(isPositiveLifecycleHours(0.5), false)
  assert.equal(isPositiveLifecycleHours(MAX_LIFECYCLE_HOURS), true)
  assert.equal(isPositiveLifecycleHours(MAX_LIFECYCLE_HOURS + 1), false)
  assert.equal(getHourlyLifecycleError({ status: 409, code: "HourlyLifecycleUnavailable" }), "unavailable")
  assert.equal(getHourlyLifecycleError({ status: 412 }), "conflict")
  assert.equal(getHourlyLifecycleError({ status: 409, reason: "ETAG_MISMATCH" }), "conflict")
  assert.equal(getHourlyLifecycleError({ status: 409, reason: "REQUEST_ID_REUSED" }), "failed")
  assert.equal(getHourlyLifecycleError({ unconfirmedHourlyWrite: true }), "unconfirmed")
})

test("hourly rule displays current-version expiration and has a separate row identity from a day rule", () => {
  const hourlyRow = toHourlyLifecycleRow(rule)
  assert.deepEqual(getLifecycleActions(hourlyRow), [{ type: "Expire", version: "Current Version", hours: 6 }])
  assert.notEqual(lifecycleRowKey(hourlyRow), lifecycleRowKey({ ID: rule.id }))
})
