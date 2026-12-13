import test from "node:test"
import assert from "node:assert/strict"
import { createStorageUnitStore } from "../../lib/storage-unit-settings"
import type { StorageUnitSystem } from "../../lib/storage-units"

const snapshot = (mode: StorageUnitSystem, can_update = true) => ({ mode, can_update })
const defer = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((f) => (resolve = f))
  return { promise, resolve }
}

test("reads a shared setting in a new session, including for read-only users", async () => {
  let mode: StorageUnitSystem = "binary"
  const admin = createStorageUnitStore({
    async get() {
      return snapshot(mode)
    },
    async put(path, data, options) {
      assert.equal(path, "/storage-units")
      assert.deepEqual(data, { mode: "decimal" })
      assert.ok(options?.suppress403Redirect)
      mode = "decimal"
      return snapshot(mode)
    },
  })
  const newViewer = () =>
    createStorageUnitStore({
      async get(path, options) {
        assert.equal(path, "/storage-units")
        assert.ok(options?.suppress403Redirect)
        assert.equal(options?.dedupe, false)
        return snapshot(mode, false)
      },
      async put() {
        assert.fail("a read-only client must not send a mutation")
      },
    })
  const viewer = newViewer()

  await Promise.all([admin.refresh(), viewer.refresh()])
  assert.equal(viewer.getSnapshot().mode, "binary")
  await admin.save("decimal")
  assert.equal(admin.getSnapshot().mode, "decimal")
  await viewer.refresh()
  assert.equal(viewer.getSnapshot().mode, "decimal")
  await assert.rejects(viewer.save("binary"))
  const freshSession = newViewer()
  await freshSession.refresh()
  assert.equal(freshSession.getSnapshot().mode, "decimal")
})

test("does not optimistically update and discards a pending GET older than a successful save", async () => {
  const oldRead = defer<ReturnType<typeof snapshot>>()
  const write = defer<ReturnType<typeof snapshot>>()
  let reads = 0
  const store = createStorageUnitStore({
    async get() {
      return ++reads === 1 ? snapshot("binary") : oldRead.promise
    },
    async put() {
      return write.promise
    },
  })
  await store.refresh()
  const read = store.refresh()
  assert.equal(store.refresh(), read)
  const save = store.save("decimal")
  assert.equal(store.getSnapshot().mode, "binary")
  await assert.rejects(store.save("decimal"))
  write.resolve(snapshot("decimal"))
  await save
  oldRead.resolve(snapshot("binary"))
  await read
  assert.equal(store.getSnapshot().mode, "decimal")
})

test("does not treat an unavailable or malformed configuration as a confirmed binary setting", async () => {
  let response: unknown = snapshot("decimal")
  const store = createStorageUnitStore({
    async get() {
      if (response instanceof Error) throw response
      return response
    },
    async put() {
      throw new Error("write denied")
    },
  })
  assert.equal(store.getServerSnapshot().mode, "binary")
  assert.equal(store.getServerSnapshot().status, "loading")
  await store.refresh()
  await assert.rejects(store.save("binary"))
  assert.deepEqual(store.getSnapshot(), { mode: "decimal", canUpdate: false, status: "unavailable", saving: false })
  for (response of [null, {}, { mode: "si", can_update: true }, new Error("offline")]) {
    await store.refresh()
    assert.equal(store.getSnapshot().mode, "decimal")
    assert.equal(store.getSnapshot().status, "unavailable")
  }
  response = snapshot("binary", false)
  await store.refresh()
  assert.equal(store.getSnapshot().mode, "binary")
  assert.equal(store.getSnapshot().status, "ready")
})

test("a fresh read after a failed write does not wait for a stale request", async () => {
  const oldRead = defer<ReturnType<typeof snapshot>>()
  let reads = 0
  const store = createStorageUnitStore({
    async get() {
      if (++reads === 2) return oldRead.promise
      return snapshot(reads === 1 ? "binary" : "decimal")
    },
    async put() {
      throw new Error("network connection lost after request")
    },
  })
  await store.refresh()
  const stale = store.refresh()
  await assert.rejects(store.save("decimal"))
  await store.refresh()
  assert.equal(store.getSnapshot().mode, "decimal")
  oldRead.resolve(snapshot("binary"))
  await stale
  assert.equal(store.getSnapshot().mode, "decimal")
})
