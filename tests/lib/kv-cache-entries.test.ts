import assert from "node:assert/strict"
import test from "node:test"
import { removeEntries, selectEntryKeys } from "../../lib/kv-cache/entries"

test("selection preserves click order, whitespace and literal keys when adding the rest of a page", () => {
  const page = ["10", "2", " a ", "__proto__"]
  const selected = selectEntryKeys(["2", "10"], page, true)
  assert.deepEqual(selected, ["2", "10", " a ", "__proto__"])
  const removed = selectEntryKeys(selected, ["10"], false)
  assert.deepEqual(selectEntryKeys(removed, ["10"], true), ["2", " a ", "__proto__", "10"])
  assert.deepEqual(selectEntryKeys(selected, page, false), [])
})

test("a failed bucket binding check blocks every delete", async () => {
  const actions = {
    confirmBinding: async () => {
      throw new Error("not a KV bucket")
    },
    canDelete: async () => true,
    remove: async () => assert.fail("should not delete"),
  }
  await assert.rejects(removeEntries(["a", "b"], actions, new AbortController().signal), /not a KV bucket/)
})

test("deletion retries only failed keys, with a new binding check and per-key authorization", async () => {
  const attempts: string[] = []
  let confirmed = 0
  const actions = {
    confirmBinding: async () => ++confirmed,
    canDelete: async (key: string) => confirmed > 1 || key !== "private",
    remove: async (key: string) => {
      attempts.push(key)
      if (confirmed === 1 && key === "unreachable") throw new Error("offline")
    },
  }
  const signal = new AbortController().signal
  const result = await removeEntries(["ok", "private", "ok", "unreachable"], actions, signal)
  assert.deepEqual(result.deleted, ["ok"])
  assert.deepEqual(result.retry, ["private", "unreachable"])
  assert.equal(result.failures.get("private"), "permission")
  assert.equal(result.failures.get("unreachable"), "request")
  assert.deepEqual(attempts, ["ok", "unreachable"])
  const retry = await removeEntries(result.retry, actions, signal)
  assert.deepEqual(retry.retry, [])
  assert.deepEqual(attempts, ["ok", "unreachable", "private", "unreachable"])
  assert.equal(confirmed, 2)
})

test("a change of scope while authorization is pending prevents the delete", async () => {
  const controller = new AbortController()
  const attempts: string[] = []
  const result = removeEntries(
    ["x"],
    {
      confirmBinding: async () => {},
      canDelete: async () => {
        controller.abort()
        return true
      },
      remove: async (key) => attempts.push(key),
    },
    controller.signal,
  )
  await assert.rejects(result, { name: "AbortError" })
  assert.deepEqual(attempts, [])
})

test("multi-selection uses bounded concurrency and reports failures in their original order", async () => {
  let active = 0
  let peak = 0
  const keys = Array.from({ length: 25 }, (_, index) => String(index))
  const result = await removeEntries(
    keys,
    {
      confirmBinding: async () => {},
      canDelete: async () => true,
      remove: async (key) => {
        active++
        peak = Math.max(active, peak)
        await Promise.resolve()
        active--
        if (Number(key) % 2 === 0) throw new Error("offline")
      },
    },
    new AbortController().signal,
  )
  assert.equal(peak, 4)
  assert.deepEqual(
    result.retry,
    keys.filter((key) => Number(key) % 2 === 0),
  )
})
