import test from "node:test"
import assert from "node:assert/strict"
import {
  getAccountBucketScanStatus,
  getAccountBucketUsage,
  getAccountBucketInitialUsage,
  getAccountBucketObservedUsage,
  getAccountBucketDisplayUsage,
  summarizeBucketUsage,
} from "../../lib/account-bucket-usage.js"

const progress = {
  stage: "scanning",
  updated_at: 1800000000000,
  objects: 7,
  size: 71,
  sources_observed: 1,
  sources_total: 2,
}

test("only an explicit initial scan can supply display usage without a full measurement", () => {
  const response = {
    buckets: [
      { name: "initial", initial_scan: true, scan_progress: progress },
      { name: "legacy", scan_progress: progress },
      { name: "recovery", initial_scan: false, scan_progress: progress },
    ],
  }
  assert.equal(getAccountBucketInitialUsage(response).size, 1)
  assert.deepEqual(getAccountBucketDisplayUsage(response).get("initial"), {
    objectsCount: 7,
    sizeBytes: 71,
    initial: true,
  })
  assert.equal(getAccountBucketDisplayUsage(response).get("legacy"), null)
  assert.equal(getAccountBucketDisplayUsage(response).get("recovery"), null)
  assert.equal(summarizeBucketUsage(["initial"], getAccountBucketUsage(response)).measuredBuckets, 0)
})

test("complete statistics always win and malformed complete fields cannot fall back to progress", () => {
  const response = {
    buckets: [
      { name: "complete", objects: 90, size: 900, initial_scan: true, scan_progress: progress },
      { name: "malformed", objects: "90", size: 900, initial_scan: true, scan_progress: progress },
    ],
  }
  assert.equal(getAccountBucketInitialUsage(response).size, 0)
  assert.deepEqual(getAccountBucketDisplayUsage(response).get("complete"), { objectsCount: 90, sizeBytes: 900 })
  assert.equal(getAccountBucketDisplayUsage(response).has("malformed"), false)
})

test("initial enumeration and failed requests remain unmeasured", () => {
  const response = {
    buckets: [
      {
        name: "initial",
        initial_scan: true,
        scan_progress: { ...progress, stage: "enumerating", objects: null, size: null },
      },
    ],
  }
  assert.equal(getAccountBucketInitialUsage(response).size, 0)
  assert.equal(getAccountBucketDisplayUsage(response).get("initial"), null)
  assert.equal(getAccountBucketInitialUsage(null).size, 0)
})

test("initial progress replaces a sample and never adds cycle work", () => {
  for (const objects of [7, 7, 9, 9]) {
    const response = { buckets: [{ name: "initial", initial_scan: true, scan_progress: { ...progress, objects } }] }
    assert.equal(getAccountBucketDisplayUsage(response).get("initial")?.objectsCount, objects)
  }
})

test("partial scanner usage is visible separately and cannot enter bucket or overview totals", () => {
  const response = {
    buckets: [
      { name: "new", scan_progress: progress },
      { name: "old", objects: 90, size: 900 },
    ],
  }
  const usage = getAccountBucketUsage(response)
  assert.equal(usage.get("new"), null)
  assert.deepEqual(summarizeBucketUsage(["new", "old"], usage), {
    measuredBuckets: 1,
    objectsCount: 90,
    sizeBytes: 900,
  })
  assert.deepEqual(getAccountBucketScanStatus(response).get("new")?.progress, {
    stage: "scanning",
    updatedAt: progress.updated_at,
    objectsCount: 7,
    sizeBytes: 71,
    sourcesObserved: 1,
    sourcesTotal: 2,
  })
})

test("an existing full statistic keeps its original timestamp alongside new progress", () => {
  const response = {
    buckets: [
      {
        name: "old",
        objects: 90,
        size: 900,
        usage_value_state: "carried",
        usage_updated_at: 1700000000000,
        scan_progress: progress,
      },
    ],
  }
  assert.deepEqual(getAccountBucketUsage(response).get("old"), { objectsCount: 90, sizeBytes: 900 })
  const status = getAccountBucketScanStatus(response).get("old")
  assert.equal(status?.updatedAt, 1700000000000)
  assert.equal(status?.progress?.updatedAt, progress.updated_at)
  assert.equal(status?.state, "carried")
})

test("enumeration alone remains unknown, and legacy servers need no progress fields", () => {
  const response = {
    buckets: [
      { name: "listing", scan_progress: { ...progress, stage: "enumerating", objects: null, size: null } },
      { name: "legacy", objects: 0, size: 0 },
    ],
  }
  const status = getAccountBucketScanStatus(response)
  assert.equal(status.get("listing")?.progress?.objectsCount, undefined)
  assert.equal(status.get("listing")?.progress?.sizeBytes, undefined)
  assert.equal(status.get("legacy")?.progress, undefined)
  assert.deepEqual(getAccountBucketUsage(response).get("legacy"), { objectsCount: 0, sizeBytes: 0 })
})

test("malformed and unsupported progress never fabricates values or hides valid full usage", () => {
  for (const invalid of [
    { stage: "future" },
    { objects: -1 },
    { size: "71" },
    { size: null },
    { objects: Number.MAX_SAFE_INTEGER + 1 },
    { updated_at: 0 },
    { updated_at: Infinity },
    { sources_observed: 3 },
    { sources_total: 0 },
    { stage: "completed" },
  ]) {
    const response = { buckets: [{ name: "bucket", objects: 5, size: 50, scan_progress: { ...progress, ...invalid } }] }
    assert.equal(getAccountBucketScanStatus(response).get("bucket")?.progress, undefined)
    assert.deepEqual(getAccountBucketUsage(response).get("bucket"), { objectsCount: 5, sizeBytes: 50 })
  }
})

test("restart, leader changes and repeated responses replace a sample without accumulation", () => {
  const first = { buckets: [{ name: "bucket", scan_progress: progress }] }
  const next = { buckets: [{ name: "bucket", scan_progress: { ...progress, objects: 9, size: 91 } }] }
  for (const response of [first, first, next, next]) {
    const status = getAccountBucketScanStatus(JSON.parse(JSON.stringify(response))).get("bucket")
    assert.equal(status?.progress?.objectsCount, response.buckets[0].scan_progress.objects)
    assert.equal(status?.progress?.sizeBytes, response.buckets[0].scan_progress.size)
  }
})

test("verified observed_usage outranks both larger and reset initial progress without entering measured totals", () => {
  const observed = { objects: 1000, size: 10000, completed_at: 1800000000000 }
  for (const liveObjects of [1100, 7]) {
    const response = {
      buckets: [
        {
          name: "hot",
          initial_scan: true,
          observed_usage: observed,
          scan_progress: { ...progress, objects: liveObjects, size: liveObjects * 10 },
        },
        { name: "cold", initial_scan: false, objects: 42, size: 420, usage_value_state: "certified" },
      ],
    }
    assert.equal(getAccountBucketUsage(response).get("hot"), null)
    assert.equal(getAccountBucketInitialUsage(response).has("hot"), false)
    assert.deepEqual(getAccountBucketObservedUsage(response).get("hot"), {
      objectsCount: 1000,
      sizeBytes: 10000,
      completedAt: 1800000000000,
      estimated: true,
    })
    assert.deepEqual(getAccountBucketDisplayUsage(response).get("hot"), {
      objectsCount: 1000,
      sizeBytes: 10000,
      completedAt: 1800000000000,
      estimated: true,
    })
    assert.deepEqual(summarizeBucketUsage(["hot", "cold"], getAccountBucketUsage(response)), {
      measuredBuckets: 1,
      objectsCount: 42,
      sizeBytes: 420,
    })
  }
})

test("newer observed_usage replaces earlier estimate and certified/carried measurement always wins", () => {
  const first = {
    buckets: [
      { name: "hot", initial_scan: false, observed_usage: { objects: 1000, size: 10000, completed_at: 1800000000000 } },
    ],
  }
  const second = {
    buckets: [
      {
        name: "hot",
        initial_scan: true,
        observed_usage: { objects: 1050, size: 10500, completed_at: 1800000060000 },
        scan_progress: { ...progress, objects: 7, size: 70 },
      },
    ],
  }
  const carried = {
    buckets: [
      {
        name: "hot",
        initial_scan: false,
        objects: 51,
        size: 510,
        usage_value_state: "carried",
        usage_updated_at: 1799999999000,
        observed_usage: { objects: 1050, size: 10500, completed_at: 1800000060000 },
      },
    ],
  }
  assert.deepEqual(getAccountBucketDisplayUsage(first).get("hot"), {
    objectsCount: 1000,
    sizeBytes: 10000,
    completedAt: 1800000000000,
    estimated: true,
  })
  assert.deepEqual(getAccountBucketDisplayUsage(second).get("hot"), {
    objectsCount: 1050,
    sizeBytes: 10500,
    completedAt: 1800000060000,
    estimated: true,
  })
  assert.equal(getAccountBucketObservedUsage(carried).has("hot"), false)
  assert.deepEqual(getAccountBucketDisplayUsage(carried).get("hot"), { objectsCount: 51, sizeBytes: 510 })
})

test("malformed observed_usage is rejected while valid zero estimate and legacy responses remain distinct", () => {
  for (const invalid of [
    null,
    "1000",
    [],
    { objects: -1, size: 10, completed_at: 1800000000000 },
    { objects: 10, size: -1, completed_at: 1800000000000 },
    { objects: 1.5, size: 10, completed_at: 1800000000000 },
    { objects: Number.MAX_SAFE_INTEGER + 1, size: 10, completed_at: 1800000000000 },
    { objects: 10, size: Number.MAX_SAFE_INTEGER + 1, completed_at: 1800000000000 },
    { objects: 10, size: 10, completed_at: 0 },
    { objects: 10, size: 10, completed_at: -1 },
    { objects: 10, size: 10, completed_at: 8640000000000001 },
    { objects: 10, size: 10 },
    { objects: 10, completed_at: 1800000000000 },
    { size: 10, completed_at: 1800000000000 },
  ]) {
    const withProgress = {
      buckets: [{ name: "hot", initial_scan: true, observed_usage: invalid, scan_progress: progress }],
    }
    assert.equal(getAccountBucketObservedUsage(withProgress).has("hot"), false)
    assert.deepEqual(getAccountBucketDisplayUsage(withProgress).get("hot"), {
      objectsCount: 7,
      sizeBytes: 71,
      initial: true,
    })
    const withoutProgress = { buckets: [{ name: "hot", observed_usage: invalid }] }
    assert.equal(getAccountBucketDisplayUsage(withoutProgress).get("hot"), null)
  }

  // Malformed complete counters must never fall back to observed_usage.
  const malformedComplete = {
    buckets: [
      {
        name: "bad",
        objects: "90",
        size: 900,
        observed_usage: { objects: 1000, size: 10000, completed_at: 1800000000000 },
      },
    ],
  }
  assert.equal(getAccountBucketObservedUsage(malformedComplete).has("bad"), false)
  assert.equal(getAccountBucketDisplayUsage(malformedComplete).has("bad"), false)

  // Confirmed empty bucket observation (0 objects, 0 bytes) stays distinct from unknown.
  const emptyObserved = {
    buckets: [
      { name: "empty-obs", initial_scan: false, observed_usage: { objects: 0, size: 0, completed_at: 1800000000000 } },
      { name: "unknown", initial_scan: false },
    ],
  }
  assert.deepEqual(getAccountBucketDisplayUsage(emptyObserved).get("empty-obs"), {
    objectsCount: 0,
    sizeBytes: 0,
    completedAt: 1800000000000,
    estimated: true,
  })
  assert.equal(getAccountBucketDisplayUsage(emptyObserved).get("unknown"), null)
})
