import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import { createByteFormatter } from "../../lib/storage-units"
import { ApiClient } from "../../lib/api-client"
import { UnconfirmedTransitionStart } from "../../lib/tier-transition"
import { TierChangeError, tierWriteUnconfirmed } from "../../lib/admin-tier-changes"
import type { TierDeletionDialog as DialogComponent } from "../../components/tiers/deletion-dialog"

type DialogProps = React.ComponentProps<typeof DialogComponent>
type UiProps = React.HTMLAttributes<HTMLElement> & {
  children?: React.ReactNode
  ref?: React.Ref<HTMLButtonElement>
  open?: boolean
  disabled?: boolean
  onClick?: () => void
  actions?: React.ReactNode
}
const mocksKey = Symbol.for("tier-deletion-components")
const passthrough = ({ children }: UiProps) => React.createElement("div", null, children)
const mockExports: Record<string, string[]> = {
  "@/contexts/api-context": ["useApi", "useAdminOptional"],
  "@/hooks/use-permissions": ["usePermissions", "useActionChecks"],
  "react-i18next": ["useTranslation"],
  "@/contexts/storage-unit-context": ["useFormatBytes"],
  "@/lib/feedback/message": ["useMessage"],
  "@/lib/feedback/dialog": ["useDialog"],
  "@/components/ui/button": ["Button"],
  "@/components/ui/badge": ["Badge"],
  "@/components/ui/field": ["Field", "FieldContent", "FieldDescription", "FieldLabel"],
  "@/components/ui/input": ["Input"],
  "@/components/ui/alert": ["Alert", "AlertDescription", "AlertTitle"],
  "@/components/dialog": [
    "Dialog",
    "DialogBody",
    "DialogContent",
    "DialogDescription",
    "DialogFooter",
    "DialogHeader",
    "DialogTitle",
  ],
  "@/components/page": ["Page"],
  "@/components/search-input": ["SearchInput"],
  "@/components/page-header": ["PageHeader"],
  "@/components/data-table/data-table": ["DataTable"],
  "@/hooks/use-data-table": ["useDataTable"],
  "@/components/tiers/new-form": ["TiersNewForm"],
  "@/components/tiers/change-key": ["TiersChangeKey"],
  "@/components/tiers/transition-job": ["TiersTransitionJob"],
}
function moduleUrl(path: string, overrides: Record<string, string> = {}) {
  const source = ts.transpileModule(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  return `data:text/javascript,${encodeURIComponent(
    source.replace(/from "([^"]+)"/g, (_, specifier: string) => {
      let url = overrides[specifier]
      if (!url && mockExports[specifier]) {
        const exports = mockExports[specifier]
          .map(
            (name) =>
              `export function ${name}(...args) { return globalThis[Symbol.for("tier-deletion-components")].${name}(...args) }`,
          )
          .join("\n")
        url = `data:text/javascript,${encodeURIComponent(exports)}`
      }
      return `from "${url ?? (specifier.startsWith("@/") ? new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href : import.meta.resolve(specifier))}"`
    }),
  )}`
}
const hookUrl = moduleUrl("hooks/use-tiers.ts")
const { TiersTransitionJob } = await import(
  moduleUrl("components/tiers/transition-job.tsx", { "@/hooks/use-tiers": hookUrl })
)
const dialogUrl = moduleUrl("components/tiers/deletion-dialog.tsx", { "@/hooks/use-tiers": hookUrl })
const { TierDeletionDialog } = (await import(dialogUrl)) as { TierDeletionDialog: typeof DialogComponent }
const { default: TiersPage } = (await import(
  moduleUrl("app/(dashboard)/tiers/page.tsx", {
    "@/hooks/use-tiers": hookUrl,
    "@/components/data-table/cursor-pagination": moduleUrl("components/data-table/cursor-pagination.tsx"),
    "@/components/tiers/deletion-dialog": dialogUrl,
  })
)) as { default: React.ComponentType }

const clear = {
  tierName: "ARCHIVE",
  proofComplete: true,
  scanStatus: "complete",
  reasons: [],
  remote: { state: "not_checked" },
}
const blocked = (kind = "CLEANUP_PENDING") => ({
  ...clear,
  proofComplete: false,
  scanStatus: "stopped_after_blocker",
  reasons: [{ kind }],
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

async function mount(
  t: TestContext,
  options: {
    page?: boolean
    tierName?: string
    check?: unknown
    checkStatus?: number
    deleteStatus?: number
    deleteCode?: string
    deniedActions?: string[]
    freshDeniedActions?: string[]
    tierStats?: unknown
    tierStatsStatus?: number
    transition?: { start?: boolean; read?: (id: string) => Promise<unknown> }
    admin?: {
      listTiersWithStats?: () => Promise<unknown>
      getTierStats?: () => Promise<unknown>
      getTierDeletionCheck?: () => Promise<unknown>
      deleteTier?: (name: string, etag?: string) => Promise<unknown>
      createTransitionJob?: (input: unknown) => Promise<unknown>
      cancelTransitionJob?: (id: string) => Promise<unknown>
    }
  } = {},
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const calls: { path: string; method: string; body: unknown; suppress403Redirect: unknown }[] = []
  let check: unknown = options.check ?? (options.page ? clear : blocked())
  let checkStatus = options.checkStatus ?? 200
  let retry: unknown = {
    tierName: "ARCHIVE",
    status: "accepted",
    scanned: 0,
    enqueued: 0,
    failed: 0,
    scanTruncated: false,
  }
  let retryStatus = 202
  let deleteStatus = options.deleteStatus ?? 409
  let deleteWait: Promise<unknown> | undefined
  const successes: string[] = [],
    errors: string[] = []
  let closes = 0,
    deleted = 0,
    lists = 0
  let confirm: { onPositiveClick: () => Promise<void> } | undefined
  const api = new ApiClient({
    fetch: async (input, init) => {
      const path = String(input),
        method = init?.method ?? "GET"
      calls.push({
        path,
        method,
        body: init?.body,
        suppress403Redirect: (init as Record<string, unknown>)?.suppress403Redirect,
      })
      let data: unknown = {},
        status = 200
      if (path.includes("/ilm/transition/run?")) {
        data = { job_id: "lookup", status: "running", bucket: "photos" }
      } else if (path.endsWith("/ilm/transition/jobs/lookup") && method === "DELETE") {
        data = { job_id: "lookup", status: "cancelled", bucket: "photos" }
      } else if (path.endsWith("/ilm/transition/jobs/lookup")) {
        data = { job_id: "lookup", status: "completed", bucket: "photos", report: { scanned: 3, transition_failed: 1 } }
      } else if (path.endsWith("/deletion-check")) {
        data = await check
        status = checkStatus
      } else if (path.endsWith("/cleanup-retry")) {
        data = await retry
        status = retryStatus
      } else if (path.endsWith("/tier-stats")) {
        status = options.tierStatsStatus ?? 200
        data = options.tierStats ?? {
          contractVersion: 2,
          inventory: { status: "accounted", updatedAt: "2026-11-30T06:00:00Z" },
          activity: { status: "complete", nodesReporting: 1, nodesExpected: 1, unavailableNodes: [] },
          tiers: [
            {
              name: "ARCHIVE",
              type: "s3",
              inventory: { totalSize: 2048, numObjects: 3, numVersions: 5 },
              transitionsLast24h: { totalSize: 1024, numObjects: 1, numVersions: 1 },
            },
          ],
        }
      } else if (method === "DELETE") {
        await deleteWait
        status = deleteStatus
        // A new reference may appear between a clean advisory check and the authoritative delete.
        if (options.page && !options.check && status === 409) check = blocked()
        data = { Code: options.deleteCode ?? "XMinioAdminTierBackendInUse", Message: "original deletion error" }
      } else {
        lists++
        data = deleteStatus === 204 ? [] : [{ type: "s3", s3: { name: "ARCHIVE" } }]
      }
      return new Response(status === 204 ? null : JSON.stringify(data), {
        status,
        headers: { "Content-Type": "application/json" },
      })
    },
  })
  const feedback = { success: (value: string) => successes.push(value), error: (value: string) => errors.push(value) }
  const translate = (value: string, params?: Record<string, unknown>) =>
    params
      ? Object.entries(params).reduce(
          (text, [key, replacement]) => text.replaceAll(`{${key}}`, String(replacement)),
          value,
        )
      : value
  const permissions = {
    hasFetchedPolicy: true,
    canAction: (action: string) => !options.deniedActions?.includes(action),
    checkAction: async (action: string) => !options.freshDeniedActions?.includes(action),
  }
  const admin = options.transition?.read
    ? { ...options.admin, getTransitionJob: options.transition.read }
    : options.admin
  const inputs = new Map<string, (event: { target: { value: string } }) => void>()
  const mocks = {
    usePermissions: () => permissions,
    useActionChecks: () => {},
    useApi: () => api,
    useAdminOptional: () => admin ?? null,
    useFormatBytes: () => createByteFormatter(undefined, "en-US"),
    useTranslation: () => ({ t: translate }),
    useMessage: () => feedback,
    useDialog: () => ({
      error: (options: typeof confirm) => {
        confirm = options
      },
    }),
    Button: ({ children, disabled, onClick, ref }: UiProps) =>
      React.createElement("button", { disabled, onClick, ref }, children),
    Badge: passthrough,
    Field: passthrough,
    FieldContent: passthrough,
    FieldDescription: passthrough,
    FieldLabel: passthrough,
    Input: ({
      id,
      value,
      disabled,
      onChange,
    }: {
      id: string
      value: string
      disabled: boolean
      onChange: (event: { target: { value: string } }) => void
    }) => {
      inputs.set(id, onChange)
      return React.createElement("input", { id, value, disabled, readOnly: true })
    },
    Alert: ({ children, role }: UiProps) => React.createElement("div", { role }, children),
    AlertDescription: passthrough,
    AlertTitle: passthrough,
    Dialog: ({ open, children }: UiProps) => (open ? React.createElement("div", { role: "dialog" }, children) : null),
    DialogBody: passthrough,
    DialogContent: passthrough,
    DialogDescription: passthrough,
    DialogFooter: passthrough,
    DialogHeader: passthrough,
    DialogTitle: passthrough,
    Page: passthrough,
    SearchInput: () => null,
    PageHeader: ({ children, actions }: UiProps) => React.createElement("header", null, children, actions),
    useDataTable: (props: unknown) => ({ table: props }),
    DataTable: ({
      table,
    }: {
      table: { data: { s3: { name: string } }[]; columns: { id: string; cell: (props: unknown) => React.ReactNode }[] }
    }) =>
      React.createElement(
        "div",
        null,
        table.data.map((row, i) =>
          React.createElement(
            "div",
            { key: i },
            row.s3.name,
            table.columns.find((c) => c.id === "storedInventory")?.cell({ row: { original: row } }),
            table.columns.find((c) => c.id === "transitionsLast24h")?.cell({ row: { original: row } }),
            table.columns.find((c) => c.id === "actions")?.cell({ row: { original: row } }),
          ),
        ),
      ),
    TiersNewForm: () => null,
    TiersChangeKey: () => null,
    TiersTransitionJob: () => null,
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let props: DialogProps = {
    tierName: options.tierName ?? "ARCHIVE",
    originalError: "original deletion error",
    onClose: () => {
      closes++
    },
    onDeleted: () => {
      deleted++
    },
  }
  let unmounted = false
  const render = async (changes: Partial<DialogProps> = {}) => {
    props = { ...props, ...changes }
    if (options.transition) {
      await React.act(async () =>
        root.render(
          React.createElement(TiersTransitionJob, {
            open: true,
            onOpenChange: () => {},
            tierName: options.transition?.start ? "ARCHIVE" : "",
            lookupOnly: !options.transition?.start,
            initialJobId: options.transition?.start ? "" : "lookup",
          }),
        ),
      )
      return
    }
    await React.act(async () =>
      root.render(options.page ? React.createElement(TiersPage) : React.createElement(TierDeletionDialog, props)),
    )
    if (options.page) await React.act(() => browser.happyDOM.waitUntilComplete())
  }
  const click = async (label: string, twice = false) => {
    const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)
    assert.ok(button, `expected button ${label}`)
    await React.act(async () => {
      button.click()
      if (twice) button.click()
    })
  }
  const unmount = async () => {
    await React.act(async () => root.unmount())
    unmounted = true
  }
  t.after(async () => {
    if (!unmounted) await unmount()
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  await render()
  return {
    container,
    calls,
    successes,
    errors,
    render,
    click,
    change: async (id: string, value: string) => {
      const change = inputs.get(id)
      assert.ok(change)
      await React.act(async () => change({ target: { value } }))
    },
    unmount,
    text: () => container.textContent,
    hasButton: (label: string) => Array.from(container.querySelectorAll("button")).some((b) => b.textContent === label),
    isDisabled: (label: string) =>
      Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)?.disabled,
    counts: () => ({ closes, deleted, lists }),
    setCheck: (value: unknown, status = 200) => {
      check = value
      checkStatus = status
    },
    setRetry: (value: unknown, status = 202) => {
      retry = value
      retryStatus = status
    },
    setDeleteWait: (value: Promise<unknown>) => {
      deleteWait = value
    },
    setDeleteStatus: (value: number) => {
      deleteStatus = value
    },
    confirmDelete: async () => {
      assert.ok(confirm)
      await React.act(async () => confirm?.onPositiveClick())
    },
  }
}

test("tier cleanup only refreshes the operation after an uncertain submission, including rapid double clicks", async (t) => {
  let writes = 0
  let reads = 0
  const ui = await mount(t, {
    admin: {
      getTierDeletionCheck: async () => ({
        ...blocked(),
        retryCleanup: async () => {
          writes++
          return { refresh: async () => ++reads === 2 }
        },
      }),
    },
  })
  await ui.click("Retry object cleanup", true)
  assert.equal(writes, 1)
  assert.equal(ui.hasButton("Retry object cleanup"), false)
  assert.match(ui.text(), /may have taken effect/)
  await ui.click("Refresh Status")
  assert.equal(ui.hasButton("Refresh Status"), true)
  await ui.click("Refresh Status")
  assert.equal(writes, 1)
  assert.equal(reads, 2)
  assert.match(ui.text(), /cleanup retry pass was accepted/)
  assert.equal(ui.hasButton("Recheck"), true)
  assert.equal(ui.counts().deleted, 0)
  assert.deepEqual(ui.calls, [])
})

test("tier cleanup cannot use the legacy action after a missing proof or an explicit v5 refusal", async (t) => {
  let checks = 0
  const ui = await mount(t, {
    admin: {
      getTierDeletionCheck: async () => ({
        ...blocked(),
        retryCleanup: checks++
          ? async () => {
              throw new TierChangeError("Access Denied")
            }
          : null,
      }),
    },
  })
  assert.equal(ui.hasButton("Retry object cleanup"), false)
  assert.match(ui.text(), /Background recovery continues/)
  await ui.click("Recheck")
  await ui.click("Retry object cleanup")
  assert.match(ui.text(), /Access Denied/)
  assert.equal(ui.hasButton("Retry object cleanup"), false)
  assert.equal(ui.hasButton("Recheck"), true)
  assert.deepEqual(ui.calls, [])
})

test("diagnostic and cleanup requests encode the tier, suppress forbidden redirects and use a null POST body", async (t) => {
  const name = "A /?#层"
  const ui = await mount(t, { tierName: name, check: { ...blocked(), tierName: name } })
  ui.setRetry({ tierName: name, status: "accepted", enqueued: 0 })
  await ui.click("Retry object cleanup")
  assert.deepEqual(
    ui.calls.map(({ path, method, body, suppress403Redirect }) => ({ path, method, body, suppress403Redirect })),
    [
      {
        path: `/tier/${encodeURIComponent(name)}/deletion-check`,
        method: "GET",
        body: undefined,
        suppress403Redirect: true,
      },
      {
        path: `/tier/${encodeURIComponent(name)}/cleanup-retry`,
        method: "POST",
        body: null,
        suppress403Redirect: true,
      },
    ],
  )
  assert.deepEqual(ui.successes, [])
  assert.equal(ui.counts().deleted, 0)
})

for (const kind of [
  "LIFECYCLE_REFERENCE",
  "LIVE_TRANSITIONED_VERSION",
  "CLEANUP_PENDING",
  "TRANSITION_PENDING",
  "PROOF_INCOMPLETE",
  "FUTURE_REASON",
  "__proto__",
]) {
  test(`dialog explains ${kind} and limits cleanup to observed cleanup blockers`, async (t) => {
    const ui = await mount(t, { check: blocked(kind) })
    assert.ok(ui.text().includes("original deletion error"))
    assert.equal(ui.hasButton("Retry object cleanup"), kind === "CLEANUP_PENDING")
    assert.equal(ui.hasButton("Retry deletion"), false)
    if (["FUTURE_REASON", "__proto__"].includes(kind)) assert.match(ui.text(), /unrecognized blocker/)
    else assert.doesNotMatch(ui.text(), /unrecognized blocker/)
    assert.match(ui.text(), /Other blockers may remain/)
    assert.match(ui.text(), /reachability was not checked/)
  })
}
for (const status of [404, 405, 501]) {
  test(`old server HTTP ${status} preserves the original error and supports recheck`, async (t) => {
    const ui = await mount(t, { check: { Code: "NotImplemented" }, checkStatus: status })
    assert.match(ui.text(), /original deletion error/)
    assert.match(ui.text(), /does not support tier deletion diagnostics/)
    assert.equal(ui.hasButton("Retry deletion"), false)
    ui.setCheck(clear)
    await ui.click("Recheck")
    assert.equal(ui.hasButton("Retry deletion"), true)
  })
}

test("malformed diagnosis remains unknown rather than a deletion success", async (t) => {
  const ui = await mount(t, { check: { future: true } })
  assert.match(ui.text(), /unrecognized diagnosis/)
  assert.match(ui.text(), /original deletion error/)
  assert.equal(ui.hasButton("Retry deletion"), false)
})

for (const status of ["accepted", "busy", "future", "already_running"]) {
  test(`cleanup ${status} never reports deletion success or removes a tier`, async (t) => {
    const ui = await mount(t)
    ui.setRetry({ tierName: "ARCHIVE", status, enqueued: 0, scanTruncated: true })
    await ui.click("Retry object cleanup")
    assert.deepEqual(ui.successes, [])
    assert.equal(ui.counts().deleted, 0)
    assert.equal(ui.counts().closes, 0)
    assert.equal(ui.hasButton("Retry deletion"), false)
    assert.match(
      ui.text(),
      status === "accepted" ? /pass was accepted/ : status === "busy" ? /was deferred/ : /unknown cleanup retry status/,
    )
    if (status === "accepted") assert.match(ui.text(), /scan reached a limit/)
  })
}

test("cleanup failures remain visible and allow retry without a deletion success", async (t) => {
  const ui = await mount(t)
  ui.setRetry({ Code: "AccessDenied", Message: "cleanup denied" }, 403)
  await ui.click("Retry object cleanup")
  assert.match(ui.text(), /cleanup denied/)
  assert.deepEqual(ui.successes, [])
  assert.equal(ui.isDisabled("Retry object cleanup"), false)
})

test("tier deletion retains the selected revision and refreshes only the pending receipt", async (t) => {
  const revision = '"' + "a".repeat(64) + '"'
  const deleted: Array<[string, string | undefined]> = []
  let refreshes = 0
  const ui = await mount(t, {
    admin: {
      getTierDeletionCheck: async () => clear,
      deleteTier: async (name, etag) => {
        deleted.push([name, etag])
        return { refresh: async () => ++refreshes === 2 }
      },
    },
  })
  await ui.render({ etag: revision })
  await ui.click("Retry deletion", true)
  assert.equal(ui.hasButton("Recheck"), false)
  assert.equal(ui.hasButton("Retry deletion"), false)
  assert.match(ui.text() ?? "", /may have taken effect/)
  await ui.click("Refresh Status")
  assert.deepEqual(ui.successes, [])
  await ui.click("Refresh Status")
  assert.deepEqual(deleted, [["ARCHIVE", revision]])
  assert.deepEqual(ui.successes, ["Delete Success"])
  assert.equal(ui.counts().deleted, 1)
  assert.equal(ui.calls.length, 0)
})

test("tier deletion opens on an unresolved receipt without checking or deleting the tier again", async (t) => {
  const ui = await mount(t, {
    page: true,
    admin: {
      listTiersWithStats: async () => undefined,
      getTierStats: async () => undefined,
      getTierDeletionCheck: async () => clear,
      deleteTier: async () => ({ refresh: async () => true }),
    },
  })
  await ui.click("Delete")
  await ui.confirmDelete()
  assert.ok(ui.hasButton("Refresh Status"))
  assert.equal(ui.hasButton("Retry deletion"), false)
  assert.deepEqual(ui.successes, [])
  await ui.click("Refresh Status")
  assert.deepEqual(ui.successes, ["Delete Success"])
  assert.ok(ui.calls.every((call) => call.method === "GET"))
})

test("successful advisory recheck still requires an authoritative DELETE with force=false", async (t) => {
  const ui = await mount(t)
  ui.setCheck(clear)
  await ui.click("Recheck")
  await ui.click("Retry deletion")
  assert.deepEqual(ui.successes, [])
  assert.equal(ui.counts().deleted, 0)
  assert.equal(ui.hasButton("Retry deletion"), false)
  assert.match(ui.text(), /original deletion error/)
  ui.setDeleteStatus(204)
  await ui.click("Recheck")
  await ui.click("Retry deletion")
  assert.equal(
    ui.calls.filter((c) => c.method === "DELETE").every((c) => c.path === "/tier/ARCHIVE?force=false"),
    true,
  )
  assert.deepEqual(ui.successes, ["Delete Success"])
  assert.equal(ui.counts().deleted, 1)
  assert.equal(ui.counts().closes, 1)
})

test("pending cleanup prevents duplicate requests, deletion and closing", async (t) => {
  const ui = await mount(t)
  const pending = deferred<unknown>()
  ui.setRetry(pending.promise)
  await ui.click("Retry object cleanup", true)
  assert.equal(ui.calls.filter((c) => c.method === "POST").length, 1)
  assert.equal(ui.isDisabled("Close"), true)
  assert.equal(ui.isDisabled("Recheck"), true)
  assert.match(ui.text(), /Checking or submitting/)
  await React.act(async () => pending.resolve({ tierName: "ARCHIVE", status: "accepted" }))
  assert.equal(ui.isDisabled("Close"), false)
})

test("late diagnosis after switching tiers cannot enable deletion of the next tier", async (t) => {
  const pending = deferred<unknown>()
  const ui = await mount(t, { check: pending.promise })
  ui.setCheck({ ...blocked("LIFECYCLE_REFERENCE"), tierName: "OTHER" })
  await ui.render({ tierName: "OTHER" })
  await React.act(async () => pending.resolve(clear))
  assert.match(ui.text(), /Lifecycle rules still reference/)
  assert.equal(ui.hasButton("Retry deletion"), false)
})

test("late cleanup response after switching tiers cannot leak accepted feedback", async (t) => {
  const ui = await mount(t)
  const pending = deferred<unknown>()
  ui.setRetry(pending.promise)
  await ui.click("Retry object cleanup")
  ui.setCheck({ ...blocked("LIFECYCLE_REFERENCE"), tierName: "OTHER" })
  await ui.render({ tierName: "OTHER" })
  await React.act(async () => pending.resolve({ tierName: "ARCHIVE", status: "accepted" }))
  assert.doesNotMatch(ui.text(), /pass was accepted/)
  assert.equal(ui.hasButton("Retry object cleanup"), false)
})

test("late diagnosis after unmount does not notify, close or reload", async (t) => {
  const pending = deferred<unknown>()
  const ui = await mount(t, { check: pending.promise })
  await ui.unmount()
  await React.act(async () => pending.resolve(clear))
  assert.deepEqual(ui.successes, [])
  assert.deepEqual(ui.counts(), { closes: 0, deleted: 0, lists: 0 })
})

for (const code of ["XMinioAdminTierBackendInUse", "AccessDenied", "TierRemoveFailed"]) {
  test(`list deletion failure ${code} keeps the item and diagnoses only blocked codes`, async (t) => {
    const ui = await mount(t, { page: true, deleteCode: code })
    await ui.click("Delete")
    await ui.confirmDelete()
    assert.match(ui.text(), /ARCHIVE/)
    assert.equal(ui.counts().lists, 1)
    assert.equal(ui.container.querySelector('[role="dialog"]') !== null, code === "XMinioAdminTierBackendInUse")
    assert.deepEqual(ui.successes, [])
    assert.deepEqual(ui.errors, ["original deletion error"])
  })
}

test("accepted cleanup in the actual page does not reload or remove the failed tier", async (t) => {
  const ui = await mount(t, { page: true })
  await ui.click("Delete")
  await ui.confirmDelete()
  await ui.click("Retry object cleanup")
  assert.equal(ui.counts().lists, 1)
  assert.match(ui.text(), /ARCHIVE/)
  assert.deepEqual(ui.successes, [])
  ui.setCheck(clear)
  ui.setDeleteStatus(204)
  await ui.click("Recheck")
  await ui.click("Retry deletion")
  assert.deepEqual(ui.successes, ["Delete Success"])
  assert.equal(ui.counts().lists, 2)
  assert.equal(ui.container.querySelector('[role="dialog"]'), null)
})

test("late successful DELETE after unmount does not emit success or reload", async (t) => {
  const ui = await mount(t, { check: clear, deleteStatus: 204 })
  const pending = deferred<unknown>()
  ui.setDeleteWait(pending.promise)
  await ui.click("Retry deletion", true)
  assert.equal(ui.calls.filter((c) => c.method === "DELETE").length, 1)
  await ui.unmount()
  await React.act(async () => pending.resolve(null))
  assert.deepEqual(ui.successes, [])
  assert.deepEqual(ui.counts(), { closes: 0, deleted: 0, lists: 0 })
})

test("a failed diagnostic read can be retried and retains the original deletion error", async (t) => {
  const ui = await mount(t, { check: { Code: "InternalError", Message: "diagnostic unavailable" }, checkStatus: 500 })
  assert.match(ui.text(), /diagnostic unavailable/)
  assert.match(ui.text(), /original deletion error/)
  ui.setCheck(blocked("TRANSITION_PENDING"))
  await ui.click("Recheck")
  assert.match(ui.text(), /transition is still pending/)
  assert.doesNotMatch(ui.text(), /diagnostic unavailable/)
})

test("NotImplemented code keeps the old server deletion error even on an unexpected HTTP status", async (t) => {
  const ui = await mount(t, { check: { Code: "NotImplemented", Message: "unsupported" }, checkStatus: 400 })
  assert.match(ui.text(), /does not support tier deletion diagnostics/)
  assert.match(ui.text(), /original deletion error/)
})

test("closing the diagnostic returns focus to the current row deletion button", async (t) => {
  const ui = await mount(t, { page: true })
  await ui.click("Delete")
  await ui.confirmDelete()
  await ui.click("Close")
  const button = Array.from(ui.container.querySelectorAll("button")).find((element) => element.textContent === "Delete")
  assert.ok(button)
  assert.equal(ui.container.ownerDocument.activeElement, button)
})

test("read-only tier access disables destructive row actions", async (t) => {
  const ui = await mount(t, { page: true, deniedActions: ["admin:SetTier"] })
  assert.equal(ui.isDisabled("Add Tier"), true)
  assert.equal(ui.isDisabled("Delete"), true)
  await ui.click("Delete")
  assert.equal(
    ui.calls.some(({ method }) => method === "DELETE"),
    false,
  )
})

test("cleanup permission is rechecked before a cached allowed button mutates the tier", async (t) => {
  const ui = await mount(t, { check: blocked(), freshDeniedActions: ["admin:SetTier"] })
  assert.equal(ui.isDisabled("Retry object cleanup"), false)
  await ui.click("Retry object cleanup")
  assert.equal(
    ui.calls.some(({ path }) => path.endsWith("/cleanup-retry")),
    false,
  )
  assert.ok(ui.text()?.includes("Access Denied"))
})

test("a fresh deletion denial prevents the final DELETE request", async (t) => {
  const ui = await mount(t, { check: clear, freshDeniedActions: ["admin:SetTier"] })
  await ui.click("Retry deletion")
  assert.equal(
    ui.calls.some(({ method }) => method === "DELETE"),
    false,
  )
  assert.equal(ui.counts().deleted, 0)
})

test("transition job legacy start and cancellation keep the original scope, methods, and permission checks", async (t) => {
  const ui = await mount(t, { transition: { start: true } })
  await ui.change("manual-transition-bucket", "photos")
  await ui.change("manual-transition-prefix", "影像/+&%2F/")
  await ui.click("Start Job", true)
  await ui.click("Cancel Job", true)
  assert.deepEqual(
    ui.calls.map((call) => call.method),
    ["POST", "DELETE"],
  )
  const start = new URL(ui.calls[0].path, "http://localhost")
  assert.ok(start.pathname.endsWith("/ilm/transition/run"))
  assert.deepEqual(Object.fromEntries(start.searchParams), {
    bucket: "photos",
    prefix: "影像/+&%2F/",
    mode: "async",
    tier: "ARCHIVE",
    dryRun: "true",
    maxObjects: "1000",
  })
  assert.ok(ui.calls[1].path.endsWith("/ilm/transition/jobs/lookup"))
  assert.ok(ui.calls.every((call) => call.suppress403Redirect))
  assert.equal(ui.isDisabled("Cancel Job"), true)
})

test("transition job start locks an unconfirmed scope and reuses only its explicit confirmation", async (t) => {
  let starts = 0
  let confirmations = 0
  const ui = await mount(t, {
    transition: { start: true },
    admin: {
      async createTransitionJob(input) {
        starts++
        assert.deepEqual(input, {
          bucket: "photos",
          tier: "ARCHIVE",
          prefix: undefined,
          dryRun: true,
          maxObjects: 1000,
        })
        throw new UnconfirmedTransitionStart(async () => {
          confirmations++
          return { job_id: "lookup", bucket: "photos", status: "running" }
        })
      },
    },
  })
  await ui.change("manual-transition-bucket", "photos")
  await ui.click("Start Job", true)
  assert.equal(starts, 1)
  assert.equal(confirmations, 0)
  assert.match(ui.text() ?? "", /Retrying the original request may start it/)
  assert.doesNotMatch(ui.text() ?? "", /Transition job failed/)
  assert.equal(ui.container.querySelectorAll("input:not(:disabled)").length, 0)
  assert.equal(ui.isDisabled("Refresh Status"), true)
  assert.equal(ui.isDisabled("Cancel Job"), true)
  await ui.click("Retry original request", true)
  assert.equal(starts, 1)
  assert.equal(confirmations, 1)
  assert.equal(ui.isDisabled("Cancel Job"), false)
  assert.equal(ui.calls.length, 0)
})

test("transition job cancellation with a lost receipt allows only a status read of the original job", async (t) => {
  let writes = 0
  let reads = 0
  const ui = await mount(t, {
    transition: {
      read: async (id) => {
        reads++
        assert.equal(id, "lookup")
        return { job_id: id, status: "cancelled", bucket: "photos" }
      },
    },
    admin: {
      async cancelTransitionJob(id) {
        assert.equal(id, "lookup")
        writes++
        throw new TierChangeError(tierWriteUnconfirmed)
      },
    },
  })
  await ui.click("Cancel Job", true)
  assert.equal(writes, 1)
  assert.equal(reads, 0)
  assert.ok(ui.text()?.includes(tierWriteUnconfirmed))
  assert.doesNotMatch(ui.text() ?? "", /Transition job failed/)
  assert.equal(ui.isDisabled("Cancel Job"), true)
  assert.equal(ui.isDisabled("Refresh Status"), false)
  await ui.click("Refresh Status", true)
  assert.equal(reads, 1)
  assert.equal(writes, 1)
  assert.equal(ui.isDisabled("Cancel Job"), true)
  assert.equal(ui.calls.length, 0)
})

test("transition job writes do not act on a revoked SetTier grant", async (t) => {
  const ui = await mount(t, { transition: { start: true }, freshDeniedActions: ["admin:SetTier"] })
  await ui.change("manual-transition-bucket", "photos")
  await ui.click("Start Job")
  await ui.change("manual-transition-job-id", "lookup")
  await ui.click("Cancel Job")
  assert.deepEqual(ui.errors, ["Access Denied", "Access Denied"])
  assert.deepEqual(ui.calls, [])
})

test("a legacy transition job uses the standalone failed label and retains its report", async (t) => {
  const ui = await mount(t, { transition: {} })
  await ui.click("Refresh Status")
  const counters = Array.from(ui.container.querySelectorAll("dt")).map((item) => [
    item.textContent,
    item.nextElementSibling?.textContent,
  ])
  assert.ok(counters.some(([name, value]) => name === "Failed Status" && value === "1"))
  assert.ok(counters.some(([name, value]) => name === "Scanned" && value === "3"))
  assert.equal(ui.isDisabled("Cancel Job"), true)
  assert.equal(ui.calls.length, 1)
})

test("transition job progress keeps missing totals unknown and rejects a changed source without a legacy read", async (t) => {
  let reads = 0
  const ui = await mount(t, {
    transition: {
      read: async (id) => ({
        job_id: id,
        bucket: ++reads === 1 ? "photos" : "other",
        status: "running",
        cancel_requested: true,
        progress: { completed: "9007199254740993" },
      }),
    },
  })
  await ui.click("Refresh Status")
  assert.deepEqual(
    Array.from(ui.container.querySelectorAll("dd")).map((item) => item.textContent),
    ["9007199254740993", "—"],
  )
  assert.equal(ui.isDisabled("Cancel Job"), true)
  await ui.click("Refresh Status")
  assert.match(ui.text() ?? "", /Unable to load transition job/)
  assert.match(ui.text() ?? "", /photos/)
  assert.doesNotMatch(ui.text() ?? "", /other/)
  assert.equal(ui.calls.length, 0)
})

test("tiers page renders accounted stored inventory and 24h transitions from /tier-stats", async (t) => {
  const ui = await mount(t, { page: true })
  const text = ui.text() ?? ""
  assert.match(text, /2\.0 KiB/)
  assert.match(text, /3 Objects/)
  assert.match(text, /5 Versions/)
  assert.match(text, /1\.0 KiB/)
  assert.match(text, /1 Objects/)
  assert.equal(ui.container.querySelector('[role="status"]'), null)
})

test("tiers page uses standalone inventory only when the combined list is unavailable", async (t) => {
  let reads = 0
  const ui = await mount(t, {
    page: true,
    admin: {
      listTiersWithStats: async () => undefined,
      getTierStats: async () => {
        reads++
        return {
          contractVersion: 2,
          inventory: { status: "unknown" },
          tiersByName: { ARCHIVE: { name: "ARCHIVE", inventory: { totalSize: 2048n, numObjects: 0n } } },
        }
      },
    },
  })
  const text = ui.text() ?? ""
  assert.match(text, /2\.0 KiB/)
  assert.match(text, /0 Objects/)
  assert.match(text, /— Versions/)
  assert.doesNotMatch(text, /Not accounted|not yet accounted|0 Versions/)
  assert.equal(reads, 1)
  assert.equal(ui.calls.filter((c) => c.path.endsWith("/tier-stats")).length, 0)
})

test("tiers page keeps the combined list as the sole source of inventory and activity", async (t) => {
  let reads = 0
  const ui = await mount(t, {
    page: true,
    admin: {
      listTiersWithStats: async () => ({
        server: true,
        rows: [{ type: "s3", s3: { name: "ARCHIVE" } }],
        metadata: {
          contractVersion: 2,
          inventory: { status: "accounted" },
          tiersByName: {
            ARCHIVE: { name: "ARCHIVE", inventory: { totalSize: 8192n, numObjects: 7n, numVersions: 9n } },
          },
        },
      }),
      getTierStats: async () => {
        reads++
        throw new Error("Unexpected standalone statistics")
      },
    },
  })
  assert.match(ui.text() ?? "", /8\.0 KiB/)
  assert.match(ui.text() ?? "", /9 Versions/)
  assert.equal(reads, 0)
  assert.equal(ui.calls.length, 0)
})

test("tiers page shows a standalone failure without sending legacy statistics requests", async (t) => {
  const ui = await mount(t, {
    page: true,
    admin: {
      listTiersWithStats: async () => undefined,
      getTierStats: async () => {
        throw new Error("Access Denied")
      },
    },
  })
  assert.match(ui.text() ?? "", /Failed to load tier usage statistics/)
  assert.equal(ui.calls.filter((c) => c.path.endsWith("/tier-stats")).length, 0)
})

test("tiers page shows not-accounted and partial activity without fabricating zero inventory", async (t) => {
  const ui = await mount(t, {
    page: true,
    tierStats: {
      contractVersion: 2,
      inventory: { status: "not-accounted" },
      activity: { status: "partial", nodesReporting: 2, nodesExpected: 3, unavailableNodes: ["node-3:9000"] },
      tiers: [
        {
          name: "ARCHIVE",
          type: "s3",
          transitionsLast24h: { totalSize: 512, numObjects: 2, numVersions: 2 },
        },
      ],
    },
  })
  const text = ui.text() ?? ""
  assert.match(text, /Not accounted/)
  assert.doesNotMatch(text, /Not accounted.*(?<![\d.])0(?:\.0)? B/)
  assert.doesNotMatch(text, /ARCHIVE0(?:\.0)? B/)
  assert.match(text, /512 B/)
  assert.match(text, /Partial/)
  assert.match(text, /Last 24h transitions are partial \(2\/3 nodes reporting\)/)
})

test("tiers page degrades gracefully when /tier-stats fails", async (t) => {
  const ui = await mount(t, { page: true, tierStatsStatus: 500, tierStats: { Message: "boom" } })
  const text = ui.text() ?? ""
  assert.match(text, /ARCHIVE/)
  assert.match(text, /Unavailable/)
  assert.match(text, /Failed to load tier usage statistics/)
  assert.equal(ui.isDisabled("Delete"), false)
})

test("a write-only tier operator can start or look up jobs without reading the tier list", async (t) => {
  const ui = await mount(t, { page: true, deniedActions: ["admin:ListTier"] })
  assert.equal(ui.calls.length, 0)
  assert.equal(ui.isDisabled("Add Tier"), false)
  assert.ok(ui.hasButton("Manual Transition"))
  assert.ok(ui.hasButton("Find transition job"))
  assert.equal(ui.hasButton("Delete"), false)
})

test("ListTier exposes an independent advisory check with no deletion failure or mutation", async (t) => {
  const ui = await mount(t, { page: true, deniedActions: ["admin:SetTier"] })
  await ui.click("Tier deletion check")
  assert.match(ui.text(), /No local deletion blockers were found/)
  assert.doesNotMatch(ui.text(), /Delete Failed/)
  assert.equal(ui.hasButton("Retry deletion"), false)
  assert.ok(ui.calls.some((c) => c.path.endsWith("/deletion-check")))
  assert.ok(ui.calls.every((c) => c.method === "GET"))
})

test("a blocked check prevents the first DELETE and requires a recheck after cleanup", async (t) => {
  const ui = await mount(t, { page: true, check: blocked() })
  await ui.click("Delete")
  await ui.confirmDelete()
  assert.ok(ui.calls.every((c) => c.method !== "DELETE"))
  assert.equal(ui.calls.filter((c) => c.path.endsWith("/deletion-check")).length, 1)
  await ui.click("Retry object cleanup")
  assert.equal(ui.hasButton("Retry object cleanup"), false)
  assert.equal(ui.hasButton("Retry deletion"), false)
  assert.ok(ui.hasButton("Recheck"))
  assert.deepEqual(ui.successes, [])
})
