import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import i18next from "i18next"
import ts from "typescript"
import { createByteFormatter } from "../../lib/storage-units"
import { ApiClient, type ApiTransport } from "../../lib/api-client"
import { createAdminClient, type AdminClient } from "../../lib/admin-client"
import { ApiErrorHandler } from "../../lib/api-error-handler"
import {
  fileMethods,
  fileOffer,
  filePage,
  poolRow,
  checkedFile,
  filePlan,
  idle,
  lock,
  completedReload,
  reloadId,
} from "./pool-file-fixture"

type UiProps = React.HTMLAttributes<HTMLElement> & {
  children?: React.ReactNode
  ref?: React.Ref<HTMLButtonElement>
  disabled?: boolean
  onClick?: () => void
  onChange?: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => void
  value?: string
  placeholder?: string
  rows?: number
  htmlFor?: string
  href?: string
  actions?: React.ReactNode
  variant?: string
  size?: string
  type?: "button" | "submit" | "reset"
  scope?: string
  colSpan?: number
}

const mocksKey = Symbol.for("pool-maintenance-components")
function passthrough(tag = "div") {
  function Passthrough({ children, className, role, "aria-label": ariaLabel }: UiProps) {
    return React.createElement(tag, { className, role, "aria-label": ariaLabel }, children)
  }
  return Passthrough
}

const mockExports: Record<string, string[]> = {
  "@/components/dialog": [
    "Dialog",
    "DialogClose",
    "DialogTrigger",
    "DialogContent",
    "DialogHeader",
    "DialogTitle",
    "DialogDescription",
    "DialogBody",
    "DialogFooter",
  ],
  "@/components/ui/tabs": ["Tabs", "TabsList", "TabsTrigger", "TabsContent"],
  "@/components/ui/native-select": ["NativeSelect", "NativeSelectOption"],
  "@/hooks/use-data-table": ["useDataTable"],
  "@/components/data-table/data-table": ["DataTable"],
  "@/contexts/api-context": ["useApi", "useAdmin"],
  "@/hooks/use-permissions": ["usePermissions", "useActionChecks"],
  "@/hooks/use-s3-express": ["useS3ExpressCapabilities"],
  "react-i18next": ["useTranslation"],
  "@/contexts/storage-unit-context": ["useFormatBytes"],
  "next/link": ["default"],
  "@/lib/feedback/message": ["useMessage"],
  "@/lib/feedback/dialog": ["useDialog", "useDialogController"],
  "@/components/ui/button": ["Button", "buttonVariants"],
  "@/components/ui/alert": ["Alert", "AlertDescription", "AlertTitle"],
  "@/components/ui/badge": ["Badge"],
  "@/components/ui/card": ["Card", "CardFooter", "CardContent", "CardDescription", "CardHeader", "CardTitle"],
  "@/components/ui/input": ["Input"],
  "@/components/ui/label": ["Label"],
  "@/components/ui/progress": ["Progress"],
  "@/components/ui/spinner": ["Spinner"],
  "@/components/ui/textarea": ["Textarea"],
  "@/components/ui/table": ["Table", "TableBody", "TableCaption", "TableCell", "TableHead", "TableHeader", "TableRow"],
  "@/components/page": ["Page"],
  "@/components/enterprise/entry": ["EnterpriseSupportPrompt"],
  "@/components/page-header": ["PageHeader"],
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
          .map((name) =>
            name === "default"
              ? `export default function MockDefault(...args) { return globalThis[Symbol.for("pool-maintenance-components")].Link(...args) }`
              : `export function ${name}(...args) { return globalThis[Symbol.for("pool-maintenance-components")].${name}(...args) }`,
          )
          .join("\n")
        url = `data:text/javascript,${encodeURIComponent(exports)}`
      }
      return `from "${url ?? (specifier.startsWith("@/") ? new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href : import.meta.resolve(specifier))}"`
    }),
  )}`
}

const enUS = JSON.parse(readFileSync(new URL("../../i18n/locales/en-US.json", import.meta.url), "utf8")) as Record<
  string,
  string
>
const i18nInstance = i18next.createInstance()
await i18nInstance.init({
  lng: "en-US",
  fallbackLng: "en-US",
  resources: { "en-US": { translation: enUS } },
  interpolation: { escapeValue: false, prefix: "{", suffix: "}" },
})

const hookUrl = moduleUrl("hooks/use-pool-operations.ts")
const overviewUrl = moduleUrl("components/pools/overview.tsx")
const expansionHookUrl = moduleUrl("hooks/use-pool-expansion.ts", { "@/hooks/use-pool-operations": hookUrl })
const guideModules = {
  "@/components/pools/expansion-guide": moduleUrl("components/pools/expansion-guide.tsx", {
    "@/components/copy-button": moduleUrl("components/copy-button.tsx"),
  }),
}
const wizardUrl = moduleUrl("components/pools/expansion-wizard.tsx", {
  ...guideModules,
  "@/components/pools/expansion-editor": moduleUrl("components/pools/expansion-editor.tsx"),
  "@/components/pools/expansion-report": moduleUrl("components/pools/expansion-report.tsx", guideModules),
  "@/components/pools/expansion-topology": moduleUrl("components/pools/expansion-topology.tsx"),
})
const snapshotUrl = moduleUrl("components/pools/operation-snapshot.tsx", {
  "@/hooks/use-pool-movement": moduleUrl("hooks/use-pool-movement.ts"),
  "./file-expansion": moduleUrl("components/pools/file-expansion.tsx", {
    "@/components/pools/expansion-editor": moduleUrl("components/pools/expansion-editor.tsx"),
  }),
  "./operation-details": moduleUrl("components/pools/operation-details.tsx"),
})
const expandPageUrl = moduleUrl("app/(dashboard)/pool-expand/page.tsx", {
  "@/components/pools/operation-snapshot": snapshotUrl,
  "@/hooks/use-pool-expansion": expansionHookUrl,
  ...guideModules,
  "@/components/pools/expansion-wizard": wizardUrl,
})
const rebalancePageUrl = moduleUrl("app/(dashboard)/rebalance/page.tsx", {
  "@/components/pools/operation-snapshot": snapshotUrl,
  "@/hooks/use-pool-operations": hookUrl,
  "@/components/pools/overview": overviewUrl,
})
const decommissionPageUrl = moduleUrl("app/(dashboard)/pool-decommission/page.tsx", {
  "@/components/pools/operation-snapshot": snapshotUrl,
  "@/hooks/use-pool-operations": hookUrl,
})

const { default: PoolExpandPage } = (await import(expandPageUrl)) as { default: React.ComponentType }
const { default: RebalancePage } = (await import(rebalancePageUrl)) as { default: React.ComponentType }
const { default: PoolDecommissionPage } = (await import(decommissionPageUrl)) as { default: React.ComponentType }

function baseStatus(overrides: Record<string, unknown> = {}) {
  return {
    active: false,
    configLocked: false,
    configFilePath: "/etc/default/rustfs",
    configFileExists: true,
    configFileLocked: false,
    configFileChanged: false,
    lockedVolumes: [],
    activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}"],
    activePools: [
      {
        poolIndex: 0,
        cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}",
        setCount: 1,
        drivesPerSet: 16,
        parityDrives: 4,
        dataDrives: 12,
        endpointCount: 16,
        localEndpointCount: 4,
        hosts: ["node1:9000", "node2:9000", "node3:9000", "node4:9000"],
        decommissioned: false,
        decommissionComplete: false,
      },
    ],
    activePoolCount: 1,
    topologyGeneration: 1,
    deploymentId: "dep-1",
    processPid: 4242,
    canExitMaintenance: false,
    readyForHotReload: false,
    peers: [],
    ...overrides,
  }
}

const newPool = "https://node{5...8}:9000/data/rustfs{1...8}"
const existingHostPool = {
  ...baseStatus().activePools[0],
  poolIndex: 1,
  cmdLine: "https://node{1...4}:9000/data/rustfs{5...8}",
}
const newHostPool = {
  ...existingHostPool,
  cmdLine: newPool,
  setCount: 2,
  endpointCount: 32,
  localEndpointCount: 0,
  hosts: ["node5:9000", "node6:9000", "node7:9000", "node8:9000"],
}
function readyPreflight(overrides: Record<string, unknown> = {}, added = newHostPool) {
  const current = baseStatus().activePools[0]
  return {
    ready: true,
    canExitMaintenance: true,
    readyForHotReload: true,
    checkedAt: "2026-11-28T10:05:00Z",
    maintenanceActive: true,
    configCheck: {
      valid: true,
      canExitMaintenance: true,
      checkedAt: "2026-11-28T10:05:00Z",
      source: "inline_volumes_spec",
      mode: "expand",
      transitionKind: "expand",
      candidateVolumes: [current.cmdLine, added.cmdLine],
      diff: {
        kind: "expand",
        currentPools: [current],
        targetPools: [current, added],
        addedPools: [added],
        removedPools: [],
        retainedPools: [current],
        errors: [],
        warnings: [],
      },
      checks: [
        {
          id: "stripes",
          category: "stripe",
          title: "Erasure Stripes",
          status: "pass",
          summary: "All stripes compatible",
          details: ["EC:12+4 verified"],
        },
      ],
      errors: [],
      warnings: [],
      summary: "Config valid",
    },
    nodes: [
      {
        endpoint: "node1:9000",
        isLocal: true,
        reachable: true,
        formatsReady: true,
        configMatches: true,
        clockSkewMs: 3,
        rlimitNofileSoft: 1048576,
      },
    ],
    checks: [
      {
        id: "stripes",
        category: "stripe",
        title: "Erasure Stripes",
        status: "pass",
        summary: "All stripes compatible",
        details: ["EC:12+4 verified"],
      },
    ],
    errors: [],
    warnings: [],
    summary: "Ready to exit maintenance and hot-reload",
    ...overrides,
  }
}

async function mountTest(
  t: TestContext,
  options: {
    page?: boolean | "expand" | "rebalance" | "decommission"
    admin?: AdminClient
    statusResponse?: unknown
    statusCode?: number
    poolsListResponse?: unknown
    poolsListCode?: number
    rebalanceStatusResponse?: unknown
    rebalanceStatusCode?: number
    decommissionStatusResponse?: unknown
    decommissionStatusCode?: number
    enterResponse?: unknown
    enterCode?: number
    checkResponse?: unknown
    checkCode?: number
    preflightResponse?: unknown
    preflightCode?: number
    exitResponse?: unknown
    exitCode?: number
    deniedActions?: string[]
    freshDeniedActions?: string[]
    allowedPaths?: string[]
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

  let statusPayload: unknown = options.statusResponse ?? baseStatus()
  let statusHttp = options.statusCode ?? 200
  let poolsPayload: unknown =
    options.poolsListResponse ??
    ({
      pools: [
        { id: "0", cmdline: "https://node{1...4}:9000/data/rustfs{1...4}", total: 1024, used: 256, status: "active" },
      ],
    } as unknown)
  const poolsHttp = options.poolsListCode ?? 200
  let rebalanceStatusPayload: unknown = options.rebalanceStatusResponse ?? { status: "idle" }
  let rebalanceStatusHttp = options.rebalanceStatusCode ?? 200
  let decommissionStatusPayload: unknown = options.decommissionStatusResponse ?? { pools: [] }
  let decommissionStatusHttp = options.decommissionStatusCode ?? 200
  let checkPayload: unknown = options.checkResponse ?? readyPreflight().configCheck
  let checkHttp = options.checkCode ?? 200
  let preflightPayload: unknown = options.preflightResponse ?? readyPreflight()
  let preflightHttp = options.preflightCode ?? 200
  let exitPayload =
    options.exitResponse ??
    ({
      reloaded: true,
      aborted: false,
      maintenanceExited: true,
      zeroDowntime: true,
      processPid: 4242,
      previousGeneration: 1,
      newGeneration: 2,
      previousPoolCount: 1,
      newPoolCount: 2,
      transitionKind: "expand",
      activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
      activePools: [],
      peerResults: [{ endpoint: "node1:9000", isLocal: true, success: true, generation: 2 }],
      preflight: readyPreflight(),
      message: "Reloaded live",
      completedAt: "2026-11-28T10:10:00Z",
    } as unknown)
  let exitHttp = options.exitCode ?? 200
  const enterPayload = options.enterResponse ?? baseStatus({ active: true, mode: "expand", configLocked: true })
  const enterHttp = options.enterCode ?? 200

  let forbiddenRedirects = 0
  const calls: { path: string; method: string; body: unknown; suppress403Redirect: unknown }[] = []
  const toasts = {
    success: [] as string[],
    error: [] as string[],
    warning: [] as string[],
    info: [] as string[],
  }
  let lastWarningDialog: { title?: string; content?: string; onPositiveClick?: () => Promise<void> } | null = null

  const errorHandler = new ApiErrorHandler({
    onForbidden: async () => {
      forbiddenRedirects += 1
    },
  })

  const api = new ApiClient(
    {
      fetch: async (input, init) => {
        const path = String(input)
        const method = init?.method ?? "GET"
        calls.push({
          path,
          method,
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
          suppress403Redirect: (init as Record<string, unknown>)?.suppress403Redirect,
        })

        let data: unknown = {}
        let code = 200
        if (path.endsWith("/pools/maintenance/status")) {
          data = statusPayload
          code = statusHttp
        } else if (path.endsWith("/pools/list")) {
          data = poolsPayload
          code = poolsHttp
        } else if (path.endsWith("/rebalance/status")) {
          data = rebalanceStatusPayload
          code = rebalanceStatusHttp
        } else if (path.includes("/decommission/status")) {
          data = decommissionStatusPayload
          code = decommissionStatusHttp
        } else if (path.endsWith("/pools/maintenance/enter")) {
          if (enterHttp === 200) statusPayload = enterPayload
          data = enterPayload
          code = enterHttp
        } else if (path.endsWith("/pools/config/check")) {
          data = checkPayload
          code = checkHttp
        } else if (path.endsWith("/pools/preflight")) {
          if (preflightPayload instanceof Error) throw preflightPayload
          data = preflightPayload
          code = preflightHttp
        } else if (path.endsWith("/pools/maintenance/exit")) {
          if (exitHttp === 200) {
            const result = exitPayload as {
              maintenanceExited: boolean
              newGeneration: number
              peerResults?: { endpoint: string; success: boolean }[]
            }
            statusPayload = result.maintenanceExited
              ? baseStatus({ topologyGeneration: result.newGeneration })
              : baseStatus({
                  active: true,
                  mode: "expand",
                  pendingCommit: {
                    targetGeneration: result.newGeneration,
                    mode: "expand",
                    unacknowledgedPeers: result.peerResults?.filter((p) => !p.success).map((p) => p.endpoint),
                  },
                })
          }
          data = exitPayload
          code = exitHttp
        }

        if (code >= 400 && typeof data === "object" && data !== null && !("Message" in data)) {
          data = { Code: "AccessDenied", Message: code === 403 ? "Forbidden by IAM" : "Request failed" }
        }
        return new Response(JSON.stringify(data), {
          status: code,
          headers: { "Content-Type": "application/json" },
        })
      },
    },
    { errorHandler },
  )

  const translate = (key: string, opts?: Record<string, unknown>) => String(i18nInstance.t(key, opts))
  const permissions = {
    canAction: (action: string) => !options.deniedActions?.includes(action),
    hasPendingChecks: () => false,
    checkAction: async (action: string) => !options.freshDeniedActions?.includes(action),
    canAccessPath: (path: string) => (options.allowedPaths ? options.allowedPaths.includes(path) : true),
  }
  const messageApi = {
    success: (msg: string) => toasts.success.push(msg),
    error: (msg: string) => toasts.error.push(msg),
    warning: (msg: string) => toasts.warning.push(msg),
    info: (msg: string) => toasts.info.push(msg),
  }
  const dialogApi = {
    warning: (dlg: { title?: string; content?: string; onPositiveClick?: () => Promise<void> }) => {
      lastWarningDialog = dlg
    },
    error: (dlg: { title?: string; content?: string; onPositiveClick?: () => Promise<void> }) => {
      lastWarningDialog = dlg
    },
  }

  const dialogContext = React.createContext<{ open: boolean; set: (open: boolean) => void }>({
    open: false,
    set: () => {},
  })
  const tabContext = React.createContext<(value: string) => void>(() => {})
  const mocks = {
    useDataTable: (table: unknown) => ({ table }),
    DataTable: ({
      caption,
      table,
    }: {
      caption: string
      table: {
        data: Array<{ name: string }>
        columns: Array<{ id?: string; cell?: (context: { row: { original: { name: string } } }) => React.ReactNode }>
      }
    }) => {
      const renderName = table.columns.find((column) => column.id === "name")?.cell
      return React.createElement(
        "div",
        null,
        caption,
        renderName &&
          table.data.map((original) =>
            React.createElement("div", { key: original.name }, renderName({ row: { original } })),
          ),
      )
    },
    CardFooter: passthrough("footer"),
    Dialog: ({ children, open, onOpenChange }: UiProps & { open?: boolean; onOpenChange?: (v: boolean) => void }) => {
      const [local, setLocal] = React.useState(false)
      return React.createElement(
        dialogContext.Provider,
        { value: { open: open ?? local, set: onOpenChange ?? setLocal } },
        children,
      )
    },
    DialogTrigger: ({ children, disabled }: UiProps) => {
      const { set } = React.useContext(dialogContext)
      return React.createElement("button", { disabled, onClick: () => set(true) }, children)
    },
    DialogContent: ({ children }: UiProps) =>
      React.useContext(dialogContext).open ? React.createElement("div", { role: "dialog" }, children) : null,
    DialogHeader: passthrough(),
    DialogTitle: passthrough("h2"),
    DialogDescription: passthrough("p"),
    DialogBody: passthrough(),
    DialogFooter: passthrough(),
    DialogClose: ({ children }: UiProps) => {
      const { set } = React.useContext(dialogContext)
      return React.createElement("button", { onClick: () => set(false) }, children)
    },
    Tabs: ({ children, onValueChange }: UiProps & { onValueChange: (v: string) => void }) =>
      React.createElement(tabContext.Provider, { value: onValueChange }, children),
    TabsList: passthrough(),
    TabsContent: passthrough(),
    TabsTrigger: ({ children, value, disabled }: UiProps) => {
      const change = React.useContext(tabContext)
      return React.createElement("button", { disabled, onClick: () => change(value!) }, children)
    },
    NativeSelect: passthrough("select"),
    NativeSelectOption: passthrough("option"),
    useApi: () => api,
    usePermissions: () => permissions,
    useAdmin: () => options.admin ?? {},
    useActionChecks: () => {},
    useS3ExpressCapabilities: () => ({ capabilities: null, isLoading: false }),
    useFormatBytes: () => createByteFormatter(undefined, "en-US"),
    useTranslation: () => ({ t: translate }),
    useMessage: () => messageApi,
    useDialog: () => dialogApi,
    useDialogController: () => ({ dialogs: lastWarningDialog ? [{ open: true }] : [] }),
    Link: ({ href, className, children }: UiProps) => React.createElement("a", { href, className }, children),
    Button: ({ children, disabled, onClick, type = "button", ref }: UiProps) =>
      React.createElement("button", { disabled, onClick, type, ref }, children),
    buttonVariants: () => "btn",
    Alert: ({ children, variant }: UiProps) =>
      React.createElement("div", { role: "alert", "data-variant": variant ?? "default" }, children),
    AlertTitle: passthrough("h5"),
    AlertDescription: passthrough("div"),
    Badge: ({ children, variant }: UiProps) =>
      React.createElement("span", { "data-badge": variant ?? "default" }, children),
    Card: passthrough("section"),
    CardHeader: passthrough("header"),
    CardTitle: passthrough("h2"),
    CardDescription: passthrough("p"),
    CardContent: passthrough("div"),
    Input: ({ id, value, onChange, placeholder, disabled, className }: UiProps) =>
      React.createElement("input", { id, value, onChange, onInput: onChange, placeholder, disabled, className }),
    Label: ({ htmlFor, children }: UiProps) => React.createElement("label", { htmlFor }, children),
    Progress: ({ "aria-label": ariaLabel }: UiProps) => React.createElement("progress", { "aria-label": ariaLabel }),
    Spinner: () => React.createElement("span", { "data-spinner": "true" }),
    Textarea: ({ id, rows, value, onChange, placeholder, disabled, className }: UiProps) =>
      React.createElement("textarea", {
        id,
        rows,
        value,
        onChange,
        onInput: onChange,
        placeholder,
        disabled,
        className,
      }),
    Table: passthrough("table"),
    TableHeader: passthrough("thead"),
    TableBody: passthrough("tbody"),
    TableRow: passthrough("tr"),
    TableHead: passthrough("th"),
    TableCell: passthrough("td"),
    TableCaption: passthrough("caption"),
    Page: passthrough("main"),
    EnterpriseSupportPrompt: ({ source }: { source: string }) =>
      React.createElement("aside", { "data-support": source }),
    PageHeader: ({ children, actions }: UiProps) => React.createElement("header", null, children, actions),
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })

  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let unmounted = false
  const render = async () => {
    const element = React.createElement(
      options.page === "rebalance"
        ? RebalancePage
        : options.page === "decommission"
          ? PoolDecommissionPage
          : PoolExpandPage,
    )
    await React.act(async () => {
      root.render(element)
    })
  }

  const clickButton = async (label: string) => {
    const scope = container.querySelector('[role="dialog"]') ?? container
    const button = Array.from(scope.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)
    assert.ok(button, `expected button "${label}"`)
    await React.act(async () => {
      button.click()
    })
  }

  const changeTextarea = async (value: string, selector = "textarea") => {
    const textarea = container.querySelector(selector) as
      | ((HTMLTextAreaElement | HTMLInputElement) & { _valueTracker?: { setValue: (v: string) => void } })
      | null
    assert.ok(textarea, "expected " + selector)
    await React.act(async () => {
      const previous = textarea.value
      const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(textarea), "value")
      descriptor?.set?.call(textarea, value)
      textarea._valueTracker?.setValue(previous)
      textarea.dispatchEvent(new browser.Event("input", { bubbles: true }) as unknown as Event)
    })
  }

  t.after(async () => {
    if (!unmounted) {
      await React.act(async () => root.unmount())
      unmounted = true
    }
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
    toasts,
    render,
    clickButton,
    changeTextarea,
    forbiddenRedirects: () => forbiddenRedirects,
    lastDialog: () => lastWarningDialog,
    confirmDialog: async () => {
      assert.ok(lastWarningDialog?.onPositiveClick, "expected active confirmation dialog")
      await React.act(async () => {
        await lastWarningDialog?.onPositiveClick?.()
      })
    },
    isButtonDisabled: (label: string) => {
      const btn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)
      assert.ok(btn, `expected button "${label}"`)
      return btn.disabled
    },
    buttonsByLabel: (label: string) =>
      Array.from(container.querySelectorAll("button")).filter((b) => b.textContent?.trim() === label),
    setStatusResponse: (next: unknown, code = 200) => {
      statusPayload = next
      statusHttp = code
    },
    setRebalanceStatusResponse: (next: unknown, code = 200) => {
      rebalanceStatusPayload = next
      rebalanceStatusHttp = code
    },
    setDecommissionStatusResponse: (next: unknown, code = 200) => {
      decommissionStatusPayload = next
      decommissionStatusHttp = code
    },
    setCheckResponse: (next: unknown, code = 200) => {
      checkPayload = next
      checkHttp = code
    },
    setPreflightResponse: (next: unknown, code = 200) => {
      preflightPayload = next
      preflightHttp = code
    },
    setExitResponse: (next: unknown, code = 200) => {
      exitPayload = next
      exitHttp = code
    },
    setPoolsResponse: (next: unknown, code = 200) => {
      poolsPayload = next
      void code
    },
  }
}

const locked = baseStatus({ active: true, mode: "expand", configLocked: true, epoch: 2 })
type UI = Awaited<ReturnType<typeof mountTest>>
function postPaths(ui: UI) {
  return ui.calls.filter((c) => c.method === "POST").map((c) => c.path.split("/pools/")[1])
}
async function enterMaintenance(ui: UI) {
  await ui.clickButton("Enter Maintenance Mode")
  await ui.clickButton("Enter Maintenance Mode")
}
async function checkNewPool(ui: UI) {
  await ui.changeTextarea(newPool)
  await ui.clickButton("Check Configuration")
}
async function review(ui: UI) {
  await checkNewPool(ui)
  await ui.clickButton("Run Preflight Check")
  await ui.clickButton("Review expansion")
}

test("one maintenance read supplies initial geometry and read-only runtime details", async (t) => {
  const ui = await mountTest(t)
  assert.equal(ui.calls.filter((c) => c.path.endsWith("/pools/maintenance/status")).length, 1)
  await ui.clickButton("Runtime details")
  assert.ok(ui.container.textContent?.includes("/etc/default/rustfs"))
  assert.equal(ui.container.querySelectorAll("input").length, 0)
  await ui.clickButton("Close")
  assert.equal(ui.container.querySelectorAll("textarea").length, 0)
  assert.equal(ui.buttonsByLabel("Check Configuration").length, 0)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
  await ui.clickButton("Enter Maintenance Mode")
  assert.equal(
    ui.container.querySelector("input")?.getAttribute("placeholder"),
    "e.g. Expand cluster with pool node{5...8}",
  )
  await ui.clickButton("Cancel")
  assert.deepEqual(postPaths(ui), [])
})

test("online expansion enters with an empty draft and waits for explicit configuration, preflight and apply", async (t) => {
  const ui = await mountTest(t)
  await enterMaintenance(ui)
  assert.deepEqual(postPaths(ui), ["maintenance/enter"])
  assert.deepEqual(ui.calls.find((c) => c.path.endsWith("/maintenance/enter"))?.body, { mode: "expand" })
  assert.equal(ui.container.querySelector("textarea")?.value, "")
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
  assert.equal(ui.container.textContent?.includes("pool_join_standby"), false)

  await checkNewPool(ui)
  assert.deepEqual(postPaths(ui), ["maintenance/enter", "config/check"])
  const target = { mode: "expand", volumes: [...baseStatus().activeVolumes, newPool] }
  assert.deepEqual(ui.calls.find((c) => c.path.endsWith("/config/check"))?.body, target)
  assert.ok(ui.container.textContent?.includes(`RUSTFS_VOLUMES="${target.volumes.join(" ")}"`))
  assert.equal(ui.buttonsByLabel("Download").length, 1)
  assert.equal(ui.buttonsByLabel("Copy").length, 1)
  assert.ok(ui.container.textContent?.includes("pool_join_standby"))
  assert.equal(ui.buttonsByLabel("Review expansion").length, 0)

  await ui.clickButton("Run Preflight Check")
  assert.deepEqual(postPaths(ui), ["maintenance/enter", "config/check", "preflight"])
  assert.deepEqual(ui.calls.find((c) => c.path.endsWith("/preflight"))?.body, target)
  assert.ok(ui.container.textContent?.includes("Preflight check passed"))
  await ui.clickButton("Review expansion")
  await ui.clickButton("Apply expansion")
  assert.deepEqual(postPaths(ui), ["maintenance/enter", "config/check", "preflight"])
  await ui.confirmDialog()
  assert.deepEqual(postPaths(ui), ["maintenance/enter", "config/check", "preflight", "maintenance/exit"])
  assert.deepEqual(ui.calls.find((c) => c.path.endsWith("/maintenance/exit"))?.body, { ...target, apply: true })
  assert.ok(ui.container.textContent?.includes("Expansion complete"))
  assert.ok(ui.container.textContent?.includes("Maintenance mode ended automatically."))
  assert.equal(ui.buttonsByLabel("Abort Maintenance Mode").length, 0)
})

test("adding a pool on existing hosts does not ask the operator to start standby nodes", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: locked,
    checkResponse: readyPreflight({}, existingHostPool).configCheck,
  })
  await ui.changeTextarea(existingHostPool.cmdLine)
  await ui.clickButton("Check Configuration")
  assert.equal(ui.isButtonDisabled("Run Preflight Check"), false)
  assert.equal(ui.container.textContent?.includes("pool_join_standby"), false)
})

test("failed maintenance entry leaves configuration and preflight unavailable", async (t) => {
  const ui = await mountTest(t, {
    enterCode: 409,
    enterResponse: { Code: "Conflict", Message: "rebalance is still running" },
  })
  await enterMaintenance(ui)
  assert.deepEqual(postPaths(ui), ["maintenance/enter"])
  assert.ok(ui.container.textContent?.includes("rebalance is still running"))
  assert.equal(ui.isButtonDisabled("Enter Maintenance Mode"), false)
  assert.equal(ui.container.querySelectorAll("textarea").length, 0)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
})

test("read-only viewers cannot enter, edit, validate or apply", async (t) => {
  const ui = await mountTest(t, { deniedActions: ["admin:Decommission"] })
  assert.ok(ui.container.textContent?.includes("Read-Only View"))
  assert.equal(ui.isButtonDisabled("Enter Maintenance Mode"), true)
  ui.setStatusResponse(locked)
  await ui.clickButton("Refresh")
  assert.ok(ui.isButtonDisabled("Check Configuration"))
  assert.ok(ui.container.querySelector("textarea")?.disabled)
  assert.equal(ui.isButtonDisabled("Refresh"), false)
  assert.equal(ui.buttonsByLabel("Enter Maintenance Mode").length, 0)
  assert.equal(ui.buttonsByLabel("Apply expansion").length, 0)
  assert.equal(
    ui.calls.some((c) => c.method === "POST"),
    false,
  )
})

test("POST 403 responses pass suppress403Redirect and show inline error toast without /403/ redirect", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: locked,
    checkCode: 403,
  })

  await checkNewPool(ui)
  const postCall = ui.calls.find((c) => c.path.endsWith("/pools/config/check"))
  assert.ok(postCall)
  assert.equal(postCall.suppress403Redirect, true)
  assert.equal(ui.forbiddenRedirects(), 0)
  assert.deepEqual(ui.toasts.error, ["Forbidden by IAM"])
})

test("offline planning exposes only a checked configuration and never starts maintenance", async (t) => {
  const ui = await mountTest(t)
  await ui.clickButton("Offline expansion guide")
  assert.ok(ui.container.textContent?.includes("The built-in Console stops with RustFS."))
  await ui.clickButton("Plan offline expansion")
  assert.equal(ui.container.querySelectorAll('[role="dialog"]').length, 0)
  assert.equal(ui.buttonsByLabel("Download").length, 0)
  await checkNewPool(ui)
  assert.ok(
    ui.container.textContent?.includes(`RUSTFS_VOLUMES="${readyPreflight().configCheck.candidateVolumes.join(" ")}"`),
  )
  assert.equal(ui.buttonsByLabel("Download").length, 1)
  assert.equal(ui.buttonsByLabel("Copy").length, 1)
  assert.equal(ui.buttonsByLabel("Enter Maintenance Mode").length, 0)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
  assert.equal(ui.container.textContent?.includes("pool_join_standby"), false)
  await ui.changeTextarea("https://node{9...12}:9000/data{1...4}")
  assert.equal(ui.buttonsByLabel("Download").length, 0)
  assert.equal(ui.buttonsByLabel("Copy").length, 0)
  assert.deepEqual(postPaths(ui), ["config/check"])
})

test("an offline check cannot authorize preflight after entering online maintenance", async (t) => {
  const ui = await mountTest(t)
  await ui.clickButton("Offline expansion guide")
  await ui.clickButton("Plan offline expansion")
  await checkNewPool(ui)
  await ui.clickButton("Back")
  await enterMaintenance(ui)
  assert.deepEqual(postPaths(ui), ["config/check", "maintenance/enter"])
  assert.equal(ui.buttonsByLabel("Download").length, 0)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
})

test("a refresh after another expansion discards the draft and its checked target", async (t) => {
  const ui = await mountTest(t, { statusResponse: locked })
  await checkNewPool(ui)
  const target = readyPreflight().configCheck
  ui.setStatusResponse({
    ...locked,
    topologyGeneration: 2,
    activePoolCount: 2,
    activeVolumes: target.candidateVolumes,
    activePools: target.diff.targetPools,
  })
  await ui.clickButton("Refresh")
  assert.equal(ui.container.querySelector("textarea")?.value, "")
  assert.equal(ui.buttonsByLabel("Download").length, 0)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
})

test("editing or refreshing a checked draft invalidates readiness without losing user input", async (t) => {
  const ui = await mountTest(t, { statusResponse: locked })
  await review(ui)
  await ui.clickButton("Back")
  await ui.clickButton("Edit configuration")
  await ui.changeTextarea("https://node{9...12}:9000/data{1...4}")
  assert.equal(ui.buttonsByLabel("Apply expansion").length, 0)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  await ui.clickButton("Refresh")
  assert.equal(ui.buttonsByLabel("Review expansion").length, 0)
  assert.equal(ui.container.querySelector("textarea")?.value, "https://node{9...12}:9000/data{1...4}")
})

test("decommission maintenance is not an expansion draft and cannot be aborted from expansion", async (t) => {
  const ui = await mountTest(t, { statusResponse: baseStatus({ active: true, mode: "decommission" }) })
  assert.ok(ui.container.textContent?.includes("Another Maintenance Mode Is Active"))
  assert.equal(ui.buttonsByLabel("Abort Maintenance Mode").length, 0)
  assert.equal(ui.buttonsByLabel("Check Configuration").length, 0)
})

test("a rejected permission recheck blocks the first POST even after rendering enabled controls", async (t) => {
  const ui = await mountTest(t, { freshDeniedActions: ["admin:Decommission"] })
  await enterMaintenance(ui)
  assert.equal(
    ui.calls.some((c) => c.method === "POST"),
    false,
  )
  assert.ok(ui.container.textContent?.includes("Access Denied"))
})

test("the apply dialog cannot act on a newer maintenance epoch with the same topology", async (t) => {
  const ui = await mountTest(t, { statusResponse: locked })
  await review(ui)
  await ui.clickButton("Apply expansion")
  ui.setStatusResponse({ ...locked, epoch: 3 })
  await ui.confirmDialog()
  assert.ok(ui.container.textContent?.includes("Cluster state changed"))
  assert.equal(
    ui.calls.some((c) => c.path.endsWith("/maintenance/exit")),
    false,
  )
  assert.equal(ui.buttonsByLabel("Apply expansion").length, 0)
})

test("an abort confirmation cannot resume a pending peer commit", async (t) => {
  const ui = await mountTest(t, { statusResponse: locked })
  await ui.clickButton("Abort Maintenance Mode")
  ui.setStatusResponse({
    ...locked,
    pendingCommit: { mode: "expand", targetGeneration: 2, unacknowledgedPeers: ["node6:9000"] },
  })
  await ui.confirmDialog()
  assert.equal(
    ui.calls.some((c) => c.path.endsWith("/maintenance/exit")),
    false,
  )
  assert.ok(ui.container.textContent?.includes("node6:9000"))
  assert.equal(ui.buttonsByLabel("Abort Maintenance Mode").length, 0)
})

test("a lost maintenance session requires re-entry before rechecking the same draft", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: locked,
    preflightResponse: readyPreflight({
      maintenanceActive: false,
      ready: false,
      readyForHotReload: false,
      errors: ["maintenance ended"],
    }),
  })
  await checkNewPool(ui)
  ui.setStatusResponse(baseStatus())
  await ui.clickButton("Run Preflight Check")
  assert.ok(ui.container.textContent?.includes("maintenance ended"))
  assert.equal(ui.buttonsByLabel("Abort Maintenance Mode").length, 0)
  assert.equal(ui.container.querySelectorAll("textarea").length, 0)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
  await enterMaintenance(ui)
  assert.equal(ui.container.querySelector("textarea")?.value, newPool)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
  assert.deepEqual(postPaths(ui), ["config/check", "preflight", "maintenance/enter"])
})

test("a network error allows retrying preflight with the same checked target and no second config check", async (t) => {
  const ui = await mountTest(t, { statusResponse: locked, preflightResponse: new TypeError("network disconnected") })
  await checkNewPool(ui)
  await ui.clickButton("Run Preflight Check")
  assert.ok(ui.container.textContent?.includes("network disconnected"))
  assert.equal(ui.buttonsByLabel("Review expansion").length, 0)
  assert.equal(ui.buttonsByLabel("Apply expansion").length, 0)
  ui.setPreflightResponse(readyPreflight())
  await ui.clickButton("Run Preflight Check")
  assert.deepEqual(postPaths(ui), ["config/check", "preflight", "preflight"])
  const target = { mode: "expand", volumes: [...baseStatus().activeVolumes, newPool] }
  assert.deepEqual(
    ui.calls.filter((c) => c.path.endsWith("/preflight")).map((c) => c.body),
    [target, target],
  )
  assert.equal(ui.isButtonDisabled("Review expansion"), false)
})

test("a file target changed after the config check must be checked again even when preflight passes", async (t) => {
  const changed = readyPreflight({}, existingHostPool)
  const ui = await mountTest(t, { statusResponse: locked, preflightResponse: changed })
  await ui.clickButton("Read config file")
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  assert.ok(ui.container.textContent?.includes("Cluster state changed"))
  assert.equal(ui.buttonsByLabel("Review expansion").length, 0)
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
  assert.equal(ui.buttonsByLabel("Download").length, 0)
  ui.setCheckResponse(changed.configCheck)
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  assert.equal(ui.isButtonDisabled("Review expansion"), false)
  assert.deepEqual(postPaths(ui), ["config/check", "preflight", "config/check", "preflight"])
})

test("a failed preflight cannot replace the checked file target on retry", async (t) => {
  const changed = readyPreflight({}, existingHostPool)
  const ui = await mountTest(t, {
    statusResponse: locked,
    preflightResponse: {
      ...changed,
      ready: false,
      readyForHotReload: false,
      configCheck: { ...changed.configCheck, valid: false, errors: ["invalid file"] },
    },
  })
  await ui.clickButton("Read config file")
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  assert.ok(ui.container.textContent?.includes("invalid file"))
  ui.setPreflightResponse(changed)
  await ui.clickButton("Run Preflight Check")
  assert.ok(ui.container.textContent?.includes("Cluster state changed"))
  assert.equal(ui.buttonsByLabel("Review expansion").length, 0)
})

test("file mode never sends inline overrides and a different parsed target blocks apply", async (t) => {
  const ui = await mountTest(t, { statusResponse: locked })
  await ui.clickButton("Read config file")
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  await ui.clickButton("Review expansion")
  await ui.clickButton("Apply expansion")
  ui.setCheckResponse({ ...readyPreflight().configCheck, candidateVolumes: ["other topology"] })
  await ui.confirmDialog()
  assert.deepEqual(
    ui.calls.filter((c) => c.method === "POST").map((c) => c.body),
    [{ mode: "expand" }, { mode: "expand" }, { mode: "expand" }],
  )
  assert.equal(
    ui.calls.some((c) => c.path.endsWith("/maintenance/exit")),
    false,
  )
  assert.ok(ui.container.textContent?.includes("Cluster state changed"))
})

test("successful preflight after repairing a node file allows only the checked inline target", async (t) => {
  const ui = await mountTest(t, { statusResponse: { ...locked, currentConfigSha256: "before" } })
  await review(ui)
  ui.setStatusResponse({ ...locked, currentConfigSha256: "after" })
  await ui.clickButton("Apply expansion")
  await ui.confirmDialog()
  const sent = ui.calls.filter((c) => c.path.endsWith("/maintenance/exit"))
  assert.deepEqual(
    sent.map((c) => c.body),
    [{ apply: true, mode: "expand", volumes: [...baseStatus().activeVolumes, newPool] }],
  )
  assert.ok(ui.container.textContent?.includes("Expansion complete"))
})

test("an unchanged candidate cannot proceed to preflight", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: locked,
    checkResponse: { ...readyPreflight().configCheck, transitionKind: "noop" },
  })
  await checkNewPool(ui)
  assert.ok(ui.container.textContent?.includes("No Topology Change"))
  assert.equal(ui.buttonsByLabel("Run Preflight Check").length, 0)
  assert.equal(ui.buttonsByLabel("Download").length, 0)
})

test("an explicit persistence verification failure never reports a successful expansion", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: locked,
    exitResponse: {
      reloaded: true,
      maintenanceExited: true,
      config_persisted_verified: false,
      transitionKind: "expand",
    },
  })
  await review(ui)
  await ui.clickButton("Apply expansion")
  await ui.confirmDialog()
  assert.ok(ui.container.textContent?.includes("Expansion could not be verified"))
  assert.equal(ui.toasts.success.length, 0)
})

test("partial peer failure renders destructive convergence alert + Retry Unacknowledged Peers (never green success), and single-brace dialog interpolates", async (t) => {
  const activeExpand = baseStatus({
    active: true,
    mode: "expand",
    configLocked: true,
    enteredBy: "admin",
    reason: "Expand to 2 pools",
  })

  const ui = await mountTest(t, {
    statusResponse: activeExpand,
    exitResponse: {
      reloaded: true,
      aborted: false,
      maintenanceExited: false,
      zeroDowntime: true,
      processPid: 4242,
      previousGeneration: 1,
      newGeneration: 2,
      previousPoolCount: 1,
      newPoolCount: 2,
      transitionKind: "expand",
      activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
      activePools: [],
      peerResults: [
        { endpoint: "node1:9000", isLocal: true, success: true, generation: 2 },
        { endpoint: "node2:9000", isLocal: false, success: false, error: "peer commit timed out" },
      ],
      message: "1 peer failed to acknowledge generation 2",
      completedAt: "2026-11-28T10:10:00Z",
    },
  })

  assert.equal(ui.container.textContent?.includes("Maintenance Active (Expansion)"), true)
  assert.equal(ui.container.textContent?.includes("{{"), false)

  await review(ui)
  ui.toasts.success.length = 0

  await ui.clickButton("Apply expansion")
  assert.equal(
    ui.lastDialog()?.content,
    "Apply the checked topology to the cluster (1 → 2 pools)? You cannot undo this change by aborting maintenance.",
  )

  await ui.confirmDialog()

  assert.equal(ui.toasts.success.length, 0)
  assert.equal(ui.toasts.warning.length, 1)
  assert.equal(ui.container.textContent?.includes("Expansion complete"), false)
  assert.equal(ui.container.textContent?.includes("Maintenance mode ended automatically."), false)
  assert.equal(ui.container.textContent?.includes("Pending Topology Commit Requires Peer Convergence"), true)
  assert.equal(ui.container.textContent?.includes("peer commit timed out"), true)
  assert.equal(ui.container.textContent?.includes("Preflight check passed"), false)

  ui.setExitResponse({
    reloaded: true,
    aborted: false,
    maintenanceExited: true,
    zeroDowntime: true,
    processPid: 4242,
    previousGeneration: 1,
    newGeneration: 2,
    previousPoolCount: 1,
    newPoolCount: 2,
    transitionKind: "expand",
    activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
    activePools: [],
    peerResults: [
      { endpoint: "node1:9000", isLocal: true, success: true, generation: 2 },
      { endpoint: "node2:9000", isLocal: false, success: true, generation: 2 },
    ],
    message: "All peers converged on generation 2",
    completedAt: "2026-11-28T10:11:00Z",
  })

  await ui.clickButton("Retry Unacknowledged Peers")
  assert.deepEqual(ui.calls.filter((c) => c.path.endsWith("/maintenance/exit")).at(-1)?.body, { apply: true })
  assert.equal(ui.toasts.success.includes("All peers converged on generation 2"), true)
  assert.equal(ui.container.textContent?.includes("Expansion complete"), true)
  assert.equal(ui.container.textContent?.includes("Maintenance mode ended automatically."), true)
})

test("noop exit renders neutral Maintenance Mode Exited (No Topology Changes) instead of hot-reload success", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: baseStatus({ active: true, mode: "expand", configLocked: true }),
    exitResponse: {
      reloaded: false,
      aborted: false,
      maintenanceExited: true,
      zeroDowntime: true,
      processPid: 4242,
      previousGeneration: 1,
      newGeneration: 1,
      previousPoolCount: 1,
      newPoolCount: 1,
      transitionKind: "noop",
      activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}"],
      activePools: [],
      peerResults: [],
      message: "No topology changes detected",
      completedAt: "2026-11-28T10:12:00Z",
    },
  })

  await review(ui)
  ui.toasts.success.length = 0
  await ui.clickButton("Apply expansion")
  await ui.confirmDialog()

  assert.equal(ui.toasts.success.length, 0)
  assert.equal(ui.toasts.info.length, 1)
  assert.equal(ui.container.textContent?.includes("Maintenance Mode Exited (No Topology Changes)"), true)
  assert.equal(ui.container.textContent?.includes("Expansion complete"), false)
})

test("PoolExpandPage supports checking single-pool expansion, renders actual erasure stripe geometry, and gates /rebalance link", async (t) => {
  const ui = await mountTest(t, {
    page: true,
    allowedPaths: ["/pool-expand"],
  })

  assert.equal(ui.container.querySelector('a[href="/rebalance"]'), null)
  assert.ok(ui.container.querySelector('[data-support="expand"]'))
  await enterMaintenance(ui)
  assert.equal(ui.container.querySelector("[data-support]"), null)
  await checkNewPool(ui)
  assert.equal(ui.isButtonDisabled("Run Preflight Check"), false)
  assert.equal(ui.container.textContent?.includes("Unsupported"), false)
  assert.equal(ui.container.textContent?.includes("Erasure Stripe Geometry"), true)
  assert.equal(ui.container.textContent?.includes("1 x 16 (EC:12+4)"), true)
  assert.equal(ui.container.querySelector('a[href="/rebalance"]'), null)
})

test("Expansion wizard renders visible destructive alerts on check, preflight, and hot-reload backend errors", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: baseStatus({ active: true, mode: "expand", configLocked: true }),
    checkCode: 400,
    checkResponse: { Code: "InvalidArgument", Message: "stripe width mismatch: expected 16, got 4" },
  })

  await checkNewPool(ui)
  const checkAlert = Array.from(ui.container.querySelectorAll('[role="alert"][data-variant="destructive"]')).find(
    (el) => el.textContent?.includes("stripe width mismatch: expected 16, got 4"),
  )
  assert.ok(checkAlert, "expected visible destructive alert for check configuration error")

  ui.setCheckResponse(readyPreflight().configCheck)
  await ui.clickButton("Check Configuration")
  ui.setPreflightResponse({ Code: "Conflict", Message: "peer node2 parity mismatch" }, 409)
  await ui.clickButton("Run Preflight Check")
  const preflightAlert = Array.from(ui.container.querySelectorAll('[role="alert"][data-variant="destructive"]')).find(
    (el) => el.textContent?.includes("peer node2 parity mismatch"),
  )
  assert.ok(preflightAlert, "expected visible destructive alert for preflight error")

  ui.setPreflightResponse(readyPreflight(), 200)
  await review(ui)
  ui.setExitResponse({ Code: "InternalError", Message: "failed to persist config file on disk" }, 500)
  await ui.clickButton("Apply expansion")
  await ui.confirmDialog()
  const reloadAlert = Array.from(ui.container.querySelectorAll('[role="alert"][data-variant="destructive"]')).find(
    (el) => el.textContent?.includes("failed to persist config file on disk"),
  )
  assert.ok(reloadAlert, "expected visible destructive alert for hot-reload error")
})

test("PoolExpandPage hides zero-state overview on load error and renders /rebalance link when permitted", async (t) => {
  const errUi = await mountTest(t, {
    page: true,
    poolsListCode: 500,
    allowedPaths: ["/pool-expand", "/rebalance"],
  })

  assert.notEqual(errUi.container.querySelector('a[href="/rebalance"]'), null)
  assert.equal(errUi.container.textContent?.includes("Load Failed"), true)
  assert.equal(errUi.container.querySelector("[data-support]"), null)
  assert.equal(errUi.container.textContent?.includes("Pool overview for the current cluster state."), false)
})

test("unknown maintenance state blocks all writes and recovers on refresh", async (t) => {
  const ui = await mountTest(t, { statusCode: 500 })
  assert.ok(ui.container.textContent?.includes("Maintenance Status Unavailable"))
  assert.equal(ui.buttonsByLabel("Enter Maintenance Mode").length, 0)
  assert.equal(ui.buttonsByLabel("Check Configuration").length, 0)
  assert.equal(ui.isButtonDisabled("Refresh"), false)
  ui.setStatusResponse(baseStatus())
  await ui.clickButton("Refresh")
  await enterMaintenance(ui)
  await checkNewPool(ui)
  assert.equal(ui.isButtonDisabled("Run Preflight Check"), false)
})

test("durable pendingCommit only offers synchronization, never checks or abort", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: {
      ...locked,
      lastError: "previous commit timed out on node3",
      pendingCommit: { mode: "expand", targetGeneration: 2, unacknowledgedPeers: ["node3:9000"] },
    },
  })
  assert.ok(ui.container.textContent?.includes("Pending Topology Commit Requires Peer Convergence"))
  assert.ok(ui.container.textContent?.includes("node3:9000"))
  assert.ok(ui.container.textContent?.includes("previous commit timed out on node3"))
  assert.equal(ui.buttonsByLabel("Check Configuration").length, 0)
  assert.equal(ui.buttonsByLabel("Abort Maintenance Mode").length, 0)
  await ui.clickButton("Retry Unacknowledged Peers")
  assert.deepEqual(
    ui.calls.filter((c) => c.method === "POST").map((c) => c.body),
    [{ apply: true }],
  )
})

test("failed preflight exposes node, disk and remediation details without an apply action", async (t) => {
  const ui = await mountTest(t, {
    statusResponse: locked,
    preflightResponse: readyPreflight({
      ready: false,
      readyForHotReload: false,
      checks: [{ id: "disk", status: "fail", title: "Disk", summary: "Failed", remediation: "Check the mount" }],
      diskProbe: {
        ok: false,
        disks: [
          {
            poolIndex: 1,
            endpoint: "https://node5:9000/data/rustfs1",
            host: "node5:9000",
            isLocal: false,
            reachable: false,
            formatState: "unformatted",
            totalBytes: 0,
            freeBytes: 0,
            freeInodes: 0,
            fsType: "xfs",
            error: "mount missing",
          },
        ],
        errors: ["1 candidate disk unreachable"],
        warnings: [],
      },
      nodes: [
        {
          endpoint: "node5:9000",
          isLocal: false,
          reachable: false,
          formatsReady: false,
          error: "gRPC dial timeout",
        },
      ],
    }),
  })

  await checkNewPool(ui)
  await ui.clickButton("Run Preflight Check")
  const text = ui.container.textContent ?? ""
  assert.ok(text.includes("Check the mount"))
  assert.equal(ui.buttonsByLabel("Review expansion").length, 0)
  assert.equal(ui.buttonsByLabel("Apply expansion").length, 0)
  assert.equal(text.includes("Formats Pending"), true)
  assert.equal(text.includes("gRPC dial timeout"), true)
  assert.equal(text.includes("Candidate Disk Probe Diagnostics"), true)
  assert.equal(text.includes("mount missing"), true)
  assert.ok(ui.container.querySelector("details[open]"))
})

test("usePoolOperations reloadPools posts to /pools/reload with suppress403Redirect enabled", async () => {
  const { usePoolOperations } = (await import(hookUrl)) as {
    usePoolOperations: () => { reloadPools: (payload?: Record<string, unknown>) => Promise<{ reloaded: boolean }> }
  }
  const browser = new Window()
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window")
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")
  const prevAct = Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT")
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true, value: browser })
  Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: browser.document })
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, writable: true, value: true })

  let capturedOptions: Record<string, unknown> | undefined
  const api = new ApiClient({
    fetch: async (_input, init) => {
      capturedOptions = init as Record<string, unknown>
      return new Response(
        JSON.stringify({
          reloaded: true,
          aborted: false,
          maintenanceExited: true,
          zeroDowntime: true,
          processPid: 99,
          previousGeneration: 1,
          newGeneration: 2,
          previousPoolCount: 1,
          newPoolCount: 2,
          transitionKind: "expand",
          activeVolumes: [],
          activePools: [],
          peerResults: [],
          message: "ok",
          completedAt: "2026-11-28T10:00:00Z",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    },
  })

  let reloadFn: ((payload?: Record<string, unknown>) => Promise<{ reloaded: boolean }>) | undefined
  function Harness() {
    const ops = usePoolOperations()
    reloadFn = ops.reloadPools
    return null
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: { useApi: () => api } })
  const el = browser.document.createElement("div")
  const root = createRoot(el as unknown as Element)
  try {
    await React.act(async () => {
      root.render(React.createElement(Harness))
    })
    const res = await reloadFn?.({ mode: "expand", requireMaintenance: true })
    assert.equal(res?.reloaded, true)
    assert.equal(capturedOptions?.suppress403Redirect, true)
  } finally {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    if (prevWin) Object.defineProperty(globalThis, "window", prevWin)
    else Reflect.deleteProperty(globalThis, "window")
    if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc)
    else Reflect.deleteProperty(globalThis, "document")
    if (prevAct) Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", prevAct)
    else Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT")
  }
})

const multiPoolList = {
  pools: [
    { id: "0", cmdline: "https://node{1...4}:9000/data/rustfs{1...4}", total: 1024, used: 256, status: "active" },
    { id: "1", cmdline: "https://node{5...8}:9000/data/rustfs{1...4}", total: 1024, used: 128, status: "active" },
  ],
}

test("PoolExpandPage suppresses 403 redirect on maintenance status read and keeps pool overview visible", async (t) => {
  const ui = await mountTest(t, {
    page: "expand",
    statusCode: 403,
    poolsListResponse: multiPoolList,
  })

  const statusCalls = ui.calls.filter((c) => c.path.endsWith("/pools/maintenance/status"))
  assert.ok(statusCalls.length >= 1)
  assert.equal(
    statusCalls.every((c) => c.suppress403Redirect === true),
    true,
  )
  assert.equal(ui.forbiddenRedirects(), 0)
  assert.equal(ui.container.textContent?.includes("Active Storage Pools"), true)
  assert.equal(ui.container.textContent?.includes("https://node{1...4}:9000/data/rustfs{1...4}"), true)
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(ui.buttonsByLabel("Enter Maintenance Mode").length, 0)
})

test("RebalancePage suppresses 403 redirect, keeps overview visible, fails closed when maintenance status fails, and recovers on refresh", async (t) => {
  const ui = await mountTest(t, {
    page: "rebalance",
    statusCode: 403,
    poolsListResponse: multiPoolList,
  })

  const statusCall = ui.calls.find((c) => c.path.endsWith("/pools/maintenance/status"))
  assert.ok(statusCall)
  assert.equal(statusCall.suppress403Redirect, true)
  assert.equal(ui.forbiddenRedirects(), 0)
  assert.equal(ui.container.textContent?.includes("https://node{1...4}:9000/data/rustfs{1...4}"), true)
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(ui.container.textContent?.includes("Forbidden by IAM"), true)
  assert.equal(ui.isButtonDisabled("Start Rebalance"), true)

  ui.setStatusResponse(baseStatus({ active: false }), 200)
  await ui.clickButton("Refresh")
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), false)
  assert.equal(ui.isButtonDisabled("Start Rebalance"), false)
})

test("RebalancePage preserves active maintenance blocker across failed refresh and fails closed if refresh fails after inactive", async (t) => {
  const ui = await mountTest(t, {
    page: "rebalance",
    statusResponse: baseStatus({ active: true, mode: "expand", configLocked: true }),
    poolsListResponse: multiPoolList,
  })

  assert.equal(ui.container.textContent?.includes("Cluster maintenance mode is active"), true)
  assert.equal(ui.container.textContent?.includes("1 x 16 (EC:12+4)"), true)
  assert.equal(ui.isButtonDisabled("Start Rebalance"), true)

  ui.setStatusResponse({ Code: "InternalError", Message: "maintenance service unavailable" }, 500)
  await ui.clickButton("Sync")
  assert.equal(ui.container.textContent?.includes("Cluster maintenance mode is active"), true)
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(ui.container.textContent?.includes("1 x 16 (EC:12+4)"), true)
  assert.equal(ui.isButtonDisabled("Start Rebalance"), true)

  ui.setStatusResponse(baseStatus({ active: false }), 200)
  await ui.clickButton("Refresh")
  assert.equal(ui.container.textContent?.includes("Cluster maintenance mode is active"), false)
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), false)
  assert.equal(ui.isButtonDisabled("Start Rebalance"), false)

  ui.setStatusResponse({ Code: "InternalError", Message: "transient poll error" }, 500)
  await ui.clickButton("Sync")
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(ui.isButtonDisabled("Start Rebalance"), true)
})

test("PoolDecommissionPage suppresses 403 redirect, fails closed on unknown maintenance status, preserves active blocker across failed refresh, and recovers", async (t) => {
  const ui = await mountTest(t, {
    page: "decommission",
    statusCode: 403,
    poolsListResponse: multiPoolList,
  })

  const statusCall = ui.calls.find((c) => c.path.endsWith("/pools/maintenance/status"))
  assert.ok(statusCall)
  assert.equal(statusCall.suppress403Redirect, true)
  assert.equal(ui.forbiddenRedirects(), 0)
  assert.equal(ui.container.textContent?.includes("https://node{1...4}:9000/data/rustfs{1...4}"), true)
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), true)
  const initialStartButtons = ui.buttonsByLabel("Start Decommission")
  assert.ok(initialStartButtons.length > 0)
  assert.equal(
    initialStartButtons.every((b) => b.disabled),
    true,
  )

  ui.setStatusResponse(baseStatus({ active: true, mode: "expand", configLocked: true }), 200)
  await ui.clickButton("Refresh")
  assert.equal(ui.container.textContent?.includes("Cluster maintenance mode is active"), true)
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), false)
  assert.equal(ui.container.textContent?.includes("1 x 16 (EC:12+4)"), true)
  assert.equal(
    ui.buttonsByLabel("Start Decommission").every((b) => b.disabled),
    true,
  )

  ui.setStatusResponse({ Code: "InternalError", Message: "maintenance timeout" }, 500)
  await ui.clickButton("Sync")
  assert.equal(ui.container.textContent?.includes("Cluster maintenance mode is active"), true)
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(
    ui.buttonsByLabel("Start Decommission").every((b) => b.disabled),
    true,
  )

  ui.setStatusResponse(baseStatus({ active: false }), 200)
  await ui.clickButton("Refresh")
  assert.equal(ui.container.textContent?.includes("Cluster maintenance mode is active"), false)
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), false)
  assert.equal(
    ui.buttonsByLabel("Start Decommission").some((b) => !b.disabled),
    true,
  )

  ui.setStatusResponse({ Code: "InternalError", Message: "transient poll error" }, 500)
  await ui.clickButton("Sync")
  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(
    ui.buttonsByLabel("Start Decommission").every((b) => b.disabled),
    true,
  )
})

test("PoolDecommissionPage imperative handleStart aborts if maintenance becomes unavailable while confirmation dialog is open", async (t) => {
  const ui = await mountTest(t, {
    page: "decommission",
    statusResponse: baseStatus({ active: false }),
    poolsListResponse: multiPoolList,
  })

  await ui.clickButton("Start Decommission")
  assert.ok(ui.lastDialog()?.onPositiveClick)

  ui.setStatusResponse({ Code: "InternalError", Message: "maintenance read failed" }, 500)
  await ui.clickButton("Sync")

  await ui.confirmDialog()
  assert.equal(
    ui.calls.some((c) => c.path.includes("/pools/decommission")),
    false,
  )
})

test("in-progress Stop rebalance stays enabled while maintenance status is unavailable", async (t) => {
  const rebalanceUi = await mountTest(t, {
    page: "rebalance",
    statusCode: 403,
    poolsListResponse: multiPoolList,
    rebalanceStatusResponse: {
      id: "reb-1",
      status: "running",
      pools: [
        { id: "0", status: "Running", progress: { bytes: 64, objects: 2, versions: 2, elapsed: 5, eta: 10 } },
        { id: "1", status: "Running", progress: { bytes: 64, objects: 2, versions: 2, elapsed: 5, eta: 10 } },
      ],
    },
  })
  assert.equal(rebalanceUi.forbiddenRedirects(), 0)
  assert.equal(rebalanceUi.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(rebalanceUi.isButtonDisabled("Stop rebalance"), false)
})

test("in-progress Cancel decommission stays enabled while maintenance status is unavailable", async (t) => {
  const decommissionUi = await mountTest(t, {
    page: "decommission",
    statusCode: 403,
    poolsListResponse: multiPoolList,
    decommissionStatusResponse: {
      pools: [
        {
          id: "0",
          status: "running",
          decommissionInfo: {
            startTime: "2026-12-05T00:00:00Z",
            totalSize: 1024,
            currentSize: 512,
            bytesDecommissioned: 512,
          },
        },
      ],
    },
  })
  assert.equal(decommissionUi.forbiddenRedirects(), 0)
  assert.equal(decommissionUi.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(
    decommissionUi.buttonsByLabel("Cancel").some((b) => !b.disabled),
    true,
  )
})

test("rebalance-only operators can stop an active task without fetching pool or maintenance data", async (t) => {
  const ui = await mountTest(t, {
    page: "rebalance",
    allowedPaths: ["/rebalance"],
    rebalanceStatusResponse: {
      id: "reb-active",
      status: "running",
      pools: [{ id: "0", status: "Running", progress: { bytes: 12, objects: 1, versions: 1, elapsed: 4, eta: 10 } }],
    },
  })
  assert.equal(ui.isButtonDisabled("Stop rebalance"), false)
  assert.ok(ui.calls.some((call) => call.path.endsWith("/rebalance/status")))
  assert.ok(!ui.calls.some((call) => call.path.includes("/pools/")))
  assert.equal(ui.forbiddenRedirects(), 0)
})

test("topology readers cannot submit a decommission and do not fetch another operation's status", async (t) => {
  const ui = await mountTest(t, {
    page: "decommission",
    deniedActions: ["admin:Decommission", "admin:Rebalance"],
    poolsListResponse: multiPoolList,
  })
  assert.ok(ui.calls.some((call) => call.path.endsWith("/pools/list")))
  assert.ok(!ui.calls.some((call) => call.path.endsWith("/rebalance/status")))
  assert.ok(!ui.container.textContent?.includes("Start Decommission"))
})

async function mountFile(
  t: TestContext,
  responses: unknown[],
  denied = false,
  methods = fileMethods,
  options: Parameters<typeof mountTest>[1] = {},
) {
  const paths: string[] = []
  const transport: ApiTransport = {
    async fetch(input, init) {
      const url = new URL(String(input))
      assert.ok(url.pathname.startsWith("/rustfs/admin/v5/"))
      paths.push((init?.method ?? "GET") + " " + url.pathname.slice("/rustfs/admin/v5/".length))
      assert.ok(responses.length, "Unexpected request")
      const next = responses.shift()
      if (next instanceof Error) throw next
      return next instanceof Response ? next : Response.json(next)
    },
  }
  const errorHandler = new ApiErrorHandler({})
  const api = new ApiClient(transport, { baseUrl: "https://example.test/rustfs/admin/v5", errorHandler })
  const admin = createAdminClient(api, transport, {
    methods: methods.join(","),
    errorHandler,
    signal: new AbortController().signal,
    accessKeyId: "maintainer",
  })
  const ui = await mountTest(t, {
    page: "expand",
    ...options,
    admin,
    freshDeniedActions: denied ? ["admin:Decommission"] : [],
  })
  return { ...ui, paths }
}

test("FILE expansion rechecks before commit and only reads the original operation after a lost response", async (t) => {
  t.mock.method(crypto, "randomUUID", () => reloadId)
  const page = filePage(lock)
  const ui = await mountFile(t, [
    fileOffer,
    page,
    checkedFile,
    filePlan,
    page,
    checkedFile,
    new TypeError("connection lost"),
    new Response(null, { status: 503 }),
    completedReload,
    filePage(idle),
  ])
  assert.equal(ui.buttonsByLabel("Manage").length, 0)
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  await ui.clickButton("Apply expansion")
  assert.equal(ui.paths.includes("POST pools:reload"), false)
  await ui.confirmDialog()
  assert.equal(ui.buttonsByLabel("Apply expansion").length, 0)
  await ui.clickButton("Refresh Status")
  assert.equal(ui.toasts.success.length, 0)
  await ui.clickButton("Refresh Status")
  assert.deepEqual(ui.paths, [
    "GET apiCapabilities",
    "GET pools",
    "POST pools:checkConfig",
    "POST pools:preflightReload",
    "GET pools",
    "POST pools:checkConfig",
    "POST pools:reload",
    ...Array(2).fill("GET " + completedReload.name),
    "GET pools",
  ])
  assert.deepEqual(ui.toasts.success, ["Expansion complete"])
  assert.equal(ui.calls.length, 0)
})

test("INLINE expansion keeps active volumes in order before appending a pool", async (t) => {
  const page = filePage({ ...lock, activeVolumes: ["first"] } as typeof lock)
  const ui = await mountFile(t, [fileOffer, page, checkedFile, filePlan])
  await ui.clickButton("Append new pools")
  assert.ok(ui.container.textContent?.includes("first"))
  assert.equal(ui.isButtonDisabled("Check Configuration"), true)
  await ui.changeTextarea("new")
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  assert.equal(ui.buttonsByLabel("Apply expansion").length, 1)
  assert.deepEqual(ui.paths, [
    "GET apiCapabilities",
    "GET pools",
    "POST pools:checkConfig",
    "POST pools:preflightReload",
  ])
  assert.equal(ui.calls.length, 0)
})

test("editing an INLINE topology invalidates the previous plan and confirmation", async (t) => {
  const page = filePage(lock)
  const ui = await mountFile(t, [fileOffer, page, checkedFile, filePlan])
  await ui.clickButton("Full expression")
  assert.equal(ui.buttonsByLabel("Append new pools").length, 0)
  assert.equal(ui.isButtonDisabled("Check Configuration"), true)
  await ui.changeTextarea("first\nnew")
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  await ui.clickButton("Apply expansion")
  await ui.changeTextarea("first\nchanged")
  await ui.confirmDialog()
  assert.equal(ui.buttonsByLabel("Apply expansion").length, 0)
  assert.deepEqual(ui.paths, [
    "GET apiCapabilities",
    "GET pools",
    "POST pools:checkConfig",
    "POST pools:preflightReload",
  ])
  assert.equal(ui.calls.length, 0)
})

test("expansion support appears on a healthy snapshot and stays out of configuration editing", async (t) => {
  const page = {
    ...filePage(idle),
    rebalanceStatus: { state: "AVAILABLE" },
    rebalance: { state: "NOT_STARTED", pendingTerminalReload: false },
  }
  const ui = await mountFile(t, [fileOffer, page])
  assert.ok(ui.container.querySelector('[data-support="expand"]'))
  await ui.clickButton("Configure pools")
  assert.equal(ui.container.querySelector("[data-support]"), null)
  assert.equal(ui.calls.length, 0)
})

test("FILE enter cannot be replayed or handed to the native wizard after an uncertain response", async (t) => {
  const page = filePage(idle)
  const ui = await mountFile(t, [fileOffer, page, page, new TypeError("connection lost"), filePage(lock)])
  await ui.clickButton("Configure pools")
  assert.equal(ui.isButtonDisabled("Enter Maintenance Mode"), true)
  await ui.changeTextarea("  new pool  ", "#pool-file-reason")
  await ui.clickButton("Enter Maintenance Mode")
  assert.equal(ui.buttonsByLabel("Manage").length, 0)
  assert.equal(ui.buttonsByLabel("Enter Maintenance Mode").length, 0)
  await ui.clickButton("Refresh Status")
  assert.equal(ui.buttonsByLabel("Check Configuration").length, 1)
  assert.deepEqual(ui.paths, [
    "GET apiCapabilities",
    "GET pools",
    "GET pools",
    "POST pools:enterMaintenance",
    "GET pools",
  ])
  assert.equal(ui.calls.length, 0)
})

test("FILE controls recheck permission before checking or aborting maintenance", async (t) => {
  const ui = await mountFile(t, [fileOffer, filePage(lock)], true)
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Abort Maintenance Mode")
  await ui.confirmDialog()
  assert.match(ui.container.textContent!, /Access Denied/)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools"])
  assert.equal(ui.calls.length, 0)
})

test("Existing v3 windows remain read-only", async (t) => {
  const ui = await mountFile(t, [fileOffer, filePage({ ...lock, controlProtocol: "V3" })])
  assert.equal(ui.buttonsByLabel("Check Configuration").length, 0)
  assert.equal(ui.buttonsByLabel("Manage").length, 0)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools"])
  assert.deepEqual(ui.calls, [])
})

test("FILE-capable servers keep active windows of unknown origin read-only", async (t) => {
  const ui = await mountFile(t, [fileOffer, filePage({ ...lock, controlProtocol: undefined })])
  for (const label of ["Manage", "Configure pools", "Check Configuration", "Abort Maintenance Mode"])
    assert.equal(ui.buttonsByLabel(label).length, 0)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools"])
  assert.equal(ui.calls.length, 0)
})

test("a partial client rollout cannot hand an unmarked active window on a v5 server to native controls", async (t) => {
  const ui = await mountFile(t, [fileOffer, filePage({ ...lock, controlProtocol: undefined })], false, ["ListPools"])
  assert.equal(ui.buttonsByLabel("Manage").length, 0)
  assert.equal(ui.buttonsByLabel("Check Configuration").length, 0)
  assert.equal(ui.calls.length, 0)
})

test("servers without ReloadPools cannot change an active window", async (t) => {
  const ui = await mountFile(t, [
    { ...fileOffer, methods: fileMethods.filter((name) => name !== "ReloadPools") },
    filePage({ ...lock, controlProtocol: undefined }),
  ])
  assert.equal(ui.buttonsByLabel("Manage").length, 0)
  assert.equal(ui.buttonsByLabel("Configure pools").length, 0)
  assert.equal(ui.buttonsByLabel("Check Configuration").length, 0)
})

test("a pending reload without the caller's recovery fields cannot expose commit or exit", async (t) => {
  const ui = await mountFile(t, [fileOffer, filePage({ ...lock, pendingCommit: true })])
  for (const label of [
    "Manage",
    "Check Configuration",
    "Apply expansion",
    "Abort Maintenance Mode",
    "Refresh Status",
    "Retry Unacknowledged Peers",
  ])
    assert.equal(ui.buttonsByLabel(label).length, 0)
  assert.match(ui.container.textContent!, /Pending Topology Commit Requires Peer Convergence/)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools"])
})

for (const [condition, change] of Object.entries({
  "missing maintenance": { maintenance: undefined, maintenanceStatus: { state: "UNAVAILABLE" } },
  "a retiring pool": { pools: [{ ...poolRow, state: "DECOMMISSIONING" }] },
  "a blocked pool": { pools: [{ ...poolRow, state: "BLOCKED" }] },
  "missing retirement section": { decommissionStatus: undefined },
  "stale retirement section": { decommissionStatus: { state: "AVAILABLE", stale: true } },
  "stale rebalance": {
    rebalanceStatus: { state: "AVAILABLE", stale: true },
    rebalance: { state: "NOT_STARTED", pendingTerminalReload: false },
  },
  "timed-out rebalance": { rebalanceStatus: { state: "UNAVAILABLE" } },
  "missing rebalance": { rebalanceStatus: undefined },
  "unknown rebalance": {
    rebalanceStatus: { state: "AVAILABLE" },
    rebalance: { state: "UNKNOWN", pendingTerminalReload: false },
  },
  "running rebalance": {
    rebalanceStatus: { state: "AVAILABLE" },
    rebalance: { state: "RUNNING", pendingTerminalReload: false },
  },
  "pending terminal reload": {
    rebalanceStatus: { state: "AVAILABLE" },
    rebalance: { state: "STOPPED", pendingTerminalReload: true },
  },
})) {
  test("expansion blocks an unsafe start but keeps a single refresh for " + condition, async (t) => {
    const ui = await mountFile(t, [fileOffer, { ...filePage(idle), ...change }, filePage(idle)])
    assert.equal(ui.buttonsByLabel("Configure pools").length, 0)
    assert.equal(ui.buttonsByLabel("Manage").length, 0)
    await ui.clickButton("Refresh")
    assert.equal(ui.buttonsByLabel("Configure pools").length, 1)
    assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools", "GET pools"])
  })
}

test("unavailable conflict samples block a new commit but preserve exit from an existing window", async (t) => {
  const page = { ...filePage(lock), decommissionStatus: { state: "UNAVAILABLE" } }
  const ui = await mountFile(t, [fileOffer, page, checkedFile, filePlan, page, idle, filePage(idle)])
  await ui.clickButton("Check Configuration")
  await ui.clickButton("Run Preflight Check")
  assert.equal(ui.isButtonDisabled("Apply expansion"), true)
  await ui.clickButton("Abort Maintenance Mode")
  await ui.confirmDialog()
  assert.ok(ui.paths.includes("POST pools:exitMaintenance"))
  assert.ok(!ui.paths.includes("POST pools:reload"))
})

test("a topology reader gets one list per refresh and no controls for a multi-pool snapshot", async (t) => {
  const pools = Array.from({ length: 40 }, (_, i) => ({ ...poolRow, name: "pools/" + String(i).padStart(64, "0") }))
  const page = { ...filePage(idle), pools }
  const ui = await mountFile(t, [fileOffer, page, page], false, fileMethods, { deniedActions: ["admin:Decommission"] })
  await ui.clickButton("Refresh")
  for (const label of ["Manage", "Configure pools"]) assert.equal(ui.buttonsByLabel(label).length, 0)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools", "GET pools"])
})

test("a rebalance-only operator refreshes one run without requesting the pool inventory", async (t) => {
  const methods = [...fileMethods, "GetRebalance"]
  const run = { name: "rebalance", pools: [], state: "NOT_STARTED", pendingTerminalReload: false }
  const ui = await mountFile(t, [{ ...fileOffer, methods }, run, run], false, methods, {
    page: "rebalance",
    allowedPaths: ["/rebalance"],
  })
  await ui.clickButton("Refresh")
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET rebalance", "GET rebalance"])
})

function blockedRetirement(state?: string) {
  const decommission = state
    ? { name: "decommissions/" + "e".repeat(64), pools: [poolRow.name], etag: '"cancel"', progress: { state } }
    : undefined
  return { ...filePage(idle), pools: [{ ...poolRow, state: "BLOCKED", decommission }] }
}

for (const state of ["CANCELLED", "FAILED"]) {
  test("decommission cannot clear without V5 controls for " + state, async (t) => {
    const ui = await mountFile(t, [fileOffer, blockedRetirement(state)], false, fileMethods, { page: "decommission" })
    assert.equal(ui.buttonsByLabel("Manage").length, 0)
    assert.equal(ui.buttonsByLabel("Clear Decommission").length, 0)
    assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools"])
    assert.equal(ui.calls.length, 0)
  })
}

test("a revoked decommission grant prevents entering the cleanup workflow", async (t) => {
  const ui = await mountFile(t, [movementOffer, blockedRetirement("CANCELLED")], true, movementMethods, {
    page: "decommission",
  })
  await ui.clickButton("Manage")
  assert.equal(ui.buttonsByLabel("Manage").length, 0)
  assert.equal(ui.calls.length, 0)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools"])
})

for (const [reason, page] of Object.entries({
  "a blocked row without a record": blockedRetirement(),
  "a different blocked pool without a record": {
    ...filePage(idle),
    pools: [...blockedRetirement("CANCELLED").pools, { ...poolRow, name: "pools/" + "b".repeat(64), state: "BLOCKED" }],
  },
  "a completed record": blockedRetirement("COMPLETE"),
  "an expired retirement sample": {
    ...blockedRetirement("CANCELLED"),
    decommissionStatus: { state: "AVAILABLE", stale: true },
  },
  "an unavailable rebalance sample": { ...blockedRetirement("FAILED"), rebalanceStatus: { state: "UNAVAILABLE" } },
})) {
  test("decommission keeps management closed for " + reason, async (t) => {
    const ui = await mountFile(t, [fileOffer, page], false, fileMethods, { page: "decommission" })
    assert.equal(ui.buttonsByLabel("Manage").length, 0)
    assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools"])
  })
}

test("a cancelled retirement does not enable a new expansion", async (t) => {
  const ui = await mountFile(t, [fileOffer, blockedRetirement("CANCELLED")])
  assert.equal(ui.buttonsByLabel("Manage").length, 0)
  assert.equal(ui.buttonsByLabel("Configure pools").length, 0)
})

test("decommission does not offer a new start after a timed-out conflict sample", async (t) => {
  const page = { ...filePage(idle), rebalanceStatus: { state: "UNAVAILABLE" } }
  const ui = await mountFile(t, [movementOffer, page, filePage(idle)], false, movementMethods, { page: "decommission" })
  assert.equal(ui.buttonsByLabel("Manage").length, 0)
  await ui.clickButton("Refresh")
  assert.equal(ui.buttonsByLabel("Manage").length, 1)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools", "GET pools"])
})

const movementMethods = [
  "ListPools",
  "CreateDecommission",
  "CancelDecommission",
  "ClearDecommission",
  "GetRebalance",
  "StartRebalance",
  "GetOperation",
  "CancelOperation",
]
const movementOffer = { ...fileOffer, methods: movementMethods }
const activeRun = {
  name: "rebalance",
  state: "RUNNING",
  pendingTerminalReload: false,
  pools: [],
  operation: "operations/rebalance-" + reloadId,
}

test("V5 pool cleanup uses the selected record, not a numeric pool or a legacy status lookup", async (t) => {
  const page = blockedRetirement("CANCELLED")
  const ui = await mountFile(t, [movementOffer, page, {}, filePage(idle)], false, movementMethods, {
    page: "decommission",
  })
  await ui.clickButton("Manage")
  await ui.clickButton("Clear Decommission")
  assert.equal(ui.paths.length, 2)
  await ui.confirmDialog()
  assert.equal(ui.calls.length, 0)
  assert.deepEqual(ui.paths, [
    "GET apiCapabilities",
    "GET pools",
    "POST decommissions/" + "e".repeat(64) + ":clear",
    "GET pools",
  ])
})

test("V5 pool movement never hands an inconclusive start to the legacy page", async (t) => {
  const second = { ...poolRow, name: "pools/" + "b".repeat(64) }
  const page = { ...filePage(idle), pools: [poolRow, second] }
  const ui = await mountFile(t, [movementOffer, page, new Error("response lost"), page], false, movementMethods, {
    page: "decommission",
  })
  await ui.clickButton("Manage")
  await ui.clickButton("Start Decommission")
  await ui.confirmDialog()
  assert.equal(ui.calls.length, 0)
  assert.equal(ui.buttonsByLabel("Start Decommission").length, 0)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools", "POST decommissions"])
  await ui.clickButton("Refresh")
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools", "POST decommissions", "GET pools"])
})

test("V5 stop keeps the selected generation and displays propagation without requiring pool access", async (t) => {
  const operation = {
    name: activeRun.operation,
    done: false,
    metadata: { target: "rebalance", state: "STOPPING", cancelable: false, pendingTerminalReload: true, pools: [] },
  }
  const stopped = {
    ...activeRun,
    state: "STOPPING",
    pendingTerminalReload: true,
    stopPropagation: { stopFailureCount: 2, terminalReloadFailureCount: 1 },
  }
  const ui = await mountFile(t, [movementOffer, activeRun, {}, operation, stopped], false, movementMethods, {
    page: "rebalance",
    allowedPaths: ["/rebalance"],
  })
  await ui.clickButton("Manage")
  await ui.clickButton("Stop rebalance")
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET rebalance"])
  await ui.confirmDialog()
  assert.equal(ui.calls.length, 0)
  assert.deepEqual(ui.paths, [
    "GET apiCapabilities",
    "GET rebalance",
    "POST " + activeRun.operation + ":cancel",
    "GET " + activeRun.operation,
    "GET rebalance",
  ])
  assert.match(ui.container.textContent ?? "", /Stop propagation failures: 2/)
  assert.match(ui.container.textContent ?? "", /Terminal reload failures: 1/)
  assert.equal(ui.buttonsByLabel("Stop rebalance").length, 0)
})

test("V5 pool movement cannot stop a successor after a refresh changes the current operation", async (t) => {
  const ui = await mountFile(
    t,
    [movementOffer, activeRun, { ...activeRun, operation: activeRun.operation.replace("78c3", "ccc3") }],
    false,
    movementMethods,
    { page: "rebalance", allowedPaths: ["/rebalance"] },
  )
  await ui.clickButton("Manage")
  await ui.clickButton("Stop rebalance")
  await ui.clickButton("Refresh")
  await ui.confirmDialog()
  assert.equal(ui.calls.length, 0)
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET rebalance", "GET rebalance"])
})

for (const mode of ["decommission", "rebalance"] as const) {
  test("V5 " + mode + " retains eligible pools from the same snapshot on a one-row last page", async (t) => {
    const pools = Array.from({ length: 50 }, (_, i) => ({ ...poolRow, name: "pools/" + String(i).padStart(64, "0") }))
    const rebalance = { state: "NOT_STARTED", pendingTerminalReload: false }
    const last = { ...filePage(idle), rebalanceStatus: { state: "AVAILABLE" }, rebalance }
    const first = { ...last, pools, nextPageToken: "final-page" }
    const detail = { ...rebalance, name: "rebalance", pools: [] }
    const answers: unknown[] = [movementOffer, first, last]
    if (mode === "rebalance") answers.push(detail)
    answers.push(new Error("lost receipt"), last)
    const ui = await mountFile(t, answers, false, movementMethods, { page: mode })
    await ui.clickButton("Next Page")
    await ui.clickButton("Manage")
    const action = mode === "decommission" ? "Start Decommission" : "Start Rebalance"
    assert.equal(ui.buttonsByLabel(action).length, 1)
    await ui.clickButton(action)
    await ui.confirmDialog()
    assert.equal(ui.calls.length, 0)
    assert.deepEqual(
      ui.paths.filter((p) => p.startsWith("POST ")),
      [mode === "decommission" ? "POST decommissions" : "POST cluster:startRebalance"],
    )
    await ui.clickButton("Refresh")
    if (mode === "decommission") {
      await ui.clickButton("Manage")
      assert.equal(ui.buttonsByLabel(action).length, 0)
    }
  })
}

test("V5 retirement polling cannot invalidate an open cancellation dialog", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const active = blockedRetirement("RUNNING")
  active.pools[0].state = "DECOMMISSIONING"
  const stopped = blockedRetirement("CANCELLED")
  const ui = await mountFile(
    t,
    [movementOffer, active, stopped.pools[0].decommission, stopped],
    false,
    movementMethods,
    { page: "decommission" },
  )
  await ui.clickButton("Manage")
  await ui.clickButton("Cancel")
  await ui.render()
  await React.act(async () => {
    t.mock.timers.tick(5500)
  })
  assert.deepEqual(ui.paths, ["GET apiCapabilities", "GET pools"])
  await ui.confirmDialog()
  assert.deepEqual(ui.paths, [
    "GET apiCapabilities",
    "GET pools",
    "POST decommissions/" + "e".repeat(64) + ":cancel",
    "GET pools",
  ])
  assert.equal(ui.calls.length, 0)
})
