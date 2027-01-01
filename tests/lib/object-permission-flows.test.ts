import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window, type HTMLInputElement as TestInput } from "happy-dom"
import ts from "typescript"
import { capabilityCheckGroups, type ConsoleCapability } from "../../lib/permission-capabilities"
import type { PermissionResourceContext } from "../../lib/permission-resources"
import type { AdminClient } from "../../lib/admin-client"
import { inspection, versionPage } from "../../lib/admin-objects"

const mocksKey = Symbol.for("object-permission-flows")
type Props = {
  children?: React.ReactNode
  open?: boolean
  actions?: React.ReactNode
  onCheckedChange?: (checked: boolean) => void
} & React.HTMLAttributes<HTMLElement>
const passthrough = ({ children, actions }: Props) => React.createElement("div", null, actions, children)
const button = ({
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => {
  const { variant, size, ...attributes } = props
  void variant
  void size
  return React.createElement("button", attributes, children)
}
type Context = PermissionResourceContext
type Check = { capability: string; context: Context }
type Version = { Key: string; VersionId: string; IsLatest: boolean }
type Column = { id?: string; cell?: (props: { row: { original: Version } }) => React.ReactNode }

async function importComponent(path: string) {
  const source = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const rewritten = source.replace(
    /import\s+([\s\S]*?)\s+from\s+"([^"]+)";/g,
    (statement, bindings: string, specifier: string) => {
      if (specifier === "react" || specifier === "react/jsx-runtime" || specifier.startsWith("@aws-sdk/client-")) {
        return `import ${bindings} from "${import.meta.resolve(specifier)}";`
      }
      if (specifier.startsWith("@/lib/") && !/feedback|functions|clipboard|export-file/.test(specifier)) {
        const path = /\.(js|ts)$/.test(specifier) ? specifier.slice(2) : `${specifier.slice(2)}.ts`
        return `import ${bindings} from "${new URL(`../../${path}`, import.meta.url).href}";`
      }
      if (/^\w+$/.test(bindings.trim())) {
        const name = bindings.trim()
        return statement.replace(
          specifier,
          `data:text/javascript,${encodeURIComponent(`export default function ${name}(...args) { return globalThis[Symbol.for("object-permission-flows")]["${name}"]?.(...args) ?? null }`)}`,
        )
      }
      const exports = bindings
        .replace(/[{}]/g, "")
        .split(",")
        .filter((binding: string) => binding.trim())
        .map((binding: string) => {
          const name = binding
            .trim()
            .split(/\s+as\s+/)
            .pop()!
          return `export function ${name}(...args) { return globalThis[Symbol.for("object-permission-flows")]["${name}"]?.(...args) ?? null }`
        })
        .join("\n")
      return statement.replace(specifier, `data:text/javascript,${encodeURIComponent(exports)}`)
    },
  )
  return import(`data:text/javascript,${encodeURIComponent(rewritten)}`)
}

const { ObjectSummary } = await importComponent("../../components/object/summary.tsx")
const { ObjectVersions } = await importComponent("../../components/object/versions.tsx")
const { BucketNewForm } = await importComponent("../../components/buckets/new-form.tsx")
const { ObjectInfo } = await importComponent("../../components/object/info.tsx")
const { ObjectView } = await importComponent("../../components/object/view.tsx")
const { BrowserContent } = await importComponent("../../app/(dashboard)/browser/content.tsx")

async function mount(
  t: TestContext,
  component: typeof ObjectVersions,
  props: Record<string, unknown>,
  permits: (capability: string, context: Context) => boolean,
  options: {
    potential?: (capability: string, context: Context) => boolean
    tags?: { Key: string; Value: string }[]
    legalHold?: "ON" | "OFF"
    retentionDate?: string
    infoReadFailure?: boolean
    missing?: boolean
    inspect?: AdminClient["inspectObject"]
    history?: AdminClient["searchObjectVersions"]
    deletion?: AdminClient["getObjectDeletion"]
    isAdmin?: boolean
    isOwner?: boolean
    ownerPending?: boolean
    beforeCheck?: Promise<void>
    directoryMode?: "admin" | "failed"
    previewData?: Record<string, unknown>
  } = {},
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const checks: Check[] = []
  const mutations: unknown[] = []
  const downloads: unknown[] = []
  const urlRequests: unknown[] = []
  const errors: string[] = []
  let submitAllowed = true
  const tKey = (key: string) => key
  const versions: Version[] = [{ Key: "file.txt", VersionId: "old-version", IsLatest: false }]
  const api = {
    getObjectDeletion: options.deletion ?? (async () => undefined),
    objects: {
      download: async (_bucket: string, selector: unknown, intent: string) => {
        urlRequests.push([selector, intent])
        return { uri: "/rustfs/admin/media/objectDownloads/private", revision: "preview-generation" }
      },
    },
    downloadObject: async (...args: unknown[]) => {
      urlRequests.push(args)
      downloads.push(args)
    },
    updateProtection: async (key: string, change: unknown, revision?: string) =>
      mutations.push({ operation: "protection", args: [key, change, revision] }),
    inspectObject: t.mock.fn<AdminClient["inspectObject"]>(
      options.inspect ??
        (async (_bucket, selector) => {
          if (options.missing) throw Object.assign(new Error("Missing"), { status: 404 })
          if (options.infoReadFailure) throw Object.assign(new Error("Metadata unavailable"), { status: 403 })
          const rule = options.retentionDate
            ? { mode: "GOVERNANCE", retainUntilTime: options.retentionDate }
            : undefined
          return {
            metadata: { Key: selector.object, ContentLength: 1n },
            revision: "current",
            legalHold: { state: "AVAILABLE", data: options.legalHold !== "OFF" },
            retention: { state: rule ? "AVAILABLE" : "NOT_CONFIGURED", data: rule },
            tags: { state: "AVAILABLE", data: { values: options.tags ?? [] } },
          } as Awaited<ReturnType<AdminClient["inspectObject"]>>
        }),
    ),
    searchObjectVersions: t.mock.fn<AdminClient["searchObjectVersions"]>(
      options.history ??
        (async () =>
          ({ rows: versions, nextPageToken: undefined }) as Awaited<ReturnType<AdminClient["searchObjectVersions"]>>),
    ),
    listObjectVersions: t.mock.fn(async () => ({ Versions: versions })),
    headObject: t.mock.fn(async () => {
      if (options.missing) throw Object.assign(new Error("Missing"), { $metadata: { httpStatusCode: 404 } })
      if (options.infoReadFailure) throw new Error("Metadata unavailable")
      return { ContentLength: 1, ObjectLockLegalHoldStatus: options.legalHold ?? "ON" }
    }),
    deleteObject: async (...args: unknown[]) => mutations.push(args),
    restoreObjectVersion: async (...args: unknown[]) => mutations.push(args),
    createBucket: async (...args: unknown[]) => mutations.push(args),
    getBucketProvisioner: async () => async (body: { bucket: string }) => {
      if (!(await permissions.checkCapability("bucket.create", { bucket: body.bucket })))
        return { state: "FAILED", status: 403 }
      mutations.push([body])
      return { state: "SUCCEEDED" }
    },
    headBucket: t.mock.fn(async () => ({})),
    selectObjectEntries: async () => {
      if (options.directoryMode === "failed") throw new Error("Discovery failed")
      return options.directoryMode === "admin" ? async () => ({}) : undefined
    },
    getSignedUrl: async (...args: unknown[]) => {
      urlRequests.push(args)
      return "https://example.test/download"
    },
    getObjectInfo: t.mock.fn(async (key: string) => {
      if (options.infoReadFailure) throw new Error("Metadata unavailable")
      return { Key: key, ContentLength: 1, ObjectLockLegalHoldStatus: options.legalHold ?? "ON" }
    }),
    getObjectTags: t.mock.fn(async () => options.tags ?? []),
    getObjectRetention: t.mock.fn(async () => ({ Mode: "GOVERNANCE", RetainUntilDate: options.retentionDate })),
    getObjectLegalHold: t.mock.fn(async () => ({ Status: options.legalHold ?? "ON" })),
    putObjectTags: async (...args: unknown[]) => mutations.push({ operation: "tags", args }),
    setLegalHold: async (...args: unknown[]) => mutations.push({ operation: "legalHold", args }),
    putObjectRetention: async (...args: unknown[]) => mutations.push({ operation: "retention", args }),
  }
  const feedback = { error: (error: string) => errors.push(error), success() {}, warning() {} }
  let confirmation: (() => unknown) | undefined
  const dialog = {
    warning: ({ onPositiveClick }: { onPositiveClick: () => unknown }) => {
      confirmation = onPositiveClick
    },
  }
  const permissions = {
    isAdmin: options.isAdmin,
    isOwner: options.isOwner,
    hasResolvedOwner: !options.ownerPending,
    permissionServiceStatus: "supported",
    accountUnavailable: false,
    retryPermissions: t.mock.fn(),
    canCapability: permits,
    canAction: (action: string) => action === "s3:ListBucket" || action === "s3:GetBucketVersioning",
    hasPendingChecks: () => false,
    mayCapability: options.potential ?? permits,
    checkCapability: async (capability: string, context: Context = {}) => {
      checks.push({ capability, context })
      if (options.beforeCheck) await options.beforeCheck
      return submitAllowed && permits(capability, context)
    },
  }
  const controls = [
    "DialogBody",
    "DialogContent",
    "DialogFooter",
    "DialogHeader",
    "DialogTitle",
    "DialogDescription",
    "DialogSection",
    "Badge",
    "Spinner",
    "Field",
    "FieldContent",
    "FieldDescription",
    "FieldLabel",
    "Select",
    "SelectContent",
    "SelectItem",
    "SelectTrigger",
    "SelectValue",
    "RadioGroup",
    "RadioGroupItem",
    "Label",
    "DrawerContent",
    "DrawerHeader",
    "DrawerTitle",
    "DrawerDescription",
    "ItemContent",
    "Tabs",
    "TabsList",
    "TabsTrigger",
    "TabsContent",
    "Item",
    "ItemHeader",
    "ItemTitle",
    "Page",
    "PageHeader",
  ]
  const dialogContext = React.createContext<{ open: boolean; onOpenChange: (next: boolean) => void }>({
    open: false,
    onOpenChange: () => {},
  })
  const mocks = {
    ObjectSummary,
    DropdownMenu: passthrough,
    DropdownMenuContent: passthrough,
    DropdownMenuItem: button,

    ...Object.fromEntries(controls.map((name) => [name, passthrough])),
    Button: button,
    Dialog: ({ open = false, onOpenChange, children }: Props & { onOpenChange: (next: boolean) => void }) =>
      React.createElement(dialogContext.Provider, { value: { open, onOpenChange } }, children),
    DialogContent: function Content({ children }: Props) {
      return React.useContext(dialogContext).open ? passthrough({ children }) : null
    },
    DialogTrigger: function Trigger({ children }: Props) {
      const { onOpenChange } = React.useContext(dialogContext)
      return button({ children, onClick: () => onOpenChange(true) })
    },
    Drawer: ({ open, children }: Props) => (open ? passthrough({ children }) : null),
    Input: (attributes: React.InputHTMLAttributes<HTMLInputElement>) =>
      React.createElement("input", {
        ...attributes,
        onInput: (event) => attributes.onChange?.(event as unknown as React.ChangeEvent<HTMLInputElement>),
      }),
    Switch: ({ onCheckedChange, ...attributes }: Props & React.InputHTMLAttributes<HTMLInputElement>) =>
      React.createElement("input", {
        ...attributes,
        type: "checkbox",
        onChange: (event) => onCheckedChange?.(event.target.checked),
      }),
    DateTimePicker: ({
      value,
      disabled,
      onChange,
    }: {
      value: string
      disabled?: boolean
      onChange: (value: string) => void
    }) =>
      React.createElement("input", {
        name: "retention-date",
        value,
        disabled,
        onChange() {},
        onInput: (event) => onChange(event.currentTarget.value),
      }),
    useTranslation: () => ({ t: tKey, i18n: { resolvedLanguage: "en-US" } }),
    useMessage: () => feedback,
    useDialog: () => dialog,
    usePermissions: () => permissions,
    useCapabilityChecks() {},
    useObject: () => api,
    useAdmin: () => api,
    useKvDirectory: () => ({ names: new Set<string>() }),
    useBucket: () => api,
    useS3: () => ({}),
    useRouter: () => ({ push() {} }),
    useSearchParams: () => new URLSearchParams(),
    useTasks: () => [],
    BucketNavigation: () => null,
    ObjectPathLinks: () => null,
    ObjectInfo: () => null,
    ObjectUploadPicker: ({ show }: { show: boolean }) =>
      show ? React.createElement("div", { "data-picker": true }) : null,
    ObjectList: t.mock.fn(
      ({
        onPreview,
      }: {
        canUpload: boolean
        onRefresh: () => void
        refreshTrigger: number
        onUploadClick: () => Promise<void>
        onPreview: (value: unknown) => Promise<void>
        onOpenInfo: (bucket: string, key: string) => void
      }) =>
        React.createElement(
          "button",
          { onClick: () => onPreview({ key: "file.txt", data: options.previewData }) },
          "Open preview",
        ),
    ),
    ObjectPreviewModal: ({ show, onDownload }: { show?: boolean; onDownload?: () => unknown }) =>
      show && onDownload ? React.createElement("button", { onClick: onDownload }, "Preview download") : null,
    getSignedUrl: async () => "https://example.test/download",
    downloadUrl: (...args: unknown[]) => downloads.push(args),
    useDataTable: (table: { data: Version[]; columns: Column[] }) => ({ table }),
    DataTable: ({ table }: { table: { data: Version[]; columns: Column[] } }) =>
      React.createElement(
        "section",
        null,
        table.data.map((row) =>
          React.createElement(
            "div",
            { key: row.VersionId, "data-version-id": row.VersionId },
            table.columns.map((column, index) =>
              React.createElement("div", { key: column.id ?? index }, column.cell?.({ row: { original: row } })),
            ),
          ),
        ),
      ),
    useFormatBytes: () => (value: unknown) => String(value),
    formatDateTime: (value: unknown) => String(value),
    formatDateTimeWithOffset: (value: unknown) => String(value),
  }
  Reflect.set(globalThis, mocksKey, mocks)
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  const render = () => React.act(async () => root.render(React.createElement(component, props)))
  await render()
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  return {
    container,
    render,
    objectList: mocks.ObjectList.mock,
    permissions,
    checks,
    mutations,
    downloads,
    urlRequests,
    errors,
    headBucket: api.headBucket,
    api,
    denySubmission() {
      submitAllowed = false
    },
    findButton(label: string) {
      return Array.from(container.querySelectorAll("button")).find((element) => element.textContent === label)
    },
    async click(element: { click(): void } | undefined) {
      assert.ok(element)
      await React.act(async () => element.click())
    },
    async clickSelector(selector: string) {
      const element = container.querySelector(selector)
      assert.ok(element)
      await React.act(async () => (element as unknown as HTMLElement).click())
    },
    async confirm() {
      assert.ok(confirmation)
      await React.act(async () => {
        await confirmation!()
      })
    },
    async input(value: string, selector = "input") {
      const input = container.querySelector(selector)!
      const setter = Object.getOwnPropertyDescriptor(browser.HTMLInputElement.prototype, "value")!.set!
      await React.act(async () => {
        setter.call(input, value)
        input.dispatchEvent(new browser.Event("input", { bubbles: true }))
      })
    },
  }
}

const versionProps = {
  bucketName: "bucket",
  objectKey: "file.txt",
  visible: true,
  onClose() {},
  onPreview() {},
  onRefreshParent() {},
}

const infoProps = { bucketName: "bucket", objectKey: "file.txt", open: true, onOpenChange() {}, onPreview() {} }

function readPermissions(authTypes: string[]) {
  return (capability: string, context: Context) =>
    capabilityCheckGroups(capability as ConsoleCapability, context).every(({ checks }) =>
      checks.every(
        (check) =>
          check.action === "s3:ListBucketVersions" ||
          ((check.action === "s3:GetObject" || check.action === "s3:GetObjectVersion") &&
            authTypes.includes(check.context?.authType ?? "REST-HEADER")),
      ),
    )
}

test("query-only access cannot launch private streams or share links", async (t) => {
  const ui = await mount(t, ObjectInfo, infoProps, readPermissions(["REST-QUERY-STRING"]), { infoReadFailure: true })
  await ui.click(ui.findButton("Actions"))
  for (const label of ["Preview", "Download", "Share", "Generate and copy link"])
    assert.equal(ui.findButton(label), undefined)
  assert.deepEqual(ui.urlRequests, [])
})
test("header-only object access can use private preview and download without sharing", async (t) => {
  const ui = await mount(t, ObjectInfo, infoProps, readPermissions(["REST-HEADER"]))
  await ui.click(ui.findButton("Actions"))
  assert.ok(ui.findButton("Preview"))
  await ui.click(ui.findButton("Download"))
  assert.equal(ui.findButton("Share"), undefined)
  assert.deepEqual(ui.urlRequests, [["file.txt", "file.txt", undefined, "current"]])
})

for (const [name, component] of [
  ["drawer", ObjectInfo],
  ["page", ObjectView],
] as const) {
  test(`the ${name} hides sharing after a confirmed missing object`, async (t) => {
    const ui = await mount(t, component, infoProps, () => true, { missing: true })
    assert.equal(ui.api.inspectObject.mock.callCount(), 1)
    assert.equal(ui.api.headObject.mock.callCount(), 0)
    assert.equal(ui.findButton("Share"), undefined)
    assert.deepEqual(ui.urlRequests, [])
  })
  test(`the ${name} does not offer browser-normalized share links or presign on inspection`, async (t) => {
    const ui = await mount(t, component, { ...infoProps, objectKey: "a/./b.txt" }, () => true)
    assert.equal(ui.findButton("Share"), undefined)
    assert.equal(ui.api.inspectObject.mock.callCount(), 1)
    assert.equal(ui.api.headObject.mock.callCount(), 0)
    assert.equal(ui.api.getObjectInfo.mock.callCount(), 0)
    assert.deepEqual(ui.urlRequests, [])
  })
}

test("a historical share grant alone cannot enable external links", async (t) => {
  const ui = await mount(
    t,
    ObjectView,
    { bucketName: "bucket", objectKey: "file.txt" },
    (cap) => cap === "objects.share",
  )
  assert.equal(ui.findButton("Download"), undefined)
  assert.equal(ui.findButton("Share"), undefined)
  assert.deepEqual(ui.urlRequests, [])
  assert.deepEqual(ui.checks, [])
})

test("the object details page offers a signed download independently of metadata access", async (t) => {
  const ui = await mount(
    t,
    ObjectView,
    { bucketName: "bucket", objectKey: "file.txt" },
    readPermissions(["REST-HEADER"]),
    { infoReadFailure: true },
  )
  await ui.click(ui.findButton("Download"))
  assert.equal(ui.urlRequests.length, 1)
  assert.deepEqual(ui.checks.at(-1), {
    capability: "objects.download",
    context: { bucket: "bucket", objectKey: "file.txt" },
  })
  ui.denySubmission()
  await ui.click(ui.findButton("Download"))
  assert.equal(ui.urlRequests.length, 1)
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("refreshing permissions preserves the object list callback used by the open row menu", async (t) => {
  const ui = await mount(t, BrowserContent, { bucketName: "bucket" }, () => false, { directoryMode: "admin" })
  const before = ui.objectList.calls.at(-1)?.arguments[0].onOpenInfo
  assert.equal(typeof before, "function")
  const count = ui.objectList.callCount()
  await ui.render()
  assert.ok(ui.objectList.callCount() > count)
  assert.equal(ui.objectList.calls.at(-1)?.arguments[0].onOpenInfo, before)
})

test("a version preview rechecks both read types and its download retains the selected version", async (t) => {
  const ui = await mount(
    t,
    BrowserContent,
    { bucketName: "bucket" },
    readPermissions(["REST-HEADER", "REST-QUERY-STRING"]),
    { previewData: { Key: "file.txt", SelectedVersionId: "old-version", SignedUrl: "https://example.test/preview" } },
  )
  await ui.click(ui.findButton("Open preview"))
  assert.deepEqual(ui.checks.at(-1), {
    capability: "objects.version.preview",
    context: { bucket: "bucket", objectKey: "file.txt", versionId: "old-version" },
  })
  await ui.click(ui.findButton("Preview download"))
  assert.deepEqual(ui.urlRequests, [
    [{ object: "file.txt", versionId: "old-version", revision: undefined }, "PREVIEW"],
    ["file.txt", "file.txt", "old-version", "preview-generation"],
  ])
  assert.deepEqual(ui.checks.at(-1), {
    capability: "objects.version.download",
    context: { bucket: "bucket", objectKey: "file.txt", versionId: "old-version" },
  })
  ui.denySubmission()
  await ui.click(ui.findButton("Preview download"))
  assert.equal(ui.urlRequests.length, 2)
})

test("query-only access cannot open a preview requiring a metadata HEAD", async (t) => {
  const ui = await mount(t, BrowserContent, { bucketName: "bucket" }, readPermissions(["REST-QUERY-STRING"]))
  await ui.click(ui.findButton("Open preview"))
  assert.equal(ui.findButton("Preview download"), undefined)
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("conditional legal-hold permission uses the same requested status as the actual write", async (t) => {
  const ui = await mount(
    t,
    ObjectInfo,
    infoProps,
    (capability, context) => capability === "objects.legalHold.edit" && context.legalHoldStatus === "ON",
    {
      potential: (capability) => capability === "objects.legalHold.edit",
      legalHold: "OFF",
    },
  )
  await ui.click(ui.findButton("Actions"))
  const hold = ui.container.querySelector('input[type="checkbox"]')!
  assert.equal((hold as unknown as HTMLInputElement).disabled, false)
  await ui.clickSelector('input[type="checkbox"]')
  assert.deepEqual(ui.checks.at(-1), {
    capability: "objects.legalHold.edit",
    context: { bucket: "bucket", objectKey: "file.txt", legalHoldStatus: "ON" },
  })
  assert.deepEqual(ui.mutations, [
    { operation: "protection", args: ["file.txt", { legalHoldEnabled: true }, "current"] },
  ])
})

test("legal-hold writes use the selected object key even when reading its metadata is denied", async (t) => {
  const ui = await mount(
    t,
    ObjectInfo,
    infoProps,
    (capability, context) => capability === "objects.legalHold.edit" && context.legalHoldStatus === "ON",
    {
      potential: (capability) => capability === "objects.legalHold.edit",
      legalHold: "OFF",
      infoReadFailure: true,
    },
  )
  await ui.click(ui.findButton("Actions"))
  assert.equal(ui.container.querySelector('input[type="checkbox"]'), null)
  await ui.click(ui.findButton("Enable"))
  assert.deepEqual(ui.mutations, [
    { operation: "protection", args: ["file.txt", { legalHoldEnabled: true }, undefined] },
  ])
})

for (const tags of [
  [
    { Key: "existing", Value: "kept" },
    { Key: "empty", Value: "" },
  ],
  [{ Key: "last", Value: "value" }],
]) {
  test("unversioned tag sets without a write token cannot be replaced or cleared: " + tags.length, async (t) => {
    const ui = await mount(t, ObjectInfo, infoProps, () => true, { tags })
    await ui.click(ui.findButton("Actions"))
    assert.equal(ui.findButton("Set Tags"), undefined)
    assert.deepEqual(ui.mutations, [])
    assert.equal(ui.api.getObjectTags.mock.callCount(), 0)
  })
}

test("retention works with legal hold off and uses one identical date and mode for checking and writing", async (t) => {
  const date = "2099-01-02T03:04:05.000Z"
  const ui = await mount(
    t,
    ObjectInfo,
    infoProps,
    (capability, context) =>
      capability === "objects.retention.edit" &&
      context.retentionMode === "GOVERNANCE" &&
      context.retainUntilDate === date,
    {
      potential: (capability) => capability === "objects.retention.edit",
      legalHold: "OFF",
      retentionDate: date,
    },
  )
  assert.equal((ui.container.querySelector('input[type="checkbox"]') as unknown as HTMLInputElement).checked, false)
  await ui.click(ui.findButton("Actions"))
  await ui.click(ui.findButton("Retention"))
  await ui.input(date, '[name="retention-date"]')
  await ui.click(ui.findButton("Confirm"))
  assert.deepEqual(ui.checks.at(-1), {
    capability: "objects.retention.edit",
    context: { bucket: "bucket", objectKey: "file.txt", retentionMode: "GOVERNANCE", retainUntilDate: date },
  })
  assert.deepEqual(ui.mutations, [
    {
      operation: "protection",
      args: ["file.txt", { retention: { mode: "GOVERNANCE", retainUntilTime: date } }, "current"],
    },
  ])
})

test("resetting retention checks explicit absence of a date instead of the existing retention date", async (t) => {
  const ui = await mount(
    t,
    ObjectInfo,
    infoProps,
    (capability, context) =>
      capability === "objects.retention.edit" &&
      context.retentionMode === "GOVERNANCE" &&
      context.retainUntilDate === undefined,
    {
      potential: (capability) => capability === "objects.retention.edit",
      legalHold: "OFF",
      retentionDate: "2099-01-02T03:04:05.000Z",
    },
  )
  await ui.click(ui.findButton("Actions"))
  await ui.click(ui.findButton("Retention"))
  await ui.click(ui.findButton("Reset"))
  assert.deepEqual(ui.checks.at(-1), {
    capability: "objects.retention.edit",
    context: { bucket: "bucket", objectKey: "file.txt", retentionMode: "GOVERNANCE" },
  })
  assert.deepEqual(ui.mutations, [{ operation: "protection", args: ["file.txt", { clearRetention: true }, "current"] }])
})

test("a possible conditional grant cannot write when the completed legal-hold facts are denied", async (t) => {
  const ui = await mount(t, ObjectInfo, infoProps, () => false, {
    potential: (capability) => capability === "objects.legalHold.edit",
    legalHold: "OFF",
  })
  await ui.click(ui.findButton("Actions"))
  await ui.clickSelector('input[type="checkbox"]')
  assert.deepEqual(ui.mutations, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("objects without retention permission offer no retention control even when legal hold is on", async (t) => {
  const ui = await mount(t, ObjectInfo, infoProps, () => false, { legalHold: "ON" })
  assert.equal(ui.findButton("Retention"), undefined)
})

test("historical version buttons use version permissions without requiring ordinary object grants", async (t) => {
  const ui = await mount(t, ObjectVersions, versionProps, (capability) =>
    ["objects.version.list", "objects.version.download", "objects.version.delete", "objects.version.preview"].includes(
      capability,
    ),
  )
  await ui.click(ui.findButton("Actions"))
  assert.ok(ui.findButton("Download"))
  assert.ok(ui.findButton("Delete"))
  assert.ok(ui.findButton("Preview"))
  assert.equal(ui.findButton("Restore"), undefined)
  await ui.click(ui.findButton("Download"))
  assert.deepEqual(ui.checks.at(-1), {
    capability: "objects.version.download",
    context: { bucket: "bucket", objectKey: "file.txt", versionId: "old-version" },
  })
  assert.equal(ui.downloads.length, 1)
})

test("ordinary object permissions do not expose historical version mutation or download controls", async (t) => {
  const ui = await mount(t, ObjectVersions, versionProps, (capability) =>
    ["objects.version.list", "objects.download", "objects.delete", "objects.preview"].includes(capability),
  )
  await ui.click(ui.findButton("Actions"))
  assert.equal(ui.findButton("Download"), undefined)
  assert.equal(ui.findButton("Delete"), undefined)
  assert.equal(ui.findButton("Preview"), undefined)
})

test("version deletion submits only the explicitly confirmed version and never retries a rejected job on S3", async (t) => {
  const submit = t.mock.fn(async () => {
    throw Object.assign(new Error("server message"), { status: 403 })
  })
  const ui = await mount(
    t,
    ObjectVersions,
    versionProps,
    (capability) => ["objects.version.list", "objects.version.delete"].includes(capability),
    { deletion: async () => submit },
  )
  await ui.click(ui.findButton("Actions"))
  await ui.click(ui.findButton("Delete"))
  assert.equal(submit.mock.callCount(), 1)
  assert.deepEqual(submit.mock.calls[0].arguments, [
    "bucket",
    {
      scope: "BATCH",
      items: [{ object: "file.txt", versionId: "old-version", revision: undefined }],
      allVersions: false,
      confirm: true,
    },
  ])
  assert.deepEqual(ui.mutations, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("version deletion rechecks permission before mutating after a dialog has been shown", async (t) => {
  const ui = await mount(t, ObjectVersions, versionProps, (capability) =>
    ["objects.version.list", "objects.version.delete"].includes(capability),
  )
  ui.denySubmission()
  await ui.click(ui.findButton("Actions"))
  await ui.click(ui.findButton("Delete"))
  assert.deepEqual(ui.mutations, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("a scoped bucket-creation grant checks the typed bucket name and handles a write denied during provisioning", async (t) => {
  const ui = await mount(
    t,
    BucketNewForm,
    { show: true, onShowChange() {}, onSuccess() {} },
    (capability, context) => capability === "bucket.create" && context.bucket === "alice-data",
  )
  await ui.input("alice-data")
  const create = ui.findButton("Create")!
  assert.equal(create.disabled, false)
  ui.denySubmission()
  await ui.click(create)
  assert.deepEqual(ui.checks.at(-1), { capability: "bucket.create", context: { bucket: "alice-data" } })
  assert.deepEqual(ui.mutations, [])
})

for (const allowed of [true, false]) {
  test("an admin directory defers upload permissions and checks before showing the picker: " + allowed, async (t) => {
    // No concrete object has been chosen yet. Only the scoped potential may allow the picker.
    const potential = t.mock.fn(() => allowed)
    const ui = await mount(t, BrowserContent, { bucketName: "bucket", keyPath: "nested/" }, () => false, {
      directoryMode: "admin",
      isAdmin: true,
      isOwner: true,
      potential,
    })
    const list = ui.objectList.calls.at(-1)!.arguments[0]
    assert.equal(list.canUpload, true)
    assert.equal(potential.mock.callCount(), 0)
    assert.equal(ui.container.querySelector("[data-picker]"), null)
    await React.act(async () => list.onUploadClick())
    assert.deepEqual(ui.checks, [{ capability: "objects.upload", context: { bucket: "bucket", prefix: "nested/" } }])
    assert.equal(!!ui.container.querySelector("[data-picker]"), allowed)
    if (!allowed) assert.equal(ui.objectList.calls.at(-1)!.arguments[0].canUpload, false)
    assert.deepEqual(ui.errors, allowed ? [] : ["Access Denied"])
  })
}

for (const scenario of ["owner", "iam", "legacy", "unavailable", "account", "denied"] as const) {
  test(
    "an explicit directory refresh rechecks the reader and retries necessary permissions: " + scenario,
    async (t) => {
      const ui = await mount(t, BrowserContent, { bucketName: "bucket" }, () => false, {
        directoryMode: scenario === "legacy" ? undefined : "admin",
        isAdmin: true,
        isOwner: scenario !== "iam",
      })
      const list = () => ui.objectList.calls.at(-1)!.arguments[0]
      if (scenario === "unavailable") ui.permissions.permissionServiceStatus = "unavailable"
      if (scenario === "account") ui.permissions.accountUnavailable = true
      if (scenario === "denied") await React.act(async () => list().onUploadClick())
      await ui.render()
      assert.equal(list().refreshTrigger, 0)
      await React.act(async () => list().onRefresh())
      assert.equal(list().refreshTrigger, scenario === "legacy" ? 0 : 1)
      assert.equal(
        ui.permissions.retryPermissions.mock.callCount(),
        scenario === "owner" || scenario === "legacy" ? 0 : 1,
      )
    },
  )
}

for (const change of ["bucket", "session"] as const) {
  test("a delayed upload grant cannot open a picker after changing " + change, async (t) => {
    let release!: () => void
    const beforeCheck = new Promise<void>((resolve) => {
      release = resolve
    })
    const props = { bucketName: "bucket", keyPath: "nested/" }
    const ui = await mount(t, BrowserContent, props, () => true, {
      directoryMode: "admin",
      isAdmin: true,
      isOwner: true,
      beforeCheck,
    })
    let pending!: Promise<void>
    await React.act(async () => {
      pending = ui.objectList.calls.at(-1)!.arguments[0].onUploadClick()
    })
    assert.equal(ui.objectList.calls.at(-1)!.arguments[0].canUpload, false)
    if (change === "session") ui.permissions.checkCapability = async () => false
    else props.bucketName = "other"
    await ui.render()
    await React.act(async () => {
      release()
      await pending
    })
    assert.equal(ui.container.querySelector("[data-picker]"), null)
    assert.deepEqual(ui.errors, [])
  })
}

test("an unresolved owner and an administrator without an upload grant have no enabled upload control", async (t) => {
  const ui = await mount(t, BrowserContent, { bucketName: "bucket" }, () => false, {
    directoryMode: "admin",
    isAdmin: true,
    ownerPending: true,
  })
  assert.equal(ui.objectList.calls.at(-1)!.arguments[0].canUpload, false)
  ui.permissions.hasResolvedOwner = true
  await ui.render()
  assert.equal(ui.objectList.calls.at(-1)!.arguments[0].canUpload, false)
})

for (const directoryMode of ["admin", undefined] as const) {
  test(
    "restricted directories keep the upload grant scoped to the current prefix: " + (directoryMode ?? "legacy"),
    async (t) => {
      const ui = await mount(t, BrowserContent, { bucketName: "bucket", keyPath: "nested/" }, () => false, {
        directoryMode,
        isAdmin: directoryMode === undefined,
      })
      assert.equal(ui.objectList.calls.at(-1)!.arguments[0].canUpload, false)
    },
  )
}

for (const directoryMode of ["admin", "failed", undefined] as const) {
  test("deep links never probe the data endpoint: " + (directoryMode ?? "legacy"), async (t) => {
    const ui = await mount(t, BrowserContent, { bucketName: "bucket", keyPath: "nested/" }, () => false, {
      directoryMode,
    })
    assert.equal(ui.headBucket.mock.callCount(), 0)
  })
}

const readOnlyInspection: AdminClient["inspectObject"] = async (_bucket, input) =>
  inspection(input, {
    ...input,
    revision: "versioned",
    metadata: { state: "AVAILABLE" },
    info: { sizeBytes: "9007199254740993", contentType: "text/plain" },
    tags: { state: "AVAILABLE", canEdit: false },
    tagSet: [{ key: "fixture", value: "visible" }],
    retention: { state: "PERMISSION_DENIED", canEdit: false },
    legalHold: { state: "UNAVAILABLE", canEdit: false },
  })

test("the detail drawer consumes one projection, defers permissions, and keeps projected tags read-only", async (t) => {
  const permits = t.mock.fn(() => true)
  const ui = await mount(t, ObjectInfo, infoProps, permits, { inspect: readOnlyInspection })
  assert.equal(ui.api.inspectObject.mock.callCount(), 1)
  assert.equal(permits.mock.callCount(), 0)
  for (const read of [
    ui.api.headObject,
    ui.api.getObjectInfo,
    ui.api.getObjectTags,
    ui.api.getObjectRetention,
    ui.api.getObjectLegalHold,
  ])
    assert.equal(read.mock.callCount(), 0)
  assert.match(ui.container.textContent, /9007199254740993/)
  assert.match(ui.container.textContent, /fixture:visible/)
  assert.match(ui.container.textContent, /Read-only/)
  assert.match(ui.container.textContent, /Access Denied/)
  assert.equal(ui.container.querySelector('input[type="checkbox"]'), null)
  await ui.click(ui.findButton("Actions"))
  assert.ok(ui.findButton("Versions"))
  assert.equal(ui.findButton("Set Tags"), undefined)
  assert.equal(ui.findButton("Retention"), undefined)
  assert.equal(ui.api.searchObjectVersions.mock.callCount(), 0)
  assert.deepEqual(ui.mutations, [])
})

test("editable inspected object tags send only the changed key and use the returned revision for clear", async (t) => {
  const writes: unknown[] = []
  const ui = await mount(t, ObjectInfo, infoProps, () => false, {
    inspect: async (_bucket, input) =>
      inspection(
        input,
        {
          ...input,
          revision: "object",
          metadata: { state: "AVAILABLE" },
          info: { sizeBytes: "0" },
          tags: { state: "AVAILABLE", etag: '"one"', canEdit: true },
          tagSet: [],
          retention: { state: "PERMISSION_DENIED" },
          legalHold: { state: "PERMISSION_DENIED" },
        },
        async (request) => {
          writes.push(request)
          return { ...input, etag: writes.length === 1 ? '"two"' : '"three"', tags: request.upsert ?? [] }
        },
      ),
  })
  await ui.click(ui.findButton("Actions"))
  await ui.click(ui.findButton("Set Tags"))
  await ui.input("kind", '[name="object-tag-key"]')
  await ui.input("private", '[name="object-tag-value"]')
  await ui.click(ui.findButton("Add"))
  assert.match(ui.container.textContent, /kind:private/)
  await ui.clickSelector('[aria-label="Delete Tag"]')
  await ui.confirm()
  assert.deepEqual(writes, [
    { object: "file.txt", revision: "object", etag: '"one"', upsert: [{ key: "kind", value: "private" }] },
    { object: "file.txt", revision: "object", etag: '"two"', remove: ["kind"] },
  ])
  assert.doesNotMatch(ui.container.textContent, /kind:private/)
  assert.deepEqual(ui.mutations, [])
  assert.deepEqual(ui.errors, [])
})

test("a conflicting object tag edit keeps the draft and never sends a full native tag set", async (t) => {
  let attempts = 0
  const ui = await mount(t, ObjectInfo, infoProps, () => true, {
    inspect: async (_bucket, input) =>
      inspection(
        input,
        {
          ...input,
          revision: "object",
          metadata: { state: "AVAILABLE" },
          info: { sizeBytes: "0" },
          tags: { state: "AVAILABLE", etag: '"one"', canEdit: true },
          tagSet: [{ key: "other", value: "kept" }],
          retention: { state: "PERMISSION_DENIED" },
          legalHold: { state: "PERMISSION_DENIED" },
        },
        async () => {
          attempts++
          throw Object.assign(new Error("stale"), { status: 409 })
        },
      ),
  })
  await ui.click(ui.findButton("Actions"))
  await ui.click(ui.findButton("Set Tags"))
  await ui.input("kind", '[name="object-tag-key"]')
  await ui.input("private", '[name="object-tag-value"]')
  await ui.click(ui.findButton("Add"))
  assert.equal(attempts, 1)
  assert.equal(ui.container.querySelector<TestInput>('[name="object-tag-value"]')?.value, "private")
  assert.match(ui.container.textContent, /other:kept/)
  assert.deepEqual(ui.mutations, [])
  assert.deepEqual(ui.errors, ["Configuration changed. Refresh and try again."])
})

test("a direct inspection needs no bucket enumeration and never overlays native metadata", async (t) => {
  const ui = await mount(
    t,
    ObjectView,
    { bucketName: "bucket", objectKey: "file.txt" },
    (cap) => cap === "objects.view",
    { inspect: readOnlyInspection },
  )
  assert.equal(ui.api.inspectObject.mock.callCount(), 1)
  assert.equal(ui.api.headObject.mock.callCount(), 0)
  assert.equal(ui.headBucket.mock.callCount(), 0)
  assert.match(ui.container.textContent, /9007199254740993/)
  assert.equal(ui.findButton("Download"), undefined)
})

test("a denied inspection cannot disclose native tags or unlock legacy controls", async (t) => {
  const ui = await mount(t, ObjectInfo, infoProps, () => true, {
    inspect: async () => {
      throw Object.assign(new Error("denied"), { status: 403 })
    },
  })
  assert.equal(ui.api.inspectObject.mock.callCount(), 1)
  assert.match(ui.container.textContent, /Access Denied/)
  assert.equal(ui.api.headObject.mock.callCount(), 0)
  assert.equal(ui.api.getObjectInfo.mock.callCount(), 0)
  assert.equal(ui.api.getObjectTags.mock.callCount(), 0)
  await ui.click(ui.findButton("Actions"))
  assert.equal(ui.findButton("Set Tags"), undefined)
  assert.ok(ui.findButton("Retention"))
  assert.equal(ui.container.querySelector('input[type="checkbox"]'), null)
  assert.ok(ui.findButton("Enable"))
  assert.ok(ui.findButton("Disable"))
})

const latest = {
  object: "file.txt",
  versionId: "v2",
  latest: true,
  deleteMarker: false,
  lastModified: "2026-01-01T00:00:00Z",
  sizeBytes: "9007199254740993",
}
const marker = { ...latest, versionId: "deleted", latest: false, deleteMarker: true, sizeBytes: undefined }
test("version history follows explicit user pagination and never previews or restores a delete marker", async (t) => {
  const permits = t.mock.fn(() => true)
  const ui = await mount(t, ObjectVersions, versionProps, permits, {
    history: async (_bucket, input) =>
      versionPage(
        input,
        input.pageToken
          ? { objectVersions: [{ ...latest, versionId: "null", latest: false, sizeBytes: "1" }] }
          : { objectVersions: [latest, marker], nextPageToken: "next" },
      ),
  })
  assert.equal(ui.api.searchObjectVersions.mock.callCount(), 1)
  assert.equal(ui.api.listObjectVersions.mock.callCount(), 0)
  assert.equal(ui.findButton("Preview"), undefined)
  assert.match(ui.container.textContent, /Delete Marker/)
  assert.match(ui.container.textContent, /9007199254740993/)
  const actions = Array.from(ui.container.querySelectorAll('[data-version-id="deleted"] button')).find(
    (button) => button.textContent === "Actions",
  )
  await ui.click(actions as unknown as HTMLButtonElement)
  assert.ok(ui.findButton("Delete"))
  assert.equal(ui.findButton("Preview"), undefined)
  assert.equal(ui.findButton("Restore"), undefined)
  await ui.click(ui.findButton("Load more"))
  assert.deepEqual(
    ui.api.searchObjectVersions.mock.calls.map((call) => call.arguments[1].pageToken),
    [undefined, "next"],
  )
  assert.equal(ui.findButton("Load more"), undefined)
  assert.equal(ui.container.querySelectorAll("[data-version-id]").length, 3)
  assert.match(ui.container.textContent, /9007199254740994/)
})

test("version continuation failures only restart on explicit refresh and never replay a cursor", async (t) => {
  const ui = await mount(t, ObjectVersions, versionProps, () => true, {
    history: async (_bucket, input) => {
      if (input.pageToken) throw Object.assign(new Error("Expired"), { status: 409 })
      return versionPage(input, { objectVersions: [latest], nextPageToken: "gone" })
    },
  })
  await ui.click(ui.findButton("Load more"))
  assert.equal(ui.api.searchObjectVersions.mock.callCount(), 2)
  assert.equal(ui.findButton("Load more"), undefined)
  assert.match(ui.container.textContent, /Failed to fetch versions/)
  await ui.click(ui.findButton("Refresh"))
  assert.deepEqual(
    ui.api.searchObjectVersions.mock.calls.map((call) => call.arguments[1].pageToken),
    [undefined, "gone", undefined],
  )
  assert.equal(ui.api.listObjectVersions.mock.callCount(), 0)
})

test("version history cannot issue requests without an exact-key listing grant", async (t) => {
  const ui = await mount(t, ObjectVersions, versionProps, () => false)
  assert.equal(ui.api.searchObjectVersions.mock.callCount(), 0)
  assert.equal(ui.api.listObjectVersions.mock.callCount(), 0)
})
