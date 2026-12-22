import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"

const mocksKey = Symbol.for("console-status")
const dataUrl = (src: string) => "data:text/javascript," + encodeURIComponent(src)
const mocks = dataUrl(`
  const state = () => globalThis[Symbol.for("console-status")]
  export const useApi = () => state().api
  export const useActionChecks = () => {}
  export const usePermissions = () => ({
    canAction: action => state().allowed.has(action),
    mayReadDataUsage: () => state().allowed.has("admin:DataUsageInfo") || state().usageHint,
  })
`)

function hookUrl(name: string): string {
  const source = ts.transpileModule(readFileSync(new URL("../../hooks/" + name + ".ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText
  return dataUrl(
    source.replace(/from "([^"]+)"/g, (_, specifier: string) => {
      const url =
        specifier === "@/contexts/api-context" || specifier === "@/hooks/use-permissions"
          ? mocks
          : specifier === "@/hooks/use-system"
            ? hookUrl("use-system")
            : specifier.startsWith("@/")
              ? new URL("../../" + specifier.slice(2) + ".ts", import.meta.url).href
              : import.meta.resolve(specifier)
      return 'from "' + url + '"'
    }),
  )
}
const { usePerformanceData } = (await import(
  hookUrl("use-performance-data")
)) as typeof import("../../hooks/use-performance-data")

type RequestOptions = { signal: AbortSignal; params?: unknown; suppress403Redirect?: boolean }
async function mountStatus(t: TestContext, grants: string[]) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const original = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const calls: { path: string; options: RequestOptions }[] = []
  const replies: Record<string, () => unknown> = {
    "/info": () => ({ objects: { count: 100 }, admin_discovery: true }),
    "/datausageinfo": () => ({ total_capacity: 10 }),
    "/storageinfo": () => ({ backend: { standardSCParity: 2 } }),
  }
  const api = {
    get: async (path: string, options: RequestOptions) => {
      calls.push({ path, options })
      return replies[path]()
    },
  }
  const state = { api, allowed: new Set(grants), usageHint: false }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: state })
  let current: ReturnType<typeof usePerformanceData>
  function Harness() {
    current = usePerformanceData()
    return null
  }
  const root = createRoot(browser.document.createElement("div") as unknown as Element)
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const render = async () => act(async () => root.render(createElement(Harness)))
  await render()
  return { read: () => current, calls, replies, state, render }
}

test("status only requests sources allowed for the current session and discards revoked data", async (t) => {
  const { read, calls, state, render } = await mountStatus(t, ["admin:ServerInfo"])
  assert.deepEqual(
    calls.map((call) => call.path),
    ["/info"],
  )
  assert.deepEqual(calls[0].options.params, { include: "inventory" })
  assert.equal(read().system?.value?.objects?.count, 100)
  state.allowed = new Set(["admin:StorageInfo"])
  state.usageHint = true
  await render()
  assert.deepEqual(
    calls.map((call) => call.path),
    ["/info", "/datausageinfo", "/storageinfo"],
  )
  assert.ok(calls.every((call) => call.options.suppress403Redirect))
  assert.equal(read().system, undefined)
  assert.equal(read().usage?.value?.total_capacity, 10)
  assert.equal(read().storage?.value?.backend?.StandardSCParity, 2)
  state.usageHint = false
  state.allowed.clear()
  await render()
  assert.equal(calls.length, 3)
  assert.equal(read().usage, undefined)
  assert.equal(read().storage, undefined)
})

test("retain last successful data only for transient failures, never after denial", async (t) => {
  const { read, replies } = await mountStatus(t, ["admin:DataUsageInfo", "admin:ServerInfo"])
  const previous = read().usage
  replies["/datausageinfo"] = () => Promise.reject({ status: 503 })
  await act(async () => read().refetch())
  assert.deepEqual(read().usage, { ...previous, error: "failed" })
  assert.equal(read().system?.error, undefined)
  replies["/datausageinfo"] = () => Promise.reject({ status: 403 })
  await act(async () => read().refetch())
  assert.deepEqual(read().usage, { error: "denied" })
  assert.equal(read().system?.value?.objects?.count, 100)
})

test("one refresh at a time and no late results across client changes", async (t) => {
  const { read, replies, state, render, calls } = await mountStatus(t, ["admin:ServerInfo"])
  const { promise, resolve } = Promise.withResolvers<unknown>()
  replies["/info"] = () => promise
  let pending: Promise<void> | undefined
  await act(async () => {
    pending = read().refetch()
    await read().refetch()
  })
  assert.equal(calls.length, 2)
  state.api = { ...state.api }
  replies["/info"] = () => ({ objects: { count: 0 } })
  await render()
  assert.ok(calls[1].options.signal.aborted)
  await act(async () => {
    resolve({ objects: { count: 200 } })
    await pending
  })
  assert.equal(read().system?.value?.objects?.count, 0)
})

test("status requests usage alongside server inventory when only global ListBucket discovery is available", async (t) => {
  const { read, calls, state, render } = await mountStatus(t, ["admin:ServerInfo"])
  state.usageHint = true
  await render()
  assert.equal(calls.filter(({ path }) => path === "/datausageinfo").length, 1)
  assert.equal(read().usage?.value?.total_capacity, 10)
  assert.equal(read().system?.value?.objects?.count, 100)
  assert.equal(read().storage, undefined)
  state.usageHint = false
  await render()
  assert.equal(read().usage, undefined)
  assert.equal(calls.filter(({ path }) => path === "/datausageinfo").length, 1)
})
