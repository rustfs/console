import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window, type HTMLButtonElement as TestButton } from "happy-dom"
import ts from "typescript"

const key = Symbol.for("kms-workflows")

// Exercise the real chooser and both cards. Only replace the rendering primitives and external hooks.
function componentUrl(name: string): string {
  const source = readFileSync(new URL("../../components/sse/" + name + ".tsx", import.meta.url), "utf8")
  const code = ts
    .transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/from "(react(?:\/jsx-runtime)?)"/g, (_, id) => `from "${import.meta.resolve(id)}"`)
    .replace(/import \{([^}]+)\} from "([^"]+)"/g, (statement, names: string, id: string) => {
      if (id.startsWith("file:")) return statement
      if (id.startsWith("@/components/sse/"))
        return statement.replace(id, componentUrl(id.slice("@/components/sse/".length)))
      return names
        .split(",")
        .filter((name) => name.trim())
        .map((name) => `const ${name} = (...args) => globalThis[Symbol.for("kms-workflows")].${name.trim()}(...args)`)
        .join("\n")
    })
  return "data:text/javascript," + encodeURIComponent(code)
}

const { KmsBackupRestoreCard } = await import(componentUrl("backup-restore-card"))

const all = { status: true, backup: true, validateRestore: true, restore: true, abortRestore: true }
const none = { status: false, backup: false, validateRestore: false, restore: false, abortRestore: false }

type Props = { children?: React.ReactNode; disabled?: boolean; value?: string; onClick?: () => void }

async function renderCard(t: TestContext) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const saved = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  Object.assign(globalThis, globals)
  const root = createRoot(browser.document.body as unknown as Element)
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, key)
    for (const [name, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  const calls: string[] = []
  const session = {
    fetched: true,
    backup: true,
    restore: true,
    check: async () => true,
    local: all,
    archive: all,
    api: {
      getKmsLocalBackupCapabilities: async (): Promise<typeof all> => session.local,
      getKmsBackupCapabilities: async (): Promise<typeof all> => session.archive,
      getKmsLocalBackupStatus: async () => {
        calls.push("local status")
        return { service_status: "Running", export_supported: true, target_key_dir: "test" }
      },
      getKmsBackupStatus: async () => {
        calls.push("zip status")
        return { state: "READY" }
      },
      createKmsLocalBackup: async () => {
        calls.push("local write")
        throw new Error("Rejected")
      },
      createKmsBackup: async () => {
        calls.push("zip write")
        throw new Error("Rejected")
      },
    },
  }
  const translate = (text: string) => text
  const Button = ({ children, disabled, onClick }: Props) =>
    React.createElement("button", { disabled, onClick }, children)
  const mocks = {
    useTranslation: () => ({ t: translate }),
    RiCheckLine: () => React.createElement("svg", { "aria-hidden": true }),
    usePermissions: () => ({
      canAction: (action: string) => (action === "kms:Backup" ? session.backup : session.restore),
      hasFetchedPolicy: session.fetched,
      checkAction: session.check,
    }),
    useActionChecks: () => undefined,
    useSSE: () => session.api,
    useMessage: () => ({ error: () => undefined }),
    useFormatBytes: () => String,
    parseKmsObservedGeneration: () => ({}),
    parseKmsRestoreId: () => null,
    Button,
    Input: ({ id, disabled }: Props & { id: string }) => React.createElement("input", { id, disabled }),
    AlertDialog: () => null,
    ToggleGroup: ({ children, disabled, onValueChange }: Props & { onValueChange: (selected: string[]) => void }) =>
      React.Children.map(children, (child) =>
        React.isValidElement<Props>(child)
          ? React.cloneElement(child, { disabled, onClick: () => onValueChange([child.props.value!]) })
          : child,
      ),
    ToggleGroupItem: Button,
  }
  Reflect.set(
    globalThis,
    key,
    new Proxy(mocks, {
      get(target, name) {
        return Reflect.get(target, name) ?? (({ children }: Props) => children ?? null)
      },
    }),
  )
  const button = (label: string) => {
    const control = Array.from(browser.document.querySelectorAll<TestButton>("button")).find(
      (entry) => entry.textContent === label,
    )
    assert.ok(control, label)
    return control
  }
  const render = () => React.act(async () => root.render(React.createElement(KmsBackupRestoreCard)))
  const click = (label: string) => React.act(async () => button(label).click())
  return { calls, session, button, click, render, document: browser.document }
}

test("KMS opens the server directory first and switches to ZIP only on an explicit selection", async (t) => {
  const { render, session, calls, click, button, document } = await renderCard(t)
  function checkSelection(active: string, inactive: string) {
    assert.ok(button(active).querySelector("svg"))
    assert.equal(button(inactive).querySelector("svg"), null)
  }
  session.fetched = false
  await render()
  assert.deepEqual(calls, [])
  session.fetched = true
  await render()
  assert.deepEqual(calls, ["local status"])
  assert.ok(document.querySelector("#kms-restore-bundle"))
  checkSelection("Server directory", "ZIP file")
  await click("ZIP file")
  checkSelection("ZIP file", "Server directory")
  assert.deepEqual(calls, ["local status", "zip status"])
  assert.ok(document.querySelector("#kms-restore-abort-id"))
  assert.equal(document.querySelector("#kms-restore-bundle"), null)
  await click("Server directory")
  checkSelection("Server directory", "ZIP file")
  assert.deepEqual(calls, ["local status", "zip status", "local status"])
})

test("KMS offers only a supported restore flow to restore-only users without reading either backup status", async (t) => {
  const { render, session, calls, document } = await renderCard(t)
  session.backup = false
  session.local = { ...none, status: true, backup: true }
  session.archive = { ...none, abortRestore: true }
  await render()
  assert.ok(document.querySelector("#kms-restore-abort-id"))
  assert.doesNotMatch(document.body.textContent, /Server directory/)
  assert.deepEqual(calls, [])
})

test("KMS blocks switching during both permission checks, never crosses over on rejection, and resets on admin change", async (t) => {
  const { render, click, button, calls, session, document } = await renderCard(t)
  await render()
  for (const [label, target] of [
    ["ZIP file", "local"],
    ["Server directory", "zip"],
  ]) {
    const permission = Promise.withResolvers<boolean>()
    session.check = () => permission.promise
    await render()
    await click("Create Backup")
    assert.equal(button(label).disabled, true)
    await click(label)
    await React.act(async () => permission.resolve(true))
    assert.equal(calls.at(-1), target + " write")
    assert.equal(button(label).disabled, false)
    if (target === "local") await click(label)
  }
  assert.deepEqual(calls, ["local status", "local write", "zip status", "zip write"])
  const permission = Promise.withResolvers<boolean>()
  session.check = () => permission.promise
  await render()
  await click("Create Backup")
  session.api = {
    ...session.api,
    getKmsLocalBackupCapabilities: async () => all,
    getKmsBackupCapabilities: async () => all,
  }
  await render()
  await React.act(async () => permission.resolve(true))
  assert.ok(document.querySelector("#kms-restore-bundle"))
  assert.deepEqual(calls, ["local status", "local write", "zip status", "zip write", "local status"])
})

for (const workflow of ["local", "archive"] as const) {
  test(`KMS ${workflow} rejects a stale authorization and keeps the pending workflow locked until it settles`, async (t) => {
    const { render, click, button, calls, session, document } = await renderCard(t)
    session[workflow] = { ...none, status: true, backup: true }
    const next = workflow === "local" ? "ZIP file" : "Server directory"
    const nextControl = workflow === "local" ? "#kms-restore-abort-id" : "#kms-restore-bundle"
    const permission = Promise.withResolvers<boolean>()
    session.check = () => permission.promise
    await render()
    if (workflow === "archive") await click("ZIP file")
    await click("Create Backup")
    session.backup = false
    await render()
    assert.equal(button(next).disabled, true)
    await click(next)
    assert.equal(document.querySelector(nextControl), null)
    await React.act(async () => permission.resolve(true))
    assert.equal(button(next).disabled, false)
    await click(next)
    assert.ok(document.querySelector(nextControl))
    assert.deepEqual(calls, workflow === "local" ? ["local status"] : ["local status", "zip status"])
  })
}

test("KMS refresh discovers a re-enabled workflow without submitting a request to it", async (t) => {
  const { render, click, button, calls, session, document } = await renderCard(t)
  session.archive = none
  await render()
  assert.doesNotMatch(document.body.textContent, /ZIP file/)
  session.archive = all
  await click("Refresh")
  assert.equal(button("ZIP file").disabled, false)
  assert.deepEqual(calls, ["local status", "local status"])
  await click("ZIP file")
  assert.equal(calls.at(-1), "zip status")
})

test("KMS discovery failures require an explicit retry and never activate another workflow", async (t) => {
  const { render, click, calls, session, document } = await renderCard(t)
  let unavailable = true
  session.api.getKmsLocalBackupCapabilities = async () => {
    if (unavailable) throw new Error("Unavailable")
    return all
  }
  await render()
  assert.match(document.body.textContent, /Failed to load KMS backup status/)
  assert.deepEqual(calls, [])
  unavailable = false
  await click("Retry")
  assert.deepEqual(calls, ["local status"])
})
