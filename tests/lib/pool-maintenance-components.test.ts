import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import i18next from "i18next"
import ts from "typescript"
import { createByteFormatter } from "../../lib/storage-units"
import { ApiClient } from "../../lib/api-client"
import { ApiErrorHandler } from "../../lib/api-error-handler"
import type { PoolMaintenancePanel as PanelComponent } from "../../components/pools/maintenance-panel"
import type { PoolsOverviewCard as OverviewComponent } from "../../components/pools/overview"

type PanelProps = React.ComponentProps<typeof PanelComponent>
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
  "@/contexts/api-context": ["useApi"],
  "@/hooks/use-permissions": ["usePermissions", "useActionChecks"],
  "@/hooks/use-s3-express": ["useS3ExpressCapabilities"],
  "react-i18next": ["useTranslation"],
  "@/contexts/storage-unit-context": ["useFormatBytes"],
  "next/link": ["default"],
  "@/lib/feedback/message": ["useMessage"],
  "@/lib/feedback/dialog": ["useDialog"],
  "@/components/ui/button": ["Button", "buttonVariants"],
  "@/components/ui/alert": ["Alert", "AlertDescription", "AlertTitle"],
  "@/components/ui/badge": ["Badge"],
  "@/components/ui/card": ["Card", "CardContent", "CardDescription", "CardHeader", "CardTitle"],
  "@/components/ui/input": ["Input"],
  "@/components/ui/label": ["Label"],
  "@/components/ui/progress": ["Progress"],
  "@/components/ui/spinner": ["Spinner"],
  "@/components/ui/textarea": ["Textarea"],
  "@/components/ui/table": ["Table", "TableBody", "TableCaption", "TableCell", "TableHead", "TableHeader", "TableRow"],
  "@/components/page": ["Page"],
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
const panelUrl = moduleUrl("components/pools/maintenance-panel.tsx", { "@/hooks/use-pool-operations": hookUrl })
const expandPageUrl = moduleUrl("app/(dashboard)/pool-expand/page.tsx", {
  "@/hooks/use-pool-operations": hookUrl,
  "@/components/pools/overview": overviewUrl,
  "@/components/pools/maintenance-panel": panelUrl,
})
const rebalancePageUrl = moduleUrl("app/(dashboard)/rebalance/page.tsx", {
  "@/hooks/use-pool-operations": hookUrl,
  "@/components/pools/overview": overviewUrl,
})
const decommissionPageUrl = moduleUrl("app/(dashboard)/pool-decommission/page.tsx", {
  "@/hooks/use-pool-operations": hookUrl,
})

const { PoolMaintenancePanel } = (await import(panelUrl)) as { PoolMaintenancePanel: typeof PanelComponent }
const { PoolsOverviewCard } = (await import(overviewUrl)) as { PoolsOverviewCard: typeof OverviewComponent }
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

function readyPreflight(overrides: Record<string, unknown> = {}) {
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
      candidateVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
      diff: {
        kind: "expand",
        currentPools: [],
        targetPools: [
          {
            poolIndex: 0,
            cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}",
            setCount: 1,
            drivesPerSet: 16,
            parityDrives: 4,
            dataDrives: 12,
            endpointCount: 16,
            hosts: ["node1:9000"],
          },
          {
            poolIndex: 1,
            cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}",
            setCount: 1,
            drivesPerSet: 16,
            parityDrives: 4,
            dataDrives: 12,
            endpointCount: 16,
            hosts: ["node5:9000"],
          },
        ],
        addedPools: [{ poolIndex: 1, cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}" }],
        removedPools: [],
        retainedPools: [{ poolIndex: 0, cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}" }],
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
    props?: PanelProps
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
  const enterPayload =
    options.enterResponse ?? baseStatus({ active: true, mode: options.props?.mode ?? "expand", configLocked: true })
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
          data = enterPayload
          code = enterHttp
        } else if (path.endsWith("/pools/config/check")) {
          data = checkPayload
          code = checkHttp
        } else if (path.endsWith("/pools/preflight")) {
          data = preflightPayload
          code = preflightHttp
        } else if (path.endsWith("/pools/maintenance/exit")) {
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

  const mocks = {
    useApi: () => api,
    usePermissions: () => permissions,
    useActionChecks: () => {},
    useS3ExpressCapabilities: () => ({ capabilities: null, isLoading: false }),
    useFormatBytes: () => createByteFormatter(undefined, "en-US"),
    useTranslation: () => ({ t: translate }),
    useMessage: () => messageApi,
    useDialog: () => dialogApi,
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
      React.createElement("input", { id, value, onChange, placeholder, disabled, className }),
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
    PageHeader: ({ children, actions }: UiProps) => React.createElement("header", null, children, actions),
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })

  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let currentProps: PanelProps = options.props ?? { mode: "expand" }
  let unmounted = false

  const render = async (nextProps?: Partial<PanelProps>) => {
    if (nextProps) currentProps = { ...currentProps, ...nextProps }
    const element =
      options.page === "rebalance"
        ? React.createElement(RebalancePage)
        : options.page === "decommission"
          ? React.createElement(PoolDecommissionPage)
          : options.page
            ? React.createElement(PoolExpandPage)
            : React.createElement(PoolMaintenancePanel, currentProps)
    await React.act(async () => {
      root.render(element)
    })
  }

  const clickButton = async (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)
    assert.ok(button, `expected button "${label}"`)
    await React.act(async () => {
      button.click()
    })
  }

  const changeTextarea = async (value: string) => {
    const textarea = container.querySelector("textarea") as
      | (HTMLTextAreaElement & { _valueTracker?: { setValue: (v: string) => void } })
      | null
    assert.ok(textarea, "expected textarea")
    await React.act(async () => {
      const previous = textarea.value
      const descriptor = Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, "value")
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

test("mounting PoolMaintenancePanel fetches maintenance status exactly once and renders read-only server config path", async (t) => {
  const ui = await mountTest(t, { props: { mode: "expand" } })

  const statusCalls = ui.calls.filter((c) => c.path.endsWith("/pools/maintenance/status"))
  assert.equal(statusCalls.length, 1)
  assert.equal(ui.container.textContent?.includes("/etc/default/rustfs"), true)
  assert.equal(ui.container.querySelectorAll("input").length, 1)
  assert.equal(
    ui.container.querySelector("input")?.getAttribute("placeholder"),
    "e.g. Expand cluster with pool node{5...8}",
  )
})

test("missing admin:Decommission renders Read-Only View and disables all mutating and probing controls", async (t) => {
  const ui = await mountTest(t, {
    props: { mode: "expand" },
    deniedActions: ["admin:Decommission"],
  })

  assert.equal(ui.container.textContent?.includes("Read-Only View"), true)
  assert.equal(ui.isButtonDisabled("Enter Maintenance Mode"), true)
  assert.equal(ui.isButtonDisabled("Check Configuration"), true)
  assert.equal(ui.isButtonDisabled("Run Preflight Check"), true)
  assert.equal(ui.isButtonDisabled("Exit Maintenance & Hot-Reload"), true)
  assert.equal(ui.isButtonDisabled("Refresh"), false)
  assert.equal((ui.container.querySelector("textarea") as HTMLTextAreaElement | null)?.disabled, true)
})

test("POST 403 responses pass suppress403Redirect and show inline error toast without /403/ redirect", async (t) => {
  const ui = await mountTest(t, {
    props: { mode: "expand" },
    checkCode: 403,
  })

  await ui.clickButton("Check Configuration")
  const postCall = ui.calls.find((c) => c.path.endsWith("/pools/config/check"))
  assert.ok(postCall)
  assert.equal(postCall.suppress403Redirect, true)
  assert.equal(ui.forbiddenRedirects(), 0)
  assert.deepEqual(ui.toasts.error, ["Forbidden by IAM"])
})

test("editing volumesSpec or clicking Fill Remaining Pools invalidates preflight readiness and disables hot-reload", async (t) => {
  const decommStatus = baseStatus({
    active: true,
    mode: "decommission",
    configLocked: true,
    activeVolumes: ["https://node{1...4}:9000/data/rustfs{1...4}", "https://node{5...8}:9000/data/rustfs{1...8}"],
    activePools: [
      {
        poolIndex: 0,
        cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}",
        setCount: 1,
        drivesPerSet: 16,
        parityDrives: 4,
        dataDrives: 12,
        endpointCount: 16,
        hosts: ["node1:9000"],
        decommissionComplete: true,
      },
      {
        poolIndex: 1,
        cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}",
        setCount: 1,
        drivesPerSet: 16,
        parityDrives: 4,
        dataDrives: 12,
        endpointCount: 16,
        hosts: ["node5:9000"],
        decommissionComplete: false,
      },
    ],
  })

  const ui = await mountTest(t, {
    props: { mode: "decommission" },
    statusResponse: decommStatus,
  })

  await ui.clickButton("Run Preflight Check")
  assert.equal(ui.isButtonDisabled("Exit Maintenance & Hot-Reload"), false)

  await ui.changeTextarea("https://node{5...8}:9000/data/rustfs{1...4}")
  assert.equal(ui.isButtonDisabled("Exit Maintenance & Hot-Reload"), true)
  assert.equal(ui.container.textContent?.includes("Ready to Exit Maintenance Mode & Hot-Reload"), false)

  await ui.clickButton("Run Preflight Check")
  assert.equal(ui.isButtonDisabled("Exit Maintenance & Hot-Reload"), false)

  await ui.clickButton("Fill Remaining Pools")
  assert.equal(ui.isButtonDisabled("Exit Maintenance & Hot-Reload"), true)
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
    props: { mode: "expand" },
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

  await ui.clickButton("Run Preflight Check")
  ui.toasts.success.length = 0

  await ui.clickButton("Exit Maintenance & Hot-Reload")
  assert.equal(
    ui.lastDialog()?.content,
    "Apply the validated pool topology live without restarting the cluster (pools: 1 -> 2, process PID 4242 preserved)?",
  )

  await ui.confirmDialog()

  assert.equal(ui.toasts.success.length, 0)
  assert.equal(ui.toasts.warning.length, 1)
  assert.equal(ui.container.textContent?.includes("Zero-Downtime Hot-Reload Succeeded"), false)
  assert.equal(ui.container.textContent?.includes("Hot-Reload Partially Applied — Peer Convergence Required"), true)
  assert.equal(ui.container.textContent?.includes("peer commit timed out"), true)
  assert.equal(ui.container.textContent?.includes("Ready to Exit Maintenance Mode & Hot-Reload"), false)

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
  ui.setStatusResponse(baseStatus({ active: false, activePoolCount: 2, topologyGeneration: 2 }))

  await ui.clickButton("Retry Unacknowledged Peers")
  assert.equal(ui.toasts.success.includes("All peers converged on generation 2"), true)
  assert.equal(ui.container.textContent?.includes("Zero-Downtime Hot-Reload Succeeded"), true)
})

test("noop exit renders neutral Maintenance Mode Exited (No Topology Changes) instead of hot-reload success", async (t) => {
  const ui = await mountTest(t, {
    props: { mode: "expand" },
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

  await ui.clickButton("Run Preflight Check")
  ui.toasts.success.length = 0
  await ui.clickButton("Exit Maintenance & Hot-Reload")
  await ui.confirmDialog()

  assert.equal(ui.toasts.success.length, 0)
  assert.equal(ui.toasts.info.length, 1)
  assert.equal(ui.container.textContent?.includes("Maintenance Mode Exited (No Topology Changes)"), true)
  assert.equal(ui.container.textContent?.includes("Zero-Downtime Hot-Reload Succeeded"), false)
})

test("PoolExpandPage shows Supported for a single-pool cluster, renders actual erasure stripe geometry, and gates /rebalance link", async (t) => {
  const ui = await mountTest(t, {
    page: true,
    allowedPaths: ["/pool-expand"],
  })

  assert.equal(ui.container.textContent?.includes("Supported"), true)
  assert.equal(ui.container.textContent?.includes("Unsupported"), false)
  assert.equal(ui.container.textContent?.includes("Erasure Stripe Geometry"), true)
  assert.equal(ui.container.textContent?.includes("1 x 16 (EC:12+4)"), true)
  assert.equal(ui.container.querySelector('a[href="/rebalance"]'), null)
  void PoolsOverviewCard
})

test("PoolMaintenancePanel renders visible destructive alerts on check, preflight, and hot-reload backend errors", async (t) => {
  const ui = await mountTest(t, {
    props: { mode: "expand" },
    statusResponse: baseStatus({ active: true, mode: "expand", configLocked: true }),
    checkCode: 400,
    checkResponse: { Code: "InvalidArgument", Message: "stripe width mismatch: expected 16, got 4" },
  })

  await ui.clickButton("Check Configuration")
  const checkAlert = Array.from(ui.container.querySelectorAll('[role="alert"][data-variant="destructive"]')).find(
    (el) => el.textContent?.includes("stripe width mismatch: expected 16, got 4"),
  )
  assert.ok(checkAlert, "expected visible destructive alert for check configuration error")

  ui.setPreflightResponse({ Code: "Conflict", Message: "peer node2 parity mismatch" }, 409)
  await ui.clickButton("Run Preflight Check")
  const preflightAlert = Array.from(ui.container.querySelectorAll('[role="alert"][data-variant="destructive"]')).find(
    (el) => el.textContent?.includes("peer node2 parity mismatch"),
  )
  assert.ok(preflightAlert, "expected visible destructive alert for preflight error")

  ui.setPreflightResponse(readyPreflight(), 200)
  await ui.clickButton("Run Preflight Check")
  ui.setExitResponse({ Code: "InternalError", Message: "failed to persist config file on disk" }, 500)
  await ui.clickButton("Exit Maintenance & Hot-Reload")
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
  assert.equal(errUi.container.textContent?.includes("Pool overview for the current cluster state."), false)
})

test("status load failure fails closed with controls disabled while keeping Refresh enabled for recovery", async (t) => {
  const ui = await mountTest(t, {
    props: { mode: "expand" },
    statusCode: 500,
  })

  assert.equal(ui.container.textContent?.includes("Maintenance Status Unavailable"), true)
  assert.equal(ui.isButtonDisabled("Enter Maintenance Mode"), true)
  assert.equal(ui.isButtonDisabled("Check Configuration"), true)
  assert.equal(ui.isButtonDisabled("Run Preflight Check"), true)
  assert.equal(ui.isButtonDisabled("Exit Maintenance & Hot-Reload"), true)
  assert.equal(ui.isButtonDisabled("Refresh"), false)

  ui.setStatusResponse(baseStatus(), 200)
  await ui.clickButton("Refresh")
  assert.equal(ui.isButtonDisabled("Enter Maintenance Mode"), false)
})

test("durable pendingCommit on status load renders peer convergence alert and diagnostics render mobile cards", async (t) => {
  const ui = await mountTest(t, {
    props: { mode: "decommission" },
    statusResponse: baseStatus({
      active: true,
      mode: "decommission",
      configLocked: true,
      lastError: "previous commit timed out on node3",
      pendingCommit: {
        targetGeneration: 2,
        unacknowledgedPeers: ["node3:9000"],
      },
    }),
    preflightResponse: readyPreflight({
      ready: false,
      readyForHotReload: false,
      configCheck: {
        ...readyPreflight().configCheck,
        mode: "decommission",
        transitionKind: "decommission",
        diff: {
          kind: "decommission",
          currentPools: [],
          targetPools: [
            {
              poolIndex: 0,
              cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}",
              setCount: 1,
              drivesPerSet: 16,
              parityDrives: 4,
              dataDrives: 12,
              endpointCount: 16,
              hosts: ["node5:9000"],
            },
          ],
          addedPools: [],
          removedPools: [
            {
              poolIndex: 0,
              cmdLine: "https://node{1...4}:9000/data/rustfs{1...4}",
              setCount: 1,
              drivesPerSet: 16,
              parityDrives: 4,
              dataDrives: 12,
              endpointCount: 16,
              hosts: ["node1:9000"],
            },
          ],
          retainedPools: [{ poolIndex: 1, cmdLine: "https://node{5...8}:9000/data/rustfs{1...8}" }],
          errors: [],
          warnings: [],
        },
      },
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

  assert.equal(ui.container.textContent?.includes("Pending Topology Commit Requires Peer Convergence"), true)
  assert.equal(ui.container.textContent?.includes("node3:9000"), true)
  assert.equal(ui.container.textContent?.includes("previous commit timed out on node3"), true)
  assert.equal(ui.isButtonDisabled("Retry Unacknowledged Peers"), false)

  await ui.clickButton("Run Preflight Check")
  const text = ui.container.textContent ?? ""
  assert.equal(text.includes("Removed"), true)
  assert.equal(text.includes("Formats Pending"), true)
  assert.equal(text.includes("gRPC dial timeout"), true)
  assert.equal(text.includes("Candidate Disk Probe Diagnostics"), true)
  assert.equal(text.includes("mount missing"), true)
  assert.equal(ui.container.querySelectorAll(".md\\:hidden").length >= 3, true)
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
  assert.equal(ui.isButtonDisabled("Enter Maintenance Mode"), true)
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
