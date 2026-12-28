import test from "node:test"
import assert from "node:assert/strict"
import {
  legacyUserDeletionFailures,
  remainingUsers,
  userDeletionBatch,
  userDirectory,
  type DirectoryUser,
} from "@/lib/admin-directory"

function user(accessKey: string, marker: string): DirectoryUser {
  return { accessKey, status: "enabled", etag: '"' + marker.repeat(64) + '"' }
}

test("user batch deletion binds the selected order to literal names and the listed revisions", () => {
  const users = [user("alice", "a"), user("bob + %20", "b"), user("carol", "c")]
  const batch = userDeletionBatch(users, [users[1], users[0]], "operator")
  assert.ok(batch)
  assert.deepEqual(batch.requests, [
    { name: "users/bob + %20", etag: users[1].etag },
    { name: "users/alice", etag: users[0].etag },
  ])
  assert.deepEqual(batch.remaining([1]), { rows: [users[0], users[2]], selection: { alice: true } })
  assert.deepEqual(batch.remaining([0, 1]), { rows: users, selection: { alice: true, "bob + %20": true } })
  assert.deepEqual(batch.remaining([]), { rows: [users[2]], selection: {} })
})

test("a manual retry includes only failed selections and never substitutes a refreshed user generation", () => {
  const users = [user("alice", "a"), user("bob", "b"), user("carol", "c")]
  const batch = userDeletionBatch(users, users, "operator")
  assert.ok(batch)
  const { rows, selection } = batch.remaining([0, 2])
  const retry = userDeletionBatch(
    rows,
    rows.filter((row) => selection[row.accessKey]),
    "operator",
  )
  assert.deepEqual(retry?.requests, [batch.requests[0], batch.requests[2]])
  assert.equal(userDeletionBatch([user("alice", "d"), users[2]], rows, "operator"), undefined)
})

test("a user batch requires several distinct listed identities, current revisions and no self deletion", () => {
  const users = [user("alice", "a"), user("bob", "b")]
  for (const selection of [[], [users[0]], [users[0], users[0]], [users[1], user("unlisted", "b")]]) {
    assert.equal(userDeletionBatch(users, selection, "operator"), undefined)
  }
  assert.equal(userDeletionBatch(users, users, "alice"), undefined)
  for (const etag of [undefined, "missing-quotes", '"short"', '"' + "Z".repeat(64) + '"']) {
    const incomplete = [users[0], { ...users[1], etag }]
    assert.equal(userDeletionBatch(incomplete, incomplete, "operator"), undefined)
  }
  const legacy = userDirectory.legacy({ alice: { status: "enabled" }, bob: { status: "disabled" } })
  assert.equal(userDeletionBatch(legacy, legacy, "operator"), undefined)
  const limit = Array.from({ length: 101 }, (_, i) => user("user-" + i, "a"))
  assert.equal(userDeletionBatch(limit, limit, "operator"), undefined)
  assert.equal(userDeletionBatch(limit, limit.slice(0, 100), "operator")?.requests.length, 100)
})

test("legacy partial failures keep only rejected rows selected in the original request order", () => {
  const rows = userDirectory.legacy({
    alice: { status: "enabled" },
    bob: { status: "disabled" },
    carol: { status: "enabled" },
  })
  const submitted = [rows[1], rows[0]]
  const results = legacyUserDeletionFailures([
    { status: "fulfilled", value: undefined },
    { status: "rejected", reason: { status: 403 } },
  ])
  assert.deepEqual(results, [{ index: 1, confirmed: true, reason: { status: 403 } }])
  assert.deepEqual(
    remainingUsers(
      rows,
      submitted,
      results.map(({ index }) => index),
    ),
    {
      rows: [rows[0], rows[2]],
      selection: { alice: true },
    },
  )
  assert.deepEqual(remainingUsers(rows, submitted, [0, 1]), { rows, selection: { alice: true, bob: true } })
  assert.deepEqual(remainingUsers(rows, submitted, []), { rows: [rows[2]], selection: {} })
})

test("legacy timeouts, transport errors and server failures require a readback before retry", () => {
  for (const reason of [new Error("disconnected"), { status: 408 }, { status: 500 }, { status: 503 }, undefined]) {
    const failures = legacyUserDeletionFailures([{ status: "rejected", reason }])
    assert.equal(failures.length, 1)
    assert.equal(failures[0].confirmed, false)
  }
  assert.deepEqual(legacyUserDeletionFailures([{ status: "fulfilled", value: undefined }]), [])
})

test("a lone batch failure retains its method and etag, while a newly selected user still uses single deletion", () => {
  const users = [user("alice", "a"), user("bob", "b"), user("carol", "c")]
  const selected = users.slice(0, 2)
  const batch = userDeletionBatch(users, selected, "operator")
  assert.ok(batch)
  const { rows } = batch.remaining([1])
  const submitted = new Set(selected)
  assert.deepEqual(userDeletionBatch(rows, [rows[0]], "operator", submitted)?.requests, [batch.requests[1]])
  assert.equal(userDeletionBatch(rows, [rows[1]], "operator", submitted), undefined)
  const replacement = user("bob", "e")
  assert.equal(userDeletionBatch([replacement], [replacement], "operator", submitted), undefined)
  assert.equal(userDeletionBatch([replacement], [rows[0]], "operator", submitted), undefined)
})
