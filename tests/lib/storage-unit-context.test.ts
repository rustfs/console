import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { StorageUnitSystem } from "../../lib/storage-units"

const path = new URL("../../contexts/storage-unit-context.tsx", import.meta.url)
const mocks: Record<string, string> = {
  "react-i18next": 'data:text/javascript,export const useTranslation = () => ({i18n: {resolvedLanguage: "en-US"}});',
  "@/contexts/api-context": "data:text/javascript,export const useAdminOptional = () => globalThis.testStorageUnitApi;",
}
const source = ts
  .transpileModule(readFileSync(path, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  })
  .outputText.replace(
    /from "(react(?:\/jsx-runtime)?|react-i18next|@\/contexts\/api-context)"/g,
    (_, specifier: string) => `from "${(mocks[specifier] ?? import.meta.resolve(specifier)).replaceAll('"', "%22")}"`,
  )
const { StorageUnitProvider, useStorageUnitSystem, useFormatBytes } = (await import(
  `data:text/javascript,${encodeURIComponent(source)}`
)) as typeof import("../../contexts/storage-unit-context")

function SaveControl() {
  const { save, canUpdate } = useStorageUnitSystem()
  return createElement("button", { disabled: !canUpdate, onClick: () => void save("decimal") }, "Save storage units")
}

function Display({ bytes }: { bytes: number }) {
  const formatBytes = useFormatBytes()
  return createElement("output", null, formatBytes(bytes))
}

test("mounted formatters react only to server settings, including after remount and focus", async (t) => {
  const browser = new Window({ url: "https://console.example.test" })
  let mode: StorageUnitSystem = "binary"
  const api = {
    async getStorageUnits() {
      return { mode, can_update: true }
    },
    async updateStorageUnits(nextMode: StorageUnitSystem) {
      mode = nextMode
      return { mode, can_update: true }
    },
  }
  const globals = {
    window: browser,
    document: browser.document,
    localStorage: browser.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
    testStorageUnitApi: api,
  }
  const previous = Object.keys(globals).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
  }
  const host = browser.document.createElement("div")
  browser.document.body.append(host)
  const root = createRoot(host as unknown as Element)
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  const view = (key: string) =>
    createElement(
      StorageUnitProvider,
      { key },
      createElement(SaveControl),
      createElement(Display, { bytes: 1000 }),
      createElement(Display, { bytes: 1024 }),
    )
  const formatted = () => [...host.querySelectorAll("output")].map((output) => output.textContent)

  const oldKey = "rustfs-console-storage-units"
  browser.localStorage.setItem(oldKey, '"decimal"')
  await act(async () => root.render(view("initial")))
  assert.deepEqual(formatted(), ["1,000 B", "1.0 KiB"])

  await act(async () => host.querySelector("button")!.click())
  assert.deepEqual(formatted(), ["1.0 KB", "1.0 KB"])

  browser.localStorage.clear()
  await act(async () => root.render(view("remounted")))
  assert.deepEqual(formatted(), ["1.0 KB", "1.0 KB"])

  mode = "binary"
  await act(async () => browser.dispatchEvent(new browser.Event("focus")))
  assert.deepEqual(formatted(), ["1,000 B", "1.0 KiB"])

  // A delayed administrator refresh cannot grant the replacement viewer write access.
  const stale = Promise.withResolvers<{ mode: StorageUnitSystem; can_update: boolean }>()
  api.getStorageUnits = () => stale.promise
  await act(async () => browser.dispatchEvent(new browser.Event("focus")))
  Reflect.set(globalThis, "testStorageUnitApi", {
    getStorageUnits: async () => ({ mode: "decimal", can_update: false }),
    updateStorageUnits: async () => assert.fail("a viewer cannot update storage units"),
  })
  await act(async () => root.render(view("remounted")))
  await act(async () => stale.resolve({ mode: "binary", can_update: true }))
  assert.deepEqual(formatted(), ["1.0 KB", "1.0 KB"])
  assert.equal(host.querySelector("button")!.disabled, true)
})
