import test from "node:test"
import assert from "node:assert/strict"
import { transferBody, objectJob, type Transfer } from "../../lib/admin-object-jobs"
import type { GetOperationResponse } from "../../lib/admin-v5-contract"
import { validateObjectTransfer } from "../../lib/object-transfer"

const source = { bucket: "photos", object: "folder//湖 + %2F?x" }
const destination = { bucket: "backup", object: "result.txt" }
const versionId = "6584cab1-63b7-46fd-bdcf-946b97451f14"
const request: Transfer = {
  source,
  destination,
  mode: "MOVE",
  sourceRevision: "old",
  destinationBucketEtag: '"bucket"',
  expectedSourceContentEtag: '"content"',
}
for (const mode of ["COPY", "MOVE"] as const)
  for (const version of [undefined, "null", versionId]) {
    test(mode + " preserves exact source, bucket generation, revision and version " + version, () => {
      const selected = { ...request, source: { ...source, ...(version && { versionId: version }) }, mode }
      const payload = JSON.parse(transferBody(selected))
      assert.deepEqual(payload, selected)
      assert.equal(Object.hasOwn(payload, "overwrite"), false)
      assert.equal(Object.hasOwn(payload, "metadata"), false)
      assert.equal(Object.hasOwn(payload, "tags"), false)
    })
  }
for (const [index, change] of [
  { source: { ...source, object: "" } },
  { source: { ...source, versionId: "bad" } },
  { source: { ...source, versionId: "" } },
  { destination: source },
  { destination: { ...destination, bucket: "illegal/bucket" } },
  { destination: { ...destination, versionId } },
  { destination: { ...destination, object: "a".repeat(1025) } },
  { destination: { ...destination, object: "directory/" } },
  { expectedSourceContentEtag: "" },
  { expectedSourceContentEtag: "line\nfeed" },
  { mode: "RENAME" },
  { overwrite: true },
].entries()) {
  test("reject incompatible or unsafe transfer arguments before dispatch " + index, () =>
    assert.throws(() => transferBody({ ...request, ...change } as Transfer)),
  )
}
for (const [bucket, key] of [
  ["", "key"],
  ["a/b", "key"],
  ["photos", source.object],
  ["photos", ""],
  ["photos", "folder/"],
  ["photos", "湖".repeat(342)],
]) {
  test("invalid destination " + bucket + " " + key.slice(0, 25) + " cannot launch transfer", () => {
    assert.ok(
      validateObjectTransfer({
        mode: "copy",
        sourceBucket: source.bucket,
        sourceKey: source.object,
        targetBucket: bucket,
        targetKey: key,
      }),
    )
  })
}

const name = "operations/object-transfer-job"
function receipt(state: string): GetOperationResponse {
  const copied = state === "COPIED"
  const failed = state.startsWith("COPIED_")
  return {
    name,
    done: true,
    metadata: {
      target: "buckets/backup",
      state: failed ? "PARTIAL" : "SUCCEEDED",
      resultsAvailable: false,
      cancelable: false,
    },
    response: {
      "@type": "type.googleapis.com/rustfs.admin.v5.TransferResult",
      state,
      source,
      destination,
      steps: [
        { step: "COPY", state: "SUCCEEDED" },
        ...(copied
          ? []
          : [
              {
                step: "DELETE_SOURCE",
                state: failed ? "FAILED" : "SUCCEEDED",
                ...(failed && { reason: state.slice(7), retryable: false }),
              },
            ]),
      ],
    },
  } as GetOperationResponse
}
for (const state of ["MOVED", "COPIED", "COPIED_SOURCE_RETAINED", "COPIED_DELETE_UNCONFIRMED"]) {
  test("a lost transfer receipt resolves by read only and distinguishes " + state, async () => {
    let writes = 0
    const result = await objectJob(
      name,
      "backup",
      { ...request, mode: state === "COPIED" ? "COPY" : "MOVE" },
      {
        write: async () => {
          writes++
          throw new TypeError("connection lost")
        },
        read: async () => receipt(state),
        results: async () => assert.fail("unexpected result page"),
      },
    )
    assert.equal(result.state, "UNCONFIRMED")
    const final = await result.read!()
    assert.equal(final.state, state.startsWith("COPIED_") ? state : "SUCCEEDED")
    assert.equal(writes, 1)
  })
}
for (const status of [400, 401, 403, 404, 409, 412, 413, 423, 429]) {
  test("a " + status + " response never starts another copy or a client-side source deletion", async () => {
    let writes = 0
    await assert.rejects(
      objectJob(name, "backup", request, {
        write: async () => {
          writes++
          throw Object.assign(new Error("denied"), { status })
        },
        read: async () => assert.fail("unexpected job read"),
        results: async () => assert.fail("unexpected results"),
      }),
      { status },
    )
    assert.equal(writes, 1)
  })
}
for (const [index, override] of [
  { name: "other" },
  { metadata: { target: "buckets/other" } },
  { response: { state: "MOVED", steps: [] } },
  { response: { state: "COPIED", source, destination } },
].entries()) {
  test("a crossed or incomplete receipt never confirms source removal " + index, async () => {
    const result = await objectJob(name, "backup", request, {
      write: async () => ({ ...receipt("MOVED"), ...override }) as GetOperationResponse,
      read: async () => assert.fail("unexpected job read"),
      results: async () => assert.fail("unexpected results"),
    })
    assert.equal(result.state, "UNCONFIRMED")
  })
}
