import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window, type HTMLInputElement } from "happy-dom"
import ts from "typescript"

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
  [key: string]: unknown
}

const mocksKey = Symbol.for("target-forms-hardening")

function moduleUrl(path: string) {
  const base = new URL(`../../${path}`, import.meta.url)
  const source = ts.transpileModule(readFileSync(base, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const rewritten = source
    .replace(/import\s+Image\s+from "next\/image"/g, "const Image = () => null")
    .replace(/import\s+\*\s+as\s+React\s+from "react"/g, `import * as React from "${import.meta.resolve("react")}"`)
    .replace(/import\s+\{([^}]+)\}\s+from "([^"]+)"/g, (match, bindings: string, specifier: string) => {
      let url: string
      if (specifier === "@/components/events-target/new-form") url = moduleUrl("components/events-target/new-form.tsx")
      else if (
        specifier.startsWith("@/components/") ||
        specifier.startsWith("@/hooks/") ||
        specifier === "react-i18next" ||
        specifier === "@/lib/feedback/message"
      ) {
        const names = bindings
          .split(",")
          .map((name) => name.trim().split(/\s+as\s+/)[0])
          .filter(Boolean)
        const exports = names
          .map(
            (name) =>
              `export function ${name}(...args) { return globalThis[Symbol.for("target-forms-hardening")].invoke(${JSON.stringify(specifier)}, ${JSON.stringify(name)}, ...args) }`,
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

const { EventsTargetNewForm } = await import(moduleUrl("components/events-target/new-form.tsx"))
const { AuditTargetNewForm } = await import(moduleUrl("components/audit-target/new-form.tsx"))

async function mountTargetForm(
  t: TestContext,
  Component: React.ComponentType<Record<string, unknown>>,
  properties: Record<string, unknown> = {},
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }

  const submissions: Array<{
    targetType: string
    name: string
    payload: { key_values: Array<{ key: string; value: string }> }
  }> = []
  const errors: string[] = []
  const inputs = new Map<string, (event: { target: { value: string } }) => void>()
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)
  const translation = { t: (key: string) => key }
  const feedback = {
    error: (msg: string) => errors.push(msg),
    success: () => {},
    warning: () => {},
  }
  const permissions = {
    canAction: () => true,
    checkAction: async () => true,
  }
  const eventTargetApi = {
    updateEventTarget: async (
      targetType: string,
      targetName: string,
      payload: { key_values: Array<{ key: string; value: string }> },
    ) => {
      submissions.push({ targetType, name: targetName, payload })
    },
  }
  const auditTargetApi = {
    updateAuditTarget: async (
      targetType: string,
      targetName: string,
      payload: { key_values: Array<{ key: string; value: string }> },
    ) => {
      submissions.push({ targetType, name: targetName, payload })
    },
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useMessage") return feedback
      if (name === "usePermissions") return permissions
      if (name === "useActionChecks") return
      if (name === "useEventTarget") return eventTargetApi
      if (name === "useAuditTarget") return auditTargetApi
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
        const key = String(props.id ?? props.name)
        if (props.onChange) inputs.set(key, props.onChange)
        return React.createElement("input", {
          id: key,
          type: props.type,
          disabled: props.disabled,
          value: String(props.value ?? ""),
          onChange: () => {},
        })
      }
      if (specifier.startsWith("@/components/")) return passthrough(props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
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

  await React.act(async () => {
    root.render(
      React.createElement(Component, { open: true, onOpenChange: () => {}, onSuccess: () => {}, ...properties }),
    )
  })

  const clickButton = async (labelIncludes: string) => {
    const btn = Array.from(container.querySelectorAll("button")).find((node) =>
      (node.textContent ?? "").includes(labelIncludes),
    )
    assert.ok(btn, `expected button matching ${labelIncludes}`)
    await React.act(async () => {
      btn.click()
    })
  }

  const changeInput = async (id: string, value: string) => {
    const handler = inputs.get(id)
    assert.ok(handler, `expected input ${id}`)
    await React.act(async () => {
      handler({ target: { value } })
    })
  }

  const check = async (name: string) => {
    const element = container.querySelector<HTMLInputElement>('input[name="' + name + '"]')
    assert.ok(element)
    await React.act(async () => element.click())
  }
  return { submissions, errors, clickButton, changeInput, check, container }
}

test("EventsTargetNewForm validates empty name synchronously before submitting", async (t) => {
  const ui = await mountTargetForm(t, EventsTargetNewForm)
  await ui.clickButton("Kafka")
  await ui.changeInput("config-brokers", "kafka:9092")
  await ui.changeInput("config-topic", "bucket-events")
  await ui.clickButton("Save")

  assert.equal(ui.submissions.length, 0)
  assert.equal(ui.errors.includes("Please enter name"), true)
})

test("EventsTargetNewForm omits blank optional key_values for Kafka", async (t) => {
  const kafka = await mountTargetForm(t, EventsTargetNewForm)
  await kafka.clickButton("Kafka")
  await kafka.changeInput("target-name", "kafka_1")
  await kafka.changeInput("config-brokers", "kafka:9092")
  await kafka.changeInput("config-topic", "bucket-events")
  await kafka.clickButton("Save")

  assert.equal(kafka.submissions.length, 1)
  assert.equal(kafka.submissions[0].targetType, "notify_kafka")
  assert.equal(kafka.submissions[0].name, "kafka_1")
  assert.deepEqual(kafka.submissions[0].payload.key_values, [
    { key: "brokers", value: "kafka:9092" },
    { key: "topic", value: "bucket-events" },
  ])
})

test("EventsTargetNewForm omits blank optional key_values for MQTT while preserving numeric zero", async (t) => {
  const mqtt = await mountTargetForm(t, EventsTargetNewForm)
  await mqtt.clickButton("MQTT")
  await mqtt.changeInput("target-name", "mqtt_1")
  await mqtt.changeInput("config-broker", "tcp://mqtt:1883")
  await mqtt.changeInput("config-topic", "rustfs/events")
  await mqtt.changeInput("config-qos", "0")
  await mqtt.clickButton("Save")

  assert.equal(mqtt.submissions.length, 1)
  assert.equal(mqtt.submissions[0].targetType, "notify_mqtt")
  assert.deepEqual(mqtt.submissions[0].payload.key_values, [
    { key: "broker", value: "tcp://mqtt:1883" },
    { key: "topic", value: "rustfs/events" },
    { key: "qos", value: "0" },
  ])
})

test("AuditTargetNewForm validates empty name synchronously before submitting", async (t) => {
  const invalid = await mountTargetForm(t, AuditTargetNewForm)
  await invalid.clickButton("Kafka")
  await invalid.changeInput("audit-config-brokers", "kafka:9092")
  await invalid.clickButton("Save")

  assert.equal(invalid.submissions.length, 0)
  assert.equal(invalid.errors.includes("Please enter name"), true)
})

test("AuditTargetNewForm omits blank optional key_values for Kafka", async (t) => {
  const valid = await mountTargetForm(t, AuditTargetNewForm)
  await valid.clickButton("Kafka")
  await valid.changeInput("audit-target-name", "audit_kafka_1")
  await valid.changeInput("audit-config-brokers", "kafka:9092")
  await valid.changeInput("audit-config-topic", "audit-logs")
  await valid.clickButton("Save")

  assert.equal(valid.submissions.length, 1)
  assert.equal(valid.submissions[0].targetType, "audit_kafka")
  assert.deepEqual(valid.submissions[0].payload.key_values, [
    { key: "brokers", value: "kafka:9092" },
    { key: "topic", value: "audit-logs" },
  ])
})

for (const [Form, prefix] of [
  [EventsTargetNewForm, ""],
  [AuditTargetNewForm, "audit-"],
] as const) {
  const scope = prefix ? "AuditTarget" : "NotificationTarget"
  test(scope + " keeps the chosen provider and sends only selected changes", async (t) => {
    const editing = { service: "webhook", account_id: "existing", status: "enable", source: "config", etag: '"saved"' }
    const calls: unknown[][] = []
    const ui = await mountTargetForm(t, Form, {
      editing,
      changes: {
        update: async (...args: unknown[]) => {
          calls.push(args)
        },
      },
    })
    assert.ok(ui.container.querySelector("#" + prefix + "target-name")?.hasAttribute("disabled"))
    assert.equal(ui.container.querySelector("#" + prefix + "config-auth_token")?.getAttribute("type"), "password")
    assert.equal(ui.container.querySelector("#" + prefix + "config-client_key")?.getAttribute("type"), "password")
    await ui.changeInput(prefix + "config-endpoint", "https://destination.test")
    await ui.changeInput(prefix + "config-auth_token", "transient")
    await ui.check(prefix + "remove-auth_token")
    await ui.check(prefix + "enabled")
    await ui.clickButton("Save")
    assert.deepEqual(calls, [
      [
        editing,
        [
          { key: "endpoint", value: "https://destination.test" },
          { key: "auth_token", value: "" },
        ],
        false,
      ],
    ])
    assert.deepEqual(ui.submissions, [])
  })
  test(scope + " does not submit a literal mask through the legacy overwrite path", async (t) => {
    const ui = await mountTargetForm(t, Form)
    await ui.clickButton("Webhook")
    await ui.changeInput(prefix + "target-name", "existing")
    await ui.changeInput(prefix + "config-endpoint", "https://destination.test")
    await ui.changeInput(prefix + "config-auth_token", "***redacted***")
    await ui.clickButton("Save")
    assert.equal(ui.submissions.length, 0)
    assert.equal(ui.errors.length, 1)
  })
  test(
    scope + " failed native save retains fields without echoing transport details or retrying through v3",
    async (t) => {
      const calls: unknown[][] = []
      const ui = await mountTargetForm(t, Form, {
        changes: {
          create: async (...params: unknown[]) => {
            calls.push(params)
            throw new Error("private-fixture")
          },
        },
      })
      await ui.clickButton("Webhook")
      await ui.changeInput(prefix + "target-name", "primary")
      await ui.changeInput(prefix + "config-endpoint", "https://destination.test")
      await ui.changeInput(prefix + "config-auth_token", "private-fixture")
      await ui.clickButton("Save")
      assert.deepEqual(calls, [
        [
          "webhook",
          "primary",
          [
            { key: "endpoint", value: "https://destination.test" },
            { key: "auth_token", value: "private-fixture" },
          ],
        ],
      ])
      assert.equal(ui.submissions.length, 0)
      assert.doesNotMatch(ui.container.textContent, /private-fixture/)
      assert.ok(ui.container.querySelector("[role=alert]"))
      assert.equal(
        ui.container.querySelector<HTMLInputElement>("#" + prefix + "config-auth_token")?.value,
        "private-fixture",
      )
    },
  )
}
