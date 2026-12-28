import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement } from "react"
import { Window } from "happy-dom"
import ts from "typescript"
import type { ObjectShareDialog as ShareDialog } from "../../components/object/share-dialog"

const source = ts.transpileModule(
  readFileSync(new URL("../../components/object/share-dialog.tsx", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } },
).outputText
const react = JSON.stringify(import.meta.resolve("react"))
const stubs: Record<string, string> = {
  "react-i18next": 'export const useTranslation = () => ({ t: k => k, i18n: { resolvedLanguage: "en-US" } })',
  "@remixicon/react": "export const RiShareLine = () => null",
  "@/components/ui/dialog": "export const DialogOverlay = () => null, DialogPortal = () => null",
  "@/components/ui/spinner": "export const Spinner = () => null",
  "@/components/ui/button": 'export const Button = "button"',
  "@/components/ui/input": 'export const Input = "input"',
  "@/components/dialog": `import { createElement, createContext, useContext, cloneElement } from ${react}
    const ctx = createContext(null)
    export const Dialog = ({ children, ...props }) => createElement(ctx.Provider, { value: props }, children)
    export const DialogContent = ({ children }) => useContext(ctx).open ? children : null
    const toggle = (open) => ({ render, children }) => {
      const { onOpenChange } = useContext(ctx)
      return cloneElement(render, { onClick: () => onOpenChange(open) }, children)
    }
    export const DialogTrigger = toggle(true), DialogClose = toggle(false)
    export const DialogTitle = "h2", DialogDescription = "p", DialogHeader = "header", DialogBody = "div", DialogFooter = "footer"`,
  "@/hooks/use-object": "export const useObject = bucket => globalThis.shareTest.useObject(bucket)",
  "@/hooks/use-permissions": "export const usePermissions = () => globalThis.shareTest",
  "@/lib/feedback/message": "export const useMessage = () => globalThis.shareTest",
  "@/lib/clipboard": "export const copyToClipboard = value => globalThis.shareTest.copy(value)",
}
const code = source.replace(/from "([^"]+)"/g, (_, name: string) => {
  const url = stubs[name] ? `data:text/javascript,${encodeURIComponent(stubs[name])}` : import.meta.resolve(name)
  return `from "${url}"`
})
const { ObjectShareDialog } = (await import(`data:text/javascript,${encodeURIComponent(code)}`)) as {
  ObjectShareDialog: typeof ShareDialog
}
const objectKey = "folder/中文 #1.pdf"
const url = "https://s3.example.test/bucket/object?signed"

async function mount(t: TestContext) {
  const browser = new Window()
  const document = browser.document
  const api = {
    checkCapability: t.mock.fn(async () => true),
    getSignedUrl: t.mock.fn(async () => url),
    copy: t.mock.fn(async () => {}),
    success: t.mock.fn(() => {}),
    error: t.mock.fn(() => {}),
    useObject(bucket: string) {
      assert.equal(bucket, "bucket")
      return this
    },
  }
  const globals = { window: browser, document, shareTest: api, IS_REACT_ACT_ENVIRONMENT: true }
  const originals = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) Reflect.set(globalThis, key, value)
  const { createRoot } = await import("react-dom/client")
  const root = createRoot(document.body as unknown as Element)
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const render = (key: string) =>
    act(async () => root.render(createElement(ObjectShareDialog, { bucketName: "bucket", objectKey: key })))
  const click = async (selector: string) => {
    const element = document.querySelector(selector)
    assert.ok(element instanceof browser.HTMLElement, selector)
    await act(async () => element.click())
  }
  const set = async (unit: string, value: number) => {
    const input = document.querySelector(`input[name="temporary-url-expiration-${unit}"]`)
    assert.ok(input)
    const setter = Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, "value")!.set!
    setter.call(input, String(value))
    await act(async () => {
      input.dispatchEvent(new browser.Event("input", { bubbles: true }))
    })
  }
  await render(objectKey)
  await click("button")
  return {
    ...api,
    document,
    render,
    click,
    set,
    submit: () => click("button[type=submit]"),
    choose: (seconds: number) => click(`input[value="${seconds}"]`),
  }
}

test("sharing checks the exact object before signing and copying the selected duration", async (t) => {
  const ui = await mount(t)
  assert.equal(ui.document.querySelector("input:checked")?.getAttribute("value"), "7200")
  await ui.choose(604800)
  await ui.submit()
  assert.deepEqual(ui.checkCapability.mock.calls[0].arguments, ["objects.share", { bucket: "bucket", objectKey }])
  assert.deepEqual(ui.getSignedUrl.mock.calls[0].arguments, [objectKey, 604800])
  assert.deepEqual(ui.copy.mock.calls[0].arguments, [url])
  assert.equal(ui.success.mock.callCount(), 1)
  assert.equal(ui.document.querySelector("form"), null)
  await ui.click("button")
  assert.equal(ui.document.querySelector("input:checked")?.getAttribute("value"), "7200")
})

test("custom duration rejects zero and totals above seven days, and accepts one minute", async (t) => {
  const ui = await mount(t)
  await ui.choose(0)
  await ui.set("hours", 0)
  await ui.submit()
  assert.match(ui.document.body.textContent, /valid expiration/)
  await ui.set("days", 7)
  await ui.set("minutes", 1)
  await ui.submit()
  assert.match(ui.document.body.textContent, /cannot exceed 7 days/)
  assert.equal(ui.checkCapability.mock.callCount(), 0)
  await ui.set("days", 0)
  await ui.submit()
  assert.deepEqual(ui.getSignedUrl.mock.calls[0].arguments, [objectKey, 60])
})

test("an authorization change prevents signing, and signing failures allow retry without leaking details", async (t) => {
  const ui = await mount(t)
  ui.checkCapability.mock.mockImplementationOnce(async () => false)
  await ui.submit()
  assert.match(ui.document.body.textContent, /Access Denied/)
  assert.equal(ui.getSignedUrl.mock.callCount(), 0)
  ui.getSignedUrl.mock.mockImplementationOnce(async () => {
    throw new Error("private diagnostic")
  })
  await ui.submit()
  assert.match(ui.document.body.textContent, /Failed to generate URL/)
  assert.doesNotMatch(ui.document.body.textContent, /private diagnostic/)
  assert.equal(ui.copy.mock.callCount(), 0)
  await ui.submit()
  assert.deepEqual(ui.copy.mock.calls[0].arguments, [url])
})

test("a denied clipboard leaves a selectable link only until the duration changes", async (t) => {
  const ui = await mount(t)
  ui.copy.mock.mockImplementationOnce(async () => {
    throw new Error("denied")
  })
  await ui.submit()
  assert.equal(ui.success.mock.callCount(), 0)
  assert.equal(ui.document.querySelector("input[readonly]")?.getAttribute("value"), url)
  await ui.choose(3600)
  assert.equal(ui.document.querySelector("input[readonly]"), null)
})

test("changing objects during signing cannot copy the prior link or signal success", async (t) => {
  const ui = await mount(t)
  const pending = Promise.withResolvers<string>()
  ui.getSignedUrl.mock.mockImplementationOnce(() => pending.promise)
  await ui.submit()
  await ui.submit()
  assert.equal(ui.getSignedUrl.mock.callCount(), 1)
  await ui.render("next.txt")
  await act(async () => pending.resolve(url))
  assert.equal(ui.copy.mock.callCount(), 0)
  assert.equal(ui.success.mock.callCount(), 0)
})

test("cancelling while the permission check runs discards its result even after reopening", async (t) => {
  const ui = await mount(t)
  const pending = Promise.withResolvers<boolean>()
  ui.checkCapability.mock.mockImplementationOnce(() => pending.promise)
  await ui.submit()
  await ui.click("footer button[type=button]")
  await ui.click("button")
  await act(async () => pending.resolve(true))
  assert.equal(ui.getSignedUrl.mock.callCount(), 0)
  await ui.submit()
  assert.deepEqual(ui.getSignedUrl.mock.calls[0].arguments, [objectKey, 7200])
})
