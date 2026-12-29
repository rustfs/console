import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"

const mocksKey = Symbol.for("console-status")
const dataUrl = (src: string) => "data:text/javascript," + encodeURIComponent(src)
const mocks = dataUrl(`
  const state = () => globalThis[Symbol.for("console-status")]
  export const useApi = () => state().api
  export const useAdmin = () => state().admin
  export const useActionChecks = () => {}
  export const usePermissions = () => ({
    hasFetchedPolicy: state().hasFetchedPolicy,
    canAction: action => state().allowed.has(action),
    hasPendingChecks: () => state().resolving,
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
async function mountStatus(
  t: TestContext,
  grants: string[],
  mode: "sections" | "auto" = "sections",
  hasFetchedPolicy = true,
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const original = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const calls: { path: string; options: RequestOptions }[] = []
  const replies: Record<string, () => unknown> = {
    system: () => ({ objects: { count: 100 }, admin_discovery: true }),
    usage: () => ({ total_capacity: 10 }),
    storage: () => ({ backend: { StandardSCParity: 2 } }),
  }
  const api = {
    get: async (path: string, options: RequestOptions) => {
      calls.push({ path, options })
      return replies[path]()
    },
  }
  const v5Requests: string[] = []
  const sampleTime = "2026-03-06T12:00:00Z"
  const transport = {
    async fetch(input: string | Request) {
      const url = new URL(String(input))
      v5Requests.push(url.pathname + url.search)
      if (url.pathname.endsWith("/apiCapabilities")) {
        return Response.json({
          name: "apiCapabilities",
          apiVersion: "v5",
          methods: ["GetCluster", "GetDataUsage", "GetStorage", "GetClusterSnapshot"],
          features: ["CLUSTER_SECTIONS"],
        })
      }
      return Response.json({
        name: "clusterSnapshot",
        sampleTime,
        partial: true,
        systemStatus: { state: "PERMISSION_DENIED" },
        usageStatus: { state: "AVAILABLE", sampleTime },
        usage: { name: "dataUsage", partial: false, objects: "9007199254740993", usedBytes: "0" },
        storageStatus: { state: "UNAVAILABLE" },
      })
    },
  }
  const connect = () =>
    mode === "sections"
      ? {
          async getRunningStatus(sections: string[], signal: AbortSignal) {
            const entries = await Promise.all(
              sections.map(async (section) => {
                const key = section === "usage" ? "capacity" : section
                try {
                  const value = await api.get(section, { signal })
                  return [key, { value, updatedAt: new Date() }]
                } catch (e) {
                  return [key, { error: (e as { status?: number }).status === 403 ? "denied" : "failed" }]
                }
              }),
            )
            return Object.fromEntries(entries)
          },
        }
      : createAdminClient(
          Object.assign(new ApiClient(transport, { baseUrl: "https://management.example.test/rustfs/admin/v5" }), api),
          transport,
          {
            signal: new AbortController().signal,
            errorHandler: new ApiErrorHandler(),
          },
        )
  const state = {
    api,
    admin: connect(),
    allowed: new Set(grants),
    usageHint: false,
    resolving: false,
    hasFetchedPolicy,
  }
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
  return { read: () => current, calls, replies, state, render, connect, v5Requests }
}

test("status only requests sources allowed for the current session and discards revoked data", async (t) => {
  const { read, calls, state, render } = await mountStatus(t, ["admin:ServerInfo"])
  assert.deepEqual(
    calls.map((call) => call.path),
    ["system"],
  )
  assert.equal(read().system?.value?.objects?.count, 100)
  state.allowed = new Set(["admin:StorageInfo"])
  state.usageHint = true
  await render()
  assert.deepEqual(
    calls.map((call) => call.path),
    ["system", "usage", "storage"],
  )
  assert.ok(calls.every((call) => call.options.signal instanceof AbortSignal))
  assert.equal(read().system, undefined)
  assert.equal(read().capacity?.value?.total_capacity, 10)
  assert.equal(read().storage?.value?.backend?.StandardSCParity, 2)
  state.usageHint = false
  state.allowed.clear()
  await render()
  assert.equal(calls.length, 3)
  assert.equal(read().capacity, undefined)
  assert.equal(read().storage, undefined)
})

test("retain last successful data only for transient failures, never after denial", async (t) => {
  const { read, replies } = await mountStatus(t, ["admin:DataUsageInfo", "admin:ServerInfo"])
  const previous = read().capacity
  replies["usage"] = () => Promise.reject({ status: 503 })
  await act(async () => read().refetch())
  assert.deepEqual(read().capacity, { ...previous, error: "failed" })
  assert.equal(read().system?.error, undefined)
  replies["usage"] = () => Promise.reject({ status: 403 })
  await act(async () => read().refetch())
  assert.deepEqual(read().capacity, { error: "denied" })
  assert.equal(read().system?.value?.objects?.count, 100)
})

test("one refresh at a time and no late results across client changes", async (t) => {
  const { read, replies, state, render, calls, connect } = await mountStatus(t, ["admin:ServerInfo"])
  const { promise, resolve } = Promise.withResolvers<unknown>()
  replies["system"] = () => promise
  let pending: Promise<void> | undefined
  await act(async () => {
    pending = read().refetch()
    await read().refetch()
  })
  assert.equal(calls.length, 2)
  state.admin = connect()
  replies["system"] = () => ({ objects: { count: 0 } })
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
  assert.equal(calls.filter(({ path }) => path === "usage").length, 1)
  assert.equal(read().capacity?.value?.total_capacity, 10)
  assert.equal(read().system?.value?.objects?.count, 100)
  assert.equal(read().storage, undefined)
  state.usageHint = false
  await render()
  assert.equal(read().capacity, undefined)
  assert.equal(calls.filter(({ path }) => path === "usage").length, 1)
})

test("an early administrator grant waits for the initial policy and its permission refresh", async (t) => {
  const { read, state, render, v5Requests } = await mountStatus(t, ["admin:ServerInfo"], "auto", false)
  assert.equal(read().loading, true)
  assert.deepEqual(v5Requests, ["/rustfs/admin/v5/apiCapabilities"])
  state.hasFetchedPolicy = true
  state.resolving = true
  await render()
  assert.equal(v5Requests.length, 1)
  state.resolving = false
  await render()
  assert.deepEqual(v5Requests, ["/rustfs/admin/v5/apiCapabilities", "/rustfs/admin/v5/clusterSnapshot?sections=system"])
})

test("one v5 status read waits for permission resolution and discards unavailable and revoked sections", async (t) => {
  const { read, calls, state, render, v5Requests } = await mountStatus(t, [], "auto")
  state.allowed = new Set(["admin:ServerInfo", "admin:DataUsageInfo", "admin:StorageInfo"])
  state.resolving = true
  await render()
  assert.deepEqual(v5Requests, ["/rustfs/admin/v5/apiCapabilities"])
  state.resolving = false
  await render()
  assert.deepEqual(v5Requests, [
    "/rustfs/admin/v5/apiCapabilities",
    "/rustfs/admin/v5/clusterSnapshot?sections=system&sections=usage&sections=storage",
  ])
  assert.equal(read().inventory?.value?.measuredObjects, 9007199254740993n)
  assert.equal(read().inventory?.value?.measuredBytes, 0n)
  assert.deepEqual(read().system, { error: "denied" })
  assert.deepEqual(read().storage, { error: "failed" })
  state.allowed = new Set(["admin:ServerInfo"])
  await render()
  assert.equal(read().inventory, undefined)
  assert.equal(v5Requests.at(-1), "/rustfs/admin/v5/clusterSnapshot?sections=system")
  assert.equal(v5Requests.length, 3)
  assert.deepEqual(calls, [])
})
