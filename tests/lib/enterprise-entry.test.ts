import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"

const moduleUrl = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`
const ui = moduleUrl(`
  import { createElement } from "${import.meta.resolve("react")}"
  export const context = {}
  export const useTranslation = () => ({ t: key => key })
  export const usePathname = () => context.path
  export const usePermissions = () => context
  export const getThemeId = () => context.theme
  export const useSidebar = () => context
  export const Button = props => createElement("button", props)
  export default function Link({ onNavigate, ...props }) {
    return createElement("a", { ...props, onClick: event => { event.preventDefault(); onNavigate?.() } })
  }
`)
const { context } = await import(ui)

function load(file: string, dependencies: Record<string, string>) {
  const source = readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  })
  return moduleUrl(
    outputText.replace(/from "([^"]+)"/g, (_, name) => `from "${dependencies[name] ?? import.meta.resolve(name)}"`),
  )
}

const { EnterpriseSupportLink, EnterpriseSupportPrompt } = await import(
  load("components/enterprise/entry.tsx", {
    "next/link": ui,
    "next/navigation": ui,
    "react-i18next": ui,
    "@/components/ui/sidebar": ui,
    "@/components/ui/button": ui,
    "@/hooks/use-enterprise-support": load("hooks/use-enterprise-support.ts", {
      "@/hooks/use-permissions": ui,
      "@/lib/theme/manifest": ui,
    }),
    "@/hooks/use-local-storage": new URL("../../hooks/use-local-storage.ts", import.meta.url).href,
    "@/lib/utils": new URL("../../lib/utils.ts", import.meta.url).href,
  })
)

function setup(t: TestContext) {
  const browser = new Window({ url: "https://console.example.test/browser/?bucket=private" })
  const globals = {
    window: browser,
    document: browser.document,
    localStorage: browser.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { value, configurable: true })
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  Object.assign(context, {
    state: "expanded",
    isMobile: false,
    setOpenMobile: t.mock.fn(),
    theme: "default",
    isAdmin: true,
    hasResolvedAdmin: true,
    path: "/browser",
  })
  return { container, render: (element: ReactNode) => act(async () => root.render(element)) }
}

test("support entries require a confirmed administrator and the default brand", async (t) => {
  const { container, render } = setup(t)
  for (const [isAdmin, hasResolvedAdmin, theme] of [
    [true, false, "default"],
    [false, true, "default"],
    [true, true, "custom"],
  ]) {
    Object.assign(context, { isAdmin, hasResolvedAdmin, theme })
    await render(
      createElement(
        "div",
        null,
        createElement(EnterpriseSupportLink),
        createElement(EnterpriseSupportPrompt, { source: "status" }),
      ),
    )
    assert.equal(container.querySelector("a, button"), null)
  }
})

test("the sidebar retains its compact preference and keeps support reachable on mobile and in icon mode", async (t) => {
  const { container, render } = setup(t)
  const show = () => render(createElement(EnterpriseSupportLink))
  await show()
  const link = () => container.querySelector("a")!
  assert.equal(link().getAttribute("href"), "/support")
  assert.ok(link().textContent.includes("Explore services"))
  await act(async () => container.querySelector("button")!.click())
  await render(null)
  await show()
  assert.equal(link().textContent, "Enterprise support")
  assert.equal(container.querySelector("button")?.getAttribute("aria-expanded"), "false")
  context.state = "collapsed"
  await show()
  assert.equal(link().getAttribute("aria-label"), "Enterprise support")
  assert.equal(container.querySelector("button"), null)
  context.isMobile = true
  await show()
  await act(async () => container.querySelector("button")!.click())
  assert.ok(link().textContent.includes("Explore services"))
  context.path = "/support/"
  await show()
  assert.equal(link().textContent, "Enterprise support")
  assert.equal(container.querySelector("button"), null)
  assert.equal(link().getAttribute("aria-current"), "page")
  await act(async () => link().click())
  assert.deepEqual(context.setOpenMobile.mock.calls[0].arguments, [false])
})

test("each suggestion carries only its fixed source and can be dismissed independently", async (t) => {
  const { container, render } = setup(t)
  const show = (source: string) => render(createElement(EnterpriseSupportPrompt, { source, key: source }))
  for (const source of ["expand", "migration", "status", "site", "buckets"]) {
    await show(source)
    assert.equal(container.querySelector("a")?.getAttribute("href"), `/support?source=${source}`)
    await act(async () => container.querySelector("button")!.click())
    assert.equal(container.querySelector("aside"), null)
  }
  await show("expand")
  assert.equal(container.querySelector("aside"), null)
  await render(createElement(EnterpriseSupportLink))
  assert.equal(container.querySelector("a")?.getAttribute("href"), "/support")
})
