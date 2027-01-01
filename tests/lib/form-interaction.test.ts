import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window, type HTMLButtonElement as TestButton, type HTMLInputElement as TestInputElement } from "happy-dom"
import ts from "typescript"
import type { LoginFormProps } from "../../components/auth/login-form"
import { normalizeS3Endpoint } from "../../lib/config-helpers"
import { InvalidConsoleEndpointError } from "../../lib/console-endpoints"
import { SessionEndpointUnavailableError } from "../../lib/session-error"
import { validateObjectTransfer } from "../../lib/object-transfer"
import { getOptionalBucketNameError } from "../../lib/bucket-name"
import {
  getReplicationDestinationBucket,
  normalizeReplicationRulesForRolelessConfig,
} from "../../lib/bucket-configuration"
import { replicationTargetChoices } from "../../lib/bucket-replication-rules"
import { buildSiteReplicationTlsPayload, isHttpsSiteReplicationEndpoint } from "../../lib/site-replication-tls"

const key = Symbol.for("console-login-interaction")
type Props = { children?: React.ReactNode; [name: string]: unknown }
type Mock = (...args: never[]) => unknown
const pass = ({ children }: Props) => React.createElement("div", null, children)

async function load(file: string) {
  const source = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const replaced = source.replace(
    /import (.*?) from "([^"]+)";/gs,
    (statement, bindings: string, specifier: string) => {
      if (specifier === "react" || specifier === "react/jsx-runtime") {
        return `import ${bindings} from "${import.meta.resolve(specifier)}";`
      }
      if (
        specifier === "@/hooks/use-resource" ||
        specifier === "@/lib/mfa" ||
        (file.includes("oidc-callback") && (specifier === "@/lib/oidc" || specifier === "@/lib/routes")) ||
        specifier === "@/lib/console-endpoints" ||
        specifier === "@/lib/browser-session" ||
        specifier === "@/lib/bucket-quota-display" ||
        specifier === "@/lib/safe-date" ||
        specifier === "@/lib/session-error" ||
        specifier === "@/lib/kv-cache/entries" ||
        specifier.startsWith("@/lib/vectors/")
      )
        return `import ${bindings} from "${new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href}";`
      const names = bindings.startsWith("{")
        ? bindings
            .replace(/[{}\s]/g, "")
            .split(",")
            .filter(Boolean)
        : ["default"]
      const exports = names
        .map((name) => {
          if (name === "configManager")
            return 'export const configManager = new Proxy({}, { get: (_, name) => globalThis[Symbol.for("console-login-interaction")].configManager[name] });'
          const implementation = `(...args) => globalThis[Symbol.for("console-login-interaction")]["${name}"](...args)`
          return name === "default" ? `export default ${implementation};` : `export const ${name} = ${implementation};`
        })
        .join("\n")
      return statement.replace(specifier, `data:text/javascript,${encodeURIComponent(exports)}`)
    },
  )
  return import(`data:text/javascript,${encodeURIComponent(replaced)}`)
}

const { LoginForm } = await load("../../components/auth/login-form.tsx")
const { BucketNewForm } = await load("../../components/buckets/new-form.tsx")
const { SiteReplicationNewForm } = await load("../../components/site-replication/new-form.tsx")
const { ObjectUploadPicker } = await load("../../components/object/upload-picker.tsx")
const { default: ConfigPage } = await load("../../app/(auth)/config/page.tsx")
const { default: LoginPage } = await load("../../app/(auth)/auth/login/page.tsx")
const { default: OidcCallbackPage } = await load("../../app/(auth)/auth/oidc-callback/page.tsx")

async function mount(
  t: TestContext,
  component: React.ReactElement,
  overrides: Record<string, unknown>,
  browser = new Window(),
) {
  const globals = {
    window: browser,
    document: browser.document,
    localStorage: browser.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = Object.keys(globals).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
  }
  const translate = (text: string) => text
  const mocks = new Proxy(
    {
      useTranslation: () => ({ t: translate }),
      getThemeManifest: () => ({ brand: { name: "RustFS" }, links: {} }),
      withUtm: (url: string) => url,
      default: ({ children }: Props) => React.createElement("a", null, children),
      ...overrides,
    },
    { get: (target, name) => Reflect.get(target, name) ?? pass },
  )
  Reflect.set(globalThis, key, mocks)
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, key)
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  await React.act(async () => root.render(component))
  return { container, browser }
}

const { useVerification } = await load("../../components/kv-cache/verification.tsx")

type DeletionTable = {
  data: unknown[]
  columns: { id?: string; cell: (props: { row: { original: unknown } }) => React.ReactNode }[]
}

async function mountDeletion(
  t: TestContext,
  kind: "users" | "policies",
  failure: { status: number; reason?: string },
  allowed = true,
  supportsDelete = true,
) {
  const { default: Page } = await load("../../app/(dashboard)/" + kind + "/page.tsx")
  const events: string[] = []
  let confirm: () => Promise<void>
  const resetRowSelection = t.mock.fn()
  const remove = (etag: string) => async () => {
    events.push("delete " + etag)
    if (etag === "first") throw failure
  }
  const admin = {
    preparePolicyDeletion: async (_name: string, _canRead: boolean, etag: string) => remove(etag),
  }
  const table = { resetRowSelection }
  let actions: React.ReactNode
  const { container } = await mount(t, React.createElement(Page), {
    ...(await import("@/lib/admin-policy-writes")),
    useAdmin: () => admin,
    usePermissions: () => ({
      canAction: () => true,
      canCapability: (name: string) => name.endsWith(".delete"),
      checkAction: async () => allowed,
    }),
    useIamActions: () => ({
      has: (method: string) =>
        method === "GetPolicy" || (supportsDelete && method === (kind === "users" ? "DeleteUser" : "DeletePolicy")),
    }),
    useUsers: () => ({ deleteUser: assert.fail }),
    usePolicies: () => ({ removePolicy: assert.fail }),
    useIamBatch: () => ({}),
    useMessage: () => ({ error: (text: string) => events.push(text), success: () => {} }),
    useDialog: () => ({
      error: ({ onPositiveClick }: { onPositiveClick: typeof confirm }) => {
        events.push("confirm")
        confirm = onPositiveClick
      },
    }),
    useDirectoryPage() {
      const [etag, setEtag] = React.useState("first")
      const rows = React.useMemo(() => [{ accessKey: "alice", name: "reports", etag, remove: remove(etag) }], [etag])
      return {
        rows,
        server: true,
        refresh() {
          events.push("read")
          setEtag("second")
        },
      }
    },
    useDataTable: ({ data, columns }: DeletionTable) => {
      actions = columns.find((column) => column.id === "actions")!.cell({ row: { original: data[0] } })
      return { table, selectedRows: [], selectedRowIds: [] }
    },
    DataTable: () => actions,
    Button: ({ children, onClick, disabled }: React.ComponentProps<"button">) =>
      React.createElement("button", { onClick, disabled }, children),
  })
  resetRowSelection.mock.resetCalls()
  const deleteButton = () =>
    Array.from(container.querySelectorAll<TestButton>("button")).find((item) => item.textContent === "Delete")
  const click = async () =>
    React.act(async () => {
      const button = deleteButton()
      assert.ok(button && !button.disabled)
      button.click()
    })
  return {
    events,
    click,
    deleteButton,
    accept: async () =>
      React.act(async () => {
        await confirm()
      }),
    resetRowSelection,
  }
}

for (const kind of ["users", "policies"] as const) {
  test(kind + " hide deletion when the deployment lacks the method despite permission", async (t) => {
    const ui = await mountDeletion(t, kind, { status: 503 }, true, false)
    assert.equal(ui.deleteButton(), undefined)
    assert.deepEqual(ui.events, [])
  })
}

test("a stale policy delete reloads only the list and waits for fresh confirmation", async (t) => {
  const ui = await mountDeletion(t, "policies", { status: 409, reason: "ETAG_MISMATCH" })
  await ui.click()
  await ui.accept()
  assert.deepEqual(ui.events, ["confirm", "delete first", "Configuration changed. Refresh and try again.", "read"])
  await ui.accept()
  assert.equal(ui.events.length, 4)
  await ui.click()
  assert.equal(ui.events.at(-1), "confirm")
  await ui.accept()
  assert.deepEqual(ui.events.slice(4), ["confirm", "delete second", "read"])
})

test("an assigned policy is not retried and asks the operator to detach it first", async (t) => {
  const ui = await mountDeletion(t, "policies", { status: 412, reason: "POLICY_IN_USE" })
  await ui.click()
  await ui.accept()
  assert.deepEqual(ui.events, ["confirm", "delete first", "Remove the policy assignments first."])
})

test("an unrelated policy conflict does not acquire a new revision", async (t) => {
  const ui = await mountDeletion(t, "policies", { status: 409, reason: "OTHER" })
  await ui.click()
  await ui.accept()
  assert.deepEqual(ui.events, ["confirm", "delete first", "Delete Failed"])
})

test("a denied user preflight does not send a delete or consume its action", async (t) => {
  const ui = await mountDeletion(t, "users", { status: 403 }, false)
  await ui.click()
  await ui.accept()
  assert.deepEqual(ui.events, ["confirm", "Access Denied"])
  assert.equal(ui.resetRowSelection.mock.callCount(), 0)
})

for (const status of [409, 412, 503]) {
  test("a failed single user delete (" + status + ") clears the selection and retires the used action", async (t) => {
    const ui = await mountDeletion(t, "users", { status })
    await ui.click()
    await ui.accept()
    assert.deepEqual(ui.events, ["confirm", "delete first", "Delete Failed", "read"])
    assert.ok(ui.resetRowSelection.mock.callCount() > 0)
    await ui.click()
    assert.equal(ui.events.at(-1), "confirm")
    await ui.accept()
    assert.deepEqual(ui.events.slice(4), ["confirm", "delete second", "read"])
  })
}

async function mountBucketPicker(t: TestContext, kind: "lifecycle" | "replication", admin: object) {
  const tab = await load("../../components/buckets/" + kind + "-tab.tsx")
  const form = await load("../../components/" + kind + "/new-form.tsx")
  let setTab: (value: string) => void
  const { container } = await mount(
    t,
    React.createElement(tab.BucketLifecycleTab ?? tab.BucketReplicationTab, { bucketName: "archive" }),
    {
      ...form,
      useAdmin: () => admin,
      useMessage: () => ({}),
      useDialog: () => ({}),
      useActionChecks: () => {},
      usePermissions: () => ({ canAction: () => true, canCapability: () => true, hasFetchedPolicy: true }),
      useRuntimeCapabilities: () => ({ discoveryDenied: true }),
      useBucket: () => ({}),
      useTiers: () => ({}),
      useDataTable: () => ({ table: {} }),
      getBucketVersioningMode: () => "unversioned",
      getReplicationDestinationBucket,
      normalizeReplicationRulesForRolelessConfig,
      replicationTargetChoices,
      randomUUID: () => "rule-id",
      Dialog: ({ open, children }: Props) => (open ? React.createElement("div", { role: "dialog" }, children) : null),
      Tabs: ({ onValueChange, children }: Props) => {
        setTab = onValueChange as typeof setTab
        return children
      },
      Button: ({ children, onClick, disabled }: React.ComponentProps<"button">) =>
        React.createElement("button", { onClick, disabled }, children),
    },
  )
  const click = async (name: string, dialog = false) =>
    React.act(async () => {
      const selector = dialog ? '[role="dialog"] button' : "button"
      const button = Array.from(container.querySelectorAll<TestButton>(selector)).find(
        (item) => item.textContent === name,
      )
      assert.ok(button && !button.hasAttribute("disabled"), name)
      button.click()
    })
  return { container, click, tab: (value: string) => React.act(() => setTab(value)) }
}

test("lifecycle tiers page on demand and a denied continuation evicts the first page and referenced tiers", async (t) => {
  const nextTiers = t.mock.fn(async (token: string) => {
    if (token === "first") return { tiers: [{ name: "SECOND", provider: "s3" }], nextPageToken: "second" }
    throw Object.assign(new Error("forbidden"), { status: 403 })
  })
  const getBucketLifecycle = t.mock.fn(async () => ({
    sections: {
      standard: { state: "NOT_CONFIGURED" },
      hourly: { state: "NOT_CONFIGURED" },
      tiers: { state: "AVAILABLE" },
      versioning: { state: "NOT_CONFIGURED" },
    },
    tiers: [{ name: "WARM", provider: "s3" }],
    referencedTiers: [{ name: "REFERENCED", provider: "s3" }],
    standardRules: [],
    canSaveRule: true,
    nextTierPageToken: "first",
    nextTiers,
  }))
  const view = await mountBucketPicker(t, "lifecycle", { getBucketLifecycle })
  await view.click("Add Lifecycle Rule")
  await view.tab("transition")
  assert.match(view.container.textContent, /WARM.*REFERENCED/)
  assert.equal(nextTiers.mock.callCount(), 0)
  await view.click("Load more", true)
  assert.match(view.container.textContent, /SECOND/)
  await view.click("Load more", true)
  assert.doesNotMatch(view.container.textContent, /WARM|SECOND|REFERENCED|Load more/)
  await view.tab("expire")
  await view.tab("transition")
  assert.doesNotMatch(view.container.textContent, /WARM|SECOND|REFERENCED|Load more/)
  assert.deepEqual(
    nextTiers.mock.calls.map((call) => call.arguments[0]),
    ["first", "second"],
  )
  assert.equal(getBucketLifecycle.mock.callCount(), 1)
  await view.click("Refresh", true)
  assert.match(view.container.textContent, /WARM.*REFERENCED/)
  assert.equal(getBucketLifecycle.mock.callCount(), 2)
})

test("the open replication picker pages in place, retries transient errors and drops targets on denial", async (t) => {
  const target = (id: string) => ({ arn: "arn:rustfs:replication::peer:" + id, endpoint: id + ".example" })
  let retry = true
  const nextTargets = t.mock.fn(async (token: string) => {
    if (retry) {
      retry = false
      throw Object.assign(new Error("offline"), { status: 503 })
    }
    if (token === "first") return { targets: [target("second")], nextPageToken: "second" }
    throw Object.assign(new Error("forbidden"), { status: 403 })
  })
  const getBucketReplicationSnapshot = t.mock.fn(async () => ({
    ruleState: "NOT_CONFIGURED",
    rules: [],
    role: "",
    targetState: "AVAILABLE",
    targets: [target("first")],
    nextPageToken: "first",
    nextTargets,
    saveRule: () => assert.fail("paging must not submit the rule"),
  }))
  const view = await mountBucketPicker(t, "replication", { getBucketReplicationSnapshot })
  await view.click("Reuse a target")
  const dialog = () => view.container.querySelector('[role="dialog"]')?.textContent ?? ""
  assert.match(dialog(), /first\.example/)
  assert.equal(nextTargets.mock.callCount(), 0)
  await view.click("Load more", true)
  assert.match(dialog(), /first\.example/)
  await view.click("Retry", true)
  assert.match(dialog(), /first\.example.*second\.example/)
  await view.click("Load more", true)
  assert.doesNotMatch(view.container.textContent, /first\.example|second\.example|Load more|Retry/)
  assert.deepEqual(
    nextTargets.mock.calls.map((call) => call.arguments[0]),
    ["first", "first", "second"],
  )
  assert.equal(getBucketReplicationSnapshot.mock.callCount(), 1)
})

const { EntryReadStatus } = await load("../../components/kv-cache/entry-dialogs.tsx")
const cacheKey = "nested/entry +%"
const cacheBinding = '"verified"'

async function mountVerification(t: TestContext, verifyKvEntryRead: Mock, grant = true) {
  const checkAction = t.mock.fn(async () => grant)
  let state: ReturnType<typeof import("../../components/kv-cache/verification").useVerification>
  function Panel() {
    state = useVerification("photos", cacheBinding)
    return React.createElement(
      React.Fragment,
      null,
      state.confirmation,
      React.createElement(EntryReadStatus, { entryKey: cacheKey, verify: state.verify }),
    )
  }
  const { container } = await mount(t, React.createElement(Panel), {
    useAdmin: () => ({ verifyKvEntryRead }),
    usePermissions: () => ({ canAction: () => true, checkAction }),
    useFormatBytes: () => (bytes: bigint) => String(bytes) + " B",
    formatDateTime: () => "now",
    Dialog: ({ open, children }: Props) => (open ? children : null),
    Button: (props: React.ComponentProps<"button">) => React.createElement("button", props),
  })
  return {
    container,
    checkAction,
    open: () => React.act(() => state.verify.request(cacheKey)),
    click: (text: string) =>
      React.act(async () => {
        const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === text)
        assert.ok(button)
        button.click()
      }),
    forget: () => React.act(() => state.forget([cacheKey])),
  }
}

test("KV confirmation rechecks the exact key on click and reports zero verified bytes without a second lookup", async (t) => {
  const read = t.mock.fn(async () => ({ state: "readable", bytesVerified: 0n }))
  const panel = await mountVerification(t, read)
  await panel.open()
  await panel.click("Cancel")
  await panel.open()
  assert.equal(read.mock.callCount(), 0)
  assert.equal(panel.checkAction.mock.callCount(), 0)
  await panel.click("kvCache.verify")
  assert.deepEqual(
    panel.checkAction.mock.calls.map((c) => c.arguments),
    [["s3:GetObject", { bucket: "photos", objectKey: cacheKey, authType: "REST-HEADER" }]],
  )
  assert.equal(read.mock.callCount(), 1)
  const args: unknown[] = read.mock.calls[0].arguments
  assert.deepEqual(args.slice(0, 3), ["photos", cacheKey, cacheBinding])
  assert.ok(args[3] instanceof AbortSignal)
  assert.match(panel.container.textContent, /kvCache.entries.read.readable0 B/)
})

test("revoking GetObject before confirmation prevents both native and bound KV reads", async (t) => {
  const read = t.mock.fn(async () => assert.fail("unexpected read"))
  const panel = await mountVerification(t, read, false)
  await panel.open()
  await panel.click("kvCache.verify")
  assert.equal(read.mock.callCount(), 0)
  assert.match(panel.container.textContent, /kvCache.entries.read.failed/)
  assert.doesNotMatch(panel.container.textContent, /kvCache.entries.read.missing/)
})

test("an aborted KV read cannot publish a late miss, and an unclassified 404 stays a failure", async (t) => {
  const pending = Promise.withResolvers<{ state: "missing" }>()
  const read = t.mock.fn(async (): Promise<{ state: "missing" }> => {
    throw Object.assign(new Error("Not found"), { status: 404 })
  })
  read.mock.mockImplementationOnce(() => pending.promise)
  const panel = await mountVerification(t, read)
  await panel.open()
  await panel.click("kvCache.verify")
  assert.match(panel.container.textContent, /kvCache.entries.read.reading/)
  await panel.forget()
  const args: unknown[] = read.mock.calls[0].arguments
  assert.equal((args[3] as AbortSignal).aborted, true)
  await React.act(async () => pending.resolve({ state: "missing" }))
  assert.doesNotMatch(panel.container.textContent, /kvCache.entries.read.missing/)
  await panel.open()
  await panel.click("kvCache.verify")
  assert.match(panel.container.textContent, /kvCache.entries.read.failed/)
  assert.equal(read.mock.callCount(), 2)
})

test("Vector bucket pages keep opaque tokens on the API that served the first page", async (t) => {
  const { default: VectorsPage } = await load("../../app/(dashboard)/vectors/page.tsx")
  const { usePages } = await load("../../components/vectors/shared.tsx")
  for (const typed of [true, false]) {
    await t.test(typed ? "Admin summaries" : "management Vector API", async (t) => {
      const calls: string[] = []
      const admin = {
        listBucketSummaries: async ({ pageToken }: { pageToken?: string }) => {
          calls.push("admin/" + (pageToken ?? ""))
          if (!typed) return undefined
          return {
            rows: [
              {
                Name: "photos",
                VectorBucketArn: "arn:aws:s3vectors:us-east-1::bucket/photos",
                CreationDate: "2026-01-01T00:00:00Z",
              },
            ],
            nextPageToken: pageToken ? undefined : "native:opaque",
          }
        },
      }
      const client = {
        region: "us-east-1",
        call: async (action: string, { nextToken }: { nextToken?: string }) => {
          calls.push(action + "/" + (nextToken ?? ""))
          return { vectorBuckets: [{ vectorBucketName: "photos" }], nextToken: nextToken ? undefined : "admin:opaque" }
        },
      }
      let more: (() => void) | undefined
      await mount(t, React.createElement(VectorsPage), {
        useRouter: () => ({}),
        useSearchParams: () => new URLSearchParams(),
        useVectorApi: () => client,
        useAdmin: () => admin,
        useAccess: () => ({ can: () => true, canCreateBucket: () => false }),
        usePages,
        serviceUnavailable: () => false,
        Tabs: () => null,
        More: ({ page }: { page: { more?: () => void } }) => {
          more = page.more
          return null
        },
      })
      assert.ok(more)
      await React.act(async () => more?.())
      assert.deepEqual(
        calls,
        typed ? ["admin/", "admin/native:opaque"] : ["admin/", "ListVectorBuckets/", "ListVectorBuckets/admin:opaque"],
      )
    })
  }
})

const { WriteDialog } = await load("../../components/vectors/write-dialog.tsx")
const vectorScope = { vectorBucketName: "docs", indexName: "titles" }
const draft = { key: "doc-1", data: { float32: [1, 0] }, metadata: { title: "Draft" } }

async function mountWriteDialog(
  t: TestContext,
  call: Mock,
  {
    canRead = true,
    edit = false,
    checkVectorKeys = async () => undefined,
  }: {
    canRead?: boolean
    edit?: boolean
    checkVectorKeys?: Mock
  } = {},
) {
  let form: { disabled: boolean; onSubmit: () => Promise<void>; onBack: () => void }
  let checkbox: { checked: boolean; onCheckedChange: (checked: boolean) => void }
  let tabs: { onValueChange: (mode: string) => void }
  let batch: { value: string; onChange: (event: { target: { value: string } }) => void }
  const saved = t.mock.fn()
  const { container } = await mount(
    t,
    React.createElement(WriteDialog, {
      canRead,
      index: { ...vectorScope, dimension: 2, indexArn: "index" },
      row: edit ? draft : undefined,
      client: { call },
      saved,
      close: () => {},
    }),
    {
      useMessage: () => ({ success: () => {} }),
      useAdmin: () => ({ checkVectorKeys }),
      FormDialog: (props: typeof form & Props) => {
        form = props
        return props.children
      },
      Tabs: (props: typeof tabs & Props) => {
        tabs = props
        return props.children
      },
      Textarea: (props: typeof batch & Props) => {
        if (props["aria-label"] === "Batch JSON") batch = props
        return null
      },
      Checkbox: (props: typeof checkbox) => {
        checkbox = props
        return null
      },
    },
  )
  return {
    container,
    saved,
    disabled: () => form.disabled,
    batch: () => batch.value,
    checked: () => checkbox.checked,
    allow: () => React.act(async () => checkbox.onCheckedChange(true)),
    submit: () => React.act(async () => form.onSubmit()),
    back: () => React.act(async () => form.onBack()),
    enterBatch: (value: string) =>
      React.act(async () => {
        tabs.onValueChange("batch")
        batch.onChange({ target: { value } })
      }),
  }
}

test("the negotiated vector preview sends keys only and never submits before confirmation", async (t) => {
  const call = t.mock.fn(async () => {})
  const checkVectorKeys = t.mock.fn(async () => [true, false])
  const dialog = await mountWriteDialog(t, call, { checkVectorKeys })
  const records = [draft, { ...draft, key: "doc-2" }]
  await dialog.enterBatch(JSON.stringify(records))
  await dialog.submit()
  assert.deepEqual(
    checkVectorKeys.mock.calls.map((c) => c.arguments),
    [[vectorScope, [draft.key, "doc-2"]]],
  )
  assert.match(dialog.container.textContent, /Matching keys found/)
  assert.equal(dialog.checked(), false)
  assert.equal(dialog.disabled(), true)
  await dialog.submit()
  assert.equal(call.mock.callCount(), 0)
  await dialog.allow()
  await dialog.submit()
  assert.deepEqual(
    call.mock.calls.map((c) => c.arguments),
    [["PutVectors", { ...vectorScope, vectors: records }]],
  )
  assert.equal(checkVectorKeys.mock.callCount(), 1)
})

test("a refused v5 preview shows unknown and a failed retry keeps the draft without a native lookup", async (t) => {
  const call = t.mock.fn(async () => {})
  const checkVectorKeys = t.mock.fn(async () => {
    throw new Error("Unavailable")
  })
  checkVectorKeys.mock.mockImplementationOnce(async () => {
    throw Object.assign(new Error("Forbidden"), { status: 403 })
  })
  const dialog = await mountWriteDialog(t, call, { checkVectorKeys })
  const batch = JSON.stringify([draft])
  await dialog.enterBatch(batch)
  await dialog.submit()
  assert.match(dialog.container.textContent, /requires GetVectors permission/)
  assert.equal(dialog.disabled(), true)
  await dialog.back()
  await assert.rejects(async () => dialog.submit(), /Unavailable/)
  assert.equal(dialog.batch(), batch)
  assert.equal(checkVectorKeys.mock.callCount(), 2)
  assert.equal(call.mock.callCount(), 0)
})

test("a concurrent insert after an empty vector lookup survives until replacement is acknowledged", async (t) => {
  const other = { key: draft.key, data: { float32: [0, 1] }, metadata: { author: "other client" } }
  let stored: typeof other | typeof draft | undefined
  const requests: string[] = []
  const dialog = await mountWriteDialog(t, async (action: string, input: { vectors: (typeof draft)[] }) => {
    requests.push(action)
    if (action === "GetVectors") {
      // The lookup saw no key. Another client commits before the response reaches the dialog.
      const vectors = stored ? [{ key: stored.key }] : []
      stored = other
      return { vectors }
    }
    assert.equal(action, "PutVectors")
    assert.deepEqual(input, { ...vectorScope, vectors: [draft] })
    stored = input.vectors[0]
  })
  await dialog.enterBatch(JSON.stringify([draft]))
  await dialog.submit()
  assert.deepEqual(requests, ["GetVectors"])
  assert.equal(dialog.disabled(), true)
  assert.equal(dialog.checked(), false)
  await dialog.submit()
  assert.equal(stored, other)
  assert.equal(dialog.saved.mock.callCount(), 0)
  await dialog.allow()
  await dialog.submit()
  assert.deepEqual(requests, ["GetVectors", "PutVectors"])
  assert.deepEqual(stored, draft)
  assert.equal(dialog.saved.mock.callCount(), 1)
})

test("going back keeps the vector draft and requires a fresh lookup and acknowledgement", async (t) => {
  const call = t.mock.fn(async () => ({ vectors: [{ key: draft.key }] }))
  const dialog = await mountWriteDialog(t, call)
  const batch = JSON.stringify([draft])
  await dialog.enterBatch(batch)
  await dialog.submit()
  await dialog.allow()
  await dialog.back()
  assert.equal(dialog.batch(), batch)
  await dialog.enterBatch(JSON.stringify([{ ...draft, key: "doc-2" }]))
  await dialog.submit()
  assert.equal(dialog.checked(), false)
  assert.equal(dialog.disabled(), true)
  assert.deepEqual(
    call.mock.calls.map((invocation) => invocation.arguments),
    [
      ["GetVectors", { ...vectorScope, keys: [draft.key] }],
      ["GetVectors", { ...vectorScope, keys: ["doc-2"] }],
    ],
  )
})

test("a new write without GetVectors requires confirmation and skips the lookup", async (t) => {
  const call = t.mock.fn(async () => {})
  const dialog = await mountWriteDialog(t, call, { canRead: false })
  await dialog.enterBatch(JSON.stringify([draft]))
  await dialog.submit()
  assert.equal(call.mock.callCount(), 0)
  assert.equal(dialog.disabled(), true)
  assert.match(dialog.container.textContent, /GetVectors/)
  await dialog.allow()
  await dialog.submit()
  assert.deepEqual(call.mock.calls[0].arguments, ["PutVectors", { ...vectorScope, vectors: [draft] }])
})

test("a denied lookup still requires explicit confirmation when editing a vector", async (t) => {
  const call = t.mock.fn(async (action: string) => {
    if (action === "GetVectors") throw Object.assign(new Error("Forbidden"), { status: 403 })
  })
  const dialog = await mountWriteDialog(t, call, { edit: true })
  await dialog.submit()
  assert.match(dialog.container.textContent, /GetVectors/)
  assert.equal(dialog.disabled(), true)
  await dialog.allow()
  await dialog.submit()
  assert.deepEqual(
    call.mock.calls.map((invocation) => invocation.arguments),
    [
      ["GetVectors", { ...vectorScope, keys: [draft.key] }],
      ["PutVectors", { ...vectorScope, vectors: [draft] }],
    ],
  )
})

test("a failed vector lookup leaves the draft editable without sending a write", async (t) => {
  const call = t.mock.fn(async () => {
    throw new Error("Unavailable")
  })
  const dialog = await mountWriteDialog(t, call)
  const batch = JSON.stringify([draft])
  await dialog.enterBatch(batch)
  await assert.rejects(async () => dialog.submit(), /Unavailable/)
  assert.equal(dialog.batch(), batch)
  assert.deepEqual(call.mock.calls[0].arguments, ["GetVectors", { ...vectorScope, keys: [draft.key] }])
  assert.equal(call.mock.callCount(), 1)
})

const { VectorIndex } = await load("../../components/vectors/vector-index.tsx")
const { IndexSettings } = await load("../../components/vectors/settings.tsx")
const { VectorQuery } = await load("../../components/vectors/query.tsx")
const vectorShared = await load("../../components/vectors/shared.tsx")
const indexArn = "arn:aws:s3vectors:us-east-1::bucket/docs/index/titles"

function indexMocks(...actions: string[]) {
  const vectorPolicy = {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: actions.map((action) => "s3vectors:" + action), Resource: [indexArn] }],
  }
  return {
    ...vectorShared,
    IndexSettings,
    VectorQuery,
    useAdmin: () => ({}),
    usePermissions: () => ({ isOwner: false, vectorPolicy, canAccessPath: () => true }),
    useRouter: () => ({}),
    useDelete: () => () => {},
  }
}

async function mountIndexSettings(t: TestContext, status: number) {
  const call = t.mock.fn(async (action: string) => {
    throw Object.assign(new Error(action + " failed"), { status })
  })
  const getTags = t.mock.fn(async (arn: string) => {
    assert.equal(arn, indexArn)
    return { tags: { team: "search-team" } }
  })
  const client = { region: "us-east-1", call, getTags }
  const { container } = await mount(
    t,
    React.createElement(VectorIndex, { client, bucket: "docs", name: "titles", tab: "settings" }),
    indexMocks("GetIndex", "ListTagsForResource"),
  )
  assert.equal(call.mock.calls[0].arguments[0], "GetIndex")
  return { container, getTags }
}

test("index settings load tags without details when GetIndex returns 403", async (t) => {
  const { container, getTags } = await mountIndexSettings(t, 403)
  assert.equal(getTags.mock.callCount(), 1)
  assert.match(container.textContent, /search-team/)
  assert.doesNotMatch(container.textContent, /Full-text search/)
  assert.equal(container.querySelector('[role="alert"]'), null)
})

test("index settings show a retryable error when GetIndex returns 503", async (t) => {
  const { container, getTags } = await mountIndexSettings(t, 503)
  assert.equal(getTags.mock.callCount(), 0)
  assert.match(container.querySelector('[role="alert"]')!.textContent, /S3 Vectors is unavailable.*Retry/)
})

test("looking up another vector preserves the submitted default query key", async (t) => {
  const reads: string[] = []
  const client = {
    region: "us-east-1",
    async call(action: string, input: { keys: string[] }) {
      if (action === "ListVectors") return { vectors: [draft] }
      if (action === "QueryVectors") return { vectors: [] }
      assert.equal(action, "GetVectors")
      const [key] = input.keys
      reads.push(key)
      return { vectors: [{ key, data: draft.data }] }
    },
  }
  let changeTab: (tab: string) => void
  let search: (key: string) => void
  function Index() {
    const [tab, setTab] = React.useState("query")
    changeTab = setTab
    return React.createElement(VectorIndex, { client, bucket: "docs", name: "titles", tab })
  }
  const { container, browser } = await mount(t, React.createElement(Index), {
    ...indexMocks("ListVectors", "GetVectors", "QueryVectors"),
    Input: (props: React.ComponentProps<"input">) => React.createElement("input", props),
    SearchInput: ({ onChange }: { onChange: typeof search }) => {
      search = onChange
      return React.createElement("input", { type: "search" })
    },
  })
  const submit = (selector: string) =>
    React.act(async () => {
      container
        .querySelector(selector)!
        .closest("form")!
        .dispatchEvent(new browser.Event("submit", { bubbles: true }))
    })
  const keyInput = 'input[list="vector-keys"]'
  await submit(keyInput)
  await React.act(() => changeTab("data"))
  await React.act(() => search("doc-2"))
  await submit('input[type="search"]')
  await React.act(() => changeTab("query"))
  assert.equal(container.querySelector<TestInputElement>(keyInput)!.value, draft.key)
  assert.doesNotMatch(container.textContent, /Inputs changed/)
  await submit(keyInput)
  assert.deepEqual(reads, [draft.key, "doc-2", draft.key])
})

test("a stale by-key page retains existing rows and retries only the submitted continuation", async (t) => {
  const native = t.mock.fn(async () => assert.fail("no native lookup or query"))
  const pages: Array<string | undefined> = []
  const queryVectorsByKey = t.mock.fn(async (_scope: typeof vectorScope, body: { key: string; topK: number }) => ({
    body,
    load: async (token?: string) => {
      pages.push(token)
      if (token !== undefined) throw Object.assign(new Error("Invalid page token"), { status: 400 })
      return { items: [{ key: "first" }], nextToken: "bound-to-doc-1" }
    },
  }))
  let keyChange: (event: { target: { value: string } }) => void
  const { container } = await mount(
    t,
    React.createElement(VectorQuery, {
      index: { ...vectorScope, indexArn },
      client: { call: native },
      access: { read: true },
      keys: [],
      source: draft.key,
    }),
    {
      ...vectorShared,
      useAdmin: () => ({ queryVectorsByKey }),
      Input: (props: { list?: string; onChange: typeof keyChange }) => {
        if (props.list) keyChange = props.onChange
        return null
      },
      Button: ({ children, onClick }: Props & { onClick?: () => void }) =>
        React.createElement("button", { onClick }, children),
      VectorRows: ({ items }: { items: { key: string }[] }) =>
        React.createElement("div", null, items.map((item) => item.key).join(",")),
    },
  )
  const click = (label: string) =>
    React.act(async () => {
      const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)
      assert.ok(button)
      button.click()
    })
  assert.deepEqual(pages, [undefined])
  assert.match(container.textContent, /first/)
  await React.act(() => keyChange({ target: { value: "another" } }))
  assert.match(container.textContent, /Inputs changed/)
  await click("Load more")
  assert.match(container.textContent, /Invalid page token/)
  assert.match(container.textContent, /first/)
  await click("Retry")
  assert.deepEqual(pages, [undefined, "bound-to-doc-1", "bound-to-doc-1"])
  assert.equal(queryVectorsByKey.mock.callCount(), 1)
  assert.equal(queryVectorsByKey.mock.calls[0].arguments[1].key, draft.key)
  assert.equal(native.mock.callCount(), 0)
})

const formDefaults: LoginFormProps = {
  method: "accessKeyAndSecretKey",
  setMethod: () => {},
  accessKeyAndSecretKey: { accessKeyId: "alice", secretAccessKey: "secret" },
  setAccessKeyAndSecretKey: () => {},
  sts: { accessKeyId: "", secretAccessKey: "", sessionToken: "" },
  setSts: () => {},
  handleLogin: () => {},
}

test("recovery codes retain every typed character, support deletion and stay separate from TOTP", async (t) => {
  const inputs = new Map<string, { value: string; onChange: Mock }>()
  const input = (props: Props) => {
    inputs.set(props.id as string, props as never)
    return null
  }
  function Form() {
    const [code, setCode] = React.useState("")
    return React.createElement(LoginForm, {
      ...formDefaults,
      secondFactor: {
        code,
        setCode,
        error: "",
        submitting: false,
        onSubmit: () => {},
        onCancel: () => {},
        accountName: "alice",
      },
    })
  }
  await mount(t, React.createElement(Form), { Input: input, InputOTP: input })
  const setRecovery = async (value: string) =>
    React.act(async () => {
      inputs.get("login-mfa-recovery")!.onChange({ target: { value } } as never)
    })
  for (const value of ["A", "AB", "ABC", "ABCD", "ABCD-", "ABCD-E", "ABCD-EFGH-JKLM-NPQR-STVW"]) {
    await setRecovery(value)
    assert.equal(inputs.get("login-mfa-recovery")!.value, value)
    assert.equal(inputs.get("login-mfa-code")!.value, "")
  }
  await setRecovery("ABCD-")
  assert.equal(inputs.get("login-mfa-recovery")!.value, "ABCD-")
  await React.act(async () => inputs.get("login-mfa-code")!.onChange("123456" as never))
  assert.equal(inputs.get("login-mfa-recovery")!.value, "")
  assert.equal(inputs.get("login-mfa-code")!.value, "123456")
  await setRecovery("WXYZ-1234-5678-90AB-CDEF")
  assert.equal(inputs.get("login-mfa-code")!.value, "")
})

async function loginPage(
  t: TestContext,
  options: {
    unauthorized?: boolean
    sessionExpired?: boolean
    isAuthenticated?: boolean
    strict?: boolean
    secondFactorError?: Error
    configError?: Error
  } = {},
) {
  let props: LoginFormProps
  const deferred = Promise.withResolvers<{ status: "mfa-required"; challenge: string }>()
  const attempts: unknown[] = []
  const verifications: unknown[] = []
  const errors: unknown[] = []
  const routes: string[] = []
  const warnings: string[] = []
  const router = { replace: (path: string) => routes.push(path) }
  const params = new URLSearchParams(options.unauthorized ? "unauthorized=true" : "")
  const consumeSessionExpirationNotice = t.mock.fn(() => false)
  if (options.sessionExpired) consumeSessionExpirationNotice.mock.mockImplementationOnce(() => true)
  const api = {
    isAuthenticated: options.isAuthenticated ?? false,
    consumeSessionExpirationNotice,
    login: async (credentials: unknown) => {
      attempts.push(credentials)
      return deferred.promise
    },
    completeLoginWithSecondFactor: async (...args: unknown[]) => {
      verifications.push(args)
      if (options.secondFactorError) throw options.secondFactorError
    },
  }
  const feedback = {
    error: (text: string) => errors.push(text),
    success: () => {},
    warning: (text: string) => warnings.push(text),
  }
  const page = React.createElement(LoginPage)
  await mount(t, options.strict ? React.createElement(React.StrictMode, null, page) : page, {
    LoginForm: (value: LoginFormProps) => {
      props = value
      return null
    },
    useRouter: () => router,
    useSearchParams: () => params,
    useAuth: () => api,
    useMessage: () => feedback,
    configManager: {
      loadConfig: async () => {
        if (options.configError) throw options.configError
        return { serverHost: "http://fixture.test" }
      },
    },
    fetchOidcProviders: async () => [],
  })
  return {
    get props() {
      return props!
    },
    deferred,
    attempts,
    verifications,
    errors,
    routes,
    warnings,
    consumeSessionExpirationNotice,
  }
}

test("session expiration warns once even when login effects are replayed", async (t) => {
  const ui = await loginPage(t, { sessionExpired: true, strict: true })
  assert.deepEqual(ui.warnings, ["Your session has expired. Please log in again."])
  assert.deepEqual(ui.routes, [])
})

test("an obsolete unauthorized query does not warn a visitor without an expired session", async (t) => {
  const ui = await loginPage(t, { unauthorized: true })
  assert.deepEqual(ui.warnings, [])
  assert.deepEqual(ui.routes, [])
})

test("a recovered session returns to the dashboard without an expiration warning", async (t) => {
  const ui = await loginPage(t, { sessionExpired: true, isAuthenticated: true })
  assert.equal(ui.consumeSessionExpirationNotice.mock.callCount(), 0)
  assert.deepEqual(ui.warnings, [])
  assert.deepEqual(ui.routes, ["/"])
})

const submitEvent = { preventDefault() {} } as React.FormEvent

test("login blocks duplicate submissions and binds MFA to the credentials accepted by the first request", async (t) => {
  const ui = await loginPage(t)
  await React.act(async () =>
    ui.props.setAccessKeyAndSecretKey({ accessKeyId: "alice", secretAccessKey: "first-secret" }),
  )
  await React.act(async () => {
    void ui.props.handleLogin(submitEvent)
    void ui.props.handleLogin(submitEvent)
  })
  assert.equal(ui.attempts.length, 1)
  assert.equal(ui.props.submitting, true)
  // Even a programmatic state change cannot replace the credentials bound to the challenge.
  await React.act(async () =>
    ui.props.setAccessKeyAndSecretKey({ accessKeyId: "bob", secretAccessKey: "second-secret" }),
  )
  await React.act(async () => ui.deferred.resolve({ status: "mfa-required", challenge: "challenge-1" }))
  assert.equal(ui.props.secondFactor?.accountName, "alice")
  await React.act(async () => ui.props.secondFactor!.setCode("123456"))
  await React.act(async () => ui.props.secondFactor!.onSubmit(submitEvent))
  assert.deepEqual(ui.verifications[0], [
    { accessKeyId: "alice", secretAccessKey: "first-secret" },
    { code: "123456", challenge: "challenge-1" },
    { serverHost: "http://fixture.test" },
  ])
})

test("an invalid runtime endpoint blocks the login and names the setting without including its value", async (t) => {
  const ui = await loginPage(t, { configError: new InvalidConsoleEndpointError("rustfs-sts-endpoint", true) })
  await React.act(async () => ui.props.handleLogin(submitEvent))
  assert.equal(ui.attempts.length, 0)
  assert.equal(ui.props.exchangeError, "Invalid configuration (rustfs-sts-endpoint). Endpoint must be unique")
  assert.deepEqual(ui.errors, [])
  await React.act(async () => ui.props.setMethod("sts"))
  assert.match(ui.props.exchangeError!, /rustfs-sts-endpoint/)
})

test("a failed login restores the submit action and reports the failure", async (t) => {
  const ui = await loginPage(t)
  await React.act(async () => {
    void ui.props.handleLogin(submitEvent)
  })
  await React.act(async () => ui.deferred.reject(new Error("Unavailable")))
  assert.equal(ui.props.submitting, false)
  assert.deepEqual(ui.errors, ["Login Failed"])
})

test("a management endpoint outage offers a targeted retry from the login form", async (t) => {
  const ui = await loginPage(t)
  await React.act(async () => {
    void ui.props.handleLogin(submitEvent)
  })
  await React.act(async () => ui.deferred.reject(new SessionEndpointUnavailableError(new TypeError("Failed to fetch"))))
  assert.match(ui.props.exchangeError ?? "", /management endpoint/)
  assert.equal(ui.props.submitting, false)
  assert.deepEqual(ui.errors, [])
})

test("a management endpoint outage keeps the second-factor form open for retry", async (t) => {
  const secondFactorError = new SessionEndpointUnavailableError(new TypeError("Failed to fetch"))
  const ui = await loginPage(t, { secondFactorError })
  await React.act(async () => {
    void ui.props.handleLogin(submitEvent)
  })
  await React.act(async () => ui.deferred.resolve({ status: "mfa-required", challenge: "challenge-1" }))
  await React.act(async () => ui.props.secondFactor!.setCode("123456"))
  await React.act(async () => ui.props.secondFactor!.onSubmit(submitEvent))
  assert.match(ui.props.secondFactor?.error ?? "", /management endpoint/)
  assert.equal(ui.props.secondFactor?.submitting, false)
  assert.deepEqual(ui.routes, [])
})

test("the OIDC callback clears the address before passing credentials to the session", async (t) => {
  const path = "/rustfs/console/auth/oidc-callback/?source=login"
  const params = new URLSearchParams({
    accessKey: "temp-user",
    secretKey: "example-secret",
    sessionToken: "example-session",
    expiration: "2099-01-01T00:00:00Z",
    redirect: "/buckets",
  })
  const browser = new Window({ url: "https://console.example.test" + path + "#" + params })
  browser.history.replaceState({ navigation: "existing" }, "")
  const routes: string[] = []
  const router = { replace: (route: string) => routes.push(route) }
  const login = t.mock.fn(async (credentials: { SessionToken: string }) => {
    assert.equal(browser.location.hash, "")
    assert.equal(browser.location.pathname + browser.location.search, path)
    assert.deepEqual(browser.history.state, { navigation: "existing" })
    assert.equal(credentials.SessionToken, "example-session")
  })
  await mount(
    t,
    React.createElement(React.StrictMode, null, React.createElement(OidcCallbackPage)),
    {
      useAuth: () => ({ loginWithStsCredentials: login, isAuthenticated: true }),
      useRouter: () => router,
      useMessage: () => ({ error: assert.fail, success: () => {} }),
    },
    browser,
  )
  assert.equal(login.mock.callCount(), 1)
  assert.deepEqual(routes, ["/buckets"])
})

test("an invalid OIDC callback clears the fragment before returning to login", async (t) => {
  const browser = new Window({ url: "https://console.example.test/auth/oidc-callback/#accessKey=incomplete" })
  const routes: string[] = []
  const login = t.mock.fn(async () => {})
  const router = {
    replace: (route: string) => {
      assert.equal(browser.location.hash, "")
      routes.push(route)
    },
  }
  await mount(
    t,
    React.createElement(OidcCallbackPage),
    {
      useAuth: () => ({ loginWithStsCredentials: login, isAuthenticated: false }),
      useRouter: () => router,
      useMessage: () => ({ error: () => {} }),
    },
    browser,
  )
  assert.equal(login.mock.callCount(), 0)
  assert.deepEqual(routes, ["/auth/login"])
})

const legacyProvisioner = async () => undefined
const { useBucketPage } = (await load("../../hooks/use-bucket-page.ts")) as typeof import("../../hooks/use-bucket-page")

const { ObjectTransferDialog } = (await load(
  "../../components/object/transfer-dialog.tsx",
)) as typeof import("../../components/object/transfer-dialog")

test("the bucket selector discards an incomplete listing before auto-selecting a bucket", async (t) => {
  const { BucketSelector } = await load("../../components/buckets/selector.tsx")
  const onChange = t.mock.fn()
  const listBucketSummaries = t.mock.fn(async ({ pageToken }: { pageToken?: string }) =>
    pageToken ? undefined : { rows: [{ Name: "orders" }], nextPageToken: "next" },
  )
  const { container } = await mount(t, React.createElement(BucketSelector, { value: null, onChange }), {
    useAdmin: () => ({ listBucketSummaries }),
    cn: () => "",
  })
  assert.equal(listBucketSummaries.mock.callCount(), 2)
  assert.equal(onChange.mock.callCount(), 0)
  assert.match(container.textContent, /No options available/)
})

async function mountTableCatalog(t: TestContext, api: { listBucketSummaries: Mock }) {
  const { default: TableCatalogPage } = await load("../../app/(dashboard)/table-catalog/page.tsx")
  const { CatalogBucketPane } = await load("../../components/table-catalog/bucket-pane.tsx")
  const permissions = {
    hasFetchedPolicy: true,
    canAction: (action: string) => action !== "admin:GetTableCatalog",
    canAccessPath: () => false,
    checkAction: async () => true,
  }
  return mount(t, React.createElement(TableCatalogPage), {
    useSearchParams: () => new URLSearchParams(),
    usePermissions: () => permissions,
    useAdmin: () => api,
    useBucketPage,
    useMessage: () => ({}),
    useDialog: () => ({}),
    cn: () => "",
    useCatalogPages: () => ({ items: [] }),
    useTableCatalog: () => ({}),
    TABLE_CATALOG_PREFIX: () => "/iceberg",
    resolveTableCatalogPrefix: () => "/iceberg",
    PageHeader: ({ actions }: { actions: React.ReactNode }) => actions,
    CatalogBucketPane,
    SearchInput: ({ value, onChange }: { value: string; onChange: (value: string) => void }) =>
      React.createElement("input", {
        defaultValue: value,
        onInput: (e: React.FormEvent<HTMLInputElement>) => onChange(e.currentTarget.value),
      }),
    BucketPages: ({ next }: { next?: () => void }) => React.createElement("button", { onClick: next }, "Next"),
    Button: ({ children, onClick }: React.ComponentProps<"button">) =>
      React.createElement("button", { onClick }, children),
  })
}

test("editing an empty Table bucket search retains focus during and after the next request", async (t) => {
  const delayed = Promise.withResolvers<{ kind: string; rows: { Name: string }[] }>()
  const api = {
    listBucketSummaries: async ({ kind, search }: { kind: string; search: string }) => {
      if (search === "zzz") return delayed.promise
      return { kind, rows: search ? [] : [{ Name: "orders" }] }
    },
  }
  const { container, browser } = await mountTableCatalog(t, api)
  const input = container.querySelector("input")
  assert.ok(input)
  input.focus()
  const edit = async (value: string) => {
    await React.act(async () => {
      input.value = value
      input.dispatchEvent(new browser.Event("input", { bubbles: true }))
    })
    await React.act(() => browser.happyDOM.waitUntilComplete())
  }
  assert.match(container.textContent, /orders/)
  await edit("zzzz")
  assert.match(container.textContent, /No matching buckets/)
  await edit("zzz")
  assert.ok(browser.document.activeElement === input)
  assert.equal(container.querySelector('aside [role="status"]')?.textContent, "Loading…")
  await React.act(async () => delayed.resolve({ kind: "TABLE", rows: [] }))
  assert.ok(browser.document.activeElement === input)
  assert.match(container.textContent, /No matching buckets/)
  await edit("")
  assert.ok(browser.document.activeElement === input)
  assert.match(container.textContent, /orders/)
})

test("the S3 picker can return to Table buckets during a request and after a failure", async (t) => {
  const delayed = Promise.withResolvers<{ kind: string; rows: { Name: string }[] }>()
  const requests: string[] = []
  let attempts = 0
  const api = {
    listBucketSummaries: async ({ kind, pageToken }: { kind: string; pageToken?: string }) => {
      requests.push(kind + (pageToken ?? ""))
      if (kind === "TABLE") return { kind, rows: [{ Name: "orders" }], nextPageToken: "next" }
      if (++attempts === 1) return delayed.promise
      throw new Error("S3 listing unavailable")
    },
  }
  const { container } = await mountTableCatalog(t, api)
  const click = (name: string) =>
    React.act(async () => {
      const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === name)
      assert.ok(button, name)
      button.click()
    })

  await click("Next")
  await click("Enable table bucket")
  await click("Table buckets")
  await React.act(async () => delayed.resolve({ kind: "GENERAL", rows: [{ Name: "late" }] }))
  assert.match(container.textContent, /orders/)
  assert.doesNotMatch(container.textContent, /late/)
  await click("Enable table bucket")
  assert.match(container.textContent, /Unable to list S3 buckets/)
  await click("Table buckets")
  assert.match(container.textContent, /orders/)
  assert.deepEqual(requests, ["TABLE", "TABLEnext", "GENERAL", "TABLE", "GENERAL", "TABLE"])
})

test("transfer bucket suggestions respect listing grants independently of the destination", async (t) => {
  for (const [mode, kind, expected] of [
    ["copy", "v5", ["BASIC"]],
    ["move", "v5", ["BASIC"]],
    ["move", "v5-denied", ["BASIC"]],
    ["copy", "legacy", ["BASIC"]],
    ["move", "legacy-denied", ["BASIC"]],
    ["move", "unsupported-denied", ["BASIC"]],
  ] as const)
    await t.test(mode + " " + kind, async (t) => {
      const denied = kind !== "v5"
      const calls: string[] = []
      const destinations = new Set<string>()
      const permissions = {
        hasFetchedPolicy: true,
        permissionServiceStatus: kind === "unsupported-denied" ? "unsupported" : "ready",
        checkAction: async (action: string) => {
          calls.push(action)
          return !denied
        },
        mayCapability: (capability: string, context: { objectKey: string }) => {
          if (capability !== "objects.transferDestination") return true
          destinations.add(context.objectKey)
          return context.objectKey !== "private"
        },
      }
      const api = {
        listBucketSummaries: async ({ view, kind: filter }: { view: string; kind?: string }) => {
          calls.push(filter ?? view)
          if (kind === "v5-denied") throw Object.assign(new Error("denied"), { status: 403 })
          if (kind === "v5") return { rows: [{ Name: "archive", CreationDate: "2026-01-01" }] }
          throw Object.assign(new Error("Listing unavailable"), { status: kind.endsWith("-denied") ? 403 : 501 })
        },
        listBuckets: async () => {
          calls.push("list")
          return { Buckets: [{ Name: "archive" }] }
        },
      }
      let field!: Props
      let bucket!: Props
      let page!: Props
      let submit!: Props
      const dialog = React.createElement(ObjectTransferDialog, {
        mode,
        bucket: "reports",
        objectKey: "original",
        onClose: () => {},
        onJob: () => {},
        returnFocus: () => null,
      })
      const { container } = await mount(t, dialog, {
        useS3: () => ({}),
        useKvDirectory: () => ({ names: new Set() }),
        useMessage: () => ({}),
        usePermissions: () => permissions,
        useAdmin: () => api,
        useBucketPage,
        validateObjectTransfer,
        useCapabilityChecks: (checks: { capability: string; context: { objectKey: string } }[]) => {
          for (const check of checks)
            if (check.capability === "objects.transferDestination") destinations.add(check.context.objectKey)
        },
        BucketPages: (props: Props) => {
          page = props
          return null
        },
        Input: (props: Props) => {
          if (props.name === "destination-bucket") bucket = props
          if (props.name === "destination-object-path") field = props
          return null
        },
        Button: (props: Props) => {
          if (props.type === "submit") submit = props
          return pass(props)
        },
      })
      assert.deepEqual(calls, expected)
      assert.equal(container.querySelectorAll("datalist option").length, denied ? 1 : 2)
      assert.equal(page.error, kind === "legacy" ? "request" : denied ? "denied" : undefined)
      assert.equal(destinations.size, 0)
      const change = (input: Props, value: string) =>
        React.act(async () => (input.onChange as (e: { target: { value: string } }) => void)({ target: { value } }))
      if (denied) {
        await change(bucket, "manual")
        assert.equal(page.pending, false)
        assert.equal(submit.disabled, false)
        assert.deepEqual([...destinations], ["original"])
        destinations.clear()
      }
      await change(field, "private")
      assert.equal(submit.disabled, true)
      await change(field, "public")
      assert.equal(submit.disabled, false)
      assert.deepEqual([...destinations], ["private", "public"])
      assert.deepEqual(calls, expected)
      if (denied) {
        await change(bucket, "reports")
        await React.act(async () => (page.refresh as () => void)())
        assert.deepEqual(calls, [...expected, ...expected])
      }
    })
})

test("versioned setup uses the resolved bucket grants and updates only the current listing without a second request", async (t) => {
  const calls: unknown[] = []
  const api = {
    listBucketSummaries: async () => {
      calls.push("list")
      return { rows: [{ Name: "alpha", CreationDate: "2026-01-01" }] }
    },
    createBucket: async () => calls.push("legacy"),
    getBucketProvisioner: async () => async (body: unknown) => {
      calls.push(body)
      return { state: "SUCCEEDED" }
    },
  }
  const permissions = {
    hasFetchedPolicy: true,
    checkAction: async () => true,
    canCapability: (action: string, { bucket }: { bucket?: string }) =>
      bucket !== (action === "bucket.create" ? "restricted" : "no-version"),
    mayCapability: () => true,
    checkCapability: async (action: string) => calls.push(action),
  }
  let page!: ReturnType<typeof useBucketPage>
  let submit!: Props
  let name!: Props
  let version!: Props
  function Probe() {
    page = useBucketPage({ view: "FULL" })
    return React.createElement(BucketNewForm, {
      show: true,
      onShowChange: () => calls.push("closed"),
      onProvisioned: page.recordProvisioned,
      onLegacyChange: page.refresh,
    })
  }
  await mount(t, React.createElement(Probe), {
    useAdmin: () => api,
    usePermissions: () => permissions,
    useMessage: () => ({ success: () => calls.push("success"), error: () => calls.push("error") }),
    getOptionalBucketNameError,
    cn: () => "",
    Input: (props: Props) => {
      if (props.id === "bucket-name") name = props
      return null
    },
    Switch: (props: Props) => {
      if (props.id === "bucket-new-version") version = props
      return null
    },
    Button: (props: Props) => {
      if (props.variant === "default") submit = props
      return pass(props)
    },
  })
  const fill = (value: string) =>
    React.act(async () => (name.onChange as (e: { target: { value: string } }) => void)({ target: { value } }))
  const click = () => React.act(async () => (submit.onClick as () => Promise<void>)())
  await fill("restricted")
  await click()
  await fill("versioned")
  await React.act(async () => (version.onCheckedChange as (v: boolean) => void)(true))
  await fill("no-version")
  await click()
  assert.deepEqual(calls, ["list"])
  await fill("versioned")
  await click()
  assert.deepEqual(calls, ["list", { bucket: "versioned", versioning: true, objectLock: false }, "success", "closed"])
  assert.deepEqual(page.rows, [
    { Name: "alpha", CreationDate: "2026-01-01" },
    { Name: "versioned", CreationDate: "", deleteBucket: null },
  ])
  await React.act(async () => page.refresh())
  assert.deepEqual(
    page.rows.map((row) => row.Name),
    ["alpha"],
  )
  assert.equal(calls.at(-1), "list")
})

test("a provisioned bucket never crosses a permission change or reuses a previous snapshot cursor", async (t) => {
  const tokens: (string | undefined)[] = []
  const api = {
    listBucketSummaries: async ({ pageToken }: { pageToken?: string }) => {
      tokens.push(pageToken)
      return { rows: [{ Name: pageToken ? "beta" : "alpha" }], nextPageToken: pageToken ? undefined : "next" }
    },
  }
  const permissions = { hasFetchedPolicy: true, checkAction: async () => true }
  let page!: ReturnType<typeof useBucketPage>
  function Probe() {
    page = useBucketPage({ view: "FULL", pageSize: 1 })
    return null
  }
  await mount(t, React.createElement(Probe), { useAdmin: () => api, usePermissions: () => permissions })
  await React.act(async () => page.next!())
  const record = page.recordProvisioned
  await React.act(async () => record("gamma"))
  assert.deepEqual(tokens, [undefined, "next"])
  assert.equal(page.created, "gamma")
  assert.equal(page.rows[0].Name, "beta")
  assert.equal(page.previous, undefined)
  assert.equal(page.next, undefined)
  await React.act(async () => page.refresh())
  assert.deepEqual(tokens, [undefined, "next", undefined])
  assert.equal(page.created, undefined)
  permissions.checkAction = async () => false
  const denied = t.mock.fn(async () => {
    throw Object.assign(new Error("Not allowed"), { status: 403 })
  })
  api.listBucketSummaries = denied
  await React.act(async () => page.refresh())
  await React.act(async () => {
    record("old-scope")
    page.recordProvisioned("denied")
  })
  assert.equal(page.error, "denied")
  assert.deepEqual(page.rows, [])
  assert.equal(page.created, undefined)
  assert.equal(denied.mock.callCount(), 1)
  assert.equal(tokens.length, 3)
})

test("bucket provisioning sets object lock and versioning in one request and blocks dismissal", async (t) => {
  const switches = new Map<string, { checked: boolean; disabled: boolean; onCheckedChange: (value: boolean) => void }>()
  let nameInput: { onChange: (event: { target: { value: string } }) => void }
  let createButton: { onClick: () => void; disabled: boolean }
  let cancelButton: { disabled: boolean }
  let modal: { onOpenChange: (open: boolean) => void }
  const request = Promise.withResolvers<void>()
  const closed: boolean[] = []
  const creates: unknown[] = []
  const versions: unknown[] = []
  const permissionChecks: unknown[] = []
  const api = {
    getBucketProvisioner: async () => async (payload: unknown) => {
      creates.push(payload)
      await request.promise
      return { state: "SUCCEEDED" }
    },
    putBucketVersioning: async (...args: unknown[]) => {
      versions.push(args)
    },
  }
  const { container } = await mount(
    t,
    React.createElement(BucketNewForm, { show: true, onShowChange: (open: boolean) => closed.push(open) }),
    {
      useAdmin: () => api,
      usePermissions: () => ({
        canCapability: () => true,
        mayCapability: () => true,
        checkCapability: async (...args: unknown[]) => {
          permissionChecks.push(args)
          return true
        },
      }),
      useMessage: () => ({ error: () => {}, success: () => {} }),
      getOptionalBucketNameError: () => null,
      cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
      Input: (props: Props) => {
        if (props.id === "bucket-name") nameInput = props as unknown as typeof nameInput
        return null
      },
      Switch: (props: Props) => {
        switches.set(props.id as string, props as never)
        return null
      },
      Dialog: (props: Props) => {
        modal = props as unknown as typeof modal
        return pass(props)
      },
      Button: (props: Props) => {
        if (props.variant === "default") createButton = props as unknown as typeof createButton
        else cancelButton = props as unknown as typeof cancelButton
        return pass(props)
      },
    },
  )
  await React.act(async () => switches.get("bucket-new-object-lock")!.onCheckedChange(true))
  assert.equal(switches.get("bucket-new-object-lock")!.checked, true)
  assert.equal(switches.get("bucket-new-version")!.checked, true)
  assert.equal(switches.get("bucket-new-version")!.disabled, true)
  assert.equal(switches.get("bucket-new-quota")!.disabled, false)
  assert.equal(switches.get("bucket-new-retention")?.disabled, false)
  assert.doesNotMatch(container.textContent ?? "", /bucket settings after creation/i)
  await React.act(async () => nameInput!.onChange({ target: { value: "research-archive" } }))
  await React.act(async () => {
    void createButton!.onClick()
  })
  await React.act(async () => modal!.onOpenChange(false))
  assert.equal(cancelButton!.disabled, true)
  assert.deepEqual(closed, [])
  await React.act(async () => request.resolve())
  assert.deepEqual(creates, [{ bucket: "research-archive", objectLock: true, versioning: true }])
  assert.deepEqual(versions, [])
  assert.deepEqual(permissionChecks, [])
  assert.deepEqual(closed, [false])
})

for (const status of [undefined, 503, 409] as const) {
  test(`provisioning reports ${status ?? "lost receipt"} without claiming success or sending settings`, async (t) => {
    let nameInput: Props
    let submit: () => Promise<void>
    const calls: string[] = []
    const denied = Object.assign(new Error("Already exists"), { status })
    const getBucketProvisioner = async () => async () => {
      calls.push("create")
      throw denied
    }
    const { container } = await mount(
      t,
      React.createElement(BucketNewForm, { show: true, onShowChange: () => calls.push("closed") }),
      {
        useAdmin: () => ({
          getBucketProvisioner,
          putBucketQuota: async () => calls.push("quota"),
          putBucketVersioning: async () => calls.push("version"),
          putObjectLockConfiguration: async () => calls.push("retention"),
        }),
        usePermissions: () => ({
          canCapability: () => true,
          mayCapability: () => true,
          checkCapability: async () => true,
        }),
        useMessage: () => ({
          error: (text: string) => calls.push(text),
          success: () => calls.push("success"),
          warning: (text: string) => calls.push(text),
        }),
        getOptionalBucketNameError: () => null,
        cn: () => "input",
        Input: (props: Props) => {
          if (props.id === "bucket-name") nameInput = props
          return null
        },
        Button: (props: Props) => {
          if (props.variant === "default") submit = props.onClick as typeof submit
          return pass(props)
        },
      },
    )
    await React.act(async () =>
      (nameInput.onChange as (e: { target: { value: string } }) => void)({ target: { value: "research-archive" } }),
    )
    await React.act(async () => submit())
    assert.deepEqual(calls, ["create"])
    assert.match(
      container.textContent ?? "",
      status === 409
        ? /Bucket setup conflicts/
        : status === 503
          ? /Create Failed/
          : /Bucket creation could not be confirmed/,
    )
  })
}

test("the bucket form blocks zero-width spaces until the name is corrected", async (t) => {
  let nameInput: Props
  let createButton: { onClick: () => Promise<void>; disabled: boolean }
  const submitted: unknown[] = []
  const permissionTargets = new Set<string>()
  const recordPermissionTarget = (_capability: string, { bucket }: { bucket?: string }) => {
    if (bucket) permissionTargets.add(bucket)
    return true
  }
  const getBucketProvisioner = async () => async (payload: unknown) => {
    submitted.push(payload)
    return { state: "SUCCEEDED" }
  }
  const { container } = await mount(t, React.createElement(BucketNewForm, { show: true, onShowChange: () => {} }), {
    useAdmin: () => ({
      getBucketProvisioner,
    }),
    usePermissions: () => ({
      canCapability: recordPermissionTarget,
      mayCapability: recordPermissionTarget,
      checkCapability: async (...args: Parameters<typeof recordPermissionTarget>) => recordPermissionTarget(...args),
    }),
    useMessage: () => ({ error: () => {}, success: () => {} }),
    getOptionalBucketNameError,
    Input: (props: Props) => {
      if (props.id === "bucket-name") nameInput = props
      return null
    },
    FieldError: ({ children, id }: Props) =>
      children ? React.createElement("div", { id, role: "alert" }, children) : null,
    Button: (props: Props) => {
      if (props.variant === "default") createButton = props as unknown as typeof createButton
      return pass(props)
    },
  })
  const enterName = async (value: string) => {
    const change = nameInput.onChange as (event: { target: { value: string } }) => void
    await React.act(async () => change({ target: { value } }))
  }

  await enterName("s\u200B\u200Bupport-service-files")
  const error = container.querySelector('[role="alert"]')
  assert.match(error?.textContent ?? "", /lowercase letters \(a-z\), digits, periods, and hyphens/)
  assert.equal(nameInput!["aria-invalid"], true)
  assert.equal(nameInput!["aria-describedby"], error?.id)
  assert.equal(createButton!.disabled, true)
  await React.act(async () => createButton!.onClick())
  assert.deepEqual(submitted, [])
  assert.deepEqual([...permissionTargets], [])

  await enterName("support-service-files")
  assert.equal(container.querySelector('[role="alert"]'), null)
  assert.equal(createButton!.disabled, false)
  await React.act(async () => createButton!.onClick())
  assert.deepEqual(submitted, [{ bucket: "support-service-files", objectLock: false, versioning: false }])
  assert.deepEqual([...permissionTargets], ["support-service-files"])
})

test("bucket provisioning cannot silently omit an object lock when access changes", async (t) => {
  const actions: string[] = []
  let name: Props
  let lock: Props
  let submit: () => Promise<void>
  const attempted: unknown[] = []
  const getBucketProvisioner = async () => async (request: unknown) => {
    attempted.push(request)
    return { state: "FAILED", status: 403 }
  }
  const { container } = await mount(
    t,
    React.createElement(BucketNewForm, { show: true, onShowChange: () => actions.push("closed") }),
    {
      useAdmin: () => ({ getBucketProvisioner, createBucket: async () => actions.push("legacy") }),
      usePermissions: () => ({
        canCapability: () => true,
        mayCapability: () => true,
        checkCapability: async (action: string) => action !== "bucket.objectLock.edit",
      }),
      useMessage: () => ({ error: (text: string) => actions.push(text), success: () => actions.push("success") }),
      getOptionalBucketNameError: () => null,
      cn: () => "",
      Input: (props: Props) => {
        if (props.id === "bucket-name") name = props
        return null
      },
      Switch: (props: Props) => {
        if (props.id === "bucket-new-object-lock") lock = props
        return null
      },
      Button: (props: Props) => {
        if (props.variant === "default") submit = props.onClick as typeof submit
        return pass(props)
      },
    },
  )
  await React.act(async () =>
    (name.onChange as (e: { target: { value: string } }) => void)({ target: { value: "research-archive" } }),
  )
  await React.act(async () => (lock.onCheckedChange as (v: boolean) => void)(true))
  await React.act(async () => submit())
  assert.deepEqual(attempted, [{ bucket: "research-archive", objectLock: true, versioning: true }])
  assert.match(container.textContent ?? "", /Access Denied/)
  assert.deepEqual(actions, [])
})

test("enabling bucket retention explains lifecycle expiration limits", async (t) => {
  const provisioner = async () => async () => ({ state: "SUCCEEDED" })
  const switches = new Map<string, { onCheckedChange: (value: boolean) => void }>()
  const { container } = await mount(t, React.createElement(BucketNewForm, { show: true, onShowChange: () => {} }), {
    useAdmin: () => ({ getBucketProvisioner: provisioner }),
    usePermissions: () => ({ canCapability: () => true, mayCapability: () => true }),
    useMessage: () => ({ error: () => {}, success: () => {} }),
    getOptionalBucketNameError: () => null,
    cn: (...values: unknown[]) => values.filter(Boolean).join(" "),
    Input: () => null,
    Switch: (props: Props) => {
      switches.set(props.id as string, props as never)
      return null
    },
  })
  const warning = "lifecycle expiration cannot delete protected versions early"
  await React.act(async () => switches.get("bucket-new-object-lock")!.onCheckedChange(true))
  assert.equal(container.textContent?.includes(warning), false)
  await React.act(async () => switches.get("bucket-new-retention")!.onCheckedChange(true))
  assert.equal(container.textContent?.includes(warning), true)
})

test("a partially provisioned bucket identifies metadata reload separately from versioning", async (t) => {
  let name: Props
  let submit: Props
  const calls: string[] = []
  const api = {
    getBucketProvisioner: async () => async () => {
      calls.push("provision")
      return {
        state: "PARTIAL",
        failed: ["RELOAD"],
        next: async () => {
          calls.push("resume")
          return { state: "SUCCEEDED" }
        },
      }
    },
  }
  const { container } = await mount(
    t,
    React.createElement(BucketNewForm, {
      show: true,
      onShowChange: () => calls.push("closed"),
      onProvisioned: (bucket: string) => calls.push(bucket),
    }),
    {
      default: ({ href, children }: Props) => React.createElement("a", { href: String(href) }, children),
      useAdmin: () => api,
      usePermissions: () => ({
        canCapability: () => true,
        mayCapability: () => true,
        checkCapability: async () => true,
      }),
      useMessage: () => ({ success: () => calls.push("success"), error: () => calls.push("error") }),
      getOptionalBucketNameError: () => null,
      cn: () => "",
      Input: (props: Props) => {
        if (props.id === "bucket-name") name = props
        return null
      },
      Button: (props: Props) => {
        if (props.variant === "default") submit = props
        return pass(props)
      },
    },
  )
  await React.act(async () =>
    (name.onChange as (e: { target: { value: string } }) => void)({ target: { value: "research-archive" } }),
  )
  const click = () => React.act(async () => (submit.onClick as () => Promise<void>)())
  await click()
  assert.deepEqual(calls, ["provision"])
  assert.match(container.textContent ?? "", /Bucket metadata reload/)
  assert.equal(container.querySelector("a")?.getAttribute("href"), "/browser?bucket=research-archive")
  assert.equal(submit!.disabled, false)
  await click()
  assert.deepEqual(calls, ["provision", "resume", "research-archive", "success", "closed"])
})

test("bucket setup keeps the draft for an explicit confirmation, status refresh and partial resume", async (t) => {
  let submit: Props
  const inputs = new Map<string, Props>()
  const switches = new Map<string, Props>()
  const calls: string[] = []
  const inputsSent: unknown[] = []
  const api = {
    createBucket: async () => calls.push("legacy"),
    getBucketProvisioner: async () => async (input: unknown) => {
      inputsSent.push(input)
      calls.push("create")
      return {
        state: "UNCONFIRMED",
        next: async () => {
          calls.push("confirm")
          return {
            state: "PENDING",
            next: async () => {
              calls.push("status")
              if (calls.filter((c) => c === "status").length === 1) throw new Error("offline")
              return {
                state: "PARTIAL",
                failed: ["QUOTA"],
                next: async () => {
                  calls.push("resume")
                  return { state: "SUCCEEDED" }
                },
              }
            },
          }
        },
      }
    },
  }
  const { container } = await mount(
    t,
    React.createElement(BucketNewForm, { show: true, onShowChange: () => calls.push("closed") }),
    {
      useAdmin: () => api,
      usePermissions: () => ({
        canCapability: () => true,
        mayCapability: () => true,
        checkCapability: async () => true,
      }),
      useMessage: () => ({
        success: () => calls.push("success"),
        warning: () => calls.push("warning"),
        error: () => calls.push("error"),
      }),
      getOptionalBucketNameError: () => null,
      cn: () => "",
      Input: (props: Props) => {
        inputs.set((props.name ?? props.id) as string, props)
        return null
      },
      Switch: (props: Props) => {
        switches.set(props.id as string, props)
        return null
      },
      Button: (props: Props) => {
        if (props.variant === "default") submit = props
        return pass(props)
      },
    },
  )
  const fill = async (name: string, value: string) =>
    React.act(async () =>
      (inputs.get(name)!.onChange as (e: { target: { value: string } }) => void)({ target: { value } }),
    )
  const toggle = async (id: string) =>
    React.act(async () => (switches.get("bucket-new-" + id)!.onCheckedChange as (v: boolean) => void)(true))
  const click = () => React.act(async () => (submit.onClick as () => Promise<void>)())
  await fill("bucket-name", "research-archive")
  await toggle("object-lock")
  await toggle("retention")
  await toggle("quota")
  await fill("bucket-retention-period", "0")
  assert.equal(submit!.disabled, true)
  await fill("bucket-retention-period", "30")
  await click()
  assert.deepEqual(inputsSent, [
    {
      bucket: "research-archive",
      objectLock: true,
      versioning: true,
      retention: { mode: "COMPLIANCE", days: 30 },
      quota: { limitBytes: "1073741824" },
    },
  ])
  assert.deepEqual(calls, ["create"])
  assert.equal(inputs.get("bucket-name")!.disabled, true)
  assert.match(container.textContent ?? "", /Retry original request/)
  await click()
  assert.deepEqual(calls, ["create", "confirm", "status", "error"])
  assert.match(container.textContent ?? "", /Refresh Status/)
  await click()
  assert.match(container.textContent ?? "", /Bucket created. Some settings are incomplete./)
  assert.match(container.textContent ?? "", /Resume/)
  assert.equal(calls.includes("success"), false)
  await click()
  assert.deepEqual(calls, ["create", "confirm", "status", "error", "status", "resume", "success", "closed"])
})

test("site creation rejects every dismissal while saving and preserves values after failure", async (t) => {
  const inputs = new Map<string, { value: string; onChange: (event: { target: { value: string } }) => void }>()
  let modal: { onOpenChange: (open: boolean, details: { reason: string }) => void }
  let save: { onClick: () => Promise<void>; disabled: boolean }
  const request = Promise.withResolvers<{ success: boolean }>()
  const closed: boolean[] = []
  const submissions: unknown[] = []
  await mount(
    t,
    React.createElement(SiteReplicationNewForm, { open: true, onOpenChange: (open: boolean) => closed.push(open) }),
    {
      buildSiteReplicationTlsPayload,
      isHttpsSiteReplicationEndpoint,
      useMessage: () => ({ error: () => {}, success: () => {} }),
      useSiteReplication: () => ({
        addSiteReplication: async (sites: unknown) => {
          submissions.push(sites)
          return request.promise
        },
      }),
      Input: (props: Props) => {
        inputs.set(props.id as string, props as never)
        return null
      },
      Dialog: (props: Props) => {
        modal = props as never
        return pass(props)
      },
      Button: (props: Props) => {
        if (props.children === "Save" || props.children === "Saving…") save = props as never
        return pass(props)
      },
    },
  )
  for (const [id, value] of [
    ["site-endpoint-0", "https://east.example.test"],
    ["site-access-0", "site-access"],
    ["site-secret-0", "site-secret"],
  ]) {
    await React.act(async () => inputs.get(id)!.onChange({ target: { value } }))
  }
  let saving!: Promise<void>
  await React.act(async () => {
    saving = save!.onClick()
  })
  for (const reason of ["escape-key", "close-press", "outside-press"]) {
    await React.act(async () => modal!.onOpenChange(false, { reason }))
  }
  assert.deepEqual(closed, [])
  assert.equal(save!.disabled, true)
  assert.equal(submissions.length, 1)
  await React.act(async () => {
    request.reject(new Error("Unavailable"))
    await saving
  })
  assert.equal(inputs.get("site-endpoint-0")!.value, "https://east.example.test")
  assert.equal(save!.disabled, false)
  await React.act(async () => modal!.onOpenChange(false, { reason: "close-press" }))
  assert.deepEqual(closed, [false])
})

const uploadMocks = {
  RiInformationLine: () => React.createElement("svg"),
  Button: (props: Props) =>
    React.createElement(
      "button",
      {
        onClick: props.onClick as React.MouseEventHandler<HTMLButtonElement>,
        disabled: props.disabled as boolean,
        "aria-label": props["aria-label"] as string,
        ref: props.ref as React.Ref<HTMLButtonElement>,
      },
      props.children,
    ),
  Input: (props: Props) => React.createElement("input", props),
  useAddUploadFiles: () => () => {},
  useTaskPanelOpen: () => ({ setTaskPanelOpen: () => {} }),
  useMessage: () => ({ error: () => {}, warning: () => {} }),
  formatInteger: String,
  useFormatBytes: () => (size: number) => `${size} B`,
  normalizeUploadPrefix: (prefix: string) => prefix.replace(/^\/+|\/+$/g, ""),
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({ index, size: 56, start: index * 56 })),
    getTotalSize: () => count * 56,
  }),
}

const uploadProps = {
  show: true,
  onShowChange: () => {},
  bucketName: "datasets",
  prefix: "activity-monitor/previews/",
  canUpload: true,
}

test("an empty upload offers both pickers and keeps upload disabled without a cleanup action", async (t) => {
  const { container } = await mount(t, React.createElement(ObjectUploadPicker, uploadProps), uploadMocks)
  const actions = [...container.querySelectorAll("button")].map((button) => ({
    name: button.getAttribute("aria-label") || button.textContent,
    disabled: button.disabled,
  }))

  assert.deepEqual(actions, [
    { name: "Select File", disabled: false },
    { name: "Select Folder", disabled: false },
    { name: "Cancel", disabled: false },
    { name: "Start Upload", disabled: true },
  ])
})

test("upload file removal names its target and clearing selection preserves the destination", async (t) => {
  const { container, browser } = await mount(t, React.createElement(ObjectUploadPicker, uploadProps), uploadMocks)
  const input = container.querySelector('input[name="upload-files"]')!
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [new File(["report"], "report.csv"), new File(["notes"], "notes.txt")],
  })
  await React.act(async () => input.dispatchEvent(new browser.Event("change", { bubbles: true })))
  await React.act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.getAttribute("aria-label") === "Delete report.csv")!
      .click(),
  )
  assert.equal(container.querySelector('[title="report.csv"]'), null)
  assert.ok(container.querySelector('[title="notes.txt"]'))
  assert.equal(browser.document.activeElement?.textContent, "Select File")

  await React.act(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.getAttribute("aria-label") === "Clear All")!
      .click(),
  )
  assert.equal(container.querySelector('[title="notes.txt"]'), null)
  assert.equal(container.querySelector('button[aria-label="Clear All"]'), null)
  assert.equal(
    [...container.querySelectorAll("input")].find((input) => input.name === "upload-prefix")!.value,
    uploadProps.prefix,
  )
  assert.equal(browser.document.activeElement?.textContent, "Select File")
})

test("server configuration switches the S3 endpoint with the selected host and validates before saving", async (t) => {
  const firstHost = "https://one.example"
  const secondHost = "https://two.example"
  const endpoints = new Map([[firstHost, "https://data.one.example"]])
  const inputs = new Map<string, React.ComponentProps<"input">>()
  const { container, browser } = await mount(t, React.createElement(ConfigPage), {
    Input: (props: React.ComponentProps<"input">) => {
      inputs.set(props.id!, props)
      return React.createElement("input", props)
    },
    Button: (props: Props) => React.createElement("button", props),
    useRouter: () => ({}),
    configManager: {
      loadRuntimeConfig: () => null,
      clearCache: () => {},
      getSessionScope: () => ({
        key: window.localStorage.getItem("rustfs-server-host") ?? firstHost,
        targets: "storage",
      }),
    },
    checkServerHealth: async () => ({ healthy: true }),
    getStoredS3Endpoint: (host: string) => endpoints.get(host) ?? "",
    setStoredS3Endpoint: (host: string, value: string) => endpoints.set(host, value),
    normalizeS3Endpoint,
    getLoginRoute: () => "/auth/login/",
    useMessage: () => ({ success: () => {}, error: () => {} }),
  })
  const change = async (id: string, value: string) => {
    const input = container.querySelector(`#${id}`)!
    Object.assign(input, { value })
    await React.act(() =>
      inputs.get(id)!.onChange!({ target: input } as unknown as React.ChangeEvent<HTMLInputElement>),
    )
  }
  const submit = () =>
    React.act(async () => {
      container.querySelector("form")!.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
    })
  await change("serverHost", firstHost)
  const oidc = JSON.stringify({ oidc: true, targets: "storage" })
  browser.sessionStorage.setItem(firstHost, oidc)
  assert.equal(inputs.get("s3Endpoint")!.value, endpoints.get(firstHost))
  await change("serverHost", secondHost)
  assert.equal(inputs.get("s3Endpoint")!.value, "")
  await change("s3Endpoint", "https://person:password@two.example")
  await submit()
  assert.equal(browser.localStorage.getItem("rustfs-server-host"), null)
  assert.equal(endpoints.has(secondHost), false)
  assert.equal(browser.sessionStorage.getItem(firstHost), oidc)
  await change("s3Endpoint", "https://data.two.example:9443/")
  await submit()
  assert.equal(browser.localStorage.getItem("rustfs-server-host"), secondHost)
  assert.equal(endpoints.get(secondHost), "https://data.two.example:9443")
  assert.equal(browser.sessionStorage.getItem(firstHost), null)
  browser.sessionStorage.setItem(secondHost, oidc)
  await React.act(() =>
    [...container.querySelectorAll("button")].find((button) => button.textContent === "Reset")!.click(),
  )
  assert.equal(browser.localStorage.getItem("rustfs-server-host"), null)
  assert.equal(endpoints.get(secondHost), "")
  assert.equal(browser.sessionStorage.getItem(secondHost), null)
})

test("server configuration shows deployment endpoints as read-only", async (t) => {
  const server = "https://admin.example"
  const endpoint = "https://objects.example:9443"
  const previous = process.env.NEXT_PUBLIC_S3_ENDPOINT
  process.env.NEXT_PUBLIC_S3_ENDPOINT = endpoint
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_S3_ENDPOINT
    else process.env.NEXT_PUBLIC_S3_ENDPOINT = previous
  })
  const { container } = await mount(t, React.createElement(ConfigPage), {
    Input: (props: Props) => React.createElement("input", props),
    useRouter: () => ({}),
    useMessage: () => ({}),
    configManager: { loadRuntimeConfig: () => ({ serverHost: server }) },
  })
  for (const [id, value] of [
    ["serverHost", server],
    ["s3Endpoint", endpoint],
  ]) {
    const input = [...container.querySelectorAll("input")].find((input) => input.name === id)!
    assert.equal(input.value, value)
    assert.equal(input.readOnly, true)
  }
})

test("management-only bucket creation is unavailable without ProvisionBucket even if legacy creation would be allowed", async (t) => {
  const create = t.mock.fn(async () => {})
  let name!: Props
  let submit!: Props
  const { container } = await mount(
    t,
    React.createElement(BucketNewForm, { show: true, managementOnly: true, onShowChange: () => {} }),
    {
      useAdmin: () => ({ getBucketProvisioner: legacyProvisioner, createBucket: create }),
      usePermissions: () => ({
        canCapability: () => true,
        mayCapability: () => true,
        checkCapability: async () => true,
      }),
      useMessage: () => ({ error: () => {}, success: () => {} }),
      getOptionalBucketNameError: () => null,
      cn: () => "",
      Input: (props: Props) => {
        if (props.id === "bucket-name") name = props
        return null
      },
      Button: (props: Props) => {
        if (props.variant === "default") submit = props
        return pass(props)
      },
    },
  )
  await React.act(async () =>
    (name.onChange as (e: { target: { value: string } }) => void)({ target: { value: "new-archive" } }),
  )
  await React.act(async () => (submit.onClick as () => Promise<void>)())
  assert.equal(create.mock.callCount(), 0)
  assert.equal(submit.disabled, true)
  assert.match(container.textContent ?? "", /Unavailable/)
})
