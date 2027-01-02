import test from "node:test"
import assert from "node:assert/strict"
import { siteResyncReader } from "@/lib/admin-site-resync"
import { normalizeResyncResponse, resyncActivity } from "@/lib/site-replication-operations"
import type { GetSiteResyncResponse as Wire } from "@/lib/admin-v5-contract"

const previous = normalizeResyncResponse({ id: "job.1", truncated: true, nextContinuationToken: "legacy" })
const peer = "remote"
const max = "18446744073709551615"

function wire(names: string[], token?: string, total = names.length): Wire {
  const counters = { replicatedBytes: max, replicatedObjects: "9007199254740993", failedObjects: "0", failedBytes: "0" }
  return {
    name: "siteResyncs/job.1",
    site: "replicationSites/remote",
    etag: '"phase-one"',
    progress: { state: "RUNNING", completed: "0", total: String(total) },
    pendingBuckets: "0",
    runningBuckets: String(total),
    failedBuckets: "0",
    canceledBuckets: "0",
    ...counters,
    replicatedObjects: String(BigInt(counters.replicatedObjects) * BigInt(total)),
    buckets: names.map((bucket) => ({ bucket, state: "RUNNING", ...counters })),
    nextPageToken: token,
  }
}

function reader(...replies: Wire[]) {
  const requests: string[] = []
  const read = siteResyncReader(
    async () => true,
    async (id, query) => {
      requests.push(id + "?" + query.toString())
      const response = replies.shift()
      assert.ok(response, "unexpected request")
      return response
    },
  )
  return { requests, read }
}

test("site resync polling keeps a server cursor on its own client, peer and immutable manifest", async () => {
  const page1 = wire(["a"], "a+/=", 3)
  const page2 = wire(["b"], "second", 3)
  const last = wire(["c"], undefined, 3)
  const changed = {
    ...page2,
    etag: '"phase-two"',
    progress: { state: "CANCELLING", completed: "1", total: "3" },
    runningBuckets: "2",
  } as const
  const { read, requests } = reader(page1, page2, changed, last, page1)
  const first = await read(peer, previous, "refresh")
  assert.ok(first?.hasMoreBuckets)
  assert.deepEqual(first.nativePage, { first: 1n, last: 1n })
  assert.equal(first.replicatedBytes, BigInt(max))
  assert.equal(first.buckets[0].replicatedObjects, 9007199254740993n)
  assert.equal(first.replicatedObjects, 27021597764222979n)
  assert.equal(first.nextContinuationToken, undefined)
  await assert.rejects(read("another", first, "next"))
  await assert.rejects(read(peer, { ...first, resyncId: "other" }, "next"))
  const other = reader()
  await assert.rejects(other.read(peer, first, "next"))
  assert.deepEqual(other.requests, [])
  const second = await read(peer, first, "next")
  assert.ok(second)
  const polled = await read(peer, second, "poll")
  assert.ok(polled)
  assert.equal(polled.state, "canceling")
  assert.deepEqual(
    polled.buckets.map((row) => row.bucket),
    ["b"],
  )
  assert.equal(resyncActivity(polled).percent, 33)
  const third = await read(peer, polled, "next")
  assert.ok(third && !third.hasMoreBuckets)
  assert.deepEqual(third.nativePage, { first: 3n, last: 3n })
  await assert.rejects(read(peer, third, "next"))
  assert.deepEqual(await read(peer, third, "refresh"), first)
  const start = "job.1?pageSize=50"
  assert.deepEqual(requests, [
    start,
    start + "&pageToken=a%2B%2F%3D",
    start + "&pageToken=a%2B%2F%3D",
    start + "&pageToken=second",
    start,
  ])
})

test("site resync only exposes stable failure reasons and distinguishes active conflicts from canceled jobs", async () => {
  const failed = wire(["a", "b"])
  failed.progress = {
    state: "PENDING",
    completed: "0",
    total: "2",
    lastError: { field: "buckets", reason: "REPLICATION_FAILED", message: "private detail" },
  }
  failed.failedBuckets = "2"
  failed.runningBuckets = "0"
  failed.buckets[0].state = "CONFLICT"
  failed.buckets[0].reason = "RESYNC_CONFLICT"
  failed.buckets[1].state = "FAILED"
  failed.buckets[1].reason = "REPLICATION_FAILED"
  const done = wire(["a", "b"])
  done.progress.state = "CANCELLED"
  done.runningBuckets = "0"
  done.canceledBuckets = "2"
  done.buckets.forEach((row) => (row.state = "CANCELLED"))
  const { read } = reader(failed, done)
  const active = await read(peer, previous, "poll")
  assert.ok(active)
  assert.equal(active.errorDetail, "")
  assert.ok(resyncActivity(active).running)
  assert.deepEqual(
    resyncActivity(active).failures.map((row) => row.errorDetail),
    ["RESYNC_CONFLICT", "REPLICATION_FAILED"],
  )
  const canceled = await read(peer, active, "poll")
  assert.ok(canceled)
  assert.equal(canceled.state, "canceled")
  assert.equal(resyncActivity(canceled).running, false)
})

test("site resync rejects mixed identities, malformed counters, inconsistent totals and unsafe errors", async () => {
  const base = wire(["a"])
  for (const value of [
    { ...base, name: "siteResyncs/other" },
    { ...base, site: "replicationSites/other" },
    { ...base, etag: "plain" },
    { ...base, progress: { ...base.progress, state: "other" } },
    { ...base, progress: { ...base.progress, completed: "1" } },
    { ...base, failedBytes: 1 },
    { ...base, failedObjects: "01" },
    { ...base, replicatedBytes: "18446744073709551616" },
    { ...base, replicatedBytes: "0" },
    { ...base, runningBuckets: "0", pendingBuckets: "1" },
    { ...base, buckets: [{ ...base.buckets[0], reason: "private detail" }] },
    { ...base, buckets: [{ ...base.buckets[0], replicatedObjects: "-1" }] },
    { ...base, buckets: [{ ...base.buckets[0], updateTime: "bad" }] },
    wire(["a", "a"]),
    wire(["b", "a"]),
    wire(["a"], "bad"),
    wire(["a"], undefined, 2),
    wire([], "bad", 1),
    wire(["a"], " ", 2),
  ]) {
    const { read, requests } = reader(value as Wire)
    await assert.rejects(read(peer, previous, "refresh"))
    assert.equal(requests.length, 1)
  }
  const { read, requests } = reader()
  for (const id of ["", ".", "..", "a/b", "a%2Fb", "a?x", "x".repeat(256)])
    await assert.rejects(read(peer, { ...previous, resyncId: id }, "poll"))
  assert.deepEqual(requests, [])
})

test("site resync rejects cursor cycles, overlapping buckets, changed page contents and partial results", async () => {
  const { read, requests } = reader(
    wire(["a"], "1", 4),
    wire(["b"], "2", 4),
    wire(["c"], "1", 4),
    wire(["c"], "2", 4),
    wire(["a"], "3", 4),
    wire(["c"], "3", 5),
    wire(["c"], undefined, 4),
    wire(["x"], "3", 4),
  )
  const a = await read(peer, previous, "poll")
  assert.ok(a)
  const b = await read(peer, a, "next")
  assert.ok(b)
  for (let i = 0; i < 5; i++) await assert.rejects(read(peer, b, "next"))
  await assert.rejects(read(peer, b, "poll"))
  assert.equal(requests.length, 8)
})
