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
      const stub = `export const useAdmin = () => globalThis[Symbol.for("use-scanner-hook-fixture")].admin;`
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

function configResponse(canUpdate = true, speed = "default") {
  const value = (item: unknown) => ({ value: item, source: "config" })
  return {
    speed: value(speed),
    delay: value(0.5),
    max_wait_seconds: value(5),
    cycle_interval_seconds: value(60),
    max_concurrent_set_scans: value(4),
    max_concurrent_disk_scans: value(4),
    walkers_per_disk: value(1),
    disk_io_budget_iops: value("auto"),
    disk_io_budget_bytes_per_sec: value("auto"),
    can_update: canUpdate,
    start_delay_seconds: value(null),
    env_managed_config: [],
    config_coverage_complete: true,
  }
}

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
  body?: unknown
  deferred: Deferred<unknown>
  signal: AbortSignal
}

async function mount(t: TestContext) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const requests: PendingRequest[] = []
  const request = (method: string, path: string, signal: AbortSignal, body?: unknown) => {
    const deferred = Promise.withResolvers<unknown>()
    requests.push({ path, method, body, deferred, signal })
    signal.addEventListener("abort", () => deferred.reject(signal.reason))
    return deferred.promise
  }
  const createAdmin = () => ({
    getScannerProgress: (signal: AbortSignal) => request("GET", "/v5/scanner/progress", signal),
    getScannerConfig: (signal: AbortSignal) => request("GET", "/v5/scanner/config", signal),
    updateScannerConfig: (body: unknown, signal: AbortSignal) => request("PUT", "/v5/scanner/config", signal, body),
  })
  Reflect.set(globalThis, mocksKey, { admin: createAdmin() })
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
    async swapAdmin() {
      Reflect.set(globalThis, mocksKey, { admin: createAdmin() })
      await act(async () => {
        root.render(createElement(Probe))
      })
    },
  }
}

test("useScannerData loads progress and config with abortable admin requests", async (t) => {
  const mounted = await mount(t)
  assert.equal(mounted.state.loading, true)
  assert.equal(mounted.state.refreshing, true)
  assert.equal(mounted.state.configLoading, true)
  const progressRequest = mounted.requests.find((item) => item.path === "/v5/scanner/progress")
  const configRequest = mounted.requests.find((item) => item.path === "/v5/scanner/config")
  assert.ok(progressRequest && configRequest)
  assert.ok(progressRequest.signal instanceof AbortSignal)
  assert.ok(configRequest.signal instanceof AbortSignal)
  assert.equal(mounted.requests.length, 2)

  await mounted.resolve(progressRequest, progressResponse())
  assert.equal(mounted.state.progress?.cycle, 7)
  assert.equal(mounted.state.progress?.buckets?.completed, 1)
  assert.equal(mounted.state.progress?.objects.scanned, 50)
  assert.equal(mounted.state.progress?.eta.seconds, 10)
  assert.equal(mounted.state.loading, true)
  await mounted.resolve(configRequest, configResponse())
  assert.equal(mounted.state.config?.canUpdate, true)
  assert.equal(mounted.state.loading, false)
  assert.equal(mounted.state.refreshing, false)
  assert.equal(mounted.state.configLoading, false)
  assert.ok(mounted.state.lastUpdatedAt instanceof Date)
})

test("useScannerData reuses an in-flight progress request across polls and refresh", async (t) => {
  const mounted = await mount(t)
  const first = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(config, configResponse())
  await mounted.resolve(first, progressResponse("scanning", 1))

  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
  })
  const polled = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").at(-1)!
  assert.notEqual(polled, first)
  const progressCount = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").length

  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
    void mounted.state.refetch()
  })
  assert.equal(mounted.requests.filter((item) => item.path === "/v5/scanner/progress").length, progressCount)
  assert.equal(polled.signal.aborted, false)
  assert.equal(mounted.state.refreshing, true)

  await mounted.resolve(polled, progressResponse("idle", 2))
  const refreshedConfig = mounted.requests.filter((item) => item.path === "/v5/scanner/config").at(-1)!
  assert.notEqual(refreshedConfig, config)
  await mounted.resolve(refreshedConfig, configResponse())
  assert.equal(mounted.state.progress?.cycle, 2)
  assert.equal(mounted.state.progress?.state, "idle")
  assert.equal(mounted.state.refreshing, false)
})

test("useScannerData ignores config reads that race with a save", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(progress, progressResponse())
  await mounted.resolve(config, configResponse())

  await act(async () => {
    void mounted.state.reloadConfig()
  })
  const reload = mounted.requests.filter((item) => item.path === "/v5/scanner/config").at(-1)!
  assert.notEqual(reload, config)

  let saved!: ReturnType<ScannerDataState["saveConfig"]>
  await act(async () => {
    saved = mounted.state.saveConfig({ speed: "fast" })
    await Promise.resolve()
  })
  const put = mounted.requests.find((item) => item.method === "PUT")!
  assert.equal(reload.signal.aborted, true)
  assert.equal(mounted.state.saving, true)
  assert.deepEqual(put.body, { speed: "fast" })
  await assert.rejects(mounted.state.saveConfig({ speed: "slow" }), { message: SCANNER_ERROR_MESSAGES.saveInProgress })
  assert.equal(mounted.requests.filter((item) => item.method === "PUT").length, 1)

  await act(async () => {
    await mounted.state.reloadConfig()
  })
  assert.equal(mounted.requests.filter((item) => item.method === "GET" && item.path === "/v5/scanner/config").length, 2)

  await mounted.resolve(put, configResponse(true, "fast"))
  const updated = await saved
  assert.equal(updated.speed.value, "fast")
  assert.equal(mounted.state.config?.speed.value, "fast")
  assert.equal(mounted.state.saving, false)
})

test("useScannerData reports unavailable endpoints and preserves the last observation", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.reject(progress, Object.assign(new Error("Not Found"), { status: 404 }))
  await mounted.reject(config, Object.assign(new Error("Not Found"), { status: 404 }))
  assert.equal(mounted.state.progressUnavailable, true)
  assert.equal(mounted.state.configUnavailable, true)
  assert.equal(mounted.state.progressError, "Not Found")
  await assert.rejects(mounted.state.saveConfig({ speed: "fast" }))
  assert.equal(mounted.requests.length, 2)
  assert.equal(mounted.state.loading, false)

  await act(async () => {
    void mounted.state.refetch()
  })
  const nextProgress = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").at(-1)!
  const nextConfig = mounted.requests.filter((item) => item.path === "/v5/scanner/config").at(-1)!
  await mounted.resolve(nextProgress, progressResponse("scanning", 9))
  await mounted.resolve(nextConfig, configResponse())
  assert.equal(mounted.state.progress?.cycle, 9)
  assert.equal(mounted.state.progressError, null)
  assert.equal(mounted.state.progressUnavailable, false)

  await act(async () => {
    void mounted.state.refetch()
  })
  const failedProgress = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").at(-1)!
  await mounted.reject(failedProgress, new Error("Scanner progress request timed out."))
  assert.equal(mounted.state.progress?.cycle, 9)
  assert.equal(mounted.state.progressError, "Scanner progress request timed out.")
})

test("useScannerData treats unsupported endpoints as unavailable and stops automatic polling", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.reject(progress, Object.assign(new Error("Not Implemented"), { status: 501, code: "NotImplemented" }))
  await mounted.reject(config, Object.assign(new Error("Method Not Allowed"), { status: 405 }))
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
  const nextProgress = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").at(-1)!
  const nextConfig = mounted.requests.filter((item) => item.path === "/v5/scanner/config").at(-1)!
  await mounted.resolve(nextProgress, progressResponse())
  await mounted.resolve(nextConfig, configResponse())
  assert.equal(mounted.state.progressUnavailable, false)
  assert.equal(mounted.state.configUnavailable, false)

  await act(async () => {
    document.dispatchEvent(new mounted.browser.Event("visibilitychange") as unknown as Event)
  })
  const polled = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").at(-1)!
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
  const initialProgress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const initialConfig = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(initialProgress, progressResponse("scanning", 4))
  await mounted.resolve(initialConfig, configResponse())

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
  const stalled = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").at(-1)!
  assert.equal(timers.at(-1)?.delay, 12000)

  await act(async () => {
    timers.at(-1)?.callback()
    await Promise.resolve()
  })
  assert.equal(stalled.signal.aborted, true)
  assert.equal(mounted.state.progress?.cycle, 4)
  assert.equal(mounted.state.progressError, SCANNER_ERROR_MESSAGES.requestTimeout)
})

test("useScannerData aborts and reports a save that exceeds its timeout", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(progress, progressResponse())
  await mounted.resolve(config, configResponse())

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

  let save!: ReturnType<ScannerDataState["saveConfig"]>
  await act(async () => {
    save = mounted.state.saveConfig({ speed: "fast" })
    await Promise.resolve()
  })
  const put = mounted.requests.find((item) => item.method === "PUT")!
  assert.equal(timers.at(-1)?.delay, 15000)
  const assertion = assert.rejects(save, (error: Error) => error.message === SCANNER_ERROR_MESSAGES.saveTimeout)
  await act(async () => {
    timers.at(-1)?.callback()
    await Promise.resolve()
  })
  await assertion
  assert.equal(put.signal.aborted, true)
  assert.equal(mounted.state.configError, SCANNER_ERROR_MESSAGES.saveTimeout)
  await assert.rejects(mounted.state.saveConfig({ speed: "fast" }))
  assert.equal(mounted.requests.filter((item) => item.method === "PUT").length, 1)
  assert.equal(mounted.state.saving, false)
  assert.equal(mounted.state.config?.speed.value, "default")
})

test("useScannerData aborts pending requests on unmount", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.cleanup()
  assert.equal(progress.signal.aborted, true)
  assert.equal(config.signal.aborted, true)
})

test("useScannerData refuses writes without a current editable config and never replays a denied save", async (t) => {
  const mounted = await mount(t)
  const progress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(progress, progressResponse())
  await mounted.resolve(config, configResponse(false))
  assert.equal(mounted.state.config?.canUpdate, false)
  await assert.rejects(mounted.state.saveConfig({ speed: "fast" }))
  assert.equal(mounted.requests.length, 2)

  await act(async () => {
    void mounted.state.reloadConfig()
  })
  await mounted.resolve(mounted.requests.at(-1)!, configResponse(true))
  let save!: Promise<unknown>
  await act(async () => {
    save = mounted.state.saveConfig({ speed: "fast" })
  })
  const denial = Object.assign(new Error("Forbidden"), { status: 403 })
  const rejected = assert.rejects(save, { status: 403 })
  await mounted.reject(mounted.requests.at(-1)!, denial)
  await rejected
  assert.equal(mounted.state.configError, "Forbidden")
  await assert.rejects(mounted.state.saveConfig({ speed: "fast" }))
  await act(async () => {
    void mounted.state.reloadConfig()
  })
  await mounted.resolve(mounted.requests.at(-1)!, configResponse(false))
  assert.equal(mounted.state.configError, null)
  assert.equal(mounted.state.config?.canUpdate, false)
  assert.equal(mounted.state.config?.speed.value, "default")
  assert.equal(mounted.state.saving, false)
  assert.equal(mounted.requests.filter((item) => item.method === "PUT").length, 1)
})

test("useScannerData keeps a partial cluster configuration visible but blocks saving it until refreshed", async (t) => {
  const mounted = await mount(t)
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(config, { ...configResponse(), config_coverage_complete: false })
  assert.equal(mounted.state.config?.speed.value, "default")
  assert.equal(mounted.state.configError, SCANNER_ERROR_MESSAGES.incompleteCoverage)
  await assert.rejects(mounted.state.saveConfig({ speed: "fast" }))
  assert.equal(mounted.requests.length, 2)
  await act(async () => {
    void mounted.state.reloadConfig()
  })
  await mounted.resolve(mounted.requests.at(-1)!, { ...configResponse(), env_managed_config: ["walkers_per_disk"] })
  assert.equal(mounted.state.configError, null)
  assert.equal(mounted.state.config?.walkersPerDisk.source, "env")
})

test("useScannerData aborts an outstanding write on unmount", async (t) => {
  const mounted = await mount(t)
  const config = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(config, configResponse())
  let save!: Promise<unknown>
  await act(async () => {
    save = mounted.state.saveConfig({ speed: "fast" })
  })
  const rejected = assert.rejects(save, { name: "AbortError" })
  await mounted.cleanup()
  await rejected
  assert.equal(mounted.requests.at(-1)?.signal.aborted, true)
  assert.equal(mounted.requests.filter((item) => item.method === "PUT").length, 1)
})

test("useScannerData maps client TimeoutError rejections to localized scanner timeout messages", async (t) => {
  const mounted = await mount(t)
  const initialProgress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const initialConfig = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(initialProgress, progressResponse("scanning", 5))
  await mounted.resolve(initialConfig, configResponse())

  await act(async () => {
    void mounted.state.refetch()
  })
  const progress = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").at(-1)!
  const config = mounted.requests.filter((item) => item.path === "/v5/scanner/config").at(-1)!
  await mounted.reject(progress, new DOMException("signal timed out", "TimeoutError"))
  await mounted.reject(config, Object.assign(new Error("signal timed out"), { name: "TimeoutError" }))
  assert.equal(mounted.state.progress?.cycle, 5)
  assert.equal(mounted.state.progressError, SCANNER_ERROR_MESSAGES.requestTimeout)
  assert.equal(mounted.state.progressUnavailable, false)
  assert.equal(mounted.state.configError, SCANNER_ERROR_MESSAGES.requestTimeout)
  assert.equal(mounted.state.configUnavailable, false)
  assert.equal(mounted.state.configLoading, false)

  await act(async () => {
    void mounted.state.reloadConfig()
  })
  await mounted.resolve(mounted.requests.at(-1)!, configResponse())
  assert.equal(mounted.state.configError, null)

  let save!: ReturnType<ScannerDataState["saveConfig"]>
  await act(async () => {
    save = mounted.state.saveConfig({ speed: "fast" })
    await Promise.resolve()
  })
  const put = mounted.requests.find((item) => item.method === "PUT")!
  const rejected = assert.rejects(save, (error: Error) => error.message === SCANNER_ERROR_MESSAGES.saveTimeout)
  await mounted.reject(put, new DOMException("signal timed out", "TimeoutError"))
  await rejected
  assert.equal(mounted.state.configError, SCANNER_ERROR_MESSAGES.saveTimeout)
  assert.equal(mounted.state.saving, false)
  await assert.rejects(mounted.state.saveConfig({ speed: "fast" }))
  assert.equal(mounted.requests.filter((item) => item.method === "PUT").length, 1)
})

test("useScannerData aborts an in-flight save and resets saving when admin changes", async (t) => {
  const mounted = await mount(t)
  const initialProgress = mounted.requests.find((item) => item.path === "/v5/scanner/progress")!
  const initialConfig = mounted.requests.find((item) => item.path === "/v5/scanner/config")!
  await mounted.resolve(initialProgress, progressResponse())
  await mounted.resolve(initialConfig, configResponse())

  let save!: Promise<unknown>
  await act(async () => {
    save = mounted.state.saveConfig({ speed: "fast" })
    await Promise.resolve()
  })
  const put = mounted.requests.find((item) => item.method === "PUT")!
  assert.equal(mounted.state.saving, true)
  const rejected = assert.rejects(save, { name: "AbortError" })

  await mounted.swapAdmin()
  await rejected
  assert.equal(put.signal.aborted, true)
  assert.equal(mounted.state.saving, false)
  assert.equal(mounted.state.configError, null)

  const nextProgress = mounted.requests.filter((item) => item.path === "/v5/scanner/progress").at(-1)!
  const nextConfig = mounted.requests.filter((item) => item.path === "/v5/scanner/config").at(-1)!
  assert.notEqual(nextProgress, initialProgress)
  assert.notEqual(nextConfig, initialConfig)
  await mounted.resolve(nextProgress, progressResponse("idle", 8))
  await mounted.resolve(nextConfig, configResponse(true, "slow"))
  assert.equal(mounted.state.saving, false)
  assert.equal(mounted.state.config?.speed.value, "slow")

  let nextSave!: ReturnType<ScannerDataState["saveConfig"]>
  await act(async () => {
    nextSave = mounted.state.saveConfig({ speed: "fastest" })
    await Promise.resolve()
  })
  const nextPut = mounted.requests.filter((item) => item.method === "PUT").at(-1)!
  assert.notEqual(nextPut, put)
  assert.equal(mounted.state.saving, true)
  await mounted.resolve(nextPut, configResponse(true, "fastest"))
  const updated = await nextSave
  assert.equal(updated.speed.value, "fastest")
  assert.equal(mounted.state.saving, false)
  assert.equal(mounted.state.config?.speed.value, "fastest")
})
