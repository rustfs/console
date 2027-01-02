import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window, type Element as HappyElement } from "happy-dom"
import ts from "typescript"
import { isForceCleanupTarget } from "../../lib/permission-capabilities"
import type { ObjectList as ObjectListComponent } from "../../components/object/list"
import type { TaskItem as TaskItemComponent } from "../../components/tasks/item"
import type { AnyTask } from "../../contexts/task-context"

type ObjectListProps = React.ComponentProps<typeof ObjectListComponent>
type FixtureProps = Omit<ObjectListProps, "reader"> & Partial<Pick<ObjectListProps, "reader">>
type UiProps = {
  children?: React.ReactNode
  render?: React.ReactElement<React.ButtonHTMLAttributes<HTMLButtonElement>>
  open?: boolean
  onOpenChange?: (open: boolean) => void
  actions?: React.ReactNode
} & React.ButtonHTMLAttributes<HTMLButtonElement>
type ObjectRow = { Key: string; type: "object" | "prefix" }
type MockTable = {
  data: ObjectRow[]
  columns: { id: string; cell?: (props: { row: { id: string; original: ObjectRow } }) => React.ReactNode }[]
  getColumn: () => { setFilterValue: () => void }
  resetRowSelection: () => void
}

const mocksKey = Symbol.for("force-cleanup-components")
const dialogContext = React.createContext<(open: boolean) => void>(() => {})
const menuContext = React.createContext({
  open: false,
  setOpen: (open: boolean) => {
    void open
  },
})
const passthrough = ({ children }: UiProps) => React.createElement("div", null, children)
const button = ({ children, render, actions, open, onOpenChange, ...props }: UiProps) => {
  void render
  void actions
  void open
  void onOpenChange
  const { variant, size, ...domProps } = props as typeof props & { variant?: string; size?: string }
  void variant
  void size
  return React.createElement("button", domProps, children)
}
const mocks: Record<string, unknown> = {
  Button: button,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) =>
    React.createElement("input", {
      ...props,
      onInput: (event) => props.onChange?.(event as unknown as React.ChangeEvent<HTMLInputElement>),
    }),
  SearchInput: ({ value, onChange }: { value: string; onChange: (value: string) => void }) =>
    React.createElement("input", {
      type: "search",
      value,
      onInput: (event) => onChange((event.target as HTMLInputElement).value),
    }),
  Link: ({ children }: UiProps) => React.createElement("a", null, children),
  AlertDialog: ({ open, children, onOpenChange }: UiProps) =>
    open
      ? React.createElement(
          dialogContext.Provider,
          { value: onOpenChange ?? (() => {}) },
          React.createElement("div", { role: "alertdialog" }, children),
        )
      : null,
  AlertDialogAction: button,
  AlertDialogCancel: function Cancel(props: UiProps) {
    const setOpen = React.useContext(dialogContext)
    return button({ ...props, onClick: () => setOpen(false) })
  },
  AlertDialogTitle: ({ children }: UiProps) => React.createElement("h2", null, children),
  Dialog: ({ open, children }: UiProps) => (open ? passthrough({ children }) : null),
  DropdownMenu: function Menu({ children, onOpenChange }: UiProps) {
    const [open, setOpen] = React.useState(false)
    return React.createElement(
      menuContext.Provider,
      {
        value: {
          open,
          setOpen: (next: boolean) => {
            setOpen(next)
            onOpenChange?.(next)
          },
        },
      },
      children,
    )
  },
  DropdownMenuTrigger: function Trigger({ render }: UiProps) {
    const { setOpen } = React.useContext(menuContext)
    return render ? React.cloneElement(render, { onClick: () => setOpen(true) }) : null
  },
  DropdownMenuContent: function Content({ children }: UiProps) {
    const { open } = React.useContext(menuContext)
    return open ? React.createElement("div", { role: "menu" }, children) : null
  },
  DropdownMenuItem: function Item(props: UiProps) {
    const { setOpen } = React.useContext(menuContext)
    return button({
      ...props,
      role: "menuitem",
      onClick: (event) => {
        props.onClick?.(event)
        setOpen(false)
      },
    })
  },
  Checkbox: ({
    checked,
    onCheckedChange,
    id,
  }: {
    checked: boolean
    onCheckedChange: (v: boolean) => void
    id: string
  }) =>
    React.createElement("input", { type: "checkbox", checked, id, onChange: (e) => onCheckedChange(e.target.checked) }),
  PageHeader: ({ children, actions }: UiProps) => React.createElement("header", null, actions, children),
  DataTable: ({ table, toolbar }: { table: MockTable; toolbar?: React.ReactNode }) =>
    React.createElement(
      "section",
      null,
      toolbar,
      table.data.map((row) =>
        React.createElement(
          "div",
          { key: row.Key, "data-object-key": row.Key },
          table.columns.map((column) =>
            React.createElement("div", { key: column.id }, column.cell?.({ row: { original: row, id: row.Key } })),
          ),
        ),
      ),
    ),
  useDataTable: (table: MockTable) => ({
    table: { ...table, getColumn: () => ({ setFilterValue() {} }), resetRowSelection() {} },
    selectedRowIds: [],
  }),
  useLocalStorage: (_key: string, initial: boolean) => React.useState(initial),
  useObjectListPagination() {},
  useFormatBytes: () => (bytes: number) => String(bytes),
  formatDateTime: (date: string) => date,
}
for (const name of [
  "AlertDialogContent",
  "AlertDialogDescription",
  "AlertDialogFooter",
  "AlertDialogHeader",
  "DialogContent",
  "DialogBody",
  "DialogDescription",
  "DialogFooter",
  "DialogHeader",
  "DialogTitle",
]) {
  mocks[name] = passthrough
}
Reflect.set(globalThis, mocksKey, mocks)

async function importComponent(relativePath: string) {
  const source = ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const testSource = source.replace(
    /import\s+([\s\S]*?)\s+from\s+"([^"]+)";/g,
    (statement, bindings: string, specifier: string) => {
      const realImport =
        specifier === "react" ||
        specifier === "react/jsx-runtime" ||
        (specifier.startsWith("@/lib/") && !specifier.includes("feedback"))
      if (realImport && specifier !== "@/lib/functions" && specifier !== "@/lib/object-media") {
        const url = specifier.startsWith("@/")
          ? new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href
          : import.meta.resolve(specifier)
        return `import ${bindings} from "${url}";`
      }
      if (specifier === "@/components/danger-button") return 'const DANGER_BUTTON_CLASS = "danger";'
      const names = bindings
        .replace(/[{}\s]/g, "")
        .split(",")
        .filter(Boolean)
      const exports = names
        .map((name) => {
          if (specifier === "@remixicon/react") return `export const ${name} = () => null;`
          const defaultExport = specifier === "next/link"
          const lookup = defaultExport ? "Link" : name
          const noop = lookup.startsWith("use") ? "undefined" : "null"
          return `const ${name} = (...args) => globalThis[Symbol.for("force-cleanup-components")]["${lookup}"]?.(...args) ?? ${noop}; export ${defaultExport ? `default ${name}` : `{ ${name} }`};`
        })
        .join("\n")
      return statement.replace(specifier, `data:text/javascript,${encodeURIComponent(exports)}`)
    },
  )
  return import(`data:text/javascript,${encodeURIComponent(testSource)}`)
}
const { ObjectList } = (await importComponent("../../components/object/list.tsx")) as {
  ObjectList: typeof ObjectListComponent
}
mocks.ObjectJobDialog = (await importComponent("../../components/object/job-dialog.tsx")).ObjectJobDialog
const { TaskItem } = (await importComponent("../../components/tasks/item.tsx")) as {
  TaskItem: typeof TaskItemComponent
}
const bucket = "test-bucket"
const fullKey = "parent/中文%2F+space /child/"
const consequences =
  "Permanently delete all objects, versions, delete markers, and residual files in this folder. This cannot be undone."

async function mount(
  t: TestContext,
  initialProps: FixtureProps,
  versioning: string = "Suspended",
  options: {
    selectedKeys?: string[]
    zip?: (input: unknown) => Promise<string>
    legacyPrefixes?: boolean
    deletion?: (bucket: string, input: unknown) => Promise<unknown>
    transfer?: (input: unknown) => Promise<unknown>
    extraFiles?: string[]
    kv?: boolean
    deniedKeys?: string[]
    allowRename?: boolean
    deniedTarget?: string
    allowAllVersions?: boolean
    bucketKind?: {
      bucketKind?: "general" | "directory" | "unknown"
      isDirectoryBucket?: boolean
      loading?: boolean
    }
    policy?: { isAdmin: boolean; hasFetchedPolicy: boolean; isLoading: boolean; canAction: (action: string) => boolean }
  } = {},
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const folders = [fullKey, "other/", "/", "///"]
  const folderTasks: unknown[][] = []
  const objectTasks: unknown[][] = []
  const mediaReads: unknown[] = []
  const errors: string[] = []
  const successes: string[] = []
  const renames: unknown[][] = []
  const preflights: string[] = []
  const prefetched: {
    capability: string
    context?: { bucket?: string; objectKey?: string; prefix?: string; authType?: string }
  }[][] = []
  let bucketKindReloads = 0
  let forceAllowed = true
  let submissionAllowed = true
  let versionDeletionAllowed = options.allowAllVersions === true
  const canCapability = (
    capability: string,
    target: { bucket?: string; objectKey?: string; targetObjectKey?: string },
  ) =>
    capability === "objects.forceCleanup"
      ? forceAllowed && isForceCleanupTarget(target)
      : capability === "objects.version.list" || capability === "objects.version.delete"
        ? versionDeletionAllowed
        : capability === "objects.rename"
          ? options.allowRename === true && target.targetObjectKey !== options.deniedTarget
          : capability === "objects.download"
            ? options.legacyPrefixes === true
            : capability === "objects.delete" && !options.deniedKeys?.includes(target.objectKey ?? "")
  const objectApi = {
    listObject: t.mock.fn(async () => ({
      CommonPrefixes: folders.map((Prefix) => ({ Prefix })),
      Contents: [
        { Key: "file.txt" },
        { Key: "literal-object/" },
        ...(options.extraFiles ?? []).map((Key) => ({ Key })),
      ],
    })),
    getSignedUrl: async () => "",
    renameObject: async (...args: unknown[]) => {
      renames.push(args)
    },
  }
  const admin = {
    getObjectZipDownload: async (prefixes?: boolean) => (prefixes && options.legacyPrefixes ? undefined : options.zip),
    objects: {},
    getObjectDeletion: async () =>
      options.deletion ??
      (async (target: string, body: unknown) => {
        if (!submissionAllowed) throw Object.assign(new Error("denied"), { status: 403 })
        const input = JSON.parse(JSON.stringify(body))
        if (input.scope === "PREFIX") folderTasks.push([target, input])
        else objectTasks.push([target, input])
        return { name: "operations/delete", state: "RUNNING" }
      }),
    getObjectTransfer: async () =>
      options.transfer ??
      (async (input: { destination: { object: string } }) => {
        if (input.destination.object === options.deniedTarget) throw Object.assign(new Error("denied"), { status: 403 })
        renames.push([input])
        return { name: "operations/move", state: "RUNNING" }
      }),
  }
  const legacyZip = t.mock.fn<(path: string, body: unknown) => Promise<never>>(async () => {
    throw new Error("offline")
  })
  const versioningApi = {
    getBucketVersioning: t.mock.fn(async () => {
      if (versioning === "unknown") return new Promise<never>(() => {})
      if (versioning === "denied") throw new Error("AccessDenied")
      return { Status: versioning }
    }),
  }
  const translate = (key: string) => key
  const tasks: never[] = []
  const feedback = {
    error: (error: string) => errors.push(error),
    success: (message: string) => successes.push(message),
    warning() {},
    loading: () => ({ destroy() {} }),
  }
  Object.assign(mocks, {
    useTranslation: () => ({ t: translate }),
    useMessage: () => feedback,
    useApi: () => ({ post: legacyZip }),
    saveMedia: async (_: unknown, ticket: unknown, filename: string) => mediaReads.push({ ticket, filename }),
    useAdmin: () => admin,
    useKvDirectory: () => ({ names: new Set(options.kv ? [bucket] : []) }),
    useObject: () => objectApi,
    useS3Location: () => ({ url: "https://objects.example.test/test-bucket" }),
    useBucket: () => versioningApi,
    useBucketKind: () => ({
      ...(options.bucketKind ?? { bucketKind: "general", isDirectoryBucket: false, loading: false }),
      reload: async () => {
        bucketKindReloads += 1
      },
    }),
    useS3ExpressSession: () => ({
      zonalClient: {
        renameObject: async (params: unknown) => {
          renames.push([params])
          return { $metadata: {} }
        },
        deleteObject: async () => undefined,
        deleteObjects: async () => undefined,
      },
    }),
    usePermissions: () => ({
      canAction: (action: string) => action === "s3:ListBucket" || action === "s3:GetBucketVersioning",
      ...options.policy,
      hasPendingChecks: () => false,
      canCapability,
      mayCapability: (capability: string, target: { bucket?: string; objectKey?: string }) =>
        capability === "objects.bulkDelete" ||
        (capability === "objects.rename" && options.allowRename === true) ||
        canCapability(capability, target),
      checkCapability: async (
        capability: string,
        target: { bucket?: string; objectKey?: string; targetObjectKey?: string },
      ) => {
        preflights.push(capability)
        return submissionAllowed && canCapability(capability, target)
      },
    }),
    useCapabilityChecks: (checks: (typeof prefetched)[number]) => {
      prefetched.push(checks)
    },
    useDataTable: (table: MockTable) => ({
      table: { ...table, getColumn: () => ({ setFilterValue() {} }), resetRowSelection() {} },
      selectedRowIds: options.selectedKeys ?? [],
    }),
    useAddDeleteKeys:
      () =>
      (...args: unknown[]) =>
        objectTasks.push(args),
    useAddDeleteFolder:
      () =>
      (...args: unknown[]) =>
        folderTasks.push(args),
    useTasks: () => tasks,
    useTaskManager: () => ({ cancelTask() {}, removeFinishedTask() {} }),
  })
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let props: ObjectListProps = {
    reader: async () => ({
      CommonPrefixes: folders.map((Prefix) => ({ Prefix })),
      Contents: ["file.txt", "literal-object/", ...(options.extraFiles ?? [])].map((Key) => ({
        Key,
        LastModified: "",
        Size: 1n,
        Deleted: false,
      })),
      NextContinuationToken: undefined,
      versioning: versioning === "denied" ? "PERMISSION_DENIED" : versioning === "unknown" ? "UNKNOWN" : "AVAILABLE",
      versioningEnabled: versioning === "Enabled",
    }),
    ...initialProps,
  }
  const render = async (changes: Partial<ObjectListProps> = {}) => {
    props = { ...props, ...changes }
    await React.act(async () => root.render(React.createElement(ObjectList, props)))
  }
  const click = async (element: HappyElement | null) => {
    assert.ok(element, "expected an interactive element")
    await React.act(async () => (element as unknown as HTMLButtonElement).click())
  }
  const findButton = (label: string, scope: HappyElement = container) =>
    Array.from(scope.querySelectorAll("button")).find((element) => element.textContent === label) ?? null
  const openMenu = async (key: string) => {
    const row = Array.from(container.querySelectorAll("[data-object-key]")).find(
      (element) => element.getAttribute("data-object-key") === key,
    )
    assert.ok(row, `expected row ${key}`)
    await click(row.querySelector("button[aria-label]"))
    return row
  }
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  await render()
  return {
    container,
    root,
    render,
    click,
    findButton,
    openMenu,
    folderTasks,
    objectTasks,
    mediaReads,
    errors,
    successes,
    renames,
    preflights,
    prefetched,
    get bucketKindReloads() {
      return bucketKindReloads
    },
    setBucketKind(bucketKind: NonNullable<typeof options.bucketKind>) {
      options.bucketKind = bucketKind
    },
    legacyZip,
    nativeList: objectApi.listObject,
    nativeVersioning: versioningApi.getBucketVersioning,
    async settle() {
      await React.act(async () => browser.happyDOM.waitUntilComplete())
    },
    denySubmission() {
      submissionAllowed = false
    },
    async input(element: HappyElement | null, value: string) {
      assert.ok(element)
      await React.act(async () => {
        ;(element as unknown as HTMLInputElement).value = value
        element.dispatchEvent(new browser.Event("input", { bubbles: true }))
      })
    },
    async denyForceCleanup() {
      forceAllowed = false
      await render()
    },
    async denyVersionDeletion() {
      versionDeletionAllowed = false
      await render()
    },
  }
}
const props: FixtureProps = { bucket, path: "", onOpenInfo() {}, onUploadClick() {}, onPreview() {} }

test("object rows prefetch no force cleanup or unused version-list operations", async (t) => {
  const ui = await mount(t, props, "Enabled")
  await ui.openMenu(fullKey)
  const checks = ui.prefetched.flat()
  assert.equal(
    checks.some(({ capability }) => capability === "objects.version.list"),
    false,
  )
  assert.equal(
    checks.some(
      ({ capability, context }) =>
        capability === "objects.forceCleanup" &&
        ["file.txt", "literal-object/", "/", "///"].includes(context?.objectKey ?? ""),
    ),
    false,
  )
  assert.equal(
    checks.some(({ capability }) => capability === "objects.forceCleanup"),
    false,
  )
  assert.ok(ui.findButton("Force Cleanup Folder"))
})

test("opening an all-version delete dialog requests selected version-list permissions on demand", async (t) => {
  const ui = await mount(t, props, "Enabled", { allowAllVersions: true })
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Delete", row))
  assert.ok(
    ui.prefetched
      .flat()
      .some(({ capability, context }) => capability === "objects.version.list" && context?.prefix === "file.txt"),
  )
  assert.ok(ui.container.querySelector("#object-list-delete-all-versions"))
})

test("negotiated ZIP submission skips row download checks and never falls back on rejection", async (t) => {
  const zip = t.mock.fn<(input: unknown) => Promise<string>>(async () => {
    throw Object.assign(new Error("denied"), { status: 403 })
  })
  const ui = await mount(
    t,
    {
      ...props,
      reader: async () => ({
        CommonPrefixes: [{ Prefix: "nested/" }],
        Contents: [{ Key: "file.txt", VersionId: "null", Size: 1n, LastModified: "", Deleted: false }],
        NextContinuationToken: undefined,
        versioning: "AVAILABLE",
        versioningEnabled: true,
      }),
    },
    "Enabled",
    { selectedKeys: ["file.txt", "nested/"], zip },
  )
  await ui.settle()
  assert.equal(
    ui.prefetched.flat().some((check) => check.capability === "objects.download"),
    false,
  )
  await ui.click(ui.findButton("Download"))
  assert.equal(zip.mock.callCount(), 1)
  assert.deepEqual(zip.mock.calls[0].arguments[0], {
    bucket,
    basePrefix: "",
    rows: [
      { Key: "nested/", type: "prefix", Size: 0, LastModified: "", deleted: false },
      { Key: "file.txt", VersionId: "null", type: "object", Size: 1n, LastModified: "", deleted: false },
    ],
  })
  assert.deepEqual(ui.errors, ["Access Denied"])
  assert.equal(ui.nativeList.mock.callCount(), 0)
})

for (const pinned of [true, false]) {
  test(
    "a prefix on a server with exact ZIP support only " +
      (pinned ? "cannot drop a version" : "cannot fall back to another protocol"),
    async (t) => {
      const zip = t.mock.fn(async () => "")
      const ui = await mount(
        t,
        {
          ...props,
          reader: async () => ({
            CommonPrefixes: [{ Prefix: "nested/" }],
            Contents: [
              { Key: "file.txt", ...(pinned ? { VersionId: "null" } : {}), Size: 1n, LastModified: "", Deleted: false },
            ],
            NextContinuationToken: undefined,
            versioning: "AVAILABLE",
            versioningEnabled: true,
          }),
        },
        "Enabled",
        { selectedKeys: ["file.txt", "nested/"], zip, legacyPrefixes: true },
      )
      await ui.settle()
      assert.equal(Boolean(ui.findButton("Download")), false)
      assert.equal(ui.legacyZip.mock.callCount(), 0)
      assert.equal(zip.mock.callCount(), 0)
    },
  )
}

test("issuing a ZIP ticket hands the transfer to the browser without reporting completion", async (t) => {
  const ticket = "/rustfs/admin/media/objectDownloads/zip-sample"
  const ui = await mount(t, props, "Enabled", { selectedKeys: ["file.txt"], zip: async () => ticket })
  await ui.click(ui.findButton("Download"))
  assert.deepEqual(ui.mediaReads, [{ ticket, filename: bucket + ".zip" }])
  assert.deepEqual(ui.successes, [])
  assert.deepEqual(ui.errors, [])
})

test("missing ZIP support does not start legacy download permission checks", async (t) => {
  const ui = await mount(t, props, "Enabled", { selectedKeys: ["file.txt", fullKey] })
  await ui.openMenu(fullKey)
  const checks = ui.prefetched.flat()
  assert.equal(
    checks.some(({ capability, context }) => capability === "objects.download" && context?.authType === "REST-HEADER"),
    false,
  )
  assert.ok(
    checks.some(({ capability, context }) => capability === "objects.bulkDelete" && context?.prefix === fullKey),
  )
})

test("bulk deletion is unavailable when any explicitly selected object is denied", async (t) => {
  const ui = await mount(t, props, "Suspended", {
    selectedKeys: ["file.txt", "literal-object/"],
    deniedKeys: ["file.txt"],
  })
  assert.equal(ui.findButton("Delete Selected"), null)
  assert.deepEqual(ui.objectTasks, [])
})

for (const versioning of ["unknown", "denied", "Suspended"]) {
  test(`row and bulk deletion can proceed when bucket versioning is ${versioning}`, async (t) => {
    const selectedKeys = ["file.txt", "literal-object/"]
    const ui = await mount(t, props, versioning, { selectedKeys, allowAllVersions: true })
    const row = await ui.openMenu("file.txt")
    for (const trigger of [ui.findButton("Delete", row), ui.findButton("Delete Selected")]) {
      await ui.click(trigger)
      const dialog = ui.container.querySelector('[role="alertdialog"]')
      assert.ok(dialog)
      assert.equal(dialog.querySelector("#object-list-delete-all-versions"), null)
      await ui.click(ui.findButton("Delete", dialog))
    }
    assert.deepEqual(ui.objectTasks, [
      [bucket, { scope: "BATCH", items: [{ object: "file.txt" }], allVersions: false, confirm: true }],
      [
        bucket,
        { scope: "BATCH", items: selectedKeys.map((object) => ({ object })), allVersions: false, confirm: true },
      ],
    ])
    assert.deepEqual(ui.folderTasks, [])
  })
}

test("an ordinary delete dialog rechecks permission before enqueueing its task", async (t) => {
  const ui = await mount(t, props, "unknown")
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Delete", row))
  ui.denySubmission()
  const dialog = ui.container.querySelector('[role="alertdialog"]')
  assert.ok(dialog)
  await ui.click(ui.findButton("Delete", dialog))
  assert.deepEqual(ui.objectTasks, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("an open ordinary delete dialog cannot target a changed bucket", async (t) => {
  const ui = await mount(t, props)
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Delete", row))
  await ui.render({ bucket: "different-bucket" })
  const confirm = ui.findButton("Delete", ui.container.querySelector('[role="alertdialog"]')!)!
  assert.equal((confirm as unknown as HTMLButtonElement).disabled, true)
  await ui.click(confirm)
  assert.deepEqual(ui.objectTasks, [])
})

test("ordinary delete permission alone does not expose deletion of all versions", async (t) => {
  const ui = await mount(t, props, "Enabled")
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Delete", row))
  assert.equal(ui.container.querySelector("#object-list-delete-all-versions"), null)
})

test("deletion in a versioned bucket only removes all versions when explicitly selected", async (t) => {
  const ui = await mount(t, props, "Enabled", { allowAllVersions: true })
  for (const deleteAllVersions of [false, true]) {
    const row = await ui.openMenu("file.txt")
    await ui.click(ui.findButton("Delete", row))
    const dialog = ui.container.querySelector('[role="alertdialog"]')
    assert.ok(dialog)
    const option = dialog.querySelector("#object-list-delete-all-versions")
    assert.ok(option)
    if (deleteAllVersions) await ui.click(option)
    await ui.click(ui.findButton("Delete", dialog))
  }
  assert.deepEqual(ui.objectTasks, [
    [bucket, { scope: "BATCH", items: [{ object: "file.txt" }], allVersions: false, confirm: true }],
    [bucket, { scope: "BATCH", items: [{ object: "file.txt" }], allVersions: true, confirm: true }],
  ])
})

test("losing all-version permission blocks a selected all-version deletion", async (t) => {
  const ui = await mount(t, props, "Enabled", { allowAllVersions: true })
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Delete", row))
  const dialog = ui.container.querySelector('[role="alertdialog"]')
  assert.ok(dialog)
  await ui.click(dialog.querySelector("#object-list-delete-all-versions"))
  await ui.denyVersionDeletion()
  await ui.click(ui.findButton("Delete", dialog))
  assert.deepEqual(ui.objectTasks, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("no object row builds an external data address, even for ordinary keys", async (t) => {
  const ui = await mount(t, props, "Enabled", { extraFiles: ["./unsafe.txt"] })
  assert.equal(ui.findButton("Copy object URL", await ui.openMenu("file.txt")), null)
  assert.equal(ui.findButton("Copy object URL", await ui.openMenu(fullKey)), null)
  assert.equal(ui.findButton("Copy object URL", await ui.openMenu("./unsafe.txt")), null)
})

test("renaming rechecks the real destination and creates no copy when that key is denied", async (t) => {
  const ui = await mount(t, props, "Suspended", { allowRename: true, deniedTarget: "protected.txt" })
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Rename", row))
  await ui.input(ui.container.querySelector('[name="object-rename-name"]'), "protected.txt")
  await ui.click(ui.findButton("Rename"))
  assert.deepEqual(ui.renames, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("cold directory-bucket navigation waits for HeadBucket and then uses directory rename routing", async (t) => {
  const ui = await mount(t, { ...props, isDirectoryBucket: false }, "Suspended", {
    allowRename: true,
    bucketKind: { bucketKind: "unknown", isDirectoryBucket: false, loading: true },
  })
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Rename", row))
  await ui.input(ui.container.querySelector('[name="object-rename-name"]'), "renamed.txt")
  const pendingConfirm = ui.findButton("Rename")
  assert.ok(pendingConfirm)
  assert.equal((pendingConfirm as unknown as HTMLButtonElement).disabled, true)
  await ui.click(pendingConfirm)
  assert.deepEqual(ui.renames, [], "pending bucket kind must not dispatch a rename")

  ui.setBucketKind({ bucketKind: "directory", isDirectoryBucket: true, loading: false })
  await ui.render()
  const directoryConfirm = ui.findButton("Rename")
  assert.ok(directoryConfirm)
  assert.equal((directoryConfirm as unknown as HTMLButtonElement).disabled, false)
  await ui.click(directoryConfirm)
  assert.equal(ui.renames.length, 1)
  const [params] = ui.renames[0] as [{ sourceKey: string; targetKey: string; overwrite?: boolean }]
  assert.equal(params.sourceKey, "file.txt")
  assert.equal(params.targetKey, "renamed.txt")
  assert.equal(params.overwrite, false)
})

test("failed HeadBucket leaves a cold directory bucket unknown and never runs the general rename fallback", async (t) => {
  const ui = await mount(t, { ...props, isDirectoryBucket: false }, "Suspended", {
    allowRename: true,
    bucketKind: { bucketKind: "unknown", isDirectoryBucket: false, loading: false },
  })
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Rename", row))
  await ui.input(ui.container.querySelector('[name="object-rename-name"]'), "renamed.txt")
  const confirm = ui.findButton("Rename")
  assert.ok(confirm)
  assert.equal((confirm as unknown as HTMLButtonElement).disabled, true)
  // Bypass the disabled attribute to verify the confirmation handler itself refuses the unknown bucket kind.
  ;(confirm as unknown as HTMLButtonElement).disabled = false
  await ui.click(confirm)
  assert.deepEqual(ui.renames, [])
})

test("Refresh and refreshTrigger reload bucket kind after a failed HeadBucket", async (t) => {
  const ui = await mount(t, { ...props, isDirectoryBucket: false }, "Suspended", {
    allowRename: true,
    bucketKind: { bucketKind: "unknown", isDirectoryBucket: false, loading: false },
  })
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Rename", row))
  await ui.input(ui.container.querySelector('[name="object-rename-name"]'), "renamed.txt")
  const confirm = () => ui.findButton("Rename")
  assert.equal((confirm() as unknown as HTMLButtonElement).disabled, true)

  const header = ui.container.querySelector("header")!
  await ui.click(ui.findButton("Refresh", header))
  assert.equal(ui.bucketKindReloads, 1)

  await ui.render({ refreshTrigger: 1 })
  assert.equal(ui.bucketKindReloads, 2)

  ui.setBucketKind({ bucketKind: "directory", isDirectoryBucket: true, loading: false })
  await ui.render()
  await ui.click(confirm())
  assert.equal(ui.renames.length, 1)
  const [params] = ui.renames[0] as [{ sourceKey: string; targetKey: string; overwrite?: boolean }]
  assert.equal(params.sourceKey, "file.txt")
  assert.equal(params.targetKey, "renamed.txt")
  assert.equal(params.overwrite, false)
})

const directoryPage = {
  CommonPrefixes: [],
  NextContinuationToken: undefined,
  Contents: [{ Key: "file.txt", Size: 6n, Deleted: false, LastModified: "" }],
  versioning: "PERMISSION_DENIED" as const,
  versioningEnabled: false,
}

for (const denied of [false, true]) {
  test(`Admin rename sends only the transfer and a necessary poll, denied=${denied}`, async (t) => {
    const reader = t.mock.fn(async () => directoryPage)
    const read = t.mock.fn(async () => ({ name: "operations/move", state: "SUCCEEDED" }))
    const transfer = t.mock.fn(async () => {
      if (denied) throw Object.assign(new Error("forbidden"), { status: 403 })
      return { name: "operations/move", state: "UNCONFIRMED", read }
    })
    const ui = await mount(t, { ...props, reader }, "Suspended", { allowRename: true, transfer })
    const row = await ui.openMenu("file.txt")
    await ui.click(ui.findButton("Rename", row))
    await ui.input(ui.container.querySelector('[name="object-rename-name"]'), "new.txt")
    await ui.click(ui.findButton("Rename"))
    if (!denied) await ui.click(ui.findButton("Refresh Status"))
    await ui.settle()
    assert.deepEqual(ui.preflights, [])
    assert.deepEqual(
      transfer.mock.calls.map((call) => call.arguments),
      [[{ mode: "MOVE", source: { bucket, object: "file.txt" }, destination: { bucket, object: "new.txt" } }]],
    )
    assert.equal(read.mock.callCount(), denied ? 0 : 1)
    assert.equal(reader.mock.callCount(), 1)
    assert.equal(ui.nativeList.mock.callCount(), 0)
    assert.deepEqual(ui.renames, [])
    assert.deepEqual(ui.errors, denied ? ["Access Denied"] : [])
    assert.deepEqual(ui.successes, denied ? [] : ["Object renamed"])
    assert.equal(!!ui.container.querySelector('[data-object-key="file.txt"]'), denied)
    assert.equal(!!ui.container.querySelector('[data-object-key="new.txt"]'), !denied)
  })
}

test("an Admin deletion updates only the confirmed rows until an explicit refresh", async (t) => {
  const reader = t.mock.fn(async () => directoryPage)
  const deletion = t.mock.fn(async () => ({ name: "operations/remove", state: "SUCCEEDED" }))
  const ui = await mount(t, { ...props, reader }, "Suspended", { deletion })
  const row = await ui.openMenu("file.txt")
  await ui.click(ui.findButton("Delete", row))
  await ui.click(ui.findButton("Delete", ui.container.querySelector('[role="alertdialog"]')!))
  await ui.settle()
  assert.deepEqual(ui.preflights, [])
  assert.equal(deletion.mock.callCount(), 1)
  assert.equal(reader.mock.callCount(), 1)
  assert.equal(ui.nativeList.mock.callCount(), 0)
  assert.equal(ui.container.querySelector('[data-object-key="file.txt"]'), null)
  await ui.click(ui.findButton("Refresh"))
  assert.equal(reader.mock.callCount(), 2)
  assert.ok(ui.container.querySelector('[data-object-key="file.txt"]'))
})

test("object refresh is available in the header and works without opening a menu", async (t) => {
  let refreshes = 0
  const ui = await mount(t, {
    ...props,
    onRefresh: () => {
      refreshes += 1
    },
  })
  const header = ui.container.querySelector("header")!
  await ui.click(ui.findButton("Refresh", header))
  assert.equal(refreshes, 1)
  assert.equal(header.querySelector('[aria-label="More actions"]'), null)
})

test("folder force cleanup confirms the exact bucket and prefix with irreversible consequences", async (t) => {
  const ui = await mount(t, props)
  const row = await ui.openMenu(fullKey)
  await ui.click(ui.findButton("Force Cleanup Folder", row))
  const dialog = ui.container.querySelector('[role="alertdialog"]')
  assert.ok(dialog)
  assert.equal(dialog.querySelector("bdi")?.textContent, `${bucket}/${fullKey}`)
  assert.ok(dialog.textContent?.includes(consequences))
  assert.equal(dialog.querySelector('input[type="checkbox"]'), null)
  await ui.click(ui.findButton("Force Cleanup Folder", dialog))
  assert.deepEqual(ui.folderTasks, [
    [bucket, { scope: "PREFIX", prefix: fullKey, confirm: true, allVersions: true, confirmForce: true }],
  ])
  assert.deepEqual(ui.objectTasks, [])
  assert.equal(ui.container.querySelector('[role="alertdialog"]'), null)
})

test("canceling folder force cleanup creates no delete task", async (t) => {
  const ui = await mount(t, props)
  const row = await ui.openMenu(fullKey)
  await ui.click(ui.findButton("Force Cleanup Folder", row))
  const dialog = ui.container.querySelector('[role="alertdialog"]')
  assert.ok(dialog)
  await ui.click(ui.findButton("Cancel", dialog))
  assert.deepEqual(ui.folderTasks, [])
  assert.equal(ui.container.querySelector('[role="alertdialog"]'), null)
})

test("files and bucket-root prefixes offer no force cleanup action", async (t) => {
  const ui = await mount(t, props)
  for (const key of ["file.txt", "literal-object/", "/", "///"]) {
    const row = await ui.openMenu(key)
    assert.equal(ui.findButton("Force Cleanup Folder", row), null, key)
  }
})

test("an account without force cleanup permission retains ordinary deletion only", async (t) => {
  const ui = await mount(t, props)
  await ui.denyForceCleanup()
  const row = await ui.openMenu(fullKey)
  assert.equal(ui.findButton("Force Cleanup Folder", row), null)
  assert.ok(ui.findButton("Delete", row))
})

for (const selectedKeys of [[fullKey], ["file.txt", fullKey]]) {
  test(
    "only explicit confirmation includes all versions for selected directories " + selectedKeys.length,
    async (t) => {
      const ui = await mount(t, props, "Enabled", { selectedKeys, allowAllVersions: true })
      await ui.click(ui.findButton("Delete Selected"))
      const dialog = ui.container.querySelector('[role="alertdialog"]')!
      const toggle = dialog.querySelector("#object-list-delete-all-versions")
      assert.ok(toggle)
      assert.deepEqual(ui.objectTasks, [])
      await ui.click(toggle)
      await ui.click(ui.findButton("Delete", dialog))
      assert.deepEqual(ui.objectTasks, [
        [
          bucket,
          {
            scope: "BATCH",
            items: selectedKeys.map((key) => (key === fullKey ? { prefix: key } : { object: key })),
            confirm: true,
            allVersions: true,
          },
        ],
      ])
      assert.deepEqual(ui.folderTasks, [])
    },
  )
}

test("a mixed batch matches every displayed selector without a second prefix job", async (t) => {
  const files = ["file.txt", "other+&%.txt"]
  const deletion = t.mock.fn(async () => ({ name: "operations/delete", state: "SUCCEEDED" }))
  const ui = await mount(t, props, "Enabled", {
    selectedKeys: [...files, fullKey, "other/"],
    extraFiles: files.slice(1),
    deletion,
    allowAllVersions: true,
  })
  await ui.click(ui.findButton("Delete Selected"))
  const dialog = ui.container.querySelector('[role="alertdialog"]')!
  assert.deepEqual(
    Array.from(dialog.querySelectorAll("bdi"), (el) => el.textContent),
    [...files, fullKey, "other/"],
  )
  await ui.click(ui.findButton("Delete", dialog))
  assert.deepEqual(
    deletion.mock.calls.map((x) => x.arguments),
    [
      [
        bucket,
        {
          scope: "BATCH",
          confirm: true,
          allVersions: false,
          items: [...files.map((object) => ({ object })), { prefix: fullKey }, { prefix: "other/" }],
        },
      ],
    ],
  )
  assert.deepEqual(ui.folderTasks, [])
  assert.deepEqual(ui.objectTasks, [])
})

test("a lost deletion reply is only refreshed and partial result pages never trigger the next selection", async (t) => {
  const next = t.mock.fn(async () => ({ items: [{ sequence: "2", item: { object: "other.txt" }, state: "SKIPPED" }] }))
  const results = t.mock.fn(async (filter?: "FAILED") =>
    filter === "FAILED"
      ? { filter, items: [] }
      : {
          items: [{ sequence: "1", item: { object: "file.txt" }, state: "SUCCEEDED" }],
          next,
        },
  )
  const read = t.mock.fn(async () => ({
    name: "operations/job",
    state: "PARTIAL",
    counts: { deleted: "1", failed: "0", skipped: "1" },
    results,
  }))
  const deletion = t.mock.fn(async () => ({ name: "operations/job", state: "UNCONFIRMED", read }))
  const ui = await mount(t, props, "Enabled", {
    selectedKeys: ["file.txt", "other.txt", fullKey],
    extraFiles: ["other.txt"],
    deletion,
  })
  await ui.click(ui.findButton("Delete Selected"))
  await ui.click(ui.findButton("Delete", ui.container.querySelector('[role="alertdialog"]')!))
  assert.match(ui.container.textContent ?? "", /without submitting it again/)
  assert.equal(read.mock.callCount(), 0)
  await ui.click(ui.findButton("Refresh Status"))
  assert.equal(read.mock.callCount(), 1)
  assert.match(ui.container.textContent ?? "", /Some objects were not deleted\./)
  assert.equal(results.mock.callCount(), 0)
  await ui.click(ui.findButton("Details"))
  await ui.click(ui.findButton("Next"))
  assert.equal(next.mock.callCount(), 1)
  assert.match(ui.container.textContent ?? "", /Skipped/)
  const filters = ui.container.querySelector('[role="group"][aria-label="Details"]')
  assert.ok(filters)
  await ui.click(ui.findButton("Failed Status", filters))
  assert.match(ui.container.textContent ?? "", /No results found/)
  assert.equal(ui.findButton("Next"), null)
  await ui.click(ui.findButton("Refresh", filters))
  await ui.click(ui.findButton("All", filters))
  assert.deepEqual(
    results.mock.calls.map((call) => call.arguments[0]),
    [undefined, "FAILED", "FAILED", undefined],
  )
  assert.equal(next.mock.callCount(), 1)
  assert.equal(read.mock.callCount(), 1)
  await ui.click(ui.findButton("Close"))
  assert.equal(deletion.mock.callCount(), 1)
  assert.equal(ui.container.querySelector('[role="alertdialog"]'), null)
  assert.deepEqual(ui.successes, [])
  assert.deepEqual(ui.folderTasks, [])
  assert.deepEqual(ui.objectTasks, [])
})

test("losing permission on a failed deletion page hides old rows and resumes only by refreshing the same filter", async (t) => {
  const next = t.mock.fn(async () => {
    throw Object.assign(new Error("private"), { status: 403 })
  })
  const results = t.mock.fn(async (filter?: "FAILED") => ({
    filter,
    items: [{ sequence: "1", item: { object: "retained.txt" }, state: "FAILED" }],
    next,
  }))
  const deletion = t.mock.fn(async () => ({ name: "operations/job", state: "PARTIAL", results }))
  const ui = await mount(t, props, "Enabled", { selectedKeys: ["file.txt"], deletion })
  await ui.click(ui.findButton("Delete Selected"))
  await ui.click(ui.findButton("Delete", ui.container.querySelector('[role="alertdialog"]')!))
  await ui.click(ui.findButton("Details"))
  const controls = ui.container.querySelector('[role="group"][aria-label="Details"]')
  assert.ok(controls)
  await ui.click(ui.findButton("Failed Status", controls))
  assert.match(ui.container.textContent ?? "", /retained\.txt/)
  await ui.click(ui.findButton("Next"))
  assert.equal(ui.container.querySelector('[role="alert"]')?.textContent, "Access Denied")
  assert.doesNotMatch(ui.container.textContent ?? "", /retained\.txt|private|No results found/)
  assert.equal(ui.findButton("Next"), null)
  await ui.click(ui.findButton("Refresh", controls))
  assert.match(ui.container.textContent ?? "", /retained\.txt/)
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
  assert.deepEqual(
    results.mock.calls.map((call) => call.arguments[0]),
    [undefined, "FAILED", "FAILED"],
  )
  assert.equal(next.mock.callCount(), 1)
  assert.equal(deletion.mock.callCount(), 1)
})

test("the ordinary deletion confirmation never converts a literal object with a trailing slash to a prefix", async (t) => {
  const deletion = t.mock.fn(async () => ({ name: "operations/file-job", state: "SUCCEEDED" }))
  const ui = await mount(t, props, "Enabled", { selectedKeys: ["literal-object/"], deletion })
  await ui.click(ui.findButton("Delete Selected"))
  await ui.click(ui.findButton("Delete", ui.container.querySelector('[role="alertdialog"]')!))
  assert.deepEqual(deletion.mock.calls[0].arguments, [
    bucket,
    { scope: "BATCH", items: [{ object: "literal-object/" }], allVersions: false, confirm: true },
  ])
  assert.deepEqual(ui.folderTasks, [])
  assert.deepEqual(ui.objectTasks, [])
})

test("a confirmed KV bucket cannot start an ordinary deletion", async (t) => {
  const deletion = t.mock.fn(async () => ({ name: "operations/job", state: "SUCCEEDED" }))
  const ui = await mount(t, props, "Enabled", { selectedKeys: ["file.txt"], deletion, kv: true })
  await ui.click(ui.findButton("Delete Selected"))
  await ui.click(ui.findButton("Delete", ui.container.querySelector('[role="alertdialog"]')!))
  assert.equal(deletion.mock.callCount(), 0)
  assert.deepEqual(ui.objectTasks, [])
})

test("ordinary folder deletion does not opt into force cleanup", async (t) => {
  const ui = await mount(t, props, "unknown")
  const row = await ui.openMenu(fullKey)
  await ui.click(ui.findButton("Delete", row))
  const dialog = ui.container.querySelector('[role="alertdialog"]')
  assert.ok(dialog)
  await ui.click(ui.findButton("Delete", dialog))
  assert.deepEqual(ui.folderTasks, [])
  assert.deepEqual(ui.objectTasks, [
    [bucket, { scope: "BATCH", items: [{ prefix: fullKey }], allVersions: false, confirm: true }],
  ])
})

for (const versioning of ["unknown", "Enabled", "Suspended"]) {
  test(`force cleanup remains independent when versioning is ${versioning}`, async (t) => {
    const ui = await mount(t, props, versioning)
    const row = await ui.openMenu(fullKey)
    const menuItem = ui.findButton("Force Cleanup Folder", row)
    assert.ok(menuItem)
    assert.equal((menuItem as unknown as HTMLButtonElement).disabled, false)
    await ui.click(menuItem)
    const dialog = ui.container.querySelector('[role="alertdialog"]')
    assert.ok(dialog)
    const confirm = ui.findButton("Force Cleanup Folder", dialog)
    assert.ok(confirm)
    assert.equal((confirm as unknown as HTMLButtonElement).disabled, false)
    await ui.click(confirm)
    assert.deepEqual(ui.folderTasks, [
      [bucket, { scope: "PREFIX", prefix: fullKey, confirm: true, allVersions: true, confirmForce: true }],
    ])
  })
}

for (const change of ["permission", "bucket"] as const) {
  test(`an open force cleanup dialog cannot submit after its ${change} changes`, async (t) => {
    const ui = await mount(t, props)
    const row = await ui.openMenu(fullKey)
    await ui.click(ui.findButton("Force Cleanup Folder", row))
    if (change === "permission") await ui.denyForceCleanup()
    else await ui.render({ bucket: "different-bucket" })
    const dialog = ui.container.querySelector('[role="alertdialog"]')
    assert.ok(dialog)
    assert.equal(dialog.querySelector("bdi")?.textContent, `${bucket}/${fullKey}`)
    const confirm = ui.findButton("Force Cleanup Folder", dialog)
    assert.ok(confirm)
    assert.equal((confirm as unknown as HTMLButtonElement).disabled, true)
    await ui.click(confirm)
    assert.deepEqual(ui.folderTasks, [])
  })
}

test("failed cleanup tasks retain the backend failure in a visible alert", async (t) => {
  const ui = await mount(t, props)
  const error = "InvalidRequest: Object Lock is configured for this bucket"
  const task: AnyTask = {
    kind: "upload",
    file: new File(["x"], "item"),
    createRequestId: "upload-1",
    key: fullKey,
    id: "cleanup-1",
    bucketName: bucket,
    status: "failed",
    progress: 0,
    displayName: fullKey,
    actionLabel: "Force Cleanup Folder",
    error,
  }
  await React.act(async () => ui.root.render(React.createElement(TaskItem, { task })))
  assert.equal(ui.container.querySelector('[role="alert"]')?.textContent, error)
  assert.ok(ui.container.textContent.includes("Force Cleanup Folder · failed"))
})

test("successful tasks do not display stale backend errors", async (t) => {
  const ui = await mount(t, props)
  const task: AnyTask = {
    kind: "upload",
    file: new File(["x"], "item"),
    createRequestId: "upload-1",
    key: fullKey,
    id: "cleanup-1",
    bucketName: bucket,
    status: "completed",
    progress: 100,
    displayName: fullKey,
    actionLabel: "Force Cleanup Folder",
    error: "old failure",
  }
  await React.act(async () => ui.root.render(React.createElement(TaskItem, { task })))
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
})

test("an Admin directory never preloads row actions and lets the reader continue after an empty filtered page", async (t) => {
  const pages: Array<string | undefined> = []
  const ui = await mount(t, {
    ...props,
    reader: async (query) => {
      pages.push(query.pageToken)
      assert.equal(query.pageSize, 500)
      return {
        CommonPrefixes: [],
        Contents: query.pageToken ? [{ Key: "item", Size: 0n, Deleted: false, LastModified: "" }] : [],
        NextContinuationToken: query.pageToken ? undefined : "page-2",
        versioning: "PERMISSION_DENIED",
        versioningEnabled: false,
      }
    },
  })
  await ui.settle()
  assert.deepEqual(pages, [undefined])
  await ui.click(ui.findButton("Load next objects"))
  await ui.settle()
  assert.deepEqual(pages, [undefined, "page-2"])
  assert.deepEqual(ui.prefetched.flat(), [])
  assert.equal(ui.nativeList.mock.callCount(), 0)
  assert.equal(ui.nativeVersioning.mock.callCount(), 0)
  await ui.openMenu("item")
  assert.ok(ui.findButton("Delete"))
})

test("a rejected Admin continuation drops its cursor without retrying or replaying a native request", async (t) => {
  const pages: Array<string | undefined> = []
  const ui = await mount(t, {
    ...props,
    reader: async (query) => {
      pages.push(query.pageToken)
      if (query.pageToken) throw Object.assign(new Error("Expired cursor"), { status: 409 })
      return {
        CommonPrefixes: [],
        Contents: [{ Key: "item", Size: 20n, Deleted: false, LastModified: "" }],
        NextContinuationToken: "expired",
        versioning: "NOT_CONFIGURED",
        versioningEnabled: false,
      }
    },
  })
  await ui.settle()
  await ui.click(ui.findButton("Load next objects"))
  await ui.settle()
  assert.deepEqual(pages, [undefined, "expired"])
  assert.ok(ui.container.querySelector('[data-object-key="item"]'))
  assert.equal(ui.findButton("Retry"), null)
  assert.equal(ui.nativeList.mock.callCount(), 0)
  await ui.click(ui.findButton("Refresh"))
  assert.deepEqual(pages, [undefined, "expired", undefined])
})

test("an Admin search is scoped to its directory before changing prefixes", async (t) => {
  const requests: Array<[string, string | undefined]> = []
  const ui = await mount(t, {
    ...props,
    reader: async (query) => {
      requests.push([query.prefix, query.search])
      return {
        CommonPrefixes: [],
        Contents: [],
        NextContinuationToken: undefined,
        versioning: "UNKNOWN",
        versioningEnabled: false,
      }
    },
  })
  await ui.input(ui.container.querySelector('[type="search"]'), "exact")
  await ui.settle()
  await ui.render({ path: "next/" })
  await ui.settle()
  assert.deepEqual(requests, [
    ["", ""],
    ["", "exact"],
    ["next/", ""],
  ])
})

test("an admin directory uses one authoritative read and clears rows when the policy is refreshed", async (t) => {
  let allowed = true
  const reader = t.mock.fn(async () => {
    if (!allowed) throw Object.assign(new Error("denied"), { status: 403 })
    return directoryPage
  })
  const policy = { isAdmin: true, hasFetchedPolicy: false, isLoading: true, canAction: t.mock.fn(() => true) }
  const ui = await mount(t, { ...props, reader: null }, "Suspended", { policy })
  await ui.render({ reader })
  assert.ok(ui.container.querySelector('[data-object-key="file.txt"]'))
  policy.hasFetchedPolicy = true
  policy.isLoading = false
  await ui.render()
  assert.equal(reader.mock.callCount(), 1)
  assert.equal(policy.canAction.mock.callCount(), 0)
  policy.isLoading = true
  await ui.render()
  assert.equal(ui.container.querySelector('[data-object-key="file.txt"]'), null)
  allowed = false
  policy.isLoading = false
  await ui.render()
  assert.equal(reader.mock.callCount(), 2)
  assert.equal(ui.container.querySelector('[data-object-key="file.txt"]'), null)
  assert.equal(ui.nativeList.mock.callCount(), 0)
})

test("an upload-only directory cannot read entries without its own list permission", async (t) => {
  const reader = t.mock.fn(async () => directoryPage)
  const policy = {
    isAdmin: false,
    hasFetchedPolicy: true,
    isLoading: false,
    canAction: t.mock.fn((action: string) => action !== "s3:ListBucket"),
  }
  const ui = await mount(t, { ...props, reader }, "Suspended", { policy })
  assert.equal(policy.canAction.mock.calls[0].arguments[0], "s3:ListBucket")
  assert.equal(reader.mock.callCount(), 0)
  assert.equal(ui.nativeList.mock.callCount(), 0)
})
