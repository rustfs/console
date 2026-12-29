import test from "node:test"
import assert from "node:assert/strict"
import { deletionBody, objectJob, type Deletion } from "../../lib/admin-object-jobs"
import { isForceCleanupTarget } from "../../lib/permission-capabilities"
import type { GetOperationResponse } from "../../lib/admin-v5-contract"

const bucket = "photos"
const literal = "folder/"
const versionId = "6584cab1-63b7-46fd-bdcf-946b97451f14"
const batch: Deletion = {
  scope: "BATCH",
  confirm: true,
  bucketEtag: '"bucket"',
  allVersions: false,
  items: [{ object: literal, versionId, revision: "old" }, { object: "中文//literal + %2F" }, { prefix: "another/" }],
}
test("literal folder markers, exact versions and selected directories are distinct in one conditional request", () => {
  assert.deepEqual(JSON.parse(deletionBody(bucket, batch)), batch)
})
for (const prefix of ["", "/", "///", "unsafe", "directory", "文件", "not-a-directory", "other/file.txt"]) {
  test("force cleanup refuses unsafe or non-directory targets " + JSON.stringify(prefix), () => {
    assert.equal(isForceCleanupTarget({ bucket, objectKey: prefix }), false)
    assert.throws(() =>
      deletionBody(bucket, { scope: "PREFIX", prefix, allVersions: true, confirm: true, confirmForce: true }),
    )
  })
}
test("force cleanup is a separately confirmed prefix, never a loop over the browser's list", () => {
  const prefix = "parent/中文%2F+space /child/"
  assert.ok(isForceCleanupTarget({ bucket, objectKey: prefix }))
  const payload = { scope: "PREFIX", prefix, allVersions: true, confirm: true, confirmForce: true } as const
  assert.deepEqual(JSON.parse(deletionBody(bucket, payload)), payload)
  assert.throws(() => deletionBody(bucket, { ...payload, confirm: false } as unknown as Deletion))
  assert.throws(() => deletionBody(bucket, { ...payload, allVersions: false } as unknown as Deletion))
})
for (const [index, change] of [
  { items: [] },
  { items: Array(1001).fill({ object: "a" }) },
  { items: [{ object: "a" }, { object: "a" }] },
  { items: [{ prefix: "folder" }] },
  { items: [{ prefix: "/" }] },
  { items: [{ object: "a", prefix: "folder/" }] },
  { items: [{ object: "a", versionId: "" }] },
  { items: [{ object: "a", versionId: "00000000-0000-0000-0000-000000000000" }] },
  { items: [{ prefix: literal, versionId }] },
  { items: [{ object: "x".repeat(1025) }] },
  { allVersions: true },
  { allVersions: true, items: [{ object: "a", revision: "g" }] },
  { confirm: false },
  { confirmForce: true },
  { items: [{ prefix: literal }, { object: "folder/x" }] },
  { items: [{ prefix: literal }, { prefix: "folder/sub/" }] },
  { bindingEtag: '"arbitrary"' },
  { items: [{ object: "a", forceDelete: true }] },
].entries()) {
  test("reject invalid, ambiguous and unconfirmed batch " + index, () =>
    assert.throws(() => deletionBody(bucket, { ...batch, ...change } as Deletion)),
  )
}
test("explicit all-version cleanup retains the full selected scope without a version constraint", () => {
  const all: Deletion = { ...batch, allVersions: true, items: [{ object: "literal/" }, { prefix: "directory/" }] }
  assert.deepEqual(JSON.parse(deletionBody(bucket, all)), all)
})
const name = "operations/object-deletion-job"
const operation = (state: string) =>
  ({
    name,
    done: true,
    metadata: { target: "buckets/" + bucket, state, resultsAvailable: true, cancelable: false },
    response: {
      "@type": "type.googleapis.com/rustfs.admin.v5.DeletionResult",
      state,
      deletedCount: "1",
      failedCount: "1",
      skippedCount: "0",
    },
  }) as GetOperationResponse
test("a partial job retains failed row positions and reads only the original operation after a lost reply", async () => {
  let submissions = 0
  const job = await objectJob(
    name,
    bucket,
    { scope: "BATCH", allVersions: false, confirm: true, items: [{ object: "a" }, { object: "b", versionId }] },
    {
      write: async () => {
        submissions++
        throw new Error("lost reply")
      },
      read: async () => operation("PARTIAL"),
      results: async (query) => {
        assert.equal(query.get("filter"), 'state = "FAILED"')
        return {
          results: [{ name: name + "/results/1", sequence: "2", inputIndex: 1, state: "FAILED", retryable: false }],
        }
      },
    },
  )
  assert.equal(job.state, "UNCONFIRMED")
  const terminal = await job.read!()
  assert.equal(terminal.state, "PARTIAL")
  assert.deepEqual((await terminal.results!("FAILED")).items, [
    { sequence: "2", item: { object: "b", versionId }, state: "FAILED" },
  ])
  assert.equal(submissions, 1)
})
for (const status of [400, 401, 403, 409, 412]) {
  test("backend rejection " + status + " is terminal without a second delete or recovery request", async () => {
    await assert.rejects(
      objectJob(name, bucket, batch, {
        write: async () => {
          throw Object.assign(new Error("rejected"), { status })
        },
        read: async () => assert.fail("unexpected read"),
        results: async () => assert.fail("unexpected request"),
      }),
      { status },
    )
  })
}

test("mixed prefix and exact deletion results do not infer input indexes from expanded rows", async () => {
  const job = await objectJob(name, bucket, batch, {
    read: async () => operation("PARTIAL"),
    results: async (query) => ({
      results: [
        ...(!query.has("filter")
          ? [{ name: name + "/results/0", sequence: "1", state: "SUCCEEDED" as const, retryable: false }]
          : []),
        { name: name + "/results/1", sequence: "2", state: "FAILED", retryable: false },
      ],
    }),
  })
  const failed = { sequence: "2", item: undefined, state: "FAILED" }
  assert.deepEqual((await job.results!()).items, [{ sequence: "1", item: undefined, state: "SUCCEEDED" }, failed])
  assert.deepEqual((await job.results!("FAILED")).items, [failed])
})
