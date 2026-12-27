import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement, type ComponentType, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { ModuleSwitchSnapshot } from "@/lib/module-switches"

const source = ts
  .transpileModule(readFileSync(new URL("../../app/(dashboard)/settings/page.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  })
  .outputText.replace(/import \{([^}]+)\} from "([^"]+)";/g, (_, bindings: string, specifier: string) => {
    if (specifier === "react" || specifier === "react/jsx-runtime")
      return `import {${bindings}} from "${import.meta.resolve(specifier)}";`
    if (["@/lib/module-switches", "@/lib/bucket-configuration", "@/lib/version-check"].includes(specifier))
      return `import {${bindings}} from "${new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href}";`
    if (specifier === "@/lib/config") return "const configManager = { loadConfig: async () => ({}) };"
    return bindings
      .split(",")
      .map((name) => `const ${name.trim()} = (...args) => globalThis.testSettings.${name.trim()}(...args);`)
      .join("")
  })
const { default: Settings } = (await import(`data:text/javascript,${encodeURIComponent(source)}`)) as {
  default: ComponentType
}

async function mount(
  t: TestContext,
  result: "switchConflict" | "unitConflict" | "readDenied" | "incomplete" | "unknown",
) {
  const browser = new Window()
  const saved: string[] = []
  let units = "binary"
  let canRead = false
  let unitReads = 0
  let releaseReads = 0
  let current: ModuleSwitchSnapshot = {
    notify_enabled: true,
    notify_source: "env",
    audit_enabled: false,
    audit_source: "console",
    v5: { etag: '"initial"', canSave: true, notify: { canUpdate: false }, audit: { canUpdate: true } },
  }
  const conflict = Object.assign(new Error(), { status: 409 })
  const moduleApi = {
    getModuleSwitches: async () => current,
    saveModuleSwitches: async (snapshot: ModuleSwitchSnapshot, changes: { audit_enabled: boolean }) => {
      assert.equal(snapshot, current)
      assert.equal(changes.audit_enabled, true)
      saved.push("switches")
      if (result === "switchConflict" && saved.length === 2) {
        current = { ...current, notify_enabled: false }
        throw conflict
      }
      if (result === "readDenied") return { readDenied: true, reloadState: "COMPLETE" }
      const reloadState = result === "incomplete" ? "INCOMPLETE" : result === "unknown" ? "UNKNOWN" : "COMPLETE"
      current = {
        ...current,
        audit_enabled: reloadState === "COMPLETE",
        persisted_audit_enabled: true,
        v5: { ...current.v5!, reloadState },
      }
      return current
    },
  }
  const storage = {
    status: "ready",
    canUpdate: true,
    refresh: async () => {
      unitReads++
    },
    save: async (mode: string) => {
      saved.push("units")
      if (result === "unitConflict" && saved.length === 1) throw conflict
      units = mode
    },
  }
  const tKey = (key: string) => key
  const message = { error: () => {}, success: () => {} }
  const passthrough = ({ children }: { children?: ReactNode }) => children ?? null
  const getVersionCheck = async () => {
    releaseReads++
    return null
  }
  const testSettings = {
    useTranslation: () => ({ t: tKey, i18n: { language: "en" } }),
    useMessage: () => message,
    usePermissions: () => ({
      canAction: () => canRead,
      checkAction: () => assert.fail("v5 must not add a permission preflight"),
    }),
    useVersionCheck: () => ({ getVersionCheck }),
    useModuleSwitches: () => moduleApi,
    useStorageUnitSystem: () => ({ ...storage, mode: units }),
    Page: passthrough,
    PageHeader: passthrough,
    Alert: passthrough,
    AlertDescription: passthrough,
    AlertTitle: passthrough,
    Field: passthrough,
    FieldContent: passthrough,
    FieldDescription: passthrough,
    FieldLabel: passthrough,
    Badge: passthrough,
    Spinner: passthrough,
    RiSave3Line: passthrough,
    RiRefreshLine: passthrough,
    Button: (props: { children: ReactNode }) => createElement("button", props),
    Switch: ({
      id,
      checked,
      disabled,
      onCheckedChange,
    }: {
      id: string
      checked: boolean
      disabled: boolean
      onCheckedChange: (v: boolean) => void
    }) => createElement("button", { id, disabled, onClick: () => onCheckedChange(!checked) }, String(checked)),
    StorageUnitsSetting: ({ selected, onChange }: { selected: string; onChange: (mode: string) => void }) =>
      createElement("button", { id: "units", onClick: () => onChange("decimal") }, selected),
  }
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true, testSettings }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const host = browser.document.createElement("div")
  browser.document.body.append(host)
  const root = createRoot(host as unknown as Element)
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, prior] of previous) {
      if (prior) Object.defineProperty(globalThis, key, prior)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  await act(async () => root.render(createElement(Settings)))
  canRead = true
  await act(async () => root.render(createElement(Settings)))
  assert.equal(unitReads, 0, "the page must reuse the global unit snapshot on mount")
  assert.equal(releaseReads, 1, "resolving switch permissions must not refresh release metadata")
  const button = (id: string) =>
    Array.from(host.querySelectorAll("button")).find((item) => item.id === id || item.textContent === id)!
  const click = async (id: string) => act(async () => button(id).click())
  assert.equal(button("notify-module-switch").disabled, true)
  await click("audit-module-switch")
  await click("units")
  await click("Save")
  return { saved, button, click, host }
}

test("a conflict on the switches preserves the edit until Sync and does not save storage units twice", async (t) => {
  const { saved, button, click, host } = await mount(t, "switchConflict")
  assert.deepEqual(saved, ["units", "switches"])
  assert.match(host.textContent, /Configuration changed/)
  assert.equal(button("Save").disabled, true)
  await click("Sync")
  assert.equal(button("audit-module-switch").textContent, "true")
  assert.equal(button("notify-module-switch").textContent, "false")
  await click("Save")
  assert.deepEqual(saved, ["units", "switches", "switches"])
  assert.equal(button("Save").disabled, true)
})

test("a storage conflict keeps the selected mode without repeating a confirmed switch update", async (t) => {
  const { saved, button, click } = await mount(t, "unitConflict")
  assert.equal(button("units").textContent, "decimal")
  await click("Save")
  assert.deepEqual(saved, ["units", "switches", "units"])
})

for (const state of ["incomplete", "unknown", "readDenied"] as const)
  test(`committed module updates with ${state} are not dirty or replayed`, async (t) => {
    const { saved, button, host } = await mount(t, state)
    assert.equal(button("Save").disabled, true)
    assert.deepEqual(saved, ["units", "switches"])
    if (state === "readDenied") {
      assert.equal(button("notify-module-switch"), undefined)
      assert.equal(button("audit-module-switch"), undefined)
      assert.match(host.textContent, /no longer view/)
    } else {
      assert.equal(button("audit-module-switch").textContent, "false")
      assert.match(
        host.textContent,
        state === "incomplete" ? /Some nodes could not apply/ : /unknown whether all nodes/,
      )
    }
  })
