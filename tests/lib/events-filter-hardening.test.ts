import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { NotificationItem } from "../../lib/events"

type Props = {
  children?: React.ReactNode
  open?: boolean
  disabled?: boolean
  type?: "button" | "submit" | "reset"
  onClick?: () => void
  onChange?: (event: { target: { value: string } }) => void
  id?: string
  name?: string
  value?: string
  subscription?: NotificationItem | null
  [key: string]: unknown
}

const mocksKey = Symbol.for("events-filter-hardening")

function moduleUrl(path: string) {
  const base = new URL(`../../${path}`, import.meta.url)
  const source = ts.transpileModule(readFileSync(base, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const rewritten = source
    .replace(/import\s+\*\s+as\s+React\s+from "react"/g, `import * as React from "${import.meta.resolve("react")}"`)
    .replace(/import\s+\{([^}]+)\}\s+from "([^"]+)"/g, (match, bindings: string, specifier: string) => {
      let url: string
      if (
        specifier.startsWith("@/components/") ||
        specifier.startsWith("@/hooks/") ||
        specifier === "react-i18next" ||
        specifier === "@remixicon/react" ||
        specifier === "@/lib/feedback/message" ||
        specifier === "@/lib/feedback/dialog"
      ) {
        const names = bindings
          .split(",")
          .map((name) => name.trim().split(/\s+as\s+/)[0])
          .filter(Boolean)
        const exports = names
          .map(
            (name) =>
              `export function ${name}(...args) { return globalThis[Symbol.for("events-filter-hardening")].invoke(${JSON.stringify(specifier)}, ${JSON.stringify(name)}, ...args) }`,
          )
          .join("\n")
        url = `data:text/javascript,${encodeURIComponent(exports)}`
      } else if (specifier.startsWith("@/")) {
        const stem = new URL(`../../${specifier.slice(2)}`, import.meta.url)
        url = [".ts", ".tsx", ".js"].map((ext) => `${stem.href}${ext}`).find((value) => existsSync(new URL(value)))!
      } else {
        url = import.meta.resolve(specifier)
      }
      return match.replace(`"${specifier}"`, `"${url}"`)
    })
    .replace(/from "(react(?:\/jsx-runtime)?)"/g, (_, specifier) => `from "${import.meta.resolve(specifier)}"`)
  return `data:text/javascript,${encodeURIComponent(rewritten)}`
}

const { BucketEventsTab } = await import(moduleUrl("components/buckets/events-tab.tsx"))
const { EventsEditForm } = await import(moduleUrl("components/events/edit-form.tsx"))

function setupDom(t: TestContext) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  return { browser, container, root }
}

test("BucketEventsTab parses lowercase S3 prefix/suffix FilterRules case-insensitively", async (t) => {
  const { root } = setupDom(t)
  let capturedRows: NotificationItem[] = []
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)
  const translation = { t: (key: string) => key }
  const feedback = { error: () => {}, success: () => {}, warning: () => {} }
  const dialog = { warning: () => {} }
  let canReadModules = false
  const permissionChecks: string[] = []
  const permissions = {
    canCapability: () => true,
    checkCapability: async () => true,
    loadAction: async ({ action }: { action: string }) => {
      permissionChecks.push(action)
    },
    canAction: (action: string) => action === "admin:ServerInfo" && canReadModules,
  }
  const moduleSwitches = { getModuleSwitches: t.mock.fn(async () => ({ notify_enabled: true })) }
  const bucketApi = {
    listBucketNotifications: async () => ({
      QueueConfigurations: [
        {
          Id: "rule-lower",
          QueueArn: "arn:rustfs:sqs:us-east-1:primary:webhook",
          Events: ["s3:ObjectCreated:*"],
          Filter: {
            Key: {
              FilterRules: [
                { Name: "prefix", Value: "logs/" },
                { Name: "suffix", Value: ".json" },
                { Name: "customRule", Value: "preserve-me" },
              ],
            },
          },
        },
      ],
    }),
    putBucketNotifications: async () => {},
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useMessage") return feedback
      if (name === "useDialog") return dialog
      if (name === "usePermissions") return permissions
      if (name === "useModuleSwitches") return moduleSwitches
      if (name === "useBucket") return bucketApi
      if (name === "useDataTable") {
        const opts = args[0] as { data: NotificationItem[] }
        capturedRows = opts.data
        return { table: {} }
      }
      if (name === "getEventsColumns") return []
      if (name === "EventsNewForm" || name === "EventsEditForm" || name === "DataTable") return null
      if (specifier === "@remixicon/react") return null
      if (specifier.startsWith("@/components/")) return passthrough((args[0] ?? {}) as Props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  await React.act(async () => {
    root.render(React.createElement(BucketEventsTab, { bucketName: "demo" }))
  })

  assert.deepEqual(permissionChecks, ["admin:ServerInfo"])
  assert.equal(moduleSwitches.getModuleSwitches.mock.callCount(), 0)
  assert.equal(capturedRows.length, 1)
  assert.equal(capturedRows[0].prefix, "logs/")
  assert.equal(capturedRows[0].suffix, ".json")
  assert.deepEqual(capturedRows[0].filterRules, [
    { Name: "prefix", Value: "logs/" },
    { Name: "suffix", Value: ".json" },
    { Name: "customRule", Value: "preserve-me" },
  ])
  canReadModules = true
  await React.act(async () => {
    root.render(React.createElement(BucketEventsTab, { bucketName: "other" }))
  })
  assert.equal(moduleSwitches.getModuleSwitches.mock.callCount(), 1)
})

test("EventsEditForm recovers lowercase prefix/suffix from filterRules and preserves additional FilterRules on save", async (t) => {
  const { browser, container, root } = setupDom(t)
  const savedConfigs: Array<Record<string, unknown>> = []
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)
  const arn = "arn:rustfs:sqs:us-east-1:primary:webhook"

  const existingRule = {
    Id: "rule-lower",
    QueueArn: arn,
    Events: ["s3:ObjectCreated:*"],
    Filter: {
      Key: {
        FilterRules: [
          { Name: "prefix", Value: "logs/" },
          { Name: "suffix", Value: ".json" },
          { Name: "customRule", Value: "preserve-me" },
        ],
      },
    },
  }

  const translation = { t: (key: string) => key }
  const feedback = { error: () => {}, success: () => {}, warning: () => {} }
  const permissions = { checkCapability: async () => true }
  const eventTargetApi = { getEventTargetArnList: async () => [arn] }
  const bucketApi = {
    listBucketNotifications: async () => ({ QueueConfigurations: [existingRule] }),
    putBucketNotifications: async (_bucket: string, payload: Record<string, unknown>) => {
      savedConfigs.push(payload)
    },
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useMessage") return feedback
      if (name === "usePermissions") return permissions
      if (name === "useEventTarget") return eventTargetApi
      if (name === "useBucket") return bucketApi
      const props = (args[0] ?? {}) as Props
      if (name === "Dialog") return props.open ? passthrough(props) : null
      if (name === "Button") {
        return React.createElement(
          "button",
          { type: props.type ?? "button", disabled: props.disabled, onClick: props.onClick },
          props.children,
        )
      }
      if (name === "Input") {
        return React.createElement("input", {
          id: props.id,
          value: String(props.value ?? ""),
          onChange: () => {},
        })
      }
      if (name === "Checkbox")
        return React.createElement("input", { type: "checkbox", checked: Boolean(props.checked), readOnly: true })
      if (specifier.startsWith("@/components/")) return passthrough(props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })

  const subscription: NotificationItem = {
    id: "rule-lower",
    sourceId: "rule-lower",
    type: "SQS",
    arn,
    events: ["s3:ObjectCreated:*"],
    filterRules: existingRule.Filter.Key.FilterRules,
  }

  await React.act(async () => {
    root.render(
      React.createElement(EventsEditForm, {
        open: true,
        onOpenChange: () => {},
        bucketName: "demo",
        subscription,
      }),
    )
  })
  // Flush scheduleMicrotask inside useEffect
  await React.act(async () => {
    await Promise.resolve()
  })

  const form = container.querySelector("form")
  assert.ok(form, "expected edit form to render")
  await React.act(async () => {
    form.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
  })

  assert.equal(savedConfigs.length, 1)
  const queueRules = savedConfigs[0].QueueConfigurations as Array<{
    Filter?: { Key?: { FilterRules?: Array<{ Name: string; Value: string }> } }
  }>
  const filterRules = queueRules[0]?.Filter?.Key?.FilterRules ?? []
  assert.deepEqual(filterRules, [
    { Name: "Prefix", Value: "logs/" },
    { Name: "Suffix", Value: ".json" },
    { Name: "customRule", Value: "preserve-me" },
  ])
})
