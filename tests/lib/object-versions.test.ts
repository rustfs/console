import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { ObjectVersions as ObjectVersionsComponent } from "../../components/object/versions"

const mocksKey = Symbol.for("object-versions-test-mocks")

type VersionRowFixture = {
  VersionId: string
  Key: string
  LastModified: Date
  Size?: bigint
  DeleteMarker: boolean
  IsLatest: boolean
  Actions?: string[]
  Revision?: string
  HeadRevision?: string
}

type MockTable = {
  data: VersionRowFixture[]
  columns: {
    id: string
    cell?: (props: { row: { id: string; original: VersionRowFixture } }) => React.ReactNode
  }[]
}

const passthrough = ({ children }: { children?: React.ReactNode }) => React.createElement("div", null, children)
const button = ({
  children,
  variant,
  size,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => {
  void variant
  void size
  return React.createElement("button", props, children)
}

const identityT = (key: string) => key
const translationMock = { t: identityT }
const formatBytesMock = (size: bigint | number | undefined) => String(size ?? "-")
const kvDirectoryMock = { names: new Set<string>() }
const dialogMock = { warning: () => {} }
const messageMock = { success: () => {}, error: () => {} }
const objectMock = {
  downloadObject: async () => {},
  restoreObjectVersion: async () => {},
}
const permissionsMock = {
  canCapability: () => true,
  checkCapability: async () => true,
  hasPendingChecks: () => false,
}

const mocks: Record<string, unknown> = {
  Button: button,
  Badge: ({ children }: { children?: React.ReactNode }) => React.createElement("span", null, children),
  Spinner: () => React.createElement("span", null, "loading"),
  Dialog: ({ open, children }: { open?: boolean; children?: React.ReactNode }) =>
    open ? passthrough({ children }) : null,
  DialogContent: passthrough,
  DialogHeader: passthrough,
  DialogTitle: passthrough,
  DialogDescription: passthrough,
  DialogBody: passthrough,
  ObjectJobDialog: () => null,
  DataTable: ({ table }: { table: MockTable }) =>
    React.createElement(
      "section",
      null,
      table.data.map((row) =>
        React.createElement(
          "div",
          { key: row.VersionId, "data-version-id": row.VersionId },
          table.columns.map((column) =>
            React.createElement(
              "div",
              { key: column.id },
              column.cell?.({ row: { original: row, id: row.VersionId } }),
            ),
          ),
        ),
      ),
    ),
  useDataTable: (table: MockTable) => ({ table }),
  useTranslation: () => translationMock,
  useFormatBytes: () => formatBytesMock,
  useKvDirectory: () => kvDirectoryMock,
  useDialog: () => dialogMock,
  useMessage: () => messageMock,
  useObject: () => objectMock,
  useCapabilityChecks: () => {},
  usePermissions: () => permissionsMock,
  copyToClipboard: async () => {},
  formatDateTime: (value: Date) => value.toISOString(),
}

Reflect.set(globalThis, mocksKey, mocks)

async function importObjectVersions() {
  const source = ts.transpileModule(
    readFileSync(new URL("../../components/object/versions.tsx", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText
  const rewritten = source.replace(
    /import\s+([\s\S]*?)\s+from\s+"([^"]+)";/g,
    (statement, bindings: string, specifier: string) => {
      if (specifier === "react" || specifier === "react/jsx-runtime") {
        return `import ${bindings} from "${import.meta.resolve(specifier)}";`
      }
      const names = bindings
        .replace(/[{}\s]/g, "")
        .split(",")
        .filter(Boolean)
      const exports = names
        .map((name) => {
          if (specifier === "@remixicon/react") return `export const ${name} = () => null;`
          return `export const ${name} = (...args) => globalThis[Symbol.for("object-versions-test-mocks")]["${name}"]?.(...args);`
        })
        .join("\n")
      return statement.replace(specifier, `data:text/javascript,${encodeURIComponent(exports)}`)
    },
  )
  const mod = (await import(`data:text/javascript,${encodeURIComponent(rewritten)}`)) as {
    ObjectVersions: typeof ObjectVersionsComponent
  }
  return mod.ObjectVersions
}

const ObjectVersions = await importObjectVersions()

async function mountVersions(t: TestContext, rows: VersionRowFixture[]) {
  const win = new Window({ url: "https://console.test/browser" })
  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, "HTMLElement"),
    IS_REACT_ACT_ENVIRONMENT: Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT"),
  }
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true })
  Object.defineProperty(globalThis, "document", { value: win.document, configurable: true, writable: true })
  Object.defineProperty(globalThis, "HTMLElement", { value: win.HTMLElement, configurable: true, writable: true })
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)

  const previewed: string[] = []
  const adminMock = {
    searchObjectVersions: async () => ({ rows, nextPageToken: undefined }),
    getObjectDeletion: async () => undefined,
  }
  mocks.useAdmin = () => adminMock

  const container = win.document.createElement("div")
  win.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)

  t.after(async () => {
    await React.act(async () => root.unmount())
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else Reflect.deleteProperty(globalThis, key)
    }
    await win.happyDOM.close()
  })

  await React.act(async () => {
    root.render(
      React.createElement(ObjectVersions, {
        bucketName: "photos",
        objectKey: "cat.png",
        visible: true,
        onClose: () => {},
        onPreview: (versionId: string) => previewed.push(versionId),
        onRefreshParent: () => {},
      }),
    )
  })
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  const rowEl = (versionId: string) => {
    const el = container.querySelector(`[data-version-id="${versionId}"]`)
    assert.ok(el, `missing row for ${versionId}`)
    return el
  }

  const expandRow = async (versionId: string) => {
    const btn = Array.from(rowEl(versionId).querySelectorAll("button")).find((b) => b.textContent === "Actions")
    assert.ok(btn, `missing Actions button for ${versionId}`)
    await React.act(async () => {
      btn.click()
    })
  }

  const rowButton = (versionId: string, label: string) =>
    Array.from(rowEl(versionId).querySelectorAll("button")).find((b) => b.textContent?.includes(label)) ?? null

  return { previewed, expandRow, rowButton, rowEl }
}

test("ObjectVersions shows Preview when Actions contains PREVIEW or DOWNLOAD and hides it when neither is allowed", async (t) => {
  const now = new Date("2026-01-01T00:00:00Z")
  const ui = await mountVersions(t, [
    {
      VersionId: "v-preview",
      Key: "cat.png",
      LastModified: now,
      Size: 10n,
      DeleteMarker: false,
      IsLatest: true,
      Actions: ["PREVIEW"],
    },
    {
      VersionId: "v-download-only",
      Key: "cat.png",
      LastModified: now,
      Size: 10n,
      DeleteMarker: false,
      IsLatest: false,
      Actions: ["DOWNLOAD", "RESTORE", "DELETE_VERSION"],
    },
    {
      VersionId: "v-delete-only",
      Key: "cat.png",
      LastModified: now,
      Size: 10n,
      DeleteMarker: false,
      IsLatest: false,
      Actions: ["DELETE_VERSION"],
    },
    {
      VersionId: "v-none",
      Key: "cat.png",
      LastModified: now,
      Size: 10n,
      DeleteMarker: false,
      IsLatest: false,
      Actions: [],
    },
    {
      VersionId: "v-delete-marker",
      Key: "cat.png",
      LastModified: now,
      DeleteMarker: true,
      IsLatest: false,
      Actions: ["PREVIEW", "DOWNLOAD"],
    },
  ])

  await ui.expandRow("v-preview")
  const previewBtn = ui.rowButton("v-preview", "Preview")
  assert.ok(previewBtn, "Preview button must show when Actions includes PREVIEW")
  await React.act(async () => {
    previewBtn.click()
  })
  assert.deepEqual(ui.previewed, ["v-preview"])

  await ui.expandRow("v-download-only")
  assert.ok(ui.rowButton("v-download-only", "Preview"), "Preview button must show when Actions includes DOWNLOAD")
  assert.ok(ui.rowButton("v-download-only", "Download"))

  await ui.expandRow("v-delete-only")
  assert.equal(
    ui.rowButton("v-delete-only", "Preview"),
    null,
    "Preview button must stay hidden when Actions contains neither PREVIEW nor DOWNLOAD",
  )
  assert.ok(ui.rowButton("v-delete-only", "Delete"))

  await ui.expandRow("v-none")
  assert.equal(ui.rowButton("v-none", "Preview"), null)
  assert.ok(ui.rowEl("v-none").textContent?.includes("Access Denied"))

  await ui.expandRow("v-delete-marker")
  assert.equal(ui.rowButton("v-delete-marker", "Preview"), null)
})
