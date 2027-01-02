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
  export const useSearchParams = () => new URLSearchParams(context.query)
  export const notFound = () => { throw new Error("Not found") }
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

const common = {
  "next/link": ui,
  "next/navigation": ui,
  "react-i18next": ui,
  "@/components/ui/button": ui,
  "@/hooks/use-enterprise-support": load("hooks/use-enterprise-support.ts", {
    "@/hooks/use-permissions": ui,
    "@/lib/theme/manifest": ui,
  }),
  "@/lib/utils": new URL("../../lib/utils.ts", import.meta.url).href,
  "@/lib/enterprise-support": new URL("../../lib/enterprise-support.ts", import.meta.url).href,
}
const { EnterpriseSupportLink, EnterpriseSupportPrompt } = await import(
  load("components/enterprise/entry.tsx", {
    ...common,
    "@/components/ui/sidebar": ui,
    "@/hooks/use-local-storage": new URL("../../hooks/use-local-storage.ts", import.meta.url).href,
  })
)

const controls = moduleUrl(`
  import { createElement as h } from "${import.meta.resolve("react")}"
  export default () => null
  export const SupportContact = () => null
  export const Dialog = ({ open, children }) => open ? children : null
  export const DialogContent = ({ className, children }) => h("div", { role: "dialog", className }, children)
  export const DialogTitle = ({ children }) => h("h2", null, children)
  export const DialogHeader = ({ children }) => children
  export const DialogFooter = DialogHeader, DialogBody = DialogHeader, DialogDescription = DialogHeader
  export const InquiryForm = ({ initialService }) => h("output", null, initialService)
`)
const { default: SupportPage } = await import(
  load("app/(dashboard)/support/page.tsx", {
    ...common,
    "next/image": controls,
    "@/components/page": load("components/page.tsx", common),
    "@/components/page-header": load("components/page-header.tsx", common),
    "@/components/dialog": controls,
    "@/components/enterprise/catalog": load("components/enterprise/catalog.tsx", {
      ...common,
      "./contact": controls,
      "@/components/dialog": controls,
    }),
    "@/components/enterprise/contact": controls,
    "@/components/enterprise/inquiry": controls,
    "@/lib/routes": new URL("../../lib/routes.ts", import.meta.url).href,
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
    query: "",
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
  assert.ok(link().textContent.includes("View help"))
  await act(async () => container.querySelector("button")!.click())
  await render(null)
  await show()
  assert.equal(link().textContent, "Get Help")
  assert.equal(container.querySelector("button")?.getAttribute("aria-expanded"), "false")
  context.state = "collapsed"
  await show()
  assert.equal(link().getAttribute("aria-label"), "Get Help")
  assert.equal(container.querySelector("button"), null)
  context.isMobile = true
  await show()
  await act(async () => container.querySelector("button")!.click())
  assert.ok(link().textContent.includes("View help"))
  context.path = "/support/"
  await show()
  assert.equal(link().textContent, "Get Help")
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

test("site replication highlights disaster recovery planning and preselects it in the inquiry", async (t) => {
  const { container, render } = setup(t)
  context.query = "source=site"
  await render(createElement(SupportPage))
  assert.equal(container.querySelector('[aria-current="true"]')?.textContent, "Disaster recovery planning")
  const request = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent.trim() === "Get Enterprise Support",
  )
  assert.ok(request)
  await act(async () => request.click())
  assert.equal(container.querySelector('[role="dialog"] output')?.textContent, "disasterRecovery")
})

test("community links open the RustFS Slack invitation and documentation without sharing the Console URL", async (t) => {
  const { container, render } = setup(t)
  context.query = "source=site"
  await render(createElement(SupportPage))
  const links = container.querySelectorAll('section[aria-labelledby="community"] a')
  assert.equal(links.length, 2)
  const [slack, docs] = links
  assert.equal(slack.textContent.trim(), "Join Slack channel")
  assert.match(
    slack.getAttribute("href") ?? "",
    /^https:\/\/join\.slack\.com\/t\/rustfs-community\/shared_invite\/[\w-]+$/,
  )
  assert.equal(docs.getAttribute("href"), "https://docs.rustfs.com")
  for (const link of links) {
    assert.equal(link.getAttribute("target"), "_blank")
    assert.equal(link.getAttribute("rel"), "noopener noreferrer")
  }
})

test("Get Help shows both support options and lets a chosen service override the referring workspace", async (t) => {
  const { container, render } = setup(t)
  context.query = "source=expand"
  await render(createElement(SupportPage))
  assert.equal(container.querySelector("h1")?.textContent, "Get Help")
  assert.deepEqual(
    Array.from(container.querySelectorAll("h2"), (item) => item.textContent),
    ["Community Support", "Enterprise Support"],
  )
  const [community, enterprise] = container.querySelectorAll("section")
  assert.match(community.textContent, /Slack Channel/)
  assert.match(community.textContent, /A quick resolution is not guaranteed/)
  assert.equal(enterprise.querySelector('a[href*="join.slack.com"]'), null)
  assert.equal(enterprise.querySelectorAll("ul li").length, 5)
  const services = Array.from(enterprise.querySelectorAll("button")).filter((button) => !button.closest("footer"))
  assert.deepEqual(
    services.map((button) => button.textContent.trim()),
    [
      "Architecture review",
      "Data migration",
      "Cluster expansion",
      "Operational support",
      "Capacity planning",
      "Disaster recovery planning",
      "Deployment guidance",
      "Upgrade support",
    ],
  )
  assert.equal(enterprise.querySelector('[aria-current="true"]')?.textContent, "Cluster expansion")
  const upgrade = services.find((button) => button.textContent === "Upgrade support")
  assert.ok(upgrade)
  await act(async () => upgrade.click())
  const dialog = container.querySelector('[role="dialog"]')!
  const desktopWidth = "sm:max-w-[50rem]"
  assert.ok(dialog.classList.contains(desktopWidth))
  assert.equal(dialog.querySelector("h2")?.textContent, "Upgrade support")
  assert.equal(dialog.querySelectorAll("ol li").length, 3)
  const action = Array.from(dialog.querySelectorAll("button")).find(
    (button) => button.textContent === "Get Enterprise Support",
  )
  assert.ok(action)
  await act(async () => action.click())
  assert.ok(dialog.classList.contains(desktopWidth), "the inquiry keeps the service dialog width")
  assert.equal(dialog.querySelector("output")?.textContent, "upgrade")
})
