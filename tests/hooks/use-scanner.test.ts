import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { ScannerDataState } from "../../hooks/use-scanner"
import { SCANNER_ERROR_MESSAGES } from "../../lib/scanner"

const mocksKey = Symbol.for("use-scanner-hook-fixture")

const source = ts
  .transpileModule(readFileSync(new URL("../../hooks/use-scanner.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext },
  })
  .outputText.replace(/from "([^"]+)"/g, (_, specifier: string) => {
    if (specifier === "@/contexts/api-context") {
      const stub = `export const useAdmin = () => globalThis[Symbol.for("use-scanner-hook-fixture")].admin; export const useApi = () => globalThis[Symbol.for("use-scanner-hook-fixture")].api;`
      return `from "data:text/javascript,${encodeURIComponent(stub)}"`
    }
    if (specifier === "@/lib/scanner") {
      return `from "${new URL("../../lib/scanner.ts", import.meta.url).href}"`
    }
    if (!specifier.startsWith("@/")) return `from "${import.meta.resolve(specifier)}"`
    throw new Error(`Unexpected import: ${specifier}`)
  })

const { useScannerData } = (await import(
  `data:text/javascript,${encodeURIComponent(source)}`
)) as typeof import("../../hooks/use-scanner")

function progressResponse(state = "scanning", cycle = 7) {
  return {
    enabled: true,
    disabled_reason: null,
    state,
    cycle,
    started_at: "2026-12-25T10:00:00Z",
    sampled_at: "2026-12-25T10:01:00Z",
    nodes_total: 2,
    nodes_responded: 2,
    leader: "node-a",
    last_attempt: null,
    last_success_at: null,
    buckets: { total: 4, completed: 1, active: 1, remaining: 2 },
    objects: { scanned: 50, estimated_total: 100, estimated_remaining: 50, observed_rate_per_second: 5 },
    eta: { state: "available", seconds: 10, reason: null },
    checkpoint: null,
  }
}

type Deferred<T> = ReturnType<typeof Promise.withResolvers<T>>

interface PendingRequest {
  path: string
  method: string
  options?: Record<string, unknown>
  deferred: Deferred<unknown>
  signal?: AbortSignal
}

async function mount(t: TestContext, native = true) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const requests: PendingRequest[] = []
  const request = (method: string, path: string, options?: Record<string, unknown>, body?: unknown) => {
    const deferred = Promise.withResolvers<unknown>()
    const signal = (options as { signal?: AbortSignal } | undefined)?.signal
    requests.push({ path, method, options, deferred, signal })
    signal?.addEventListener("abort", () => {
      deferred.reject(Object.assign(new Error("Aborted"), { name: "AbortError" }))
    })
    void body
    return deferred.promise
  }
  const api = {
    get: (path: string, options?: Record<string, unknown>) => request("GET", path, options),
    put: (path: string, body: unknown, options?: Record<string, unknown>) => request("PUT", path, options, body),
  }
  const admin = {
    selectScanner: async () =>
      native ? (signal: AbortSignal) => request("GET", "/v5/scanner", { signal }) : undefined,
  }
  Reflect.set(globalThis, mocksKey, { api, admin })
  let latest!: ScannerDataState
  function Probe() {
    latest = useScannerData()
    return null
  }
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
  await act(async () => {
    root.render(createElement(Probe))
  })
  t.after(cleanup)
  return {
    get state() {
      return latest
    },
    requests,
    cleanup,
    browser,
    async resolve(request: PendingRequest, value: unknown) {
      await act(async () => {
        request.deferred.resolve(value)
        await Promise.resolve()
      })
    },
    async reject(request: PendingRequest, error: unknown) {
      await act(async () => {
        request.deferred.reject(error)
        await Promise.resolve()
      })
    },
  }
}

test("missing scanner capability never dispatches a legacy request", async (t) => {
  const mounted = await mount(t, false)
  assert.equal(mounted.state.progressUnavailable, true)
  assert.equal(mounted.state.configUnavailable, true)
  await mounted.state.reloadConfig()
  await assert.rejects(mounted.state.saveConfig({ speed: "fast" }))
  assert.deepEqual(mounted.requests, [])
})

test("useScannerData reuses an in-flight progress request across polls and refresh", async (t) => {
  const mounted = await mount(t)
  const first = mounted.requests.find((item) => item.path === "/v5/scanner")!
  await mounted.resolve(first, progressResponse("scanning", 1))

  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
  })
  const polled = mounted.requests.filter((item) => item.path === "/v5/scanner").at(-1)!
  assert.notEqual(polled, first)
  const progressCount = mounted.requests.filter((item) => item.path === "/v5/scanner").length

  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
    void mounted.state.refetch()
  })
  assert.equal(mounted.requests.filter((item) => item.path === "/v5/scanner").length, progressCount)
  assert.equal(polled.signal?.aborted, false)
  assert.equal(mounted.state.refreshing, true)

  await mounted.resolve(polled, progressResponse("idle", 2))
  assert.equal(mounted.state.progress?.cycle, 2)
  assert.equal(mounted.state.progress?.state, "idle")
  assert.equal(mounted.state.refreshing, false)
})

test("useScannerData reports unavailable endpoints and preserves the last observation", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner")!
  await mounted.reject(progress, Object.assign(new Error("Not Found"), { status: 404 }))
  assert.equal(mounted.state.progressUnavailable, true)
  assert.equal(mounted.state.configUnavailable, true)
  assert.equal(mounted.state.progressError, "Not Found")
  assert.equal(mounted.state.loading, false)

  await act(async () => {
    void mounted.state.refetch()
  })
  const nextProgress = mounted.requests.filter((item) => item.path === "/v5/scanner").at(-1)!
  await mounted.resolve(nextProgress, progressResponse("scanning", 9))
  assert.equal(mounted.state.progress?.cycle, 9)
  assert.equal(mounted.state.progressError, null)
  assert.equal(mounted.state.progressUnavailable, false)

  await act(async () => {
    void mounted.state.refetch()
  })
  const failedProgress = mounted.requests.filter((item) => item.path === "/v5/scanner").at(-1)!
  await mounted.reject(failedProgress, new Error("Scanner progress request timed out."))
  assert.equal(mounted.state.progress?.cycle, 9)
  assert.equal(mounted.state.progressError, "Scanner progress request timed out.")
})

test("useScannerData treats unsupported endpoints as unavailable and stops automatic polling", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner")!
  await mounted.reject(progress, Object.assign(new Error("Not Implemented"), { status: 501, code: "NotImplemented" }))
  assert.equal(mounted.state.progressUnavailable, true)
  assert.equal(mounted.state.configUnavailable, true)
  assert.equal(mounted.state.loading, false)

  const requestCount = mounted.requests.length
  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
  })
  assert.equal(mounted.requests.length, requestCount)

  await act(async () => {
    void mounted.state.refetch()
  })
  const nextProgress = mounted.requests.filter((item) => item.path === "/v5/scanner").at(-1)!
  await mounted.resolve(nextProgress, progressResponse())
  assert.equal(mounted.state.progressUnavailable, false)
  assert.equal(mounted.state.configUnavailable, true)

  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
  })
  const polled = mounted.requests.filter((item) => item.path === "/v5/scanner").at(-1)!
  assert.notEqual(polled, nextProgress)
  await mounted.reject(polled, Object.assign(new Error("Bad Request"), { status: 400, code: "NotImplemented" }))
  assert.equal(mounted.state.progressUnavailable, true)

  const afterFailure = mounted.requests.length
  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
  })
  assert.equal(mounted.requests.length, afterFailure)
})

test("useScannerData times out a stalled progress request and keeps the last observation", async (t) => {
  const mounted = await mount(t)
  const initialProgress = mounted.requests.find((item) => item.path === "/v5/scanner")!
  await mounted.resolve(initialProgress, progressResponse("scanning", 4))

  const timers: Array<{ callback: () => void; delay: number }> = []
  const browserWindow = mounted.browser as unknown as {
    setTimeout: (callback: () => void, delay: number) => number
    clearTimeout: (id: number) => void
  }
  browserWindow.setTimeout = (callback, delay) => {
    timers.push({ callback, delay })
    return timers.length
  }
  browserWindow.clearTimeout = () => {}

  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
  })
  const stalled = mounted.requests.filter((item) => item.path === "/v5/scanner").at(-1)!
  assert.equal(timers.at(-1)?.delay, 12000)

  await act(async () => {
    timers.at(-1)?.callback()
    await Promise.resolve()
  })
  assert.equal(stalled.signal?.aborted, true)
  assert.equal(mounted.state.progress?.cycle, 4)
  assert.equal(mounted.state.progressError, SCANNER_ERROR_MESSAGES.requestTimeout)
})

test("useScannerData aborts pending requests on unmount", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner")!
  await mounted.cleanup()
  assert.equal(progress.signal?.aborted, true)
})

test("native scanner reads summary without inventing runtime settings or using legacy writes", async (t) => {
  const mounted = await mount(t, true)
  assert.equal(mounted.state.configUnavailable, true)
  assert.equal(mounted.requests[0].path, "/v5/scanner")
  await mounted.resolve(mounted.requests[0], { enabled: true, state: "idle", cycle: 9 })
  assert.equal(mounted.state.progress?.cycle, 9)
  assert.equal(mounted.state.progress?.checkpoint, undefined)
  await act(async () => {
    await assert.rejects(mounted.state.saveConfig({ speed: "fast" }))
  })
  assert.equal(mounted.requests.length, 1)
})
