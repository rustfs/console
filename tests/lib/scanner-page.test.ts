import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { ScannerConfigSnapshot, ScannerProgressSnapshot } from "../../lib/scanner"
import { SCANNER_ERROR_MESSAGES } from "../../lib/scanner"

const enUS = JSON.parse(readFileSync(new URL("../../i18n/locales/en-US.json", import.meta.url), "utf8")) as Record<
  string,
  string
>

const state: {
  hook: Record<string, unknown>
  calls: string[]
  translated: string[]
} = {
  hook: {},
  calls: [],
  translated: [],
}
;(globalThis as Record<string, unknown>).__scannerPageTestState = state

const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`
const reactUrl = import.meta.resolve("react")
const reactJsxUrl = import.meta.resolve("react/jsx-runtime")

const imports: Record<string, string> = {
  react: reactUrl,
  "react/jsx-runtime": reactJsxUrl,
  "react-i18next": moduleUrl(`export const useTranslation = () => ({
    i18n: { resolvedLanguage: "en-US" },
    t: (key) => {
      globalThis.__scannerPageTestState.translated.push(key);
      return ${JSON.stringify(enUS)}[key] ?? key;
    },
  });`),
  "@remixicon/react": moduleUrl(`import React from "${reactUrl}";
    export const RiRefreshLine = (props) => React.createElement("span", props);`),
  "@/components/page": moduleUrl(`import React from "${reactUrl}";
    export const Page = ({ children, className }) => React.createElement("main", null, children);`),
  "@/components/page-header": moduleUrl(`import React from "${reactUrl}";
    export const PageHeader = ({ children, description, actions }) =>
      React.createElement("header", null, children, description, actions);`),
  "@/components/scanner/checkpoint-status": moduleUrl(`import React from "${reactUrl}";
    export const ScannerCheckpointStatus = ({ checkpoint }) =>
      React.createElement("div", { "data-testid": "checkpoint" }, checkpoint ? "checkpoint-active" : "checkpoint-unavailable");`),
  "@/components/scanner/progress-overview": moduleUrl(`import React from "${reactUrl}";
    export const ScannerProgressOverview = ({ progress }) =>
      React.createElement("div", { "data-testid": "progress" }, "cycle-" + (progress.cycle ?? "none"));`),
  "@/components/scanner/speed-controls": moduleUrl(`import React from "${reactUrl}";
    export const ScannerSpeedControls = ({ config, stale }) =>
      React.createElement("div", { "data-testid": "speed-controls" }, (stale ? "stale-" : "fresh-") + String(config.canUpdate));`),
  "@/components/ui/alert": moduleUrl(`import React from "${reactUrl}";
    export const Alert = ({ children, variant, role }) => React.createElement("div", { role, "data-variant": variant }, children);
    export const AlertTitle = ({ children }) => React.createElement("strong", null, children);
    export const AlertDescription = ({ children, className }) => React.createElement("div", { className }, children);`),
  "@/components/ui/button": moduleUrl(`import React from "${reactUrl}";
    export const Button = ({ children, variant, size, ...props }) => React.createElement("button", props, children);`),
  "@/components/ui/spinner": moduleUrl(`import React from "${reactUrl}";
    export const Spinner = (props) => React.createElement("span", { "data-spinner": true, ...props });`),
  "@/hooks/use-scanner": moduleUrl(`export const useScannerData = () => globalThis.__scannerPageTestState.hook;`),
  "@/lib/scanner": new URL("../../lib/scanner.ts", import.meta.url).href,
  "@/lib/utils": moduleUrl(`export const cn = (...values) => values.filter(Boolean).join(" ");`),
  "../_components/performance-summary-cards": moduleUrl(`import React from "${reactUrl}";
    export const StatusTime = ({ value }) => React.createElement("time", null, value);`),
}

const source = readFileSync(new URL("../../app/(dashboard)/scanner/page.tsx", import.meta.url), "utf8")
const transpiled = ts
  .transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  })
  .outputText.replace(/from "([^"]+)"/g, (_, specifier: string) => {
    assert.ok(imports[specifier], `Unexpected import: ${specifier}`)
    return `from "${imports[specifier]}"`
  })
const { default: ScannerPage } = (await import(moduleUrl(transpiled))) as {
  default: () => React.ReactElement
}

function config(canUpdate = true): ScannerConfigSnapshot {
  const value = <T>(item: T) => ({ value: item, source: "config" as const })
  return {
    speed: value("default" as const),
    delayFactor: value(0.5),
    maxWaitSeconds: value(5),
    startDelaySeconds: value(null),
    envManagedConfig: [],
    cycleIntervalSeconds: value(60),
    maxConcurrentSetScans: value(4),
    maxConcurrentDiskScans: value(4),
    walkersPerDisk: value(1),
    diskIoBudgetIops: value("auto"),
    diskIoBudgetBytesPerSec: value("auto"),
    canUpdate,
  }
}

function progress(overrides: Partial<ScannerProgressSnapshot> = {}): ScannerProgressSnapshot {
  return {
    enabled: true,
    state: "scanning",
    cycle: 7,
    nodesTotal: 2,
    nodesResponded: 2,
    leader: "node-a",
    objects: { scanned: 10, estimatedTotal: 100, estimatedRemaining: 90, observedRatePerSecond: 5 },
    eta: { state: "available", seconds: 18 },
    checkpoint: undefined,
    ...overrides,
  }
}

function hookState(overrides: Record<string, unknown> = {}) {
  return {
    progress: null,
    config: null,
    loading: false,
    refreshing: false,
    configLoading: false,
    saving: false,
    progressError: null,
    configError: null,
    progressUnavailable: false,
    configUnavailable: false,
    lastUpdatedAt: null,
    refetch: () => {
      state.calls.push("refetch")
      return Promise.resolve()
    },
    reloadConfig: () => {
      state.calls.push("reloadConfig")
      return Promise.resolve()
    },
    saveConfig: () => Promise.resolve(config()),
    ...overrides,
  }
}

async function mount(t: TestContext, overrides: Record<string, unknown> = {}) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  state.hook = hookState(overrides)
  state.calls = []
  state.translated = []
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  await React.act(async () => {
    root.render(React.createElement(ScannerPage))
  })
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  return {
    container,
    buttons(label: string) {
      return Array.from(container.querySelectorAll("button")).filter(
        (button) => button.textContent?.trim() === label,
      ) as unknown as HTMLButtonElement[]
    },
    async click(button: HTMLButtonElement) {
      await React.act(async () => button.click())
    },
  }
}

test("scanner page keeps unavailable checkpoint copy out of partial loading state", async (t) => {
  const ui = await mount(t, { loading: true, config: config() })
  assert.equal(ui.container.querySelector('[data-testid="speed-controls"]')?.textContent, "fresh-true")
  assert.equal(ui.container.querySelector('[data-testid="checkpoint"]'), null)
  assert.equal(ui.container.querySelector('[data-testid="progress"]'), null)
  const statuses = Array.from(ui.container.querySelectorAll('[role="status"]')).map((node) => node.textContent)
  assert.equal(statuses.filter((text) => text?.includes("Loading…")).length, 2)
})

test("scanner page localizes the environment-disabled reason", async (t) => {
  const ui = await mount(t, {
    progress: progress({ enabled: false, disabledReason: "disabled by RUSTFS_SCANNER_ENABLED" }),
    config: config(false),
  })
  assert.match(
    ui.container.textContent ?? "",
    /The scanner is disabled by RUSTFS_SCANNER_ENABLED in the deployment environment\./,
  )
  assert.equal((ui.container.textContent ?? "").match(/disabled by RUSTFS_SCANNER_ENABLED/g)?.length, 1)
  assert.ok(
    state.translated.includes("The scanner is disabled by RUSTFS_SCANNER_ENABLED in the deployment environment."),
  )
  assert.match(ui.container.textContent ?? "", /Scanner disabled/)
})

test("scanner page keeps stale values and wires retry buttons for each failure", async (t) => {
  const ui = await mount(t, {
    progress: progress(),
    config: config(),
    progressError: "Scanner probe failed",
    configError: "Scanner config read failed",
  })
  assert.match(ui.container.textContent ?? "", /Scanner probe failed · Showing last known scanner progress/)
  assert.match(ui.container.textContent ?? "", /Scanner config read failed · Showing last known scanner settings/)
  assert.equal(ui.container.querySelector('[data-testid="speed-controls"]')?.textContent, "stale-true")
  const retries = ui.buttons("Retry")
  assert.equal(retries.length, 2)
  await ui.click(retries[0])
  await ui.click(retries[1])
  assert.deepEqual(state.calls, ["refetch", "reloadConfig"])
})

test("scanner page disables config retry while a config reload is pending", async (t) => {
  const ui = await mount(t, {
    progress: null,
    config: null,
    loading: false,
    configLoading: true,
    progressError: SCANNER_ERROR_MESSAGES.progressFallback,
    configError: SCANNER_ERROR_MESSAGES.configFallback,
  })
  const retries = ui.buttons("Retry")
  assert.equal(retries.length, 2)
  assert.equal(retries[1].disabled, true)
  assert.ok(state.translated.includes(SCANNER_ERROR_MESSAGES.progressFallback))
  assert.ok(state.translated.includes(SCANNER_ERROR_MESSAGES.configFallback))
  assert.match(ui.container.textContent ?? "", /Unable to load scanner progress/)
  assert.match(ui.container.textContent ?? "", /Unable to load scanner speed controls/)
})
