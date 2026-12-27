import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createContext, createElement, useContext, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import { createInstance } from "i18next"
import ts from "typescript"
import { createByteFormatter } from "../../lib/storage-units"
import { UnconfirmedQuotaWrite, type AdminClient } from "../../lib/admin-client"
import { bucketSettings } from "../../lib/admin-bucket-settings"
import { BucketSettingsRouteContext } from "../../hooks/use-bucket-settings-route"

const mocksKey = Symbol.for("bucket-versioning-confirmation")
const mockExports: Record<string, string[]> = {
  "@/components/section-navigation": ["SectionNavigation"],
  "react-i18next": ["useTranslation"],
  "@/contexts/api-context": ["useAdmin"],
  "@/contexts/storage-unit-context": ["useFormatBytes"],
  "@remixicon/react": ["RiAddLine", "RiArrowRightSLine", "RiCloseLine", "RiEdit2Line"],
  "@/hooks/use-bucket": ["useBucket"],
  "@/hooks/use-permissions": ["usePermissions"],
  "@/hooks/use-sse": ["useSSE"],
  "@/components/buckets/identifiers": ["BucketIdentifiers"],
  "@/components/buckets/settings-layout": ["BucketSettingRow", "BucketSettingsSection"],
  "@/hooks/use-on-demand-migration": ["useOnDemandMigration"],
  "@/components/ui/skeleton": ["Skeleton"],
  "@/components/ui/button": ["Button"],
  "@/components/ui/alert": ["Alert", "AlertDescription", "AlertTitle"],
  "@/components/ui/switch": ["Switch"],
  "@/components/ui/spinner": ["Spinner"],
  "@/components/ui/input": ["Input"],
  "@/components/ui/textarea": ["Textarea"],
  "@/components/ui/field": ["Field", "FieldContent", "FieldDescription", "FieldError", "FieldLabel"],
  "@/components/ui/radio-group": ["RadioGroup", "RadioGroupItem"],
  "@/components/ui/select": ["Select", "SelectContent", "SelectItem", "SelectTrigger", "SelectValue"],
  "@/components/dialog": [
    "Dialog",
    "DialogBody",
    "DialogContent",
    "DialogFooter",
    "DialogHeader",
    "DialogTitle",
    "AlertDialog",
    "AlertDialogAction",
    "AlertDialogCancel",
    "AlertDialogContent",
    "AlertDialogDescription",
    "AlertDialogFooter",
    "AlertDialogHeader",
    "AlertDialogTitle",
  ],
  "@/lib/feedback/message": ["useMessage"],
}

function rewrite(_: string, specifier: string) {
  let url: string
  if (mockExports[specifier]) {
    const stub = mockExports[specifier]
      .map(
        (name) =>
          `export function ${name}(...args) { return globalThis[Symbol.for("bucket-versioning-confirmation")].${name}(...args) }`,
      )
      .join("\n")
    url = `data:text/javascript,${encodeURIComponent(stub)}`
  } else if (specifier === "@/components/on-demand-migration/settings-row") {
    url = componentUrl("on-demand-migration/settings-row")
  } else if (specifier === "next/link") {
    url = `data:text/javascript,${encodeURIComponent("export default function Link() { return null }")}`
  } else if (specifier.startsWith("@/")) {
    url = new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href
  } else {
    url = import.meta.resolve(specifier)
  }
  return `from "${url}"`
}
function componentUrl(path: string) {
  const source = ts.transpileModule(readFileSync(new URL(`../../components/${path}.tsx`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  return `data:text/javascript,${encodeURIComponent(source.replace(/from "([^"]+)"/g, rewrite))}`
}
const { BucketInfo } = (await import(componentUrl("buckets/info"))) as typeof import("../../components/buckets/info")

type ButtonProps = {
  children?: ReactNode
  onClick?: (event: React.MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  "aria-label"?: string
}
type DialogProps = {
  children?: ReactNode
  open: boolean
  onOpenChange: (open: boolean) => void
}
const DialogContext = createContext<(open: boolean) => void>(() => {})
const i18n = createInstance()
await i18n.init({
  lng: "en-US",
  fallbackLng: "en-US",
  resources: {
    "en-US": {
      translation: JSON.parse(readFileSync(new URL("../../i18n/locales/en-US.json", import.meta.url), "utf8")),
    },
  },
  interpolation: { escapeValue: false, prefix: "{", suffix: "}" },
  returnNull: false,
})
const translate = i18n.t.bind(i18n)

async function mountBucket(
  t: TestContext,
  options: {
    status?: "Enabled" | "Suspended"
    objectLock?: boolean
    canEdit?: boolean
    readError?: "versioning" | "objectLock"
    canEditQuota?: boolean
    quotaEditMode?: "legacy" | "v5" | "unavailable"
    readLegacyQuota?: AdminClient["getLegacyBucketQuotaForEdit"]
    readQuota?: AdminClient["getBucketQuota"]
    supportsQuotaEdits?: AdminClient["supportsBucketQuotaEdits"]
    canViewMigration?: boolean
    pendingRead?: Promise<unknown>
    hasFetchedPolicy?: boolean
    checkAction?: (action: string) => Promise<boolean>
    readSettings?: AdminClient["getBucketSettings"]
    projection?: Extract<Awaited<ReturnType<AdminClient["getBucketSettings"]>>, { view: "all" }>
    writeQuota?: AdminClient["saveBucketQuota"]
    readQuotaConfig?: AdminClient["getBucketQuotaConfig"]
    readVersioning?: AdminClient["getBucketVersioningSettings"]
    writeVersioning?: AdminClient["saveBucketVersioning"]
  } = {},
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previousDescriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }

  let canEdit = options.canEdit ?? true
  let hasFetchedPolicy = options.hasFetchedPolicy ?? true
  let bucketName = "test-bucket"
  const writes: { bucket: string; status: string; result: ReturnType<typeof Promise.withResolvers<void>> }[] = []
  const api = {
    getBucketSettings: t.mock.fn<AdminClient["getBucketSettings"]>(options.readSettings ?? (async () => undefined)),
    getBucketPolicy: t.mock.fn(async () => null),
    getBucketEncryption: async () => null,
    getBucketCors: async () => null,
    getBucketTagging: async () => ({ TagSet: [] }),
    getObjectLockConfiguration: async () => {
      if (options.readError === "objectLock") throw new Error("AccessDenied")
      return { ObjectLockConfiguration: { ObjectLockEnabled: options.objectLock ? "Enabled" : undefined } }
    },
    getBucketVersioning: async () => {
      if (options.readError === "versioning") throw new Error("AccessDenied")
      if (options.pendingRead) await options.pendingRead
      return { Status: options.status }
    },
    getBucketQuota: t.mock.fn<AdminClient["getBucketQuota"]>(options.readQuota ?? (async () => null)),
    putBucketQuota: t.mock.fn<(bucket: string, config: unknown) => Promise<void>>(),
    deleteBucketQuota: t.mock.fn<(bucket: string) => Promise<void>>(),
    putBucketVersioning: (bucket: string, status: string) => {
      const result = Promise.withResolvers<void>()
      writes.push({ bucket, status, result })
      return result.promise
    },
  }
  const canCapability = t.mock.fn((capability: string) =>
    capability === "bucket.versioning.edit"
      ? canEdit
      : capability === "bucket.onDemandMigration.view"
        ? options.canViewMigration
        : capability === "bucket.quota.edit" && options.canEditQuota,
  )
  const canAction = t.mock.fn(() => false)
  const getStatus = t.mock.fn(async () => ({ configured: false }))
  const checkCapability = t.mock.fn(async (capability: string) => canCapability(capability))
  const message = { success: t.mock.fn(), error: t.mock.fn() }
  const getKeyList = async () => []
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  const Wrapper = ({ children }: { children?: ReactNode }) => createElement("div", null, children)
  const Button = ({ children, onClick, disabled, "aria-label": label }: ButtonProps) =>
    createElement("button", { onClick, disabled, "aria-label": label }, children)
  const Dialog = ({ children, open, onOpenChange }: DialogProps) =>
    open ? createElement(DialogContext.Provider, { value: onOpenChange }, children) : null

  Reflect.set(globalThis, mocksKey, {
    ...Object.fromEntries(
      Object.values(mockExports)
        .flat()
        .map((name) => [name, Wrapper]),
    ),
    useFormatBytes: () => createByteFormatter(undefined, "en-US"),
    useTranslation: () => ({ t: translate }),
    useMessage: () => message,
    useAdmin: () => ({
      getLegacyBucketQuotaForEdit: options.readLegacyQuota,
      supportsBucketQuotaEdits: options.supportsQuotaEdits ?? (async () => false),
      getBucketQuotaConfig: options.readQuotaConfig,
      saveBucketQuota: options.writeQuota,
      getBucketVersioningSettings: options.readVersioning,
      saveBucketVersioning: options.writeVersioning,
    }),
    useBucket: () => api,
    useSSE: () => ({ getKeyList }),
    usePermissions: () => ({
      canAction,
      hasResolvedAdmin: true,
      hasFetchedPolicy,
      checkAction: options.checkAction,
      permissionServiceStatus: options.checkAction ? "supported" : "unsupported",
      quotaEditMode: options.quotaEditMode ?? (options.canEditQuota ? "v5" : "legacy"),
      canCapability,
      checkCapability,
    }),
    SectionNavigation: () => null,
    useOnDemandMigration: () => ({ getStatus }),
    Button,
    Switch: ({
      checked,
      onCheckedChange,
      disabled,
      "aria-label": label,
    }: ButtonProps & {
      checked: boolean
      onCheckedChange: (checked: boolean) => void
    }) =>
      createElement("button", {
        role: "switch",
        "aria-label": label,
        "aria-checked": checked,
        disabled,
        onClick: () => onCheckedChange(!checked),
      }),
    BucketSettingRow: ({
      title,
      status,
      action,
      children,
      error,
    }: {
      title: string
      status: string
      action: ReactNode
      children?: ReactNode
      error?: ReactNode
    }) => createElement("section", { "data-setting": title }, title, status, action, children, error),
    Dialog,
    AlertDialog: Dialog,
    AlertDialogContent: ({ children }: { children?: ReactNode }) =>
      createElement("div", { role: "alertdialog" }, children),
    AlertDialogTitle: ({ children }: { children?: ReactNode }) => createElement("h2", null, children),
    AlertDialogAction: Button,
    AlertDialogCancel: function Cancel(props: ButtonProps) {
      const onOpenChange = useContext(DialogContext)
      return createElement(Button, { ...props, onClick: () => onOpenChange(false) })
    },
  })

  const projection = options.projection
    ? { bucket: "test-bucket", reader: api.getBucketSettings, settings: options.projection, retry: t.mock.fn() }
    : undefined
  let unmounted = false
  const render = async (changes: { canEdit?: boolean; bucketName?: string; hasFetchedPolicy?: boolean } = {}) => {
    hasFetchedPolicy = changes.hasFetchedPolicy ?? hasFetchedPolicy
    canEdit = changes.canEdit ?? canEdit
    bucketName = changes.bucketName ?? bucketName
    await act(async () =>
      root.render(
        createElement(
          BucketSettingsRouteContext.Provider,
          { value: projection },
          createElement(BucketInfo, { bucketName, key: bucketName }),
        ),
      ),
    )
  }
  const unmount = async () => {
    await act(async () => root.unmount())
    unmounted = true
  }
  t.after(async () => {
    if (!unmounted) await unmount()
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of previousDescriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  await render()

  const dialog = () => container.querySelector('[role="alertdialog"]')
  const versionSwitch = () =>
    container.querySelector('[role="switch"][aria-label="Versioning"]') as unknown as HTMLButtonElement | null
  const button = (label: string) => {
    const match = [...container.querySelectorAll("button")].find((item) => item.textContent === label)
    assert.ok(match, `missing button: ${label}`)
    return match
  }
  const click = async (element: { click: () => void } | null) => {
    assert.ok(element, "missing click target")
    await act(async () => element.click())
  }
  const editQuota = () =>
    click(
      [...container.querySelectorAll("button")].find(
        (button) => button.getAttribute("aria-label") === "Edit Bucket Quota",
      ) ?? null,
    )
  return {
    container,
    dialog,
    versionSwitch,
    button,
    click,
    editQuota,
    projection,
    render,
    unmount,
    writes,
    message,
    api,
    checkCapability,
    canCapability,
    canAction,
    getStatus,
  }
}

test("individual bucket reads wait for the first policy and only load permitted sections", async (t) => {
  const checkAction = t.mock.fn(async (action: string) => action === "s3:GetBucketQuota")
  const view = await mountBucket(t, { hasFetchedPolicy: false, checkAction })
  assert.equal(checkAction.mock.callCount(), 0)
  assert.equal(view.api.getBucketQuota.mock.callCount(), 0)
  assert.ok(view.container.querySelector('[role="status"]'))

  await view.render({ hasFetchedPolicy: true })
  await view.render()
  assert.equal(checkAction.mock.callCount(), 7)
  assert.equal(view.api.getBucketQuota.mock.callCount(), 1)
  assert.equal(view.api.getBucketPolicy.mock.callCount(), 0)
  assert.equal(view.writes.length, 0)
})

test("discarded policy checks cannot start a bucket read after a session change", async (t) => {
  const pending = Promise.withResolvers<boolean>()
  const checkAction = t.mock.fn(async () => pending.promise)
  const view = await mountBucket(t, { checkAction })
  assert.equal(checkAction.mock.callCount(), 7)
  view.api.getBucketSettings = t.mock.fn<AdminClient["getBucketSettings"]>(async () => undefined)
  await view.render({ hasFetchedPolicy: false })
  await act(async () => pending.resolve(true))
  assert.equal(checkAction.mock.callCount(), 7)
  assert.equal(view.api.getBucketSettings.mock.callCount(), 0)
  assert.equal(view.api.getBucketQuota.mock.callCount(), 0)
  assert.equal(view.api.getBucketPolicy.mock.callCount(), 0)
  assert.equal(view.writes.length, 0)
})

test("versioning only opens confirmation, and cancelling leaves an unconfigured bucket untouched", async (t) => {
  const view = await mountBucket(t)
  await view.click(view.versionSwitch())

  assert.equal(view.writes.length, 0)
  assert.equal(view.versionSwitch()?.getAttribute("aria-checked"), "false")
  assert.match(view.dialog()?.textContent ?? "", /Enable versioning for bucket test-bucket\?/)
  assert.doesNotMatch(view.dialog()?.textContent ?? "", /\{+bucket\}+/)
  assert.match(view.dialog()?.textContent ?? "", /cannot.*(?:unconfigured|not configured|original)/i)

  await view.click(view.button("Cancel"))
  assert.equal(view.dialog(), null)
  assert.equal(view.writes.length, 0)
})

test("confirmation sends one enable request and blocks duplicate submits and cancellation while pending", async (t) => {
  const view = await mountBucket(t)
  await view.click(view.versionSwitch())
  const confirm = view.button("Enable Versioning")
  await act(async () => {
    confirm.click()
    confirm.click()
  })

  assert.equal(view.writes.length, 1)
  assert.equal(view.checkCapability.mock.callCount(), 1)
  assert.equal(view.writes[0].bucket, "test-bucket")
  assert.equal(view.writes[0].status, "Enabled")
  assert.equal(view.versionSwitch()?.getAttribute("aria-checked"), "false")
  assert.equal(view.button("Cancel").disabled, true)
  assert.equal(confirm.disabled, true)
  await view.click(view.button("Cancel"))
  assert.ok(view.dialog())

  await act(async () => view.writes[0].result.resolve())
  assert.equal(view.dialog(), null)
  assert.equal(view.versionSwitch()?.getAttribute("aria-checked"), "true")
})

test("failed versioning writes keep the prior state and confirmation available for retry", async (t) => {
  const view = await mountBucket(t)
  await view.click(view.versionSwitch())
  await view.click(view.button("Enable Versioning"))
  await act(async () => view.writes[0].result.reject(new Error("AccessDenied")))

  assert.ok(view.dialog())
  assert.equal(view.versionSwitch()?.getAttribute("aria-checked"), "false")
  assert.match(view.dialog()?.querySelector('[role="alert"]')?.textContent ?? "", /AccessDenied/)
  assert.equal(view.message.success.mock.callCount(), 0)

  await view.click(view.button("Enable Versioning"))
  assert.equal(view.writes.length, 2)
  await act(async () => view.writes[1].result.resolve())
  assert.equal(view.dialog(), null)
  assert.equal(view.versionSwitch()?.getAttribute("aria-checked"), "true")
})

test("suspending versioning requires confirmation and retains a distinct Suspended status", async (t) => {
  const view = await mountBucket(t, { status: "Enabled" })
  await view.click(view.versionSwitch())
  assert.equal(view.writes.length, 0)
  assert.match(view.dialog()?.textContent ?? "", /Suspend versioning for bucket test-bucket\?/)
  assert.doesNotMatch(view.dialog()?.textContent ?? "", /\{+bucket\}+/)
  assert.match(view.dialog()?.textContent ?? "", /existing version/i)
  await view.click(view.button("Suspend Versioning"))
  assert.equal(view.writes[0].status, "Suspended")
  await act(async () => view.writes[0].result.resolve())
  assert.match(view.container.querySelector('[data-setting="Versioning"]')?.textContent ?? "", /Suspended/)
})

test("a suspended bucket can only resume versioning after confirmation", async (t) => {
  const view = await mountBucket(t, { status: "Suspended" })
  assert.match(view.container.querySelector('[data-setting="Versioning"]')?.textContent ?? "", /Suspended/)
  await view.click(view.versionSwitch())
  assert.equal(view.writes.length, 0)
  await view.click(view.button("Enable Versioning"))
  assert.equal(view.writes[0].status, "Enabled")
  await act(async () => view.writes[0].result.resolve())
})

test("revoking versioning permission while confirmation is open prevents a write", async (t) => {
  const view = await mountBucket(t)
  await view.click(view.versionSwitch())
  await view.render({ canEdit: false })
  await view.click(view.button("Enable Versioning"))
  assert.equal(view.writes.length, 0)
})

test("Object Lock and failed versioning or lock reads block the versioning control", async (t) => {
  for (const options of [
    { status: "Enabled" as const, objectLock: true },
    { readError: "versioning" as const },
    { readError: "objectLock" as const },
    { canEdit: false },
  ]) {
    await t.test(JSON.stringify(options), async (scenario) => {
      const view = await mountBucket(scenario, options)
      const control = view.versionSwitch()
      assert.ok(!control || control.disabled)
      if (control) await view.click(control)
      assert.equal(view.dialog(), null)
      assert.equal(view.writes.length, 0)
    })
  }
})

test("loading does not offer versioning changes before a trusted response arrives", async (t) => {
  const response = Promise.withResolvers<void>()
  const view = await mountBucket(t, { pendingRead: response.promise })
  assert.equal(view.versionSwitch(), null)
  assert.equal(view.writes.length, 0)
  await act(async () => response.resolve())
  assert.ok(view.versionSwitch())
})

test("changing bucket or unmounting discards the previous confirmation without a write", async (t) => {
  const view = await mountBucket(t)
  await view.click(view.versionSwitch())
  assert.ok(view.dialog())
  await view.render({ bucketName: "other-bucket" })
  assert.equal(view.dialog(), null)
  await view.click(view.versionSwitch())
  assert.match(view.dialog()?.textContent ?? "", /Enable versioning for bucket other-bucket\?/)
  assert.doesNotMatch(view.dialog()?.textContent ?? "", /\{+bucket\}+/)
  await view.unmount()
  assert.equal(view.dialog(), null)
  assert.equal(view.writes.length, 0)
})

test("a read-only settings snapshot preserves readable values while denying unsafe legacy writes", async (t) => {
  const view = await mountBucket(t, {
    canEdit: true,
    readSettings: async (bucket) => ({
      ...bucketSettings(bucket, "all", {
        name: "buckets/" + bucket + "/settings",
        sections: {
          versioning: { state: "AVAILABLE", etag: '"v"' },
          tags: { state: "AVAILABLE", etag: '"tags"' },
          policy: { state: "NOT_CONFIGURED", etag: '"p"' },
          objectLock: { state: "PERMISSION_DENIED" },
          quota: { state: "UNAVAILABLE" },
        },
        versioning: "ENABLED",
        tags: [{ key: "fixture", value: "shown" }],
      }),
      versioningEtag: undefined,
    }),
  })
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
  assert.equal(view.api.getBucketPolicy.mock.callCount(), 0)
  assert.match(view.container.textContent, /Read-only settings/)
  assert.match(view.container.textContent, /fixture:shown/)
  assert.match(view.container.textContent, /Access Denied/)
  assert.match(view.container.querySelector('[data-setting="Versioning"]')?.textContent ?? "", /Enabled/)
  assert.equal(Boolean(view.versionSwitch()), false)
  assert.deepEqual(view.writes, [])
})

test("a failed settings projection never loads seven native defaults or enables a versioning write", async (t) => {
  const view = await mountBucket(t, {
    readSettings: async () => {
      throw Object.assign(new Error("denied"), { status: 403 })
    },
  })
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
  assert.equal(view.api.getBucketPolicy.mock.callCount(), 0)
  assert.equal(view.versionSwitch(), null)
  assert.match(view.container.textContent, /Access Denied/)
})

test("an unavailable quota projection blocks editing while the versioning control remains enabled", async (t) => {
  const view = await mountBucket(t, {
    canEditQuota: true,
    readSettings: async (bucket) =>
      bucketSettings(bucket, "all", {
        name: "buckets/" + bucket + "/settings",
        sections: {
          quota: { state: "UNAVAILABLE" },
          objectLock: { state: "NOT_CONFIGURED", etag: '"lock"' },
          versioning: { state: "AVAILABLE", etag: '"versioning"' },
        },
        versioning: "ENABLED",
      }),
  })
  const quota = view.container.querySelector('[data-setting="Bucket Quota"]')
  assert.match(quota?.textContent ?? "", /Unavailable/)
  assert.equal(Boolean(quota?.querySelector('[aria-label="Edit Bucket Quota"]')), false)
  assert.equal(view.versionSwitch()?.disabled, false)
})

test("a quota configuration editor can open after the full quota view denies access", async (t) => {
  const readQuotaConfig = t.mock.fn<AdminClient["getBucketQuotaConfig"]>(async () => ({
    quota: null,
    size: null,
    etag: '"quota"',
  }))
  const view = await mountBucket(t, {
    canEditQuota: true,
    readQuotaConfig,
    readSettings: async (bucket) =>
      bucketSettings(bucket, "all", {
        name: "buckets/" + bucket + "/settings",
        sections: { quota: { state: "PERMISSION_DENIED" } },
      }),
  })
  const quota = view.container.querySelector('[data-setting="Bucket Quota"]')
  assert.match(quota?.textContent ?? "", /Access Denied/)
  await view.editQuota()
  assert.deepEqual(
    readQuotaConfig.mock.calls.map(({ arguments: args }) => args),
    [["test-bucket"]],
  )
})

const configuredQuota: AdminClient["getBucketSettings"] = async (bucket) =>
  bucketSettings(bucket, "all", {
    name: "buckets/" + bucket + "/settings",
    sections: { quota: { state: "AVAILABLE", etag: '"original"' } },
    quota: {
      name: "buckets/" + bucket + "/quota",
      mode: "HARD",
      limitBytes: "4096",
      etag: '"original"',
      usageState: "UNKNOWN",
    },
  })

test("a read-only v5 quota projection starts one fresh legacy edit and checks the grant again on save", async (t) => {
  const projection = await configuredQuota("test-bucket", "all")
  assert.ok(projection?.view === "all")
  const readLegacyQuota = t.mock.fn(async () => ({ quota: 8192, size: null }))
  const view = await mountBucket(t, {
    quotaEditMode: "legacy",
    canEditQuota: true,
    projection: { ...projection, allowedActions: ["admin:SetBucketQuota"] },
    readLegacyQuota,
  })
  assert.equal(view.api.getBucketSettings.mock.callCount(), 0)
  assert.equal(readLegacyQuota.mock.callCount(), 0)
  assert.equal(view.checkCapability.mock.callCount(), 0)
  await view.editQuota()
  assert.equal(readLegacyQuota.mock.callCount(), 1)
  assert.equal(view.checkCapability.mock.callCount(), 1)
  const save = view.button("Save Quota")
  await act(async () => {
    save.click()
    save.click()
  })
  assert.equal(view.checkCapability.mock.callCount(), 2)
  assert.deepEqual(
    view.api.putBucketQuota.mock.calls.map(({ arguments: args }) => args),
    [["test-bucket", { quota: 8192, quota_type: "HARD" }]],
  )
  assert.equal(view.projection?.retry.mock.callCount(), 1)
})

test("a legacy quota read in flight cannot be duplicated or open a different bucket's editor", async (t) => {
  const read = Promise.withResolvers<{ quota: number; size: null }>()
  const readLegacyQuota = t.mock.fn(async () => read.promise)
  const view = await mountBucket(t, {
    canEditQuota: true,
    quotaEditMode: "legacy",
    readSettings: configuredQuota,
    readLegacyQuota,
  })
  const edit = [...view.container.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === "Edit Bucket Quota",
  )
  assert.ok(edit)
  await act(async () => {
    edit.click()
    edit.click()
  })
  assert.equal(readLegacyQuota.mock.callCount(), 1)
  await view.render({ bucketName: "next" })
  await act(async () => read.resolve({ quota: 8192, size: null }))
  assert.doesNotMatch(view.container.textContent, /Save Quota/)
  assert.equal(view.api.putBucketQuota.mock.callCount(), 0)
})

test("an individual v5 quota read does not replace the legacy editor's own read or grant", async (t) => {
  const readLegacyQuota = t.mock.fn(async () => ({ quota: 4096, size: null }))
  const view = await mountBucket(t, {
    canEditQuota: true,
    quotaEditMode: "legacy",
    readQuota: async () => ({ quota: 1024n, etag: '"display"', size: 20n }),
    readLegacyQuota,
  })
  assert.equal(view.api.getBucketQuota.mock.callCount(), 1)
  assert.equal(readLegacyQuota.mock.callCount(), 0)
  await view.editQuota()
  assert.equal(readLegacyQuota.mock.callCount(), 1)
  view.checkCapability.mock.mockImplementation(async () => false)
  await view.click(view.button("Save Quota"))
  assert.equal(view.api.putBucketQuota.mock.callCount(), 0)
  assert.equal(view.api.deleteBucketQuota.mock.callCount(), 0)
  assert.equal(view.api.getBucketQuota.mock.callCount(), 1)
  assert.equal(view.message.error.mock.callCount(), 1)
})

test("an unavailable or denied legacy quota snapshot cannot open a draft, and a changed offer blocks saving", async (t) => {
  for (const status of [403, 503, 200]) {
    await t.test(String(status), async (t) => {
      const readLegacyQuota = t.mock.fn(async () => {
        if (status !== 200) throw Object.assign(new Error("unavailable"), { status })
        return { quota: null, size: null }
      })
      const view = await mountBucket(t, {
        canEditQuota: true,
        quotaEditMode: "legacy",
        readSettings: configuredQuota,
        readLegacyQuota,
        supportsQuotaEdits: async () => true,
      })
      await view.editQuota()
      if (status === 200) await view.click(view.button("Save Quota"))
      else assert.doesNotMatch(view.container.textContent, /Save Quota/)
      assert.equal(view.message.error.mock.callCount(), 1)
      assert.equal(readLegacyQuota.mock.callCount(), 1)
      assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
      assert.equal(view.api.putBucketQuota.mock.callCount(), 0)
      assert.equal(view.api.deleteBucketQuota.mock.callCount(), 0)
    })
  }
})

test("an unavailable or unauthorized v5 quota never offers a legacy edit", async (t) => {
  const snapshot = await configuredQuota("test-bucket", "all")
  assert.ok(snapshot?.view === "all")
  for (const reason of ["read", "write", "discovery"]) {
    await t.test(reason, async (t) => {
      const readLegacyQuota = t.mock.fn(async () => ({ quota: 4096, size: null }))
      const view = await mountBucket(t, {
        canEditQuota: true,
        quotaEditMode: reason === "discovery" ? "unavailable" : "legacy",
        projection: {
          ...snapshot,
          ...(reason === "read" && { quota: { status: "rejected" as const, reason: { status: 403 } } }),
          allowedActions: reason === "write" ? [] : ["admin:SetBucketQuota"],
        },
        readLegacyQuota,
      })
      assert.equal(view.container.querySelector('[aria-label="Edit Bucket Quota"]'), null)
      assert.equal(view.checkCapability.mock.callCount(), 0)
      assert.equal(readLegacyQuota.mock.callCount(), 0)
    })
  }
})

test("a revoked quota edit is denied by the single conditional write without a follow-up read", async (t) => {
  const writeQuota = t.mock.fn<AdminClient["saveBucketQuota"]>(async () => {
    throw Object.assign(new Error("Access denied"), { status: 403 })
  })
  const readQuotaConfig = t.mock.fn<AdminClient["getBucketQuotaConfig"]>(async () => {
    throw new Error("unexpected quota read")
  })
  const view = await mountBucket(t, {
    canEditQuota: true,
    writeQuota,
    readQuotaConfig,
    readSettings: configuredQuota,
  })
  await view.editQuota()
  await view.click(view.button("Save Quota"))

  assert.deepEqual(
    writeQuota.mock.calls.map(({ arguments: args }) => args),
    [["test-bucket", '"original"', 4096n]],
  )
  assert.equal(view.message.success.mock.callCount(), 0)
  assert.equal(view.message.error.mock.callCount(), 1)
  assert.equal(view.checkCapability.mock.callCount(), 0)
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
  assert.equal(readQuotaConfig.mock.callCount(), 0)
})

async function mountQuotaRecovery(
  t: TestContext,
  after: "current" | "newer" | "unavailable" | "denied" | "reused" = "current",
) {
  const receipt = { quota: 4096n, size: null, etag: '"applied"' }
  const retry = t.mock.fn<UnconfirmedQuotaWrite["retry"]>(async () => {
    if (after === "reused")
      throw Object.assign(new Error("Request ID already used"), { status: 409, reason: "REQUEST_ID_REUSED" })
    if (after === "denied") throw Object.assign(new Error("Access denied"), { status: 403 })
    return { quota: receipt, reloadState: "INCOMPLETE" }
  })
  const writeQuota = t.mock.fn<AdminClient["saveBucketQuota"]>(async () => {
    throw new UnconfirmedQuotaWrite(new TypeError("connection lost"), retry)
  })
  let reads = 0
  const readQuotaConfig = t.mock.fn<AdminClient["getBucketQuotaConfig"]>(async () => {
    if (++reads === 1) return receipt
    if (after === "unavailable") throw new TypeError("offline")
    return after === "newer" ? { ...receipt, quota: 8193n, etag: '"v3"' } : receipt
  })
  const view = await mountBucket(t, {
    canEditQuota: true,
    readQuotaConfig,
    writeQuota,
    readSettings: configuredQuota,
  })
  await view.editQuota()
  await view.click(view.button("Save Quota"))
  assert.deepEqual(
    writeQuota.mock.calls.map(({ arguments: args }) => args),
    [["test-bucket", '"original"', 4096n]],
  )
  assert.equal(retry.mock.callCount(), 0)
  assert.equal(view.checkCapability.mock.callCount(), 0)
  assert.equal(readQuotaConfig.mock.callCount(), 1)
  assert.equal(view.message.success.mock.callCount(), 0)
  return { ...view, writeQuota, readQuotaConfig, retry }
}

test("only explicit quota recovery checks the original receipt and then refreshes CONFIG", async (t) => {
  const view = await mountQuotaRecovery(t)
  await view.click(view.button("Retry original request"))
  assert.equal(view.retry.mock.callCount(), 1)
  assert.equal(view.writeQuota.mock.callCount(), 1)
  assert.equal(view.readQuotaConfig.mock.callCount(), 2)
  assert.equal(view.message.success.mock.callCount(), 1)
  assert.match(view.container.textContent, /Reload on all nodes is still unconfirmed/)
})

test("a recovered quota receipt cannot overwrite a later v3 change", async (t) => {
  const view = await mountQuotaRecovery(t, "newer")
  await view.click(view.button("Retry original request"))
  assert.match(view.container.textContent, /8193 B/)
  assert.doesNotMatch(view.container.textContent, /Retry original request|Reload on all nodes/)
  assert.equal(view.button("Save Quota").disabled, true)
  assert.equal(view.message.success.mock.callCount(), 0)
  assert.equal(view.writeQuota.mock.callCount(), 1)
})

test("a confirmed quota write never supplies a stale value when the fresh read fails", async (t) => {
  const view = await mountQuotaRecovery(t, "unavailable")
  await view.click(view.button("Retry original request"))
  assert.match(view.container.textContent, /Unable to load this setting/)
  assert.doesNotMatch(view.container.textContent, /Retry original request|4096 B/)
  assert.equal(view.button("Save Quota").disabled, true)
  assert.equal(view.message.success.mock.callCount(), 0)
  assert.equal(view.retry.mock.callCount(), 1)
})

test("a quota request ID conflict must not replay another change", async (t) => {
  const view = await mountQuotaRecovery(t, "reused")
  await view.click(view.button("Retry original request"))
  assert.match(view.container.textContent, /This request ID was used for a different quota change/)
  assert.doesNotMatch(view.container.textContent, /Retry original request/)
  assert.equal(view.button("Save Quota").disabled, true)
  assert.equal(view.retry.mock.callCount(), 1)
  assert.equal(view.message.success.mock.callCount(), 0)
})

test("a denied quota replay retires the attempt and closing the dialog discards the action", async (t) => {
  const view = await mountQuotaRecovery(t, "denied")
  await view.click(view.button("Retry original request"))
  assert.doesNotMatch(view.container.textContent, /Retry original request/)
  assert.equal(view.message.success.mock.callCount(), 0)
  assert.equal(view.readQuotaConfig.mock.callCount(), 1)
  assert.equal(view.retry.mock.callCount(), 1)
  await view.click(view.button("Cancel"))
  await view.editQuota()
  assert.equal(view.button("Save Quota").disabled, false)
})

test("quota replay is not offered again on reopen or in another bucket", async (t) => {
  const view = await mountQuotaRecovery(t)
  assert.ok(view.button("Retry original request"))
  await view.click(view.button("Cancel"))
  await view.editQuota()
  assert.doesNotMatch(view.container.textContent, /Retry original request/)
  await view.render({ bucketName: "other-bucket" })
  assert.doesNotMatch(view.container.textContent, /Retry original request/)
  assert.equal(view.retry.mock.callCount(), 0)
})

test("a conflicting v5 confirmation reads only versioning and requires a new confirmation", async (t) => {
  const writeVersioning = t.mock.fn<AdminClient["saveBucketVersioning"]>(async () => {
    throw Object.assign(new Error("revision changed"), { status: 409, reason: "ETAG_MISMATCH" })
  })
  const readVersioning = t.mock.fn<AdminClient["getBucketVersioningSettings"]>(async () => ({
    state: "AVAILABLE",
    etag: '"changed"',
    versioning: { Status: "Enabled" },
  }))
  const view = await mountBucket(t, {
    readSettings: async (bucket) =>
      bucketSettings(bucket, "all", {
        name: "buckets/" + bucket + "/settings",
        sections: {
          versioning: { state: "NOT_CONFIGURED", etag: '"initial"' },
          objectLock: { state: "NOT_CONFIGURED", etag: '"unlocked"' },
        },
      }),
    readVersioning,
    writeVersioning,
  })
  await view.click(view.versionSwitch())
  const confirm = view.button("Enable Versioning")
  await view.click(confirm)

  assert.equal(view.checkCapability.mock.callCount(), 0)
  assert.equal(writeVersioning.mock.callCount(), 1)
  assert.deepEqual(writeVersioning.mock.calls[0]?.arguments.slice(0, 3), ["test-bucket", '"initial"', "ENABLED"])
  assert.equal(readVersioning.mock.callCount(), 1)
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
  assert.equal(view.writes.length, 0)
  assert.equal(view.versionSwitch()?.getAttribute("aria-checked"), "true")
  assert.match(view.dialog()?.querySelector('[role="alert"]')?.textContent ?? "", /Configuration changed/)
  assert.equal(confirm.disabled, true)
})

function snapshotWithActions(bucket: string, allowedActions?: string[]) {
  return bucketSettings(bucket, "all", {
    name: "buckets/" + bucket + "/settings",
    allowedActions,
    sections: {
      versioning: { state: "AVAILABLE", etag: '"v"' },
      cors: { state: "NOT_CONFIGURED", etag: '"cors"' },
      quota: { state: "PERMISSION_DENIED" },
    },
    versioning: "ENABLED",
  })
}

test("the full settings read supplies the controls and only opening migration loads its status", async (t) => {
  const view = await mountBucket(t, {
    canEdit: false,
    readSettings: async (bucket) =>
      snapshotWithActions(bucket, ["s3:PutBucketVersioning", "admin:GetBucketOnDemandMigration"]),
  })
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
  assert.equal(view.api.getBucketPolicy.mock.callCount(), 0)
  assert.equal(view.getStatus.mock.callCount(), 0)
  assert.equal(view.canCapability.mock.callCount(), 0)
  assert.equal(view.canAction.mock.callCount(), 0)
  assert.ok(view.versionSwitch())
  await view.click(view.button("View Details"))
  await view.render()
  assert.deepEqual(
    view.getStatus.mock.calls.map((call) => call.arguments),
    [["test-bucket"]],
  )
  assert.match(view.container.textContent, /Open migration settings/)
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
  assert.equal(view.canCapability.mock.callCount(), 0)
})

test("empty actions deny controls even with older grants and never carry over to another reader", async (t) => {
  const view = await mountBucket(t, {
    canEditQuota: true,
    canViewMigration: true,
    readSettings: async (bucket) =>
      snapshotWithActions(bucket, ["s3:PutBucketVersioning", "admin:GetBucketOnDemandMigration"]),
  })
  assert.ok(view.versionSwitch())
  await view.click(view.button("View Details"))
  const next = Promise.withResolvers<string[]>()
  view.api.getBucketSettings = t.mock.fn<AdminClient["getBucketSettings"]>(async (bucket) =>
    snapshotWithActions(bucket, await next.promise),
  )
  await view.render()
  assert.equal(view.versionSwitch(), null)
  assert.doesNotMatch(view.container.textContent, /Open migration settings/)
  await act(async () => next.resolve([]))
  assert.equal(view.versionSwitch(), null)
  assert.doesNotMatch(view.container.textContent, /On-demand migration/)
  assert.equal(view.container.querySelector('[aria-label="Edit Bucket Quota"]'), null)
  assert.equal(view.getStatus.mock.callCount(), 1)
  assert.equal(view.canCapability.mock.callCount(), 0)
  assert.equal(view.canAction.mock.callCount(), 0)
})

test("older settings without action hints still check migration permission only after a click", async (t) => {
  const view = await mountBucket(t, {
    canViewMigration: true,
    readSettings: async (bucket) => snapshotWithActions(bucket),
  })
  assert.ok(view.versionSwitch())
  const calls = () =>
    view.canCapability.mock.calls.filter((call) => call.arguments[0] === "bucket.onDemandMigration.view")
  assert.equal(calls().length, 0)
  assert.equal(view.getStatus.mock.callCount(), 0)
  await view.click(view.button("View Details"))
  assert.ok(calls().length > 0)
  assert.equal(view.getStatus.mock.callCount(), 1)
})

test("a write-only quota hint opens exactly one configuration read without a permission probe", async (t) => {
  const readQuotaConfig = t.mock.fn<AdminClient["getBucketQuotaConfig"]>(async () => ({
    quota: null,
    size: null,
    etag: '"new"',
  }))
  const view = await mountBucket(t, {
    canEditQuota: true,
    readQuotaConfig,
    readSettings: async (bucket) => snapshotWithActions(bucket, ["admin:SetBucketQuota", "future:OtherAction"]),
  })
  assert.equal(readQuotaConfig.mock.callCount(), 0)
  assert.equal(view.versionSwitch(), null)
  assert.doesNotMatch(view.container.textContent, /On-demand migration/)
  await view.editQuota()
  assert.equal(view.canCapability.mock.callCount(), 0)
  assert.equal(view.canAction.mock.callCount(), 0)
  assert.equal(view.checkCapability.mock.callCount(), 0)
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
  assert.equal(readQuotaConfig.mock.callCount(), 1)
})

test("malformed hints cannot enable edits or erase readable settings", async () => {
  for (const actions of [
    null,
    "admin:SetBucketQuota",
    ["admin:SetBucketQuota", 42],
    ["admin:SetBucketQuota", "admin:SetBucketQuota"],
  ]) {
    const result = snapshotWithActions("photos", actions as string[])
    assert.ok(result.view === "all")
    assert.deepEqual(result.allowedActions, [])
    assert.equal(result.versioning.status, "fulfilled")
  }
})

test("a failed settings response cannot turn a previously granted quota edit into an unconditional write", async (t) => {
  for (const status of [403, 503])
    await t.test(String(status), async (t) => {
      const readQuotaConfig = t.mock.fn<AdminClient["getBucketQuotaConfig"]>(async () => ({
        quota: null,
        size: null,
        etag: '"new"',
      }))
      const view = await mountBucket(t, {
        canEditQuota: true,
        readQuotaConfig,
        readSettings: async () => {
          throw Object.assign(new Error("unavailable"), { status })
        },
      })
      assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
      assert.equal(view.api.getBucketPolicy.mock.callCount(), 0)
      assert.equal(readQuotaConfig.mock.callCount(), 0)
      if (status === 403) {
        await view.editQuota()
        assert.equal(readQuotaConfig.mock.callCount(), 1)
        assert.ok(view.canCapability.mock.calls.some((call) => call.arguments[0] === "bucket.quota.edit"))
      } else assert.equal(view.container.querySelector('[aria-label="Edit Bucket Quota"]'), null)
      assert.equal(view.versionSwitch(), null)
    })
})

test("the settings panel consumes the route snapshot only for its original bucket and client", async (t) => {
  const projection = bucketSettings("test-bucket", "navigation", {
    name: "buckets/test-bucket/settings",
    sections: {
      policy: { state: "PERMISSION_DENIED" },
      tags: { state: "NOT_CONFIGURED", etag: '"tags"' },
      cors: { state: "PERMISSION_DENIED" },
      encryption: { state: "PERMISSION_DENIED" },
      versioning: { state: "AVAILABLE", etag: '"v"' },
      objectLock: { state: "NOT_CONFIGURED", etag: '"unlocked"' },
      quota: { state: "PERMISSION_DENIED" },
    },
    navigation: ["EVENTS"],
    allowedActions: ["s3:PutBucketVersioning"],
    versioning: "ENABLED",
  })
  assert.ok(projection.view === "all")
  const writeVersioning = t.mock.fn<AdminClient["saveBucketVersioning"]>(async () => ({
    state: "AVAILABLE",
    etag: '"updated"',
    versioning: { Status: "Suspended" },
  }))
  const view = await mountBucket(t, {
    projection,
    hasFetchedPolicy: false,
    checkAction: async () => false,
    writeVersioning,
    readSettings: async (bucket) => snapshotWithActions(bucket, []),
  })
  assert.ok(view.versionSwitch())
  assert.match(view.container.textContent, /Open Events/)
  assert.doesNotMatch(view.container.textContent, /Open Lifecycle|Open Bucket Replication|On-demand migration/)
  assert.equal(view.api.getBucketSettings.mock.callCount(), 0)
  assert.equal(view.canCapability.mock.callCount(), 0)
  await view.click(view.versionSwitch())
  await view.click(view.button("Suspend Versioning"))
  assert.equal(writeVersioning.mock.callCount(), 1)
  assert.equal(view.versionSwitch()?.getAttribute("aria-checked"), "false")
  view.api.getBucketPolicy = t.mock.fn(async () => null)
  await view.render()
  assert.equal(view.versionSwitch()?.getAttribute("aria-checked"), "false")
  assert.equal(view.api.getBucketSettings.mock.callCount(), 0)
  await view.render({ bucketName: "other", hasFetchedPolicy: true })
  assert.equal(view.versionSwitch(), null)
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
  view.api.getBucketSettings = t.mock.fn<AdminClient["getBucketSettings"]>(async (bucket) =>
    snapshotWithActions(bucket, []),
  )
  await view.render({ bucketName: "test-bucket" })
  assert.equal(view.versionSwitch(), null)
  assert.equal(view.api.getBucketSettings.mock.callCount(), 1)
})
