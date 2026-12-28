import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test, { type TestContext } from "node:test"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import { normalizeUnreadableKeyIds } from "@/lib/sse/unreadable-keys"
import type { UnreadableKmsKeys as UnreadableKmsKeysComponent } from "@/components/sse/unreadable-keys"

const componentSource = ts.transpileModule(
  readFileSync(new URL("../../components/sse/unreadable-keys.tsx", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } },
).outputText

const stubs: Record<string, string> = {
  "react-i18next": `export const useTranslation = () => ({
    t: (key, vars) => vars ? key.replace(/\\{(\\w+)\\}/g, (_, name) => String(vars[name] ?? "")) : key,
  })`,
  "@remixicon/react": "export const RiErrorWarningLine = () => null",
  "@/components/ui/badge":
    'export const Badge = ({ variant, children }) => ({ $$typeof: Symbol.for("react.transitional.element"), type: "span", key: null, props: { "data-badge-variant": variant, children } })',
  "@/components/copy-button": `export const CopyButton = ({ value, iconOnly, label }) => ({
    $$typeof: Symbol.for("react.transitional.element"),
    type: "button",
    key: null,
    props: {
      type: "button",
      "data-copy-value": value,
      "data-icon-only": String(Boolean(iconOnly)),
      "aria-label": label,
      onClick: () => globalThis.unreadableKeysTest.copied.push(value),
      children: label,
    },
  })`,
}

const resolvedComponent = componentSource.replace(/from "([^"]+)"/g, (_, specifier: string) => {
  const url = stubs[specifier]
    ? `data:text/javascript,${encodeURIComponent(stubs[specifier])}`
    : import.meta.resolve(specifier)
  return `from "${url}"`
})

const { UnreadableKmsKeys } = (await import(`data:text/javascript,${encodeURIComponent(resolvedComponent)}`)) as {
  UnreadableKmsKeys: typeof UnreadableKmsKeysComponent
}

async function mount(t: TestContext, ids: readonly string[]) {
  const browser = new Window()
  const document = browser.document
  const copied: string[] = []
  const globals = {
    window: browser,
    document,
    unreadableKeysTest: { copied },
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals)) Reflect.set(globalThis, key, value)

  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  await act(async () => root.render(createElement(UnreadableKmsKeys, { ids })))

  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  return { container, root, copied }
}

test("normalizeUnreadableKeyIds returns empty array for absent, null, empty, and non-array values", () => {
  assert.deepEqual(normalizeUnreadableKeyIds(undefined), [])
  assert.deepEqual(normalizeUnreadableKeyIds(null), [])
  assert.deepEqual(normalizeUnreadableKeyIds([]), [])
  assert.deepEqual(normalizeUnreadableKeyIds("not-an-array" as unknown as string[]), [])
})

test("normalizeUnreadableKeyIds deduplicates IDs in order, skips blank entries, and trims IDs", () => {
  const result = normalizeUnreadableKeyIds([
    "corrupt-a",
    "corrupt-b",
    "corrupt-a",
    "",
    "   ",
    "\t\n",
    42,
    null,
    "alias/corrupt c",
    " corrupt-d ",
    "corrupt-b",
    " corrupt-a ",
  ])
  assert.deepEqual(result, ["corrupt-a", "corrupt-b", "alias/corrupt c", "corrupt-d"])
})

test("UnreadableKmsKeys renders nothing when there are no unreadable IDs", async (t) => {
  const { container } = await mount(t, [])
  assert.equal(container.innerHTML, "")
})

test("UnreadableKmsKeys renders damaged records with count, copyable IDs, and no key actions", async (t) => {
  const longId = "arn:aws:kms:us-east-1:000000000000:key/corrupt-" + "a".repeat(96)
  const ids = ["alias/corrupt-metadata-01", longId]
  const { container, root, copied } = await mount(t, ids)

  const region = container.querySelector("section[aria-labelledby]")
  assert.ok(region)
  assert.equal(region.querySelector("[role='status']")?.textContent, "Unreadable KMS keys (2)")
  const headingId = region.getAttribute("aria-labelledby")
  assert.ok(headingId)
  assert.equal(container.querySelector(`[id="${headingId}"]`)?.textContent, "Unreadable KMS keys (2)")

  const badges = [...container.querySelectorAll("[data-badge-variant]")]
  assert.equal(badges.length, 2)
  assert.ok(badges.every((badge) => badge.getAttribute("data-badge-variant") === "outline"))
  assert.ok(badges.every((badge) => badge.textContent === "Unreadable"))

  const codeNodes = [...container.querySelectorAll("code")]
  assert.ok(codeNodes.every((node) => node.getAttribute("dir") === "ltr"))
  assert.deepEqual(
    codeNodes.map((node) => node.textContent),
    ids,
  )

  assert.equal(container.querySelector("input[type='checkbox']"), null)
  const buttons = [...container.querySelectorAll("button")]
  assert.equal(buttons.length, 2)
  for (const button of buttons) {
    assert.ok(button.getAttribute("data-copy-value"))
    assert.doesNotMatch(button.textContent ?? "", /rotate|enable|disable|delete|details/i)
    assert.equal(button.getAttribute("aria-label"), "Copy Key ID")
  }

  await act(async () => {
    ;(buttons[0] as unknown as HTMLButtonElement).click()
  })
  assert.deepEqual(copied, ["alias/corrupt-metadata-01"])

  await act(async () => root.render(createElement(UnreadableKmsKeys, { ids: ["single-id"] })))
  assert.equal(container.querySelector(`[id="${headingId}"]`)?.textContent, "Unreadable KMS keys (1)")
  assert.deepEqual(
    [...container.querySelectorAll("code")].map((node) => node.textContent),
    ["single-id"],
  )

  await act(async () => root.render(createElement(UnreadableKmsKeys, { ids: [] })))
  assert.equal(container.innerHTML, "")
})

test("UnreadableKmsKeys bounds rendered rows", async (t) => {
  const ids = Array.from({ length: 105 }, (_, i) => `corrupt-${i}`)
  const { container } = await mount(t, ids)
  assert.equal(container.querySelectorAll("code").length, 100)
  assert.match(container.textContent ?? "", /and 5 more/)
})

test("SSE page stores normalized unreadable IDs and clears them on error or hide", () => {
  const source = readFileSync(new URL("../../app/(dashboard)/sse/page.tsx", import.meta.url), "utf8")
  assert.ok(source.includes("setUnreadableKeyIds(normalizeUnreadableKeyIds(response.unreadable_key_ids))"))
  assert.ok(source.includes("keysRequestRef"))
  assert.ok((source.match(/setUnreadableKeyIds\(\[\]\)/g) ?? []).length >= 2)
  assert.ok(source.includes("unreadableKeyIds.length === 0"))
  assert.doesNotMatch(source, /unreadable_key_ids[^\n]*message\.warning/)
})
