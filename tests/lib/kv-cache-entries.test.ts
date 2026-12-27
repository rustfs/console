import assert from "node:assert/strict"
import test from "node:test"
import {
  canDeleteSelection,
  entryActionChecks,
  kvDeletionBody,
  removeEntries,
  selectEntryKeys,
  validEntryKey,
  validEntryPrefix,
} from "../../lib/kv-cache/entries"

test("empty prefixes are allowed and entry targets are bounded in UTF-8 bytes without changing literal keys", () => {
  assert.equal(validEntryPrefix(""), true)
  assert.equal(validEntryKey(""), false)
  const boundary = "界".repeat(341) + "x"
  for (const key of [boundary, "😀".repeat(256), " a //.../.cache/%2E%2E/ "]) {
    assert.equal(validEntryKey(key), true)
    assert.equal(validEntryPrefix(key), true)
  }
  for (const key of [boundary + "x", "\0", "a\0b", ".", "..", "./a", "a/../b", "a/.", "a/..", "\uD800"]) {
    assert.equal(validEntryKey(key), false)
    assert.equal(validEntryPrefix(key), false)
  }
})

test("one unaddressable key blocks a mixed delete before any permission check or removal", async () => {
  const calls: string[] = []
  await assert.rejects(
    removeEntries(
      ["safe", "bad\0key"],
      {
        confirmBinding: async () => calls.push("binding"),
        canDelete: async (key) => {
          calls.push(key)
          return true
        },
        remove: async (key) => calls.push(key),
      },
      new AbortController().signal,
    ),
    /Invalid cache key/,
  )
  assert.deepEqual(calls, [])
})

test("KV permission batches omit unaddressable keys without dropping them from diagnosis selections", () => {
  const keys = ["a\0b", "a/../b", "safe", "界".repeat(342)]
  const context = { bucket: "cache", objectKey: "safe" }
  assert.deepEqual(entryActionChecks("cache", keys), [
    { action: "s3:GetObject", context },
    { action: "s3:DeleteObject", context },
  ])
  assert.deepEqual(selectEntryKeys([], keys, true), keys)
})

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

test("KV jobs retain exact unversioned keys, reject an unsafe selection in full and require the binding revision", () => {
  const tag = '"' + "a".repeat(64) + '"'
  const keys = ["目录/中文+A%2F: live", "raw/child"]
  assert.deepEqual(JSON.parse(kvDeletionBody(keys, tag)), {
    scope: "SELECTION",
    allVersions: false,
    confirm: true,
    bindingEtag: tag,
    objects: keys.map((object) => ({ object })),
  })
  for (const key of [
    "",
    "/",
    "dir/",
    "/entry",
    "a//b",
    "a/../b",
    "a/./b",
    "a\0b",
    "a\tb",
    "\uD800",
    "界".repeat(342),
  ]) {
    assert.throws(() => kvDeletionBody(["safe", key], tag))
  }
  for (const invalid of [undefined, "", "unquoted", '"short"']) {
    assert.throws(() => kvDeletionBody(keys, invalid))
  }
  assert.throws(() => kvDeletionBody(["same", "same"], tag))
  assert.throws(() => kvDeletionBody([], tag))
  assert.throws(() =>
    kvDeletionBody(
      Array.from({ length: 1001 }, (_, i) => String(i)),
      tag,
    ),
  )
  assert.throws(() =>
    kvDeletionBody(
      Array.from({ length: 1000 }, (_, i) => '"'.repeat(1000) + i),
      tag,
    ),
  )
})

test("KV job permission checks are batched, fail closed on one denial and never run against a stale binding", async () => {
  const calls: string[] = []
  const gate = Promise.withResolvers<void>()
  const controller = new AbortController()
  const checks = {
    confirmBinding: async () => calls.push("binding"),
    canDelete: async (key: string) => {
      calls.push(key)
      await gate.promise
      return key !== "private"
    },
  }
  const keys = ["first", "private", "last"]
  const allowed = canDeleteSelection(keys, checks, controller.signal)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, ["binding", ...keys])
  gate.resolve()
  assert.equal(await allowed, false)
  await assert.rejects(
    canDeleteSelection(
      keys,
      {
        ...checks,
        confirmBinding: async () => {
          throw new Error("Stale KV binding")
        },
      },
      controller.signal,
    ),
    /Stale KV binding/,
  )
  assert.deepEqual(calls, ["binding", ...keys])
  const expired = canDeleteSelection(keys, checks, controller.signal)
  controller.abort()
  await assert.rejects(expired, { name: "AbortError" })
  assert.deepEqual(calls, ["binding", ...keys, "binding"])
})
