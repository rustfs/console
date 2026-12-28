import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { ScannerConfigSnapshot, ScannerConfigUpdatePayload } from "../../lib/scanner"

const enUS = JSON.parse(readFileSync(new URL("../../i18n/locales/en-US.json", import.meta.url), "utf8")) as Record<
  string,
  string
>

const state = {
  messages: [] as string[],
  inputs: {} as Record<string, Record<string, unknown>>,
}
;(globalThis as Record<string, unknown>).__scannerSpeedControlsState = state

const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`
const reactUrl = import.meta.resolve("react")
const reactJsxUrl = import.meta.resolve("react/jsx-runtime")

const imports: Record<string, string> = {
  react: reactUrl,
  "react/jsx-runtime": reactJsxUrl,
  "react-i18next": moduleUrl(`export const useTranslation = () => ({
    i18n: { resolvedLanguage: "en-US" },
    t: (key, opts) => {
      let text = ${JSON.stringify(enUS)}[key] ?? key;
      if (opts && typeof opts === "object") {
        for (const [k, v] of Object.entries(opts)) text = text.replaceAll("{" + k + "}", String(v));
      }
      return text;
    },
  });`),
  "@remixicon/react": moduleUrl(`import React from "${reactUrl}";
    export const RiArrowDownSLine = (props) => React.createElement("span", props);
    export const RiSave3Line = (props) => React.createElement("span", props);
    export const RiSpeedLine = (props) => React.createElement("span", props);`),
  "@/components/ui/alert": moduleUrl(`import React from "${reactUrl}";
    export const Alert = ({ children, className, variant, ...props }) => React.createElement("div", { ...props, "data-variant": variant }, children);
    export const AlertTitle = ({ children }) => React.createElement("div", { "data-slot": "alert-title" }, children);
    export const AlertDescription = ({ children, className, ...props }) => React.createElement("div", props, children);`),
  "@/components/ui/badge": moduleUrl(`import React from "${reactUrl}";
    export const Badge = ({ children, variant, ...props }) => React.createElement("span", { ...props, "data-variant": variant }, children);`),
  "@/components/ui/button": moduleUrl(`import React from "${reactUrl}";
    export const Button = ({ children, variant, size, ...props }) => React.createElement("button", props, children);`),
  "@/components/ui/field": moduleUrl(`import React from "${reactUrl}";
    export const Field = ({ children, ...props }) => React.createElement("div", props, children);
    export const FieldLabel = ({ children, ...props }) => React.createElement("label", props, children);
    export const FieldDescription = ({ children, ...props }) => React.createElement("p", props, children);
    export const FieldError = ({ children, ...props }) => React.createElement("div", { role: "alert", ...props }, children);`),
  "@/components/ui/input": moduleUrl(`import React from "${reactUrl}";
    export const Input = (props) => {
      globalThis.__scannerSpeedControlsState.inputs[props.name] = props;
      return React.createElement("input", props);
    };`),
  "@/components/ui/toggle-group": moduleUrl(`import React from "${reactUrl}";
    const Context = React.createContext(null);
    export const ToggleGroup = ({ children, variant, size, value, onValueChange, disabled, ...props }) =>
      React.createElement("div", { role: "group", ...props }, React.createElement(Context.Provider, { value: { value, onValueChange, disabled } }, children));
    export const ToggleGroupItem = ({ children, value, ...props }) => {
      const context = React.useContext(Context);
      return React.createElement("button", {
        ...props,
        type: "button",
        "data-slot": "toggle-group-item",
        "aria-pressed": context.value.includes(value),
        disabled: context.disabled,
        onClick: () => context.onValueChange([value]),
      }, children);
    };`),
  "@/lib/feedback/message": moduleUrl(`export const useMessage = () => ({
    success: (message) => globalThis.__scannerSpeedControlsState.messages.push(message),
    error: () => {},
    warning: () => {},
  });`),
  "@/lib/performance-data": moduleUrl(`export const formatStatusDuration = (seconds) =>
    seconds === undefined ? undefined : seconds + "s";`),
  "@/lib/scanner": new URL("../../lib/scanner.ts", import.meta.url).href,
}

const source = readFileSync(new URL("../../components/scanner/speed-controls.tsx", import.meta.url), "utf8")
const transpiled = ts
  .transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  })
  .outputText.replace(/from "([^"]+)"/g, (_, specifier: string) => {
    assert.ok(imports[specifier], `Unexpected import: ${specifier}`)
    return `from "${imports[specifier]}"`
  })
const { ScannerSpeedControls } = (await import(moduleUrl(transpiled))) as {
  ScannerSpeedControls: (props: {
    config: ScannerConfigSnapshot
    saving: boolean
    stale?: boolean
    onSave: (update: ScannerConfigUpdatePayload) => Promise<ScannerConfigSnapshot>
  }) => React.ReactElement
}

function config(overrides: Partial<ScannerConfigSnapshot> = {}): ScannerConfigSnapshot {
  const value = <T>(item: T, source = "config") => ({
    value: item,
    source: source as ScannerConfigSnapshot["speed"]["source"],
  })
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
    canUpdate: true,
    ...overrides,
  }
}

async function mount(
  t: TestContext,
  initialConfig: ScannerConfigSnapshot,
  onSave: (update: ScannerConfigUpdatePayload) => Promise<ScannerConfigSnapshot> = async () => initialConfig,
  options: { stale?: boolean } = {},
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  state.messages = []
  state.inputs = {}
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  const savedUpdates: ScannerConfigUpdatePayload[] = []
  let updateConfig: (next: ScannerConfigSnapshot) => void = () => {}
  function Harness() {
    const [current, setCurrent] = React.useState(initialConfig)
    updateConfig = setCurrent
    const save = async (update: ScannerConfigUpdatePayload) => {
      savedUpdates.push(update)
      const saved = await onSave(update)
      setCurrent(saved)
      return saved
    }
    return React.createElement(ScannerSpeedControls, {
      config: current,
      saving: false,
      stale: options.stale ?? false,
      onSave: save,
    })
  }
  await React.act(async () => {
    root.render(React.createElement(Harness))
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
    browser,
    container,
    savedUpdates,
    async refreshConfig(next: ScannerConfigSnapshot) {
      await React.act(async () => updateConfig(next))
    },
    findButton(label: string) {
      return Array.from(container.querySelectorAll("button")).find(
        (element) => element.textContent?.trim() === label,
      ) as unknown as (HTMLButtonElement & { disabled: boolean }) | undefined
    },
    async click(element: { click(): void } | undefined) {
      assert.ok(element, "expected clickable element")
      await React.act(async () => element.click())
    },
    async input(name: string, value: string) {
      const onChange = state.inputs[name]?.onChange as ((event: { target: { value: string } }) => void) | undefined
      assert.ok(onChange, `expected an input handler for ${name}`)
      await React.act(async () => onChange({ target: { value } }))
    },
  }
}

test("scanner speed controls render read-only configuration without editable actions", async (t) => {
  const ui = await mount(t, config({ canUpdate: false }))
  assert.match(ui.container.textContent ?? "", /You do not have permission to update scanner settings\./)
  const inputs = Array.from(ui.container.querySelectorAll("input"))
  assert.equal(inputs.length, 5)
  assert.ok(inputs.every((input) => input.disabled))
  assert.equal(ui.findButton("Save")?.disabled, true)
  assert.equal(ui.findButton("Discard changes")?.disabled, true)
  assert.match(ui.container.textContent ?? "", /Effective cycle interval: 60s/)
})

test("scanner speed controls disable environment-managed fields and name their variable", async (t) => {
  const ui = await mount(
    t,
    config({
      speed: { value: "default", source: "env" },
      walkersPerDisk: { value: 2, source: "env" },
    }),
  )
  const speedButtons = Array.from(
    ui.container.querySelectorAll("#scanner-speed-group button"),
  ) as unknown as HTMLButtonElement[]
  assert.ok(speedButtons.length > 0 && speedButtons.every((button) => button.disabled))
  const walkers = ui.container.querySelector('input[name="walkers_per_disk"]') as unknown as HTMLInputElement
  assert.equal(walkers.disabled, true)
  assert.match(ui.container.textContent ?? "", /Controlled by RUSTFS_SCANNER_SPEED/)
  assert.match(ui.container.textContent ?? "", /Controlled by RUSTFS_SCANNER_WALKERS_PER_DISK/)
  assert.equal(
    (ui.container.querySelector('input[name="max_concurrent_set_scans"]') as unknown as HTMLInputElement).disabled,
    false,
  )
})

test("a pacing override removes a pending speed change and keeps an independent concurrency edit", async (t) => {
  const ui = await mount(t, config())
  await ui.click(ui.findButton("Fast"))
  await ui.input("max_concurrent_disk_scans", "8")
  for (const [field, variable] of [
    ["delayFactor", "RUSTFS_SCANNER_DELAY"],
    ["maxWaitSeconds", "RUSTFS_SCANNER_MAX_WAIT_SECS"],
    ["cycleIntervalSeconds", "RUSTFS_SCANNER_CYCLE"],
    ["startDelaySeconds", "RUSTFS_SCANNER_START_DELAY_SECS"],
  ] as const) {
    await ui.refreshConfig(config({ [field]: { value: 5, source: "env" } }))
    assert.equal(ui.findButton("Fast")?.disabled, true, field)
    assert.equal(ui.findButton("Default")?.getAttribute("aria-pressed"), "true")
    const reason = ui.container.querySelector("#scanner-field-speed-env")?.textContent ?? ""
    assert.ok(reason.includes(variable))
    assert.doesNotMatch(reason, /RUSTFS_SCANNER_SPEED/)
    assert.equal(state.inputs.max_concurrent_disk_scans?.disabled, false)
    assert.equal(state.inputs.max_concurrent_disk_scans?.value, "8")
  }
  await ui.refreshConfig(
    config({
      startDelaySeconds: { value: 5, source: "env" },
      cycleIntervalSeconds: { value: 5, source: "env" },
    }),
  )
  const reason = ui.container.querySelector("#scanner-field-speed-env")?.textContent ?? ""
  assert.match(reason, /RUSTFS_SCANNER_START_DELAY_SECS \/ RUSTFS_DATA_SCANNER_START_DELAY_SECS/)
  assert.doesNotMatch(reason, /RUSTFS_SCANNER_CYCLE/)
  await ui.click(ui.findButton("Save"))
  assert.deepEqual(ui.savedUpdates, [{ max_concurrent_disk_scans: 8 }])
  await ui.refreshConfig(config())
  assert.equal(ui.findButton("Fast")?.disabled, false)
})

test("large writable I/O budgets allow speed changes and preserve edited digits", async (t) => {
  const ui = await mount(
    t,
    config({
      diskIoBudgetIops: { value: "9007199254740992", source: "config" },
      diskIoBudgetBytesPerSec: { value: "18446744073709551615", source: "config" },
    }),
  )
  await ui.click(ui.findButton("Fast"))
  await ui.click(ui.findButton("Save"))
  assert.deepEqual(ui.savedUpdates, [{ speed: "fast" }])
  await ui.input("disk_io_budget_iops", "9007199254740993")
  await ui.click(ui.findButton("Save"))
  assert.deepEqual(ui.savedUpdates.at(-1), { disk_io_budget_iops: "9007199254740993" })
})

test("scanner speed controls reveal and focus validation errors before saving", async (t) => {
  const ui = await mount(t, config())
  await ui.input("walkers_per_disk", "0")
  await ui.input("disk_io_budget_iops", "fast")
  const details = ui.container.querySelector("details")!
  assert.equal(details.open, false)

  await ui.click(ui.findButton("Save"))
  assert.equal(details.open, true)
  assert.match(ui.container.textContent ?? "", /Enter a whole number from 1 to 16\./)
  assert.match(ui.container.textContent ?? "", /Enter auto, off, or a non-negative integer\./)
  assert.equal(ui.container.querySelector('input[name="disk_io_budget_iops"]')?.getAttribute("aria-invalid"), "true")
  assert.equal(ui.savedUpdates.length, 0)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(ui.container.ownerDocument.activeElement?.getAttribute("name"), "walkers_per_disk")
})

test("scanner speed controls save only changed fields and confirm success", async (t) => {
  const initial = config()
  const ui = await mount(t, initial, async (update) => {
    const base = config()
    return {
      ...base,
      ...(update.speed ? { speed: { value: update.speed, source: "config" } } : {}),
      ...(update.walkers_per_disk !== undefined
        ? { walkersPerDisk: { value: update.walkers_per_disk, source: "config" } }
        : {}),
    }
  })
  await ui.click(ui.findButton("Fast"))
  await ui.input("walkers_per_disk", "4")
  await ui.click(ui.findButton("Save"))
  assert.deepEqual(ui.savedUpdates, [{ speed: "fast", walkers_per_disk: 4 }])
  assert.deepEqual(state.messages, ["Scanner settings saved"])
  assert.equal(ui.findButton("Save")?.disabled, true)
})

test("scanner speed controls keep edits and show server failures", async (t) => {
  const ui = await mount(t, config(), async () => {
    throw new Error("Scanner configuration changed elsewhere")
  })
  await ui.click(ui.findButton("Slow"))
  await ui.click(ui.findButton("Save"))
  assert.match(ui.container.textContent ?? "", /Failed to save scanner settings/)
  assert.match(ui.container.textContent ?? "", /Scanner configuration changed elsewhere/)
  assert.match(ui.container.textContent ?? "", /Low background load for busy clusters\./)
  assert.equal(state.messages.length, 0)
  const slowButton = ui.findButton("Slow")!
  assert.equal(slowButton.getAttribute("aria-pressed"), "true")
  assert.equal(ui.findButton("Save")?.disabled, false)

  await ui.refreshConfig(config({ speed: { value: "slow", source: "config" } }))
  assert.doesNotMatch(ui.container.textContent ?? "", /Failed to save scanner settings/)
  assert.equal(ui.findButton("Slow")?.getAttribute("aria-pressed"), "true")
  assert.equal(ui.findButton("Save")?.disabled, true)
  assert.equal(ui.findButton("Discard changes")?.disabled, true)
})

test("scanner speed controls preserve edits while syncing refreshed and env-managed fields", async (t) => {
  const ui = await mount(t, config())
  await ui.click(ui.findButton("Fast"))
  await ui.refreshConfig(
    config({
      maxConcurrentSetScans: { value: 8, source: "config" },
      walkersPerDisk: { value: 4, source: "config" },
      diskIoBudgetIops: { value: "9007199254740992", source: "env" },
    }),
  )
  assert.equal(ui.findButton("Fast")?.getAttribute("aria-pressed"), "true")
  assert.equal(state.inputs.max_concurrent_set_scans?.value, "8")
  assert.equal(state.inputs.walkers_per_disk?.value, "4")
  assert.equal(state.inputs.disk_io_budget_iops?.value, "9007199254740992")

  await ui.click(ui.findButton("Save"))
  assert.deepEqual(ui.savedUpdates, [{ speed: "fast" }])
})

test("scanner speed controls discard unsaved changes back to the server snapshot", async (t) => {
  const ui = await mount(t, config())
  await ui.click(ui.findButton("Fastest"))
  assert.equal(ui.findButton("Save")?.disabled, false)
  await ui.click(ui.findButton("Discard changes"))
  assert.equal(ui.findButton("Default")?.getAttribute("aria-pressed"), "true")
  assert.equal(ui.findButton("Save")?.disabled, true)
  assert.equal(ui.savedUpdates.length, 0)
})

test("scanner speed controls disable actions while showing stale settings", async (t) => {
  const ui = await mount(t, config(), undefined, { stale: true })
  const inputs = Array.from(ui.container.querySelectorAll("input")) as unknown as HTMLInputElement[]
  assert.ok(inputs.every((input) => input.disabled))
  const speedButtons = Array.from(
    ui.container.querySelectorAll("#scanner-speed-group button"),
  ) as unknown as HTMLButtonElement[]
  assert.ok(speedButtons.every((button) => button.disabled))
  assert.equal(ui.findButton("Save")?.disabled, true)
  assert.equal(ui.findButton("Discard changes")?.disabled, true)
})
