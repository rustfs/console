import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { TaskItem as TaskItemComponent } from "../../components/tasks/item"
import type { TaskHistory as TaskHistoryComponent } from "../../components/tasks/history"
import type { AnyTask } from "../../contexts/task-context"

const mocksKey = Symbol.for("upload-task-components-test-mocks")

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

const translationMock = { t: (key: string) => key }
const formatBytesMock = (size: number) => String(size)
const noopAddUploadFiles = () => {}

const mocks: Record<string, unknown> = {
  Button: button,
  Input: (props: React.InputHTMLAttributes<HTMLInputElement>) => React.createElement("input", props),
  Progress: () => React.createElement("div"),
  Spinner: () => React.createElement("span", null, "loading"),
  ObjectJobDialog: () => null,
  useTranslation: () => translationMock,
  useFormatBytes: () => formatBytesMock,
  useAddUploadFiles: () => noopAddUploadFiles,
}

Reflect.set(globalThis, mocksKey, mocks)

async function importComponent(relativePath: string) {
  const source = ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const rewritten = source.replace(
    /import\s+([\s\S]*?)\s+from\s+"([^"]+)";/g,
    (statement, bindings: string, specifier: string) => {
      if (specifier === "react" || specifier === "react/jsx-runtime") {
        return `import ${bindings} from "${import.meta.resolve(specifier)}";`
      }
      if (specifier.startsWith("@/lib/")) {
        const url = new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href
        return `import ${bindings} from "${url}";`
      }
      const names = bindings
        .replace(/[{}\s]/g, "")
        .split(",")
        .filter(Boolean)
      const exports = names
        .map((name) => {
          if (specifier === "@remixicon/react") return `export const ${name} = () => null;`
          return `export const ${name} = (...args) => globalThis[Symbol.for("upload-task-components-test-mocks")]["${name}"]?.(...args);`
        })
        .join("\n")
      return statement.replace(specifier, `data:text/javascript,${encodeURIComponent(exports)}`)
    },
  )
  return import(`data:text/javascript,${encodeURIComponent(rewritten)}`)
}

const { TaskItem } = (await importComponent("../../components/tasks/item.tsx")) as {
  TaskItem: typeof TaskItemComponent
}
const { TaskHistory } = (await importComponent("../../components/tasks/history.tsx")) as {
  TaskHistory: typeof TaskHistoryComponent
}

function setupDom(t: TestContext) {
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

  return { container, root }
}

function makeTask(overrides: Partial<AnyTask> = {}): AnyTask {
  return {
    id: "task-1",
    kind: "upload",
    file: new File(["abcd"], "a.txt"),
    bucketName: "photos",
    key: "a.txt",
    actionLabel: "Upload",
    displayName: "a.txt",
    createRequestId: "req-1",
    status: "failed",
    progress: 0,
    error: "network timeout",
    ...overrides,
  }
}

test("TaskItem shows Cancel button for failed upload when createMayExist is true and hides it when false", async (t) => {
  const { container, root } = setupDom(t)
  const canceled: string[] = []
  mocks.useTaskManager = () => ({
    cancelTask: (id: string) => {
      canceled.push(id)
      return true
    },
    pauseTask: () => true,
    resumeTask: () => true,
    removeFinishedTask: () => true,
  })

  await React.act(async () => {
    root.render(React.createElement(TaskItem, { task: makeTask({ createMayExist: true }) }))
  })
  const cancelBtn = container.querySelector('button[aria-label="Cancel"]') as HTMLButtonElement | null
  assert.ok(cancelBtn, "Cancel button must render when failed upload has createMayExist=true")
  await React.act(async () => {
    cancelBtn.click()
  })
  assert.deepEqual(canceled, ["task-1"])

  await React.act(async () => {
    root.render(React.createElement(TaskItem, { task: makeTask({ createMayExist: false }) }))
  })
  assert.equal(
    container.querySelector('button[aria-label="Cancel"]'),
    null,
    "Cancel button must not render for failed upload with no remote upload or createMayExist",
  )
})

test("TaskHistory hides duplicate Resume/Cancel controls when a local task is creating or ambiguous for that upload", async (t) => {
  const { container, root } = setupDom(t)
  const adminMock = {
    objects: {},
    listObjectOperations: async () => ({
      rows: [
        { kind: "upload", id: "req-in-flight", state: "RUNNING" },
        { kind: "upload", id: "unconfirmed-id", state: "RUNNING" },
        { kind: "upload", id: "other-id", state: "RUNNING" },
      ],
      nextPageToken: undefined,
    }),
  }
  mocks.useAdmin = () => adminMock
  const tasksMock = [
    makeTask({
      id: "t-creating",
      status: "running",
      createRequestId: "req-in-flight",
      creating: new Promise(() => {}),
      createMayExist: true,
    }),
    makeTask({
      id: "t-ambiguous",
      status: "pending",
      createRequestId: "req-other",
      unconfirmedUploadId: "unconfirmed-id",
      createMayExist: true,
    }),
  ]
  mocks.useTasks = () => tasksMock

  await React.act(async () => {
    root.render(React.createElement(TaskHistory, { bucket: "photos", onResume: () => {} }))
  })
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })

  const items = Array.from(container.querySelectorAll("li"))
  assert.equal(items.length, 3)

  const rowButtons = (id: string) => {
    const li = items.find((item) => item.textContent?.includes(id))
    assert.ok(li, `missing history row for ${id}`)
    return Array.from(li.querySelectorAll("button")).map((b) => b.textContent)
  }

  assert.deepEqual(rowButtons("req-in-flight"), [])
  assert.deepEqual(rowButtons("unconfirmed-id"), [])
  assert.deepEqual(rowButtons("other-id"), ["Resume", "Cancel"])
})
