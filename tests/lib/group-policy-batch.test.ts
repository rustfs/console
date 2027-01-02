import assert from "node:assert/strict"
import test from "node:test"
import { groupDetails, groupDirectory } from "@/lib/admin-directory"
import { prepareGroupPolicies } from "@/lib/admin-group-policies"
import { iamBatchClient } from "@/lib/admin-iam-batches"
import { adminV5, type BatchReplacePolicyBindingsRequest } from "@/lib/admin-v5-contract"

const first = '"' + "a".repeat(64) + '"'
const second = '"' + "b".repeat(64) + '"'
const groups = [
  { name: "Team +%2F#?中文", bindingEtag: first, etag: second },
  { name: "support", bindingEtag: second, etag: first },
]
const policies = ["read+only", "report%20"]
const signal = new AbortController().signal
const unexpected = async (): Promise<never> => assert.fail("Unexpected legacy assignment")

test("a listed group exposes binding and deletion snapshots separately and never substitutes either one", () => {
  const summary = { name: "groups/team", status: "ENABLED" as const }
  const page = (data: Partial<{ bindingEtag: string; etag: string; memberCount: string }>) =>
    groupDirectory.page({ groups: [{ ...summary, ...data }] }).rows[0]
  const base = { name: "team", status: "enabled" }
  const listed = { etag: first, memberCount: "0" }
  assert.deepEqual(page({ ...listed, bindingEtag: second }), { ...base, ...listed, bindingEtag: second })
  assert.deepEqual(page({ ...listed, bindingEtag: '"short"' }), { ...base, ...listed })
  assert.deepEqual(page({ bindingEtag: second, memberCount: "0" }), { ...base, bindingEtag: second, memberCount: "0" })
  assert.deepEqual(page({ etag: second }), { ...base, etag: second })
  assert.deepEqual(page({ etag: "bad", memberCount: "1" }), { ...base, memberCount: "1" })
  assert.deepEqual(page({ bindingEtag: first }), { ...base, bindingEtag: first })
  for (const memberCount of ["", "00", "1.0", "-1", "0".repeat(21)]) {
    assert.deepEqual(page({ memberCount, etag: first }), { ...base, etag: first })
  }
  assert.deepEqual(groupDirectory.legacy(["team"]), [{ name: "team" }])
})

test("group detail keeps only the binding revision for policy edits", () => {
  const detail = {
    name: "groups/team",
    status: "ENABLED" as const,
    etag: first,
    bindingEtag: second,
    members: ["users/alice"],
    memberCount: "1",
    policies: ["policies/reader", "policies/writer"],
  }
  const expected = { name: "team", status: "enabled", members: ["alice"], policies: ["reader", "writer"] }
  assert.deepEqual(groupDetails("team", detail), { ...expected, bindingEtag: second })
  assert.deepEqual(groupDetails("team", { ...detail, bindingEtag: undefined }), expected)
  assert.deepEqual(groupDetails("team", { ...detail, bindingEtag: "invalid" }), expected)
})

test("a partial replacement retries just the failed group with the original binding version and a fresh batch ID", async () => {
  const writes: BatchReplacePolicyBindingsRequest[] = []
  const client = iamBatchClient(
    async () => true,
    async (route, options) => {
      assert.equal(route, adminV5.BatchReplacePolicyBindings)
      const body = JSON.parse(options.body!) as BatchReplacePolicyBindingsRequest
      writes.push(body)
      const partial = writes.length === 1
      return {
        name: "operations/batch-replace-policy-bindings-" + body.requestId,
        done: true,
        response: {},
        metadata: {
          target: "policyBindings",
          state: partial ? "PARTIAL" : "SUCCEEDED",
          totalCount: body.requests.length,
          succeededCount: 1,
          cancelable: false,
          resultsAvailable: true,
          failedRequests: partial ? { "1": { code: 7, message: "Denied" } } : {},
        },
      }
    },
    signal,
  )
  const change = await prepareGroupPolicies(client, groups, policies, signal)
  assert.equal(change.mode, "batch")
  const result = await (await change.submit()).check()
  assert.ok(result.done)
  assert.deepEqual(result.failedIndices, [1])
  const retry = await prepareGroupPolicies(
    client,
    result.failedIndices.map((index) => groups[index]),
    policies,
    signal,
    change.mode,
  )
  assert.equal(retry.mode, "batch")
  assert.deepEqual(await (await retry.submit()).check(), { done: true, failedIndices: [], unconfirmed: false })
  const expected = groups.map(({ name, bindingEtag }) => ({
    principal: "groups/" + name,
    policies: policies.map((name) => "policies/" + name),
    etag: bindingEtag,
  }))
  assert.deepEqual(
    writes.map((item) => item.requests),
    [expected, [expected[1]]],
  )
  assert.notEqual(writes[1].requestId, writes[0].requestId)
})

test("single selection uses ReplacePolicyBindings and a lost receipt stays unconfirmed", async () => {
  let sent = 0
  const client = iamBatchClient(
    async () => true,
    async (route, { body }) => {
      assert.equal(route, adminV5.ReplacePolicyBindings)
      assert.equal(JSON.parse(body!).etag, first)
      sent++
      throw new Error("connection lost")
    },
    signal,
  )
  const change = await prepareGroupPolicies(client, [groups[0]], policies, signal)
  assert.equal(change.mode, "single")
  assert.deepEqual(await change.submit(), { failed: [0], unconfirmed: true, conflict: false })
  assert.equal(sent, 1)
})

test("without batch support each group gets its own conditional replacement and retry excludes successes", async () => {
  const writes: string[] = []
  const client = iamBatchClient(
    async (method) => method === "ReplacePolicyBindings",
    async (route, { body }) => {
      assert.equal(route, adminV5.ReplacePolicyBindings)
      const row = JSON.parse(body!)
      writes.push(row.principal)
      const group = groups.find(({ name }) => "groups/" + name === row.principal)!
      assert.equal(row.etag, group.bindingEtag)
      if (writes.length === 2) throw Object.assign(new Error("Denied"), { status: 403 })
      return row
    },
    signal,
  )
  const change = await prepareGroupPolicies(client, groups, policies, signal)
  assert.equal(change.mode, "single")
  const result = await change.submit()
  assert.deepEqual(result, { failed: [1], unconfirmed: false, conflict: false })
  const retry = await prepareGroupPolicies(
    client,
    result.failed.map((index) => groups[index]),
    policies,
    signal,
    change.mode,
  )
  assert.equal(retry.mode, "single")
  assert.deepEqual(await retry.submit(), { failed: [], unconfirmed: false, conflict: false })
  assert.deepEqual(
    writes,
    [groups[0], groups[1], groups[1]].map(({ name }) => "groups/" + name),
  )
})

test("missing replacement methods block writes and unknown V5 results stay unconfirmed", async () => {
  const unavailable = iamBatchClient(async () => false, unexpected, signal)
  await assert.rejects(prepareGroupPolicies(unavailable, groups, policies, signal))
  for (const status of [undefined, 408, 503]) {
    const client = iamBatchClient(
      async (method) => method === "ReplacePolicyBindings",
      async () => {
        throw Object.assign(new Error("Unconfirmed"), { status })
      },
      signal,
    )
    const change = await prepareGroupPolicies(client, [groups[0]], policies, signal)
    assert.equal(change.mode, "single")
    assert.deepEqual(await change.submit(), { failed: [0], unconfirmed: true, conflict: false })
  }
})

test("incomplete selections, missing revisions, cancelled preparation and capability changes cannot downgrade a batch", async () => {
  const client = iamBatchClient(async () => true, unexpected, signal)
  await assert.rejects(prepareGroupPolicies(client, groups, [], signal))
  await assert.rejects(prepareGroupPolicies(client, [], policies, signal))
  await assert.rejects(prepareGroupPolicies(client, Array(101).fill(groups[0]), policies, signal))
  await assert.rejects(prepareGroupPolicies(client, groups, Array(101).fill("test"), signal))
  await assert.rejects(prepareGroupPolicies(client, groups, policies, AbortSignal.abort()))
  await assert.rejects(prepareGroupPolicies(client, [{ name: "admins", etag: first }, groups[1]], policies, signal))
  await assert.rejects(prepareGroupPolicies(client, [{ name: "admins", etag: first }], policies, signal))
  const legacy = iamBatchClient(async () => false, unexpected, signal)
  await assert.rejects(prepareGroupPolicies(legacy, [groups[0]], policies, signal, "batch"))
})
