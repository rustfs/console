import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { Window } from "happy-dom"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import type { DirectoryPage, DirectoryReader } from "@/lib/admin-directory"

type Reader = Parameters<typeof useDirectoryPage<string, string>>[0]

async function mount(t: TestContext, reader: Reader, sortByName = true) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let page!: ReturnType<typeof useDirectoryPage<string, string>>
  let enabled = true,
    search = ""
  function Probe() {
    page = useDirectoryPage(reader, { enabled, search, sortByName })
    return null
  }
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const settle = async () => act(async () => browser.happyDOM.waitUntilComplete())
  const render = async () => {
    await act(async () => root.render(createElement(Probe)))
    await settle()
  }
  await render()
  return {
    get page() {
      return page
    },
    async update(action: () => void) {
      await act(action)
      await settle()
    },
    async filter(value: string) {
      search = value
      await render()
    },
    async changeIdentity(next: Reader) {
      reader = next
      await render()
    },
    async revoke() {
      enabled = false
      await render()
    },
  }
}

test("a directory cursor belongs to the active page, filter and order, never the full directory", async (t) => {
  const calls: unknown[] = []
  const fixture = await mount(t, async ({ pageSize, pageToken, search, orderBy }) => {
    calls.push([pageSize, pageToken, search, orderBy])
    return { server: true, rows: pageToken ? ["second"] : ["first"], nextPageToken: pageToken ? undefined : "next" }
  })
  assert.equal(calls.length, 1)
  assert.deepEqual(fixture.page.rows, ["first"])
  await fixture.update(fixture.page.next!)
  assert.deepEqual(fixture.page.rows, ["second"])
  assert.equal(fixture.page.page, 2)
  await fixture.update(fixture.page.previous!)
  assert.equal(fixture.page.page, 1)
  await fixture.update(fixture.page.next!)
  await fixture.filter(" Team ")
  assert.equal(fixture.page.page, 1)
  await fixture.update(fixture.page.next!)
  await fixture.update(() => fixture.page.sorting!.onChange([{ id: "accessKey", desc: true }]))
  assert.deepEqual(calls, [
    [50, undefined, "", "name"],
    [50, "next", "", "name"],
    [50, undefined, "", "name"],
    [50, "next", "", "name"],
    [50, undefined, "Team", "name"],
    [50, "next", "Team", "name"],
    [50, undefined, "Team", "name desc"],
  ])
})

test("a repeated directory cursor stops without replay and an explicit retry starts a new first page", async (t) => {
  const calls: (string | undefined)[] = []
  const fixture = await mount(t, async ({ pageToken }) => {
    calls.push(pageToken)
    return { server: true, rows: [], nextPageToken: pageToken === "one" ? "two" : "one" }
  })
  await fixture.update(fixture.page.next!)
  await fixture.update(fixture.page.next!)
  assert.equal(fixture.page.error, true)
  assert.equal(fixture.page.next, undefined)
  assert.equal(fixture.page.previous, undefined)
  assert.deepEqual(calls, [undefined, "one", "two"])
  await fixture.update(fixture.page.refresh)
  assert.deepEqual(calls, [undefined, "one", "two", undefined])
  assert.equal(fixture.page.error, false)
})

test("session switches discard late requests, legacy filtering stays local, and denial hides all rows", async (t) => {
  const pending = Promise.withResolvers<DirectoryPage<string>>()
  let prior: AbortSignal | undefined
  const fixture = await mount(t, async ({ pageToken }, signal) => {
    if (pageToken) {
      prior = signal
      return pending.promise
    }
    return { server: true, rows: ["old"], nextPageToken: "old-token" }
  })
  await fixture.update(fixture.page.next!)
  assert.deepEqual(fixture.page.rows, [])
  const next = t.mock.fn<DirectoryReader<string>>(async ({ pageToken }) => {
    assert.equal(pageToken, undefined)
    return { server: false, rows: ["active"] }
  })
  await fixture.changeIdentity(next)
  assert.equal(prior?.aborted, true)
  await fixture.update(() => pending.resolve({ server: true, rows: ["stale"] }))
  await fixture.filter("active")
  assert.deepEqual(fixture.page.rows, ["active"])
  assert.equal(fixture.page.server, false)
  assert.equal(fixture.page.next, undefined)
  assert.equal(next.mock.callCount(), 1)
  await fixture.revoke()
  assert.deepEqual(fixture.page.rows, [])
  assert.equal(next.mock.callCount(), 1)
})

test("a target module snapshot follows its page and only unsupported first reads select legacy", async (t) => {
  const fixture = await mount(
    t,
    async ({ pageToken }) => {
      if (pageToken) return undefined
      return { server: true, rows: ["one"], metadata: "AVAILABLE", nextPageToken: "cursor" }
    },
    false,
  )
  assert.equal(fixture.page.metadata, "AVAILABLE")
  assert.equal(fixture.page.legacy, false)
  await fixture.update(fixture.page.next!)
  assert.equal(fixture.page.error, true)
  assert.equal(fixture.page.legacy, false)
  assert.equal(fixture.page.metadata, undefined)
  assert.deepEqual(fixture.page.rows, [])
  await fixture.changeIdentity(async () => {
    throw new Error("discovery timeout")
  })
  assert.equal(fixture.page.error, true)
  assert.equal(fixture.page.legacy, false)
  const unsupported = t.mock.fn(async () => undefined)
  await fixture.changeIdentity(unsupported)
  assert.equal(fixture.page.error, false)
  assert.equal(fixture.page.legacy, true)
  await fixture.filter("local")
  assert.equal(unsupported.mock.callCount(), 1)
  await fixture.revoke()
  assert.equal(fixture.page.legacy, false)
})

test("subscription cursors and retries stay scoped to the expanded notification target", async (t) => {
  const { targetSubscriptions } = await import("@/lib/admin-targets")
  const later = Promise.withResolvers<unknown>()
  const calls: string[] = []
  let previous: AbortSignal | undefined
  const list = targetSubscriptions(
    async () => true,
    async (_, { id, query, scope }) => {
      const token = query.get("pageToken")
      calls.push(id + "/" + (token ?? "first"))
      if (id === "webhook:one") {
        if (!token) return { subscriptions: [], nextPageToken: "more" }
        previous = scope
        return later.promise
      }
      if (calls.length === 3) throw new Error("unavailable")
      return {
        subscriptions: [
          {
            name: `notificationTargets/${id}/subscriptions/${"d".repeat(64)}`,
            bucket: "new-target",
            events: ["s3:ObjectCreated:Put"],
          },
        ],
      }
    },
    new AbortController().signal,
  )
  function reader(target: string): Reader {
    const read = list("webhook", target)
    return async (query, signal) => {
      const result = await read(query, signal)
      return result && { ...result, rows: result.rows.map((item) => item.bucket) }
    }
  }
  const fixture = await mount(t, reader("one"), false)
  assert.deepEqual(fixture.page.rows, [])
  await fixture.update(fixture.page.next!)
  await fixture.changeIdentity(reader("two"))
  assert.equal(previous?.aborted, true)
  assert.equal(fixture.page.error, true)
  await fixture.update(fixture.page.refresh)
  await fixture.update(() => later.resolve({ subscriptions: [] }))
  assert.deepEqual(fixture.page.rows, ["new-target"])
  assert.equal(fixture.page.page, 1)
  assert.equal(fixture.page.previous, undefined)
  assert.deepEqual(calls, ["webhook:one/first", "webhook:one/more", "webhook:two/first", "webhook:two/first"])
})
