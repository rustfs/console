import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement, useEffect, type ReactElement, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import { renderToStaticMarkup } from "react-dom/server"
import { Window } from "happy-dom"
import { flexRender, type CellContext } from "@tanstack/react-table"
import ts from "typescript"
import { createByteFormatter } from "../../lib/storage-units"
import { createAdminClient, type AdminClient } from "../../lib/admin-client"
import { ApiClient, type ApiTransport } from "../../lib/api-client"
import { ApiErrorHandler } from "../../lib/api-error-handler"
import { vectorAccess } from "../../lib/vectors/access"
import { accountSnapshot } from "../../lib/admin-account"
import { bucketSettings } from "../../lib/admin-bucket-settings"
import type { usePermissions as UsePermissions } from "../../hooks/use-permissions"
import type { PermissionRequest, PermissionResult } from "../../lib/effective-permissions"

const mocksKey = Symbol.for("browser-permission-refresh")
const mockExports: Record<string, string[]> = {
  "@/contexts/auth-context": ["useAuth"],
  "@/contexts/api-context": ["useApiOptional", "useAdminOptional", "useApiReady", "useAdmin"],
  "@/contexts/s3-context": ["useS3Ready"],
  "next/navigation": ["useRouter", "usePathname", "useSearchParams"],
  "react-i18next": ["useTranslation"],
  "@/contexts/storage-unit-context": ["useFormatBytes"],
  "@remixicon/react": ["RiAddLine", "RiRefreshLine", "RiArchiveLine", "RiSettings5Line", "RiDeleteBin5Line"],
  "@/components/ui/button": ["Button", "buttonVariants"],
  "@/components/ui/toggle-group": ["ToggleGroup", "ToggleGroupItem"],
  "@/hooks/use-iam-actions": ["useIamActions"],
  "@/components/ui/spinner": ["Spinner"],
  "@/components/search-input": ["SearchInput"],
  "@/components/page": ["Page"],
  "@/components/enterprise/entry": ["EnterpriseSupportPrompt"],
  "@/components/page-header": ["PageHeader"],
  "@/components/data-table/data-table": ["DataTable"],
  "@/hooks/use-data-table": ["useDataTable"],
  "@/components/buckets/open-location": ["OpenLocation"],
  "@/components/tasks/stats-button": ["TaskStatsButton"],
  "@/components/buckets/new-form": ["BucketNewForm"],
  "@/components/buckets/actions": ["BucketActions"],
  "@/components/buckets/usage-overview": ["BucketUsageOverview"],
  "@/tests/fixtures/legacy/usage": ["useLegacyReader"],
  "@/components/kv-cache/directory": ["useKvDirectory"],
  "@/hooks/use-object": ["useObject"],
  "@/lib/feedback/dialog": ["useDialog"],
  "@/lib/feedback/message": ["useMessage"],
  "./content": ["BrowserContent"],
}

function moduleUrl(path: string, overrides: Record<string, string> = {}) {
  const source = ts.transpileModule(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const rewritten = source.replace(/from "([^"]+)"/g, (match, specifier: string) => {
    let url = overrides[specifier]
    if (!url && mockExports[specifier]) {
      const stub = mockExports[specifier]
        .map(
          (name) =>
            `export function ${name}(...args) { return globalThis[Symbol.for("browser-permission-refresh")].${name}(...args) }`,
        )
        .join("\n")
      url = `data:text/javascript,${encodeURIComponent(stub)}`
    }
    if (!url && specifier === "next/link") {
      url = `data:text/javascript,${encodeURIComponent(`import { createElement } from "${import.meta.resolve("react")}"; export default function Link({children, ...props}) { return createElement("a", props, children) }`)}`
    }
    return `from "${url ?? (specifier.startsWith("@/") ? specifier : import.meta.resolve(specifier))}"`
  })
  return `data:text/javascript,${encodeURIComponent(rewritten)}`
}

const permissionsUrl = moduleUrl("hooks/use-permissions.tsx")
const overrides = {
  "@/hooks/use-permissions": permissionsUrl,
  "@/hooks/use-bucket-page": moduleUrl("hooks/use-bucket-page.ts", { "@/hooks/use-permissions": permissionsUrl }),
  "@/components/buckets/name-cell": moduleUrl("components/buckets/name-cell.tsx"),
  "@/components/buckets/pages": moduleUrl("components/buckets/pages.tsx", {
    "@/components/data-table/cursor-pagination": moduleUrl("components/data-table/cursor-pagination.tsx"),
  }),
}
const { PermissionsProvider, usePermissions } = (await import(
  permissionsUrl
)) as typeof import("../../hooks/use-permissions")
const { useAccount, useAccountProfile } = (await import(
  moduleUrl("hooks/use-account.ts", overrides)
)) as typeof import("../../hooks/use-account")
const { DashboardAuthGuard } = (await import(
  moduleUrl("components/dashboard-auth-guard.tsx", overrides)
)) as typeof import("../../components/dashboard-auth-guard")
const { default: BrowserPage } = (await import(
  moduleUrl("app/(dashboard)/browser/page.tsx", overrides)
)) as typeof import("../../app/(dashboard)/browser/page")
const { BucketList } = (await import(
  moduleUrl("components/buckets/list.tsx", overrides)
)) as typeof import("../../components/buckets/list")
// Only the historical accountinfo/observed_usage cases use this old
// consumer. All management tests import the production page hook above.
const historyOverrides = {
  ...overrides,
  "@/hooks/use-bucket-page": moduleUrl("tests/fixtures/legacy/usage-page.ts", {
    "@/hooks/use-permissions": permissionsUrl,
  }),
}
const { default: UsageBrowser } = await import(moduleUrl("app/(dashboard)/browser/page.tsx", historyOverrides))
const { BucketList: UsageList } = await import(moduleUrl("components/buckets/list.tsx", historyOverrides))
const { useFirstAccessibleDashboardRoute } = (await import(
  moduleUrl("hooks/use-first-accessible-dashboard-route.ts", overrides)
)) as typeof import("../../hooks/use-first-accessible-dashboard-route")

const policy = JSON.stringify({
  Version: "2012-10-17",
  Statement: [{ Effect: "Allow", Action: ["console:Browser"], Resource: ["*"] }],
})
const accountInfo = (objects = 1) => ({ policy, buckets: [{ name: "test-bucket", objects, size: objects * 100 }] })
const temporaryFailures = [
  ["network", () => new TypeError("Network unavailable")],
  ["HTTP 500", () => Object.assign(new Error("Server error"), { status: 500 })],
  ["HTTP 503", () => Object.assign(new Error("Service unavailable"), { status: 503 })],
] as const
type Credentials = { AccessKeyId: string; SecretAccessKey: string; SessionToken: string }
type IdentityClient = Pick<AdminClient, "getAccountSession" | "checkAccountPermissions"> &
  Partial<Pick<AdminClient, "getAccountInfo" | "getAccountAdminStatus" | "getBucketSettings">>
type Api = {
  get: (path: string) => Promise<unknown>
  post?: (path: string, body: unknown) => Promise<unknown>
  preflight?: Pick<IdentityClient, "checkAccountPermissions">
  resolveUrl?: (path: string) => string
}
type UsageRow = { Name: string; Count?: number; SizeBytes?: number }
type UsageTable = {
  data: UsageRow[]
  columns: {
    accessorKey?: string
    id?: string
    cell?: (context: { row: { original: UsageRow } }) => ReactNode
  }[]
}

function makeApi(
  isAdmin = false,
  effective?: (check: PermissionRequest) => PermissionResult | Promise<PermissionResult>,
  deferOwners = false,
) {
  const requests: ReturnType<typeof Promise.withResolvers<unknown>>[] = []
  const ownerRequests: ReturnType<typeof Promise.withResolvers<unknown>>[] = []
  const permissionRequests: PermissionRequest[] = []
  const permissionBatches: PermissionRequest[][] = []
  const api: Api = {
    get(path) {
      if (path === "/is-admin") return Promise.resolve({ is_admin: isAdmin })
      if (path === "/account/info") {
        const request = Promise.withResolvers<unknown>()
        ownerRequests.push(request)
        if (!deferOwners) request.resolve({ is_admin: isAdmin })
        return request.promise
      }
      assert.equal(path, "/accountinfo?view=snapshot")
      const request = Promise.withResolvers<unknown>()
      requests.push(request)
      return request.promise
    },
  }
  if (effective) {
    api.preflight = {
      async checkAccountPermissions(checks) {
        const response = (await api.post!("/rustfs/admin/v5/account:checkPermissions", { checks })) as {
          results: Array<{ id: string; decision: string }>
        }
        return {
          results: response.results.map((row) => ({
            ...row,
            decision: row.decision.toUpperCase() as "ALLOWED" | "DENIED" | "UNKNOWN",
          })),
        }
      },
    }
    api.resolveUrl = (path) => `https://console.test/rustfs/admin/v5${path}`
    api.post = async (_path, body) => {
      const { checks } = body as { checks: PermissionRequest[] }
      permissionRequests.push(...checks)
      permissionBatches.push(checks)
      return {
        results: await Promise.all(checks.map(async (check) => ({ id: check.id, ...(await effective(check)) }))),
      }
    }
  }
  return { api, requests, ownerRequests, permissionRequests, permissionBatches }
}

async function mountBrowser(
  t: TestContext,
  options: {
    historicalUsage?: boolean
    kindFilter?: boolean
    surface?: "Browser" | "BucketList"
    bucketName?: string
    deniedPolicyStatus?: boolean
    isAdmin?: boolean
    search?: string
    effective?: (check: PermissionRequest) => PermissionResult | Promise<PermissionResult>
    deferOwners?: boolean
    usesDefaultS3Endpoint?: boolean
    listBucketsError?: Error
    readPage?: AdminClient["listBucketSummaries"]
    withNotices?: boolean
    admin?: IdentityClient
  } = {},
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previousDescriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const initial = makeApi(options.isAdmin, options.effective, options.deferOwners)
  const pollTimers = new Map<ReturnType<Window["setInterval"]>, () => void>()
  const setInterval = browser.setInterval.bind(browser)
  const clearInterval = browser.clearInterval.bind(browser)
  t.mock.method(
    browser,
    "setInterval",
    (callback: Parameters<Window["setInterval"]>[0], delay?: number, ...args: unknown[]) => {
      if (delay !== 30000) return setInterval(callback, delay, ...args)
      const timer = setInterval(() => {}, delay)
      pollTimers.set(timer, () => callback(...args))
      return timer
    },
  )
  t.mock.method(browser, "clearInterval", (timer: ReturnType<Window["setInterval"]>) => {
    pollTimers.delete(timer)
    clearInterval(timer)
  })
  let api = initial.api
  let admin = options.admin
  let credentials: Credentials | undefined = { AccessKeyId: "first", SecretAccessKey: "secret", SessionToken: "token" }
  let isAdmin = false
  let pathname = "/browser"
  let searchParams = new URLSearchParams(options.search)
  let apiReady = true
  let s3Ready = true
  let mounts = 0
  let unmounts = 0
  let permissions: ReturnType<typeof UsePermissions>
  let firstRoute: ReturnType<typeof useFirstAccessibleDashboardRoute>
  const setIsAdmin = (value: boolean) => {
    isAdmin = value
  }
  const getIsLoggingOut = () => false
  const router = { replace: t.mock.fn(), push: t.mock.fn() }
  const listBuckets = t.mock.fn<(options?: { force?: boolean }) => Promise<unknown>>(async () => {
    if (options.listBucketsError) throw options.listBucketsError
    return { Buckets: [{ Name: options.bucketName ?? "test-bucket" }] }
  })
  const listBucketSummaries = t.mock.fn<AdminClient["listBucketSummaries"]>(
    options.readPage ??
      (async () => {
        if (options.listBucketsError) throw options.listBucketsError
        return { rows: [{ Name: options.bucketName ?? "test-bucket", CreationDate: "" }], nextPageToken: undefined }
      }),
  )
  const getBucketPolicyStatus = t.mock.fn(async () => {
    if (options.deniedPolicyStatus) throw new Error("AccessDenied")
    return { PolicyStatus: { IsPublic: false } }
  })
  const translate = (key: string, values: Record<string, unknown> = {}) =>
    Object.entries(values).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), key)
  const mocks = {
    ...Object.fromEntries(
      Object.values(mockExports)
        .flat()
        .map((name) => [name, () => null]),
    ),
    useAuth: () => ({ isAuthenticated: !!credentials, credentials, isAdmin, setIsAdmin, getIsLoggingOut }),
    useApiOptional: () => api,
    useAdminOptional: () => admin ?? api?.preflight,
    useApiReady: () => ({ isReady: apiReady }),
    useS3Ready: () => ({ isReady: s3Ready, usesDefaultEndpoint: options.usesDefaultS3Endpoint ?? false }),
    useRouter: () => router,
    usePathname: () => pathname,
    useSearchParams: () => searchParams,
    useFormatBytes: () => createByteFormatter(undefined, "en-US"),
    useTranslation: () => ({ t: translate }),
    useAdmin: () => ({ ...admin, listBucketSummaries }),
    useIamActions: () => ({ hasFeature: (feature: string) => options.kindFilter && feature === "BUCKET_KIND_FILTER" }),
    ToggleGroup: ({
      children,
      value: selected,
      onValueChange,
    }: {
      value: string[]
      children: ReactElement<{ value: string; children: ReactNode }>[]
      onValueChange: (values: string[]) => void
    }) =>
      children.map(({ props: { value, children } }) =>
        createElement(
          "button",
          { key: value, "aria-pressed": selected.includes(value), onClick: () => onValueChange([value]) },
          children,
        ),
      ),
    SearchInput: ({ onChange }: { onChange: (value: string) => void }) =>
      createElement("input", {
        onInput: (event: React.FormEvent<HTMLInputElement>) => onChange(event.currentTarget.value),
      }),
    useLegacyReader: () => ({ listBuckets, getBucketPolicyStatus, forceOnMount: options.surface !== "BucketList" }),
    useKvDirectory: () => ({ names: new Set<string>() }),
    useObject: () => ({}),
    useDataTable: (table: UsageTable) => ({ table }),
    BucketActions: ({ bucket }: { bucket: string }) => createElement("button", { "data-actions": bucket }),
    Button: ({ children, onClick }: { children: ReactNode; onClick: () => void }) =>
      createElement("button", { onClick }, children),
    EnterpriseSupportPrompt: ({ source }: { source: string }) => createElement("aside", { "data-support": source }),
    PageHeader: ({ children, actions }: { children: ReactNode; actions: ReactNode }) =>
      createElement("header", null, children, actions),
    DataTable: ({
      table,
      toolbar,
      errorTitle,
      errorDescription,
    }: {
      table: UsageTable
      toolbar?: ReactNode
      errorTitle?: string
      errorDescription?: string
    }) =>
      createElement(
        "div",
        null,
        toolbar,
        errorTitle,
        errorDescription ? createElement("p", null, errorDescription) : null,
        createElement(
          "output",
          null,
          JSON.stringify(table.data, (_key, value) => (typeof value === "bigint" ? value.toString() : value)),
        ),
        createElement(
          "table",
          null,
          createElement(
            "tbody",
            null,
            table.data.map((row) =>
              createElement(
                "tr",
                { key: row.Name, "data-bucket": row.Name },
                table.columns
                  .filter((column) =>
                    ["Name", "Count", "SizeBytes", "actions"].includes(column.accessorKey ?? column.id ?? ""),
                  )
                  .map((column) =>
                    createElement(
                      "td",
                      { key: column.accessorKey ?? column.id, "data-metric": column.accessorKey ?? column.id },
                      flexRender(column.cell, {
                        row: { original: row },
                        column: { columnDef: column },
                      } as CellContext<UsageRow, unknown>),
                    ),
                  ),
              ),
            ),
          ),
        ),
      ),
    BrowserContent: ({ bucketName }: { bucketName: string }) =>
      createElement("article", { "data-scoped-bucket": bucketName }, bucketName),
    Page: function Page({ children }: { children: ReactNode }) {
      useEffect(() => {
        mounts += 1
        return () => {
          unmounts += 1
        }
      }, [])
      return createElement("main", null, children)
    },
  }
  Reflect.set(globalThis, mocksKey, mocks)
  let profile: ReturnType<typeof useAccountProfile>
  function ProfileProbe() {
    profile = useAccountProfile()
    return null
  }
  function Probe() {
    permissions = usePermissions()
    firstRoute = useFirstAccessibleDashboardRoute()
    if (options.withNotices && permissions.hasFetchedPolicy) permissions.canAction("admin:ServerInfo")
    return null
  }
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  const render = async () => {
    await act(async () =>
      root.render(
        createElement(
          PermissionsProvider,
          null,
          createElement(Probe),
          createElement(
            DashboardAuthGuard,
            null,
            pathname.replace(/\/$/, "") === "/browser"
              ? options.surface === "BucketList"
                ? createElement(options.historicalUsage ? UsageList : BucketList, {
                    title: "Buckets",
                    emptyDescription: "No buckets",
                    getBucketHref: (name: string) => `/custom-buckets/${encodeURIComponent(name)}`,
                  })
                : createElement(options.historicalUsage ? UsageBrowser : BrowserPage)
              : pathname === "/account"
                ? createElement(ProfileProbe)
                : createElement("div", null, "Other page"),
          ),
        ),
      ),
    )
  }
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of previousDescriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  await render()
  return {
    browser,
    container,
    router,
    listBuckets,
    listBucketSummaries,
    pollTimers,
    getBucketPolicyStatus,
    requests: initial.requests,
    ownerRequests: initial.ownerRequests,
    permissionRequests: initial.permissionRequests,
    permissionBatches: initial.permissionBatches,
    get mounts() {
      return mounts
    },
    get unmounts() {
      return unmounts
    },
    get profile() {
      return profile
    },
    get permissions() {
      return permissions!
    },
    get firstRoute() {
      return firstRoute!
    },
    async resolve(index: number, info: unknown = accountInfo()) {
      assert.ok(initial.requests[index], `accountinfo request ${index} exists`)
      await act(async () => initial.requests[index].resolve(info))
    },
    async resolveOwner(index: number, owner: boolean) {
      assert.ok(initial.ownerRequests[index], `owner request ${index} exists`)
      await act(async () => initial.ownerRequests[index].resolve({ is_admin: owner }))
    },
    async poll() {
      assert.equal(pollTimers.size, 1, "one active bucket usage polling timer")
      await act(async () => {
        for (const callback of pollTimers.values()) callback()
      })
    },
    async refresh() {
      const button = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Refresh")
      assert.ok(button, "Browser refresh button remains available")
      await act(async () => button.click())
    },
    async flushAnnouncements() {
      await act(async () => t.mock.timers.tick(0))
    },
    async navigate(path: string) {
      const url = new URL(path, "https://console.test")
      pathname = url.pathname
      searchParams = url.searchParams
      await render()
    },
    async changeIdentity(next: Credentials | undefined, nextApi: Api = api, nextAdmin?: IdentityClient) {
      admin = nextAdmin
      credentials = next
      api = nextApi
      await render()
    },
    async readiness(nextApiReady: boolean, nextS3Ready: boolean) {
      apiReady = nextApiReady
      s3Ready = nextS3Ready
      await render()
    },
  }
}

test("the bucket query route consults that bucket before mounting callers without an identity scope", async (t) => {
  const mounted = await mountBrowser(t, {
    search: "bucket=alice-data&key=allowed%2F",
    effective: ({ action, bucket, prefix }) => ({
      decision: action === "s3:ListBucket" && bucket === "alice-data" && prefix === "allowed/" ? "allowed" : "denied",
    }),
  })
  await mounted.resolve(0, { policy: "" })
  assert.ok(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'))
  assert.equal(mounted.router.replace.mock.callCount(), 0)
  assert.ok(
    mounted.permissionRequests.some(
      ({ action, bucket, prefix }) => action === "s3:ListBucket" && bucket === "alice-data" && prefix === "allowed/",
    ),
  )
})

test("a late initial snapshot preserves the bucket decision but an explicit refresh rechecks access", async (t) => {
  let allowed = true
  const mounted = await mountBrowser(t, {
    search: "bucket=alice-data&key=allowed%2F",
    effective: ({ action, bucket, prefix }) => ({
      decision:
        allowed && action === "s3:ListBucket" && bucket === "alice-data" && prefix === "allowed/"
          ? "allowed"
          : "denied",
    }),
  })
  const context = { bucket: "alice-data", prefix: "allowed/" }
  await act(async () => {
    await mounted.permissions.loadAction({ action: "s3:ListBucket", context })
  })
  assert.equal(mounted.permissions.canAction("s3:ListBucket", context), true)
  const listingChecks = () =>
    mounted.permissionRequests.filter(
      ({ action, bucket, prefix }) => action === "s3:ListBucket" && bucket === "alice-data" && prefix === "allowed/",
    ).length
  assert.equal(listingChecks(), 1)
  await mounted.resolve(0, { policy: "" })
  assert.equal(listingChecks(), 1)
  assert.ok(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'))

  allowed = false
  const request = mounted.requests.length
  await act(async () => {
    void mounted.permissions.fetchUserPolicy()
  })
  await mounted.resolve(request, { policy: "" })
  assert.equal(listingChecks(), 2)
  assert.equal(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'), null)
  assert.ok(mounted.router.replace.mock.calls.some((call) => call.arguments[0] === "/403/"))
})

test("a known directory remains accessible with only a bucket-policy upload hint", async (t) => {
  const mounted = await mountBrowser(t, {
    search: "bucket=alice-data&key=incoming%2F",
    effective: ({ action, bucket }) =>
      action === "s3:PutObject" && bucket === "alice-data"
        ? { decision: "unknown", potential: true }
        : { decision: "denied" },
  })
  await mounted.resolve(0, { policy: "" })
  assert.ok(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'))
  assert.equal(mounted.router.replace.mock.callCount(), 0)
  assert.equal(
    await mounted.permissions.checkCapability("objects.upload", {
      bucket: "alice-data",
      objectKey: "incoming/file.txt",
    }),
    false,
  )
})

for (const outcome of ["allowed", "denied", "identity change", "route change"] as const) {
  test(`bucket-policy page state survives revalidation until ${outcome}`, async (t) => {
    let waiting = false
    let decision = "allowed"
    const gate = Promise.withResolvers<void>()
    const mounted = await mountBrowser(t, {
      search: "bucket=alice-data",
      effective: async ({ action, bucket }) => {
        if (waiting) await gate.promise
        return {
          decision:
            action === "s3:ListBucket" && bucket === "alice-data" ? (decision as "allowed" | "denied") : "denied",
        }
      },
    })
    await mounted.resolve(0, { policy: "" })
    const page = mounted.container.querySelector('[data-scoped-bucket="alice-data"]')!
    assert.ok(page)
    page.setAttribute("data-selection", "report.txt")
    waiting = true
    await act(async () => {
      void mounted.permissions.fetchUserPolicy()
    })
    await mounted.resolve(1, { policy: "" })
    assert.equal(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'), page)
    assert.equal(page.getAttribute("data-selection"), "report.txt")
    assert.equal(
      mounted.permissions.canCapability("objects.delete", { bucket: "alice-data", objectKey: "report.txt" }),
      false,
    )
    if (outcome === "identity change") {
      await mounted.changeIdentity({ AccessKeyId: "other", SecretAccessKey: "secret", SessionToken: "other" })
      assert.equal(mounted.container.contains(page), false)
    } else if (outcome === "route change") {
      await mounted.navigate("/browser?bucket=other-bucket")
      assert.equal(mounted.container.contains(page), false)
    }
    if (outcome === "denied") decision = "denied"
    await act(async () => gate.resolve())
    if (outcome === "allowed") assert.equal(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'), page)
    if (outcome === "denied") {
      assert.equal(mounted.container.contains(page), false)
      assert.ok(mounted.router.replace.mock.calls.some((call) => call.arguments[0] === "/403/"))
    }
  })
}

test("an exact-object query route checks object read permission rather than bucket listing", async (t) => {
  const mounted = await mountBrowser(t, {
    search: "bucket=alice-data&key=private%2Ffile.txt",
    effective: ({ action, bucket, object }) => ({
      decision:
        action === "s3:GetObject" && bucket === "alice-data" && object === "private/file.txt" ? "allowed" : "denied",
    }),
  })
  await mounted.resolve(0, { policy: "" })
  assert.ok(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'))
  assert.equal(mounted.router.replace.mock.callCount(), 0)
  assert.ok(
    mounted.permissionRequests.some(({ action, object }) => action === "s3:GetObject" && object === "private/file.txt"),
  )
})

for (const deniedPolicyStatus of [false, true]) {
  test(`Browser stays mounted during permission refresh when bucket policy status ${deniedPolicyStatus ? "is denied" : "succeeds"}`, async (t) => {
    const mounted = await mountBrowser(t, { historicalUsage: true, deniedPolicyStatus })
    assert.ok(mounted.container.querySelector('[role="status"]'))
    assert.equal(mounted.listBuckets.mock.callCount(), 0)
    assert.equal(mounted.firstRoute.isReady, false)
    await mounted.resolve(0)
    assert.ok(mounted.container.querySelector("main"), "background refresh retains the Browser")
    assert.equal(mounted.firstRoute.route, "/browser")
    assert.equal(mounted.permissions.isLoading, true)
    await mounted.resolve(1)
    assert.deepEqual([mounted.mounts, mounted.unmounts, mounted.requests.length], [1, 0, 2])
    assert.equal(mounted.listBuckets.mock.callCount(), 1)
    assert.equal(mounted.getBucketPolicyStatus.mock.callCount(), 1)
    assert.equal(mounted.router.replace.mock.callCount(), 0)
    const rows = JSON.parse(mounted.container.querySelector("output")!.textContent)
    assert.equal(rows[0].IsPublic, deniedPolicyStatus ? undefined : false)
    assert.ok(mounted.container.querySelector('[data-support="buckets"]'))
  })
}

test("manual refresh and returning to Browser still force fresh buckets and account usage", async (t) => {
  const mounted = await mountBrowser(t, { historicalUsage: true })
  await mounted.resolve(0)
  await mounted.resolve(1)
  await mounted.refresh()
  assert.equal(mounted.mounts, 1)
  assert.equal(mounted.firstRoute.isReady, true)
  await mounted.resolve(2, accountInfo(8))
  assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 8)
  await mounted.navigate("/account")
  await mounted.navigate("/browser")
  await mounted.resolve(3, accountInfo(12))
  assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 12)
  assert.deepEqual(
    mounted.listBuckets.mock.calls.map((call) => call.arguments[0]),
    [{ force: true }, { force: true }, { force: true }],
  )
  assert.deepEqual([mounted.mounts, mounted.unmounts, mounted.requests.length], [2, 1, 4])
})

for (const [usesDefaultS3Endpoint, status, showsConfiguration] of [
  [true, 404, true],
  [false, 404, false],
  [true, 403, false],
] as const) {
  test(`Browser ${showsConfiguration ? "shows" : "omits"} S3 configuration after ${status} with ${usesDefaultS3Endpoint ? "the default" : "an explicit"} endpoint`, async (t) => {
    t.mock.method(console, "error", () => {})
    const listBucketsError = Object.assign(new Error(`ListBuckets returned ${status}`), {
      $metadata: { httpStatusCode: status },
    })
    const mounted = await mountBrowser(t, {
      historicalUsage: true,
      isAdmin: true,
      usesDefaultS3Endpoint,
      listBucketsError,
    })
    await mounted.resolve(0)

    const configLink = mounted.container.querySelector('a[href="/config"]')
    assert.equal(configLink?.textContent, showsConfiguration ? "Server Configuration" : undefined)
    assert.equal(
      mounted.container.textContent.includes(
        "Use the remote RustFS API endpoint, including protocol and port if needed.",
      ),
      showsConfiguration,
    )
    assert.equal(mounted.container.textContent.includes("Create Bucket"), !showsConfiguration)
    assert.equal(mounted.container.querySelector("[data-support]"), null)
  })
}

for (const surface of ["Browser", "BucketList"] as const) {
  for (const olderOutcome of ["success", "failure"] as const) {
    test(`${surface} ignores an older polling ${olderOutcome} after a newer manual refresh completes`, async (t) => {
      const errors = t.mock.method(console, "error", () => {})
      const mounted = await mountBrowser(t, { historicalUsage: true, surface })
      await mounted.resolve(0)
      if (surface === "Browser") await mounted.resolve(1)
      const older = mounted.requests.length
      await mounted.poll()
      await mounted.refresh()
      assert.equal(mounted.requests.length, older + 2)
      const latest = accountInfo(90)
      await mounted.resolve(older + 1, latest)
      const revision = mounted.permissions.permissionVersion
      if (olderOutcome === "success") await mounted.resolve(older, accountInfo(7))
      else await act(async () => mounted.requests[older].reject(new Error("Older polling request failed")))

      assert.equal(mounted.permissions.userInfo, latest)
      assert.equal(mounted.permissions.permissionVersion, revision)
      assert.equal(mounted.permissions.isLoading, false)
      assert.equal(mounted.permissions.hasFetchedPolicy, true)
      assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 90)
      assert.equal(mounted.unmounts, 0)
      assert.equal(errors.mock.callCount(), 0)
    })
  }
}

for (const olderOutcome of ["success", "failure"] as const) {
  test(`an older ${olderOutcome} cannot clear loading or publish while the latest refresh is pending`, async (t) => {
    const errors = t.mock.method(console, "error", () => {})
    const mounted = await mountBrowser(t, { historicalUsage: true })
    await mounted.resolve(0)
    await mounted.resolve(1)
    const previous = mounted.permissions.userInfo
    const older = mounted.requests.length
    await mounted.poll()
    await mounted.refresh()
    if (olderOutcome === "success") await mounted.resolve(older, accountInfo(7))
    else await act(async () => mounted.requests[older].reject(new Error("Older polling request failed")))

    assert.equal(mounted.permissions.userInfo, previous)
    assert.equal(mounted.permissions.isLoading, true)
    assert.equal(mounted.permissions.hasFetchedPolicy, true)
    assert.equal(errors.mock.callCount(), 0)
    await mounted.resolve(older + 1, accountInfo(90))
    assert.equal(mounted.permissions.isLoading, false)
    assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 90)
  })
}

for (const olderOutcome of ["grant", "deny", "failure"] as const) {
  test(`an older owner ${olderOutcome} cannot replace the latest same-identity owner result`, async (t) => {
    const mounted = await mountBrowser(t, { historicalUsage: true, deferOwners: true })
    await mounted.resolve(0)
    await mounted.resolve(1)
    const older = mounted.requests.length
    await mounted.poll()
    await mounted.refresh()
    await mounted.resolve(older + 1, accountInfo(90))
    const latestOwner = olderOutcome !== "grant"
    await mounted.resolveOwner(older + 1, latestOwner)
    const context = { bucket: "test-bucket", objectKey: "unfinished/" }
    assert.equal(mounted.permissions.canCapability("objects.forceCleanup", context), latestOwner)

    if (olderOutcome === "failure")
      await act(async () => mounted.ownerRequests[older].reject(new Error("Older owner request failed")))
    else await mounted.resolveOwner(older, olderOutcome === "grant")
    assert.equal(mounted.permissions.canCapability("objects.forceCleanup", context), latestOwner)
  })
}

for (const surface of ["Browser", "BucketList"] as const) {
  test(`${surface} renders complete bucket statistics without scanner details`, async (t) => {
    const mounted = await mountBrowser(t, { historicalUsage: true, surface })
    const info = {
      policy,
      buckets: [
        {
          name: "test-bucket",
          objects: 90,
          size: 900,
          scan_progress: {
            stage: "scanning",
            updated_at: 1800000000000,
            objects: 7,
            size: 71,
            sources_observed: 1,
            sources_total: 2,
          },
        },
      ],
    }
    await mounted.resolve(0, info)
    if (surface === "Browser") await mounted.resolve(1, info)

    const row = JSON.parse(mounted.container.querySelector("output")!.textContent)[0]
    const name = mounted.container.querySelector('[data-bucket="test-bucket"] [data-metric="Name"]')!
    const count = mounted.container.querySelector('[data-bucket="test-bucket"] [data-metric="Count"]')!
    const capacity = mounted.container.querySelector('[data-bucket="test-bucket"] [data-metric="SizeBytes"]')!

    assert.deepEqual([row.Count, row.SizeBytes], [90, 900])
    assert.equal(name.textContent, "test-bucket")
    assert.equal(count.textContent, "90")
    assert.equal(capacity.textContent, "900 B")
    assert.equal(name.querySelector('[role="status"]'), null)
    assert.doesNotMatch(mounted.container.textContent, /scanned|Scan progress|Checkpoint|Last complete scan/)
    assert.equal(
      name.querySelector("a")?.getAttribute("href"),
      surface === "Browser" ? "/browser?bucket=test-bucket" : "/custom-buckets/test-bucket",
    )

    const link = name.querySelector("a")
    const requestIndex = mounted.requests.length
    await mounted.refresh()
    await mounted.resolve(requestIndex, info)
    assert.equal(name.querySelector("a"), link)
  })

  test(`${surface} renders missing bucket statistics as placeholders`, async (t) => {
    const mounted = await mountBrowser(t, { historicalUsage: true, surface })
    const info = { policy, buckets: [{ name: "test-bucket" }] }
    await mounted.resolve(0, info)
    if (surface === "Browser") await mounted.resolve(1, info)

    const count = mounted.container.querySelector('[data-bucket="test-bucket"] [data-metric="Count"]')!
    const capacity = mounted.container.querySelector('[data-bucket="test-bucket"] [data-metric="SizeBytes"]')!

    assert.equal(count.textContent, "--")
    assert.equal(capacity.textContent, "--")
    assert.doesNotMatch(mounted.container.textContent, /Not measured|Unavailable/)
  })
}

test("the first denied policy never mounts Browser and redirects to forbidden", async (t) => {
  const mounted = await mountBrowser(t, { historicalUsage: true })
  await mounted.resolve(0, { policy: "" })
  assert.equal(mounted.mounts, 0)
  assert.deepEqual(
    mounted.router.replace.mock.calls.map((call) => call.arguments),
    [["/403/"]],
  )
})

for (const failure of ["revoked policy", "HTTP 401", "HTTP 403", "malformed policy", "invalid policy type"] as const) {
  test(`a refresh with ${failure} clears permission data and removes Browser`, async (t) => {
    const mounted = await mountBrowser(t, { historicalUsage: true })
    await mounted.resolve(0)
    if (failure === "HTTP 401" || failure === "HTTP 403") {
      const errors = t.mock.method(console, "error", () => {})
      await act(async () =>
        mounted.requests[1].reject(
          Object.assign(new Error("Access denied"), { status: failure === "HTTP 401" ? 401 : 403 }),
        ),
      )
      assert.equal(errors.mock.callCount(), 1)
    } else if (failure === "malformed policy" || failure === "invalid policy type") {
      const errors = t.mock.method(console, "error", () => {})
      await mounted.resolve(1, {
        ...accountInfo(90),
        policy: failure === "malformed policy" ? "{" : { toString: "invalid" },
      })
      assert.equal(errors.mock.callCount(), 1)
    } else await mounted.resolve(1, { policy: "" })
    if (failure !== "revoked policy") assert.equal(mounted.permissions.userInfo, null)
    assert.equal(mounted.permissions.userPolicy, null)
    assert.equal(mounted.container.querySelector("main"), null)
    assert.equal(mounted.unmounts, 1)
    assert.equal(mounted.firstRoute.route, "/403/")
    assert.deepEqual(
      mounted.router.replace.mock.calls.map((call) => call.arguments),
      [["/403/"]],
    )
  })
}

for (const status of [401, 403]) {
  test(`HTTP ${status} revalidates cached bucket-only access instead of retaining a stale grant`, async (t) => {
    t.mock.method(console, "error", () => {})
    let allowed = true
    const mounted = await mountBrowser(t, {
      historicalUsage: true,
      search: "bucket=alice-data",
      effective: ({ action, bucket }) => ({
        decision: allowed && action === "s3:ListBucket" && bucket === "alice-data" ? "allowed" : "denied",
      }),
    })
    await mounted.resolve(0, { policy: "" })
    assert.ok(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'))
    allowed = false
    const request = mounted.requests.length
    await act(async () => {
      void mounted.permissions.fetchUserPolicy()
    })
    await act(async () => mounted.requests[request].reject(Object.assign(new Error("Access denied"), { status })))
    assert.equal(mounted.permissions.userInfo, null)
    assert.equal(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'), null)
    assert.ok(mounted.router.replace.mock.calls.some((call) => call.arguments[0] === "/403/"))
  })
}

for (const surface of ["Browser", "BucketList"] as const) {
  for (const [failure, makeError] of temporaryFailures) {
    test(`${surface} retains completed usage and permission after a ${failure} polling failure`, async (t) => {
      const errors = t.mock.method(console, "error", () => {})
      const mounted = await mountBrowser(t, { historicalUsage: true, surface })
      const complete = accountInfo(90)
      await mounted.resolve(0, complete)
      if (surface === "Browser") await mounted.resolve(1, complete)
      const previousPolicy = mounted.permissions.userPolicy
      const revision = mounted.permissions.permissionVersion
      const page = mounted.container.querySelector("main")
      const request = mounted.requests.length
      await mounted.poll()
      await act(async () => mounted.requests[request].reject(makeError()))

      assert.equal(mounted.permissions.userInfo, complete)
      assert.equal(mounted.permissions.userPolicy, previousPolicy)
      assert.equal(mounted.permissions.permissionVersion, revision)
      assert.equal(mounted.permissions.isLoading, false)
      assert.equal(mounted.permissions.hasFetchedPolicy, true)
      assert.equal(mounted.container.querySelector("main"), page)
      assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 90)
      assert.equal(mounted.router.replace.mock.callCount(), 0)
      assert.equal(errors.mock.callCount(), 1)

      await mounted.refresh()
      await mounted.resolve(request + 1, accountInfo(120))
      assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 120)
    })
  }
}

for (const [failure, makeError] of temporaryFailures) {
  test(`an initial ${failure} account request remains unknown without fabricating a prior result`, async (t) => {
    t.mock.method(console, "error", () => {})
    const mounted = await mountBrowser(t, { historicalUsage: true })
    await act(async () => mounted.requests[0].reject(makeError()))
    assert.equal(mounted.permissions.userInfo, null)
    assert.equal(mounted.permissions.userPolicy, null)
    assert.equal(mounted.permissions.isLoading, false)
    assert.equal(mounted.permissions.hasFetchedPolicy, true)
    assert.equal(mounted.container.querySelector("main"), null)
  })
}

test("a temporary failure for a new identity never restores the previous identity's complete usage", async (t) => {
  t.mock.method(console, "error", () => {})
  const mounted = await mountBrowser(t, { historicalUsage: true })
  await mounted.resolve(0, accountInfo(90))
  await mounted.resolve(1, accountInfo(90))
  const request = mounted.requests.length
  await mounted.changeIdentity({ AccessKeyId: "second", SecretAccessKey: "secret", SessionToken: "token" })
  await act(async () => mounted.requests[request].reject(new TypeError("Network unavailable")))
  assert.equal(mounted.permissions.userInfo, null)
  assert.equal(mounted.permissions.userPolicy, null)
  assert.equal(mounted.permissions.canAccessPath("/browser"), false)
  assert.equal(mounted.container.querySelector("main"), null)
})

test("a newer transient failure retains the last complete value and still rejects an older in-flight result", async (t) => {
  t.mock.method(console, "error", () => {})
  const mounted = await mountBrowser(t, { historicalUsage: true })
  const complete = accountInfo(90)
  await mounted.resolve(0, complete)
  await mounted.resolve(1, complete)
  const older = mounted.requests.length
  await mounted.poll()
  await mounted.refresh()
  await act(async () => mounted.requests[older + 1].reject(Object.assign(new Error("Unavailable"), { status: 503 })))
  await mounted.resolve(older, accountInfo(7))
  assert.equal(mounted.permissions.userInfo, complete)
  assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 90)
  assert.equal(mounted.router.replace.mock.callCount(), 0)
})

for (const change of ["access key", "secret", "session token", "api", "logout"] as const) {
  test(`${change} discards in-flight policy refreshes and blocks stale refresh callbacks`, async (t) => {
    const mounted = await mountBrowser(t, { historicalUsage: true })
    await mounted.resolve(0)
    const staleRefresh = mounted.permissions.fetchUserPolicy
    const next = makeApi()
    const credentials =
      change === "logout"
        ? undefined
        : {
            AccessKeyId: change === "access key" ? "second" : "first",
            SecretAccessKey: change === "secret" ? "changed" : "secret",
            SessionToken: change === "session token" ? "changed" : "token",
          }
    await mounted.changeIdentity(credentials, change === "api" ? next.api : undefined)
    const snapshotCount = mounted.requests.length
    const ownerCount = mounted.ownerRequests.length
    await act(async () => {
      void staleRefresh()
    })
    assert.equal(mounted.requests.length, snapshotCount)
    assert.equal(mounted.ownerRequests.length, ownerCount)
    await mounted.resolve(1)
    assert.equal(mounted.permissions.hasFetchedPolicy, false)
    assert.equal(mounted.permissions.canAccessPath("/browser"), false)
    assert.equal(mounted.container.querySelector("main"), null)
    if (change === "logout") {
      assert.deepEqual(
        mounted.router.replace.mock.calls.map((call) => call.arguments),
        [["/auth/login/"]],
      )
    } else {
      const requests = change === "api" ? next.requests : mounted.requests.slice(2)
      assert.equal(requests.length, 1)
      await act(async () => requests[0].resolve({ policy: "" }))
      assert.deepEqual(
        mounted.router.replace.mock.calls.map((call) => call.arguments),
        [["/403/"]],
      )
    }
  })
}

test("administrators can mount Browser before account policy resolves", async (t) => {
  const mounted = await mountBrowser(t, { historicalUsage: true, isAdmin: true })
  assert.ok(mounted.container.querySelector("main"))
  assert.equal(mounted.firstRoute.route, "/browser")
  for (let index = 0; index < mounted.requests.length; index += 1) await mounted.resolve(index, { policy: "" })
  assert.deepEqual([mounted.mounts, mounted.unmounts], [1, 0])
  assert.equal(mounted.router.replace.mock.callCount(), 0)
})

test("API and S3 readiness continue to block guarded content", async (t) => {
  const mounted = await mountBrowser(t, { historicalUsage: true })
  await mounted.readiness(false, true)
  await mounted.resolve(0)
  assert.equal(mounted.mounts, 0)
  await mounted.readiness(true, false)
  assert.equal(mounted.mounts, 0)
  await mounted.readiness(true, true)
  await mounted.resolve(1)
  assert.equal(mounted.mounts, 1)
})

test("observed_usage resists out-of-order refreshes, tenant switches, and bucket recreation", async (t) => {
  t.mock.method(console, "error", () => {})
  const mounted = await mountBrowser(t, { historicalUsage: true })
  const observedSnapshot = (objects: number, completedAt: number, progressObjects = 7) => ({
    policy,
    buckets: [
      {
        name: "test-bucket",
        initial_scan: true,
        observed_usage: { objects, size: objects * 10, completed_at: completedAt },
        scan_progress: {
          stage: "scanning",
          updated_at: completedAt + 1000,
          objects: progressObjects,
          size: progressObjects * 10,
          sources_observed: 1,
          sources_total: 1,
          partial: true,
          converged: false,
        },
      },
    ],
  })

  await mounted.resolve(0, observedSnapshot(1000, 1800000000000, 7))
  await mounted.resolve(1, observedSnapshot(1000, 1800000000000, 7))
  assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 1000)

  // Out-of-order refresh: newer estimate (1050) resolves before stale older refresh (900)
  const olderIndex = mounted.requests.length
  await mounted.poll()
  await mounted.refresh()
  await mounted.resolve(olderIndex + 1, observedSnapshot(1050, 1800000060000, 3))
  await mounted.resolve(olderIndex, observedSnapshot(900, 1799999990000, 5))
  assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 1050)

  // Recreated bucket omits observed_usage and initial progress -> unknown (Count omitted)
  const recreateIndex = mounted.requests.length
  await mounted.refresh()
  await mounted.resolve(recreateIndex, { policy, buckets: [{ name: "test-bucket", initial_scan: false }] })
  assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, undefined)

  // Restore estimate, then switch tenant -> previous tenant estimate is cleared immediately
  const beforeSwitch = mounted.requests.length
  await mounted.refresh()
  await mounted.resolve(beforeSwitch, observedSnapshot(2000, 1800000120000, 11))
  assert.equal(JSON.parse(mounted.container.querySelector("output")!.textContent)[0].Count, 2000)

  const afterSwitch = mounted.requests.length
  await mounted.changeIdentity({ AccessKeyId: "tenant-b", SecretAccessKey: "secret-b", SessionToken: "token-b" })
  assert.equal(mounted.permissions.userInfo, null)
  await act(async () => mounted.requests[afterSwitch].reject(new TypeError("Network unavailable")))
  assert.equal(mounted.permissions.userInfo, null)
})

for (const [action, route] of [
  ["admin:GetBucketOnDemandMigration", "/on-demand-migration"],
  ["admin:DataUsageInfo", "/status"],
  ["admin:Rebalance", "/rebalance"],
  ["admin:Decommission", "/pool-expand"],
  ["s3:CreateBucket", "/browser"],
  ["admin:ListTier", "/tiers"],
] as const) {
  test(`a sole ${action} grant reaches ${route} without granting other management actions`, async (t) => {
    const mounted = await mountBrowser(t, {
      effective: (check) => ({ decision: check.action === action ? "allowed" : "denied" }),
    })
    await mounted.resolve(0, { policy: "" })
    assert.equal(mounted.firstRoute.route, route)
    assert.equal(mounted.permissions.canAccessPath(route), true)
    assert.equal(
      mounted.permissions.canAccessPath("/on-demand-migration?bucket=private"),
      action === "admin:GetBucketOnDemandMigration",
    )
    assert.equal(mounted.permissions.canAccessPath("/rebalance"), action === "admin:Rebalance")
  })
}

test("a sole admin:ServerInfo grant reaches the scanner page without granting unrelated management actions", async (t) => {
  const mounted = await mountBrowser(t, {
    effective: (check) => ({ decision: check.action === "admin:ServerInfo" ? "allowed" : "denied" }),
  })
  await mounted.resolve(0, { policy: "" })
  assert.equal(mounted.permissions.canAccessPath("/scanner"), true)
  assert.equal(mounted.permissions.canAccessPath("/on-demand-migration"), false)
  assert.equal(mounted.permissions.canAccessPath("/rebalance"), false)
})

for (const [scope, result, expected] of [
  ["*", { decision: "unknown", potential: true }, false],
  ["*/*", { decision: "unknown", potential: true }, false],
  ["alice-data", { decision: "unknown", potential: true }, false],
  ["*", { decision: "denied" }, false],
  ["*", { decision: "unknown", potential: false }, false],
  ["*", { decision: "unknown" }, false],
] as const) {
  test(`V5 status never authorizes from a potential ListBucket hint on ${scope} with ${JSON.stringify(result)}`, async (t) => {
    const mounted = await mountBrowser(t, {
      effective: ({ action, bucket }) =>
        action === "s3:ListBucket" && bucket === undefined ? result : { decision: "denied" },
    })
    await mounted.navigate("/status")
    await mounted.resolve(0, {
      policy: JSON.stringify({
        Statement: [{ Effect: "Allow", Action: ["s3:ListBucket"], Resource: [`arn:aws:s3:::${scope}`] }],
      }),
    })
    assert.equal(mounted.permissions.hasPendingChecks("/status"), false)
    assert.equal(mounted.permissions.canAccessPath("/status"), expected)
    assert.equal(mounted.permissions.canAction("s3:ListBucket"), false)
    assert.equal(
      mounted.router.replace.mock.calls.some((call) => call.arguments[0] === "/403/"),
      !expected,
    )
  })
}

for (const legacy of [true, false]) {
  test(`explicit global usage denial wins over a ListBucket hint (legacy: ${legacy})`, async (t) => {
    const mounted = await mountBrowser(t, {
      effective: legacy
        ? undefined
        : ({ action }) =>
            action === "s3:ListBucket" ? { decision: "unknown", potential: true } : { decision: "denied" },
    })
    await mounted.navigate("/status")
    await mounted.resolve(0, {
      policy: JSON.stringify({
        Statement: [
          { Effect: "Allow", Action: ["s3:ListBucket"], Resource: ["*"] },
          { Effect: "Deny", Action: ["s3:ListBucket"], Resource: ["arn:aws:s3:::*/*"] },
        ],
      }),
    })
    assert.equal(mounted.permissions.mayReadDataUsage(), false)
    assert.equal(mounted.permissions.canAccessPath("/status"), false)
  })
}

test("ServerInfo alone opens status without granting usage or storage actions", async (t) => {
  const mounted = await mountBrowser(t, {
    effective: ({ action }) => ({ decision: action === "admin:ServerInfo" ? "allowed" : "denied" }),
  })
  await mounted.navigate("/status")
  const statusChecks = () => mounted.permissionRequests.filter(({ action }) => action === "admin:ServerInfo")
  assert.equal(statusChecks().length, 0, "the initial policy has not settled yet")
  await mounted.resolve(0, { policy: "" })
  assert.equal(mounted.permissions.canAccessPath("/status"), true)
  assert.equal(statusChecks().length, 1)
  assert.equal(mounted.permissions.canAction("admin:DataUsageInfo"), false)
  assert.equal(mounted.permissions.canAction("admin:StorageInfo"), false)
  assert.equal(mounted.router.replace.mock.callCount(), 0)
})

test("a KV deep link waits for its bucket policy hint and still checks the exact object", async (t) => {
  const path = "/kv-cache?bucket=alice-cache"
  const hint = Promise.withResolvers<PermissionResult>()
  const mounted = await mountBrowser(t, {
    effective: ({ action, bucket, object }) =>
      action === "s3:GetObject" && bucket === "alice-cache" && object === undefined
        ? hint.promise
        : { decision: "denied" },
  })
  await mounted.resolve(0, { policy: "" })
  // The initial Browser route is denied. Only the named KV route is discoverable.
  mounted.router.replace.mock.resetCalls()
  await mounted.navigate(path)
  assert.equal(mounted.permissions.hasPendingChecks("/kv-cache"), false)
  assert.equal(mounted.permissions.hasPendingChecks(path), true)
  assert.equal(mounted.permissions.canAccessPath(path), false)
  assert.ok(mounted.container.querySelector('[role="status"]'))
  assert.equal(mounted.router.replace.mock.callCount(), 0)

  await act(async () => hint.resolve({ decision: "unknown", potential: true }))
  assert.equal(mounted.permissions.hasPendingChecks(path), false)
  assert.equal(mounted.permissions.canAccessPath(path), true)
  assert.equal(mounted.permissions.canAccessPath("/kv-cache"), false)
  assert.equal(mounted.container.textContent, "Other page")
  assert.equal(mounted.router.replace.mock.callCount(), 0)
  await act(async () => {
    assert.equal(
      await mounted.permissions.checkCapability("objects.view", { bucket: "alice-cache", objectKey: "private" }),
      false,
    )
  })
  assert.ok(
    mounted.permissionRequests.some(
      ({ action, bucket, object }) => action === "s3:GetObject" && bucket === "alice-cache" && object === "private",
    ),
  )

  for (const other of ["/kv-cache?bucket=bob-cache", "/kv-cache?bucket=bad%2Fname"]) {
    mounted.router.replace.mock.resetCalls()
    await mounted.navigate(other)
    assert.equal(mounted.permissions.hasPendingChecks(other), false)
    assert.equal(mounted.permissions.canAccessPath(other), false)
    assert.equal(mounted.router.replace.mock.calls.at(-1)?.arguments[0], "/403/")
  }
  assert.ok(
    mounted.permissionRequests.some(({ action, bucket }) => action === "s3:GetObject" && bucket === "bob-cache"),
  )
  assert.equal(
    mounted.permissionRequests.some(({ bucket }) => bucket === "bad/name"),
    false,
  )
})

test("a preview checks the exact selected key even when its parent prefix cannot be listed", async (t) => {
  const mounted = await mountBrowser(t, {
    search: "bucket=alice-data&key=docs%2F&preview=true&previewKey=docs%2Fa%252Fb",
    effective: ({ action, object, bucket }) => ({
      decision: action === "s3:GetObject" && object === "docs/a%2Fb" && bucket === "alice-data" ? "allowed" : "denied",
    }),
  })
  await mounted.resolve(0, { policy: "" })
  assert.ok(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'))
  assert.equal(mounted.router.replace.mock.callCount(), 0)
})

test("migration writes and metrics alone do not allow reading management data", async (t) => {
  const mounted = await mountBrowser(t, {
    effective: ({ action }) => ({
      decision: ["admin:SetBucketOnDemandMigration", "admin:GetMetrics"].includes(action) ? "allowed" : "denied",
    }),
  })
  await mounted.resolve(0, { policy: "" })
  assert.equal(mounted.firstRoute.route, "/403/")
  assert.equal(mounted.permissions.canAccessPath("/status"), false)
  assert.equal(mounted.permissions.canAccessPath("/on-demand-migration"), false)
})

for (const grant of ["s3:GetObject", "s3:GetObjectTagging", "s3:GetObjectRetention", "s3:PutObjectLegalHold"]) {
  test("the exact trailing-slash route needs no listing grant for " + grant, async (t) => {
    const mounted = await mountBrowser(t, {
      search: "bucket=alice-data&key=folder%2F&exact=true",
      effective: ({ action, object, authType }) => ({
        decision: action === grant && object === "folder/" && authType === "REST-HEADER" ? "allowed" : "denied",
      }),
    })
    await mounted.resolve(0, { policy: "" })
    const context = { bucket: "alice-data", objectKey: "folder/" }
    assert.ok(mounted.container.querySelector('[data-scoped-bucket="alice-data"]'))
    assert.equal(mounted.permissions.canCapability("objects.download", context), grant === "s3:GetObject")
    assert.equal(mounted.permissions.canAccessPath("/browser?bucket=alice-data&key=folder%2F"), false)
    assert.equal(mounted.router.replace.mock.callCount(), 0)
  })
}
test("query-only access cannot grant a header-authenticated private object read", async (t) => {
  const mounted = await mountBrowser(t, {
    search: "bucket=alice-data&key=report.csv",
    effective: ({ action, object, authType }) => ({
      decision:
        action === "s3:GetObject" && object === "report.csv" && authType === "REST-QUERY-STRING" ? "allowed" : "denied",
    }),
  })
  await mounted.resolve(0, { policy: "" })
  const context = { bucket: "alice-data", objectKey: "report.csv" }
  for (const cap of ["objects.view", "objects.preview", "objects.download"] as const)
    assert.equal(mounted.permissions.canCapability(cap, context), false)
  assert.equal(mounted.permissions.canAccessPath("/browser?bucket=alice-data&key=report.csv"), false)
})

test("global bucket discovery does not grant object listing inside a replication-only bucket", async (t) => {
  const mounted = await mountBrowser(t, {
    effective: ({ action, bucket }) => ({
      decision:
        action === "s3:ListAllMyBuckets" || (action === "s3:GetReplicationConfiguration" && bucket === "backup")
          ? "allowed"
          : "denied",
    }),
  })
  await mounted.resolve(0, {
    policy: JSON.stringify({ Statement: [{ Effect: "Allow", Action: ["s3:ListAllMyBuckets"], Resource: ["*"] }] }),
  })
  await mounted.navigate("/replication?bucket=backup")
  assert.equal(mounted.permissions.canAccessPath("/replication?bucket=backup"), true)
  await mounted.navigate("/browser?bucket=backup")
  assert.equal(mounted.permissions.canAccessPath("/browser?bucket=backup"), false)
  assert.equal(mounted.permissions.canAccessPath("/browser"), true)
})

test("administrator discovery waits for initial policy invalidation and policy reads follow refresh", async (t) => {
  const mounted = await mountBrowser(t, {
    historicalUsage: true,
    isAdmin: true,
    effective: () => ({ decision: "allowed" }),
  })
  assert.ok(mounted.container.querySelector("main"))
  assert.equal(mounted.listBuckets.mock.callCount(), 0)
  await mounted.resolve(0)
  assert.equal(mounted.listBuckets.mock.callCount(), 1)
  assert.equal(mounted.getBucketPolicyStatus.mock.callCount(), 0)
  await mounted.resolve(1)
  assert.equal(mounted.getBucketPolicyStatus.mock.callCount(), 1)
  assert.equal(mounted.router.replace.mock.callCount(), 0)
})

test("the V5 bucket action trigger stays mounted while its delete permission resolves", async (t) => {
  const mounted = await mountBrowser(t, {
    isAdmin: true,
    effective: () => ({ decision: "allowed" }),
    readPage: async () => ({ rows: [{ Name: "test-bucket", CreationDate: "" }], nextPageToken: undefined }),
  })
  await mounted.resolve(0)
  const trigger = () => mounted.container.querySelector('[data-actions="test-bucket"]')
  const initial = trigger()
  assert.ok(initial && "focus" in initial && typeof initial.focus === "function")
  initial.focus()
  await act(async () => {
    assert.equal(await mounted.permissions.checkCapability("bucket.delete", { bucket: "test-bucket" }), true)
  })
  assert.ok(trigger() === initial)
  assert.ok(initial.ownerDocument.activeElement === initial)
})

test("warm bucket entry shares the navigation batch and never infers creation rights from admin status", async (t) => {
  const mounted = await mountBrowser(t, {
    search: "bucket=selected",
    isAdmin: true,
    withNotices: true,
    effective: () => ({ decision: "allowed" }),
    readPage: async () => ({ rows: [{ Name: "test-bucket", CreationDate: "" }], nextPageToken: undefined }),
  })
  const buttons = () => Array.from(mounted.container.querySelectorAll("button")).map((button) => button.textContent)
  await mounted.resolve(0)
  assert.equal(mounted.listBucketSummaries.mock.callCount(), 0)
  await mounted.navigate("/browser")
  assert.equal(mounted.listBucketSummaries.mock.callCount(), 1)
  assert.equal(mounted.listBuckets.mock.callCount(), 0)
  assert.deepEqual(
    mounted.permissionBatches.map((batch) => batch.map(({ action }) => action).sort()),
    [["admin:ServerInfo", "s3:CreateBucket"]],
  )
  assert.ok(buttons().includes("Create Bucket"))
  await mounted.navigate("/status")
  await mounted.navigate("/browser")
  assert.equal(mounted.listBucketSummaries.mock.callCount(), 2)
  assert.equal(mounted.permissionBatches.length, 1)

  const next = makeApi(true, ({ action }) => ({ decision: action === "s3:CreateBucket" ? "denied" : "allowed" }), true)
  await mounted.changeIdentity({ AccessKeyId: "second", SecretAccessKey: "other", SessionToken: "new" }, next.api)
  assert.ok(!buttons().includes("Create Bucket"))
  await act(async () => {
    next.ownerRequests[0].resolve({ is_admin: false })
    next.requests[0].resolve(accountInfo())
  })
  assert.equal(mounted.permissions.isOwner, false)
  assert.equal(mounted.permissions.isAdmin, true)
  assert.ok(!buttons().includes("Create Bucket"))
  assert.equal(mounted.listBucketSummaries.mock.callCount(), 3)
  assert.equal(mounted.listBuckets.mock.callCount(), 0)
  assert.deepEqual(
    next.permissionBatches.map((batch) => batch.map(({ action }) => action).sort()),
    [["admin:ServerInfo", "s3:CreateBucket"]],
  )
})

test("legacy listing keeps its permission check and does not issue a denied native request", async (t) => {
  const mounted = await mountBrowser(t, {
    historicalUsage: true,
    isAdmin: true,
    effective: ({ action }) => ({ decision: action === "s3:ListAllMyBuckets" ? "denied" : "allowed" }),
  })
  await mounted.resolve(0)
  assert.equal(mounted.permissionRequests.filter(({ action }) => action === "s3:ListAllMyBuckets").length, 1)
  assert.equal(mounted.listBuckets.mock.callCount(), 0)
  assert.equal(mounted.getBucketPolicyStatus.mock.callCount(), 0)
  assert.equal(mounted.requests.length, 1)
})

for (const surface of ["Browser", "BucketList"] as const) {
  test(
    surface + " reads one authorized summary per page, never overlaying legacy usage or probing row policy",
    async (t) => {
      const mount = await mountBrowser(t, {
        surface,
        readPage: async ({ pageToken }) => {
          if (pageToken)
            return {
              rows: [{ Name: "stale", CreationDate: "", Count: 9007199254740993n, SizeBytes: 0n, Stale: true }],
              nextPageToken: undefined,
            }
          return {
            rows: [{ Name: "test-bucket", CreationDate: "", PolicyState: "PERMISSION_DENIED", UsageState: "UNKNOWN" }],
            nextPageToken: "page-2",
          }
        },
      })
      await mount.resolve(0, accountInfo(123))
      assert.equal(mount.listBucketSummaries.mock.callCount(), 1)
      assert.equal(mount.container.querySelector('[data-metric="Count"]')?.textContent, "--")
      assert.equal(mount.container.querySelector('[data-metric="SizeBytes"]')?.textContent, "--")
      assert.equal(mount.pollTimers.size, 0)
      const next = Array.from(mount.container.querySelectorAll("button")).find(
        (button) => button.textContent === "Next",
      )
      assert.ok(next)
      await act(async () => next.click())
      assert.match(mount.container.querySelector('[data-metric="Count"]')!.textContent, /9,007,199,254,740,993Stale/)
      assert.equal(mount.container.querySelector('[data-metric="SizeBytes"]')?.textContent, "0 B")
      await mount.refresh()
      assert.deepEqual(
        mount.listBucketSummaries.mock.calls.map((call) => call.arguments[0].pageToken),
        [undefined, "page-2", "page-2"],
      )
      assert.equal(mount.getBucketPolicyStatus.mock.callCount(), 0)
      assert.equal(mount.listBuckets.mock.callCount(), 0)
      assert.equal(mount.requests.length, 1)
    },
  )
}
test("bucket summary permission denial cannot turn into a native read, extra snapshot or zero", async (t) => {
  const mount = await mountBrowser(t, {
    readPage: async () => {
      throw Object.assign(new Error("Not allowed"), { status: 403 })
    },
  })
  await mount.resolve(0)
  assert.equal(mount.listBucketSummaries.mock.callCount(), 1)
  assert.equal(mount.listBuckets.mock.callCount(), 0)
  assert.equal(mount.requests.length, 1)
  assert.equal(mount.pollTimers.size, 0)
  assert.equal(mount.container.querySelector("[data-bucket]"), null)
})

async function searchBuckets({ browser, container }: Awaited<ReturnType<typeof mountBrowser>>, value: string) {
  const input = container.querySelector("input")
  assert.ok(input)
  await act(async () => {
    input.value = value
    input.dispatchEvent(new browser.Event("input", { bubbles: true }))
  })
  await act(() => browser.happyDOM.waitUntilComplete())
}

test("the browser only offers General purpose when the server can classify the listing", async (t) => {
  for (const [owner, feature, grant, kind] of [
    [true, true, "allowed", "GENERAL"],
    [true, true, "unknown", undefined],
    [true, false, "allowed", undefined],
    [false, true, "denied", undefined],
  ] as const) {
    await t.test(JSON.stringify({ owner, feature, grant }), async (t) => {
      const requested: Array<string | undefined> = []
      const mounted = await mountBrowser(t, {
        isAdmin: owner,
        kindFilter: feature,
        effective: ({ action }) => ({ decision: action === "admin:GetTableBucket" ? grant : "allowed" }),
        readPage: async (query, _signal, canReadKind) => {
          const kind = query.kind && (await canReadKind?.()) ? query.kind : undefined
          requested.push(kind)
          if (query.search === "denied") throw Object.assign(new Error("denied"), { status: 403 })
          return { kind, rows: [{ Name: "photos", CreationDate: "" }], nextPageToken: undefined }
        },
      })
      await mounted.resolve(0)
      assert.deepEqual(requested, [kind])
      assert.match(mounted.container.textContent, /All S3 buckets/)
      assert.equal(mounted.container.textContent.includes("General purpose"), kind === "GENERAL")
      if (grant === "unknown") {
        await searchBuckets(mounted, "denied")
        assert.match(mounted.container.textContent, /You cannot list buckets/)
        assert.doesNotMatch(mounted.container.textContent, /General purpose/)
        await searchBuckets(mounted, "")
        assert.match(mounted.container.textContent, /photos/)
        assert.doesNotMatch(mounted.container.textContent, /General purpose/)
        assert.deepEqual(requested, [undefined, undefined, undefined])
      }
    })
  }
})

test("the S3 browser lists and searches all authorized buckets with mixed Table grants and resets both cursors", async (t) => {
  const canReadTable = (bucket?: string) => bucket !== "reports"
  const mounted = await mountBrowser(t, {
    kindFilter: true,
    effective: ({ action, bucket }) => ({
      decision:
        action === "s3:ListAllMyBuckets" || (action === "admin:GetTableBucket" && canReadTable(bucket))
          ? "allowed"
          : "denied",
    }),
    readPage: async ({ kind, pageToken, search = "" }) => {
      if (search === "denied") throw Object.assign(new Error("denied"), { status: 403 })
      const names = pageToken ? ["travel"] : ["photos", "reports"]
      const rows = names
        .filter((name) => (!kind || canReadTable(name)) && name.includes(search))
        .map((Name) => ({ Name, CreationDate: "" }))
      return { kind, rows, nextPageToken: !pageToken && !search ? (kind ? "general-next" : "all-next") : undefined }
    },
  })
  await mounted.resolve(0)
  const { browser, container, listBucketSummaries } = mounted
  const buckets = () =>
    Array.from(container.querySelectorAll("[data-bucket]"), (row) => row.getAttribute("data-bucket"))
  const activeMode = () => container.querySelector('button[aria-pressed="true"]')?.textContent
  const last = () => listBucketSummaries.mock.calls.at(-1)?.arguments[0]
  const click = async (label: string) => {
    const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)
    assert.ok(button, label)
    await act(async () => button.click())
    await act(() => browser.happyDOM.waitUntilComplete())
  }

  assert.deepEqual(buckets(), ["photos", "reports"])
  assert.equal(activeMode(), "All S3 buckets")
  await click("Next")
  assert.equal(last()?.pageToken, "all-next")
  await click("General purpose")
  assert.equal(last()?.pageToken, undefined)
  assert.equal(last()?.kind, "GENERAL")
  assert.equal(activeMode(), "General purpose")
  assert.deepEqual(buckets(), ["photos"])
  await click("Next")
  assert.equal(last()?.pageToken, "general-next")
  await click("All S3 buckets")
  assert.equal(last()?.pageToken, undefined)
  assert.equal(last()?.kind, undefined)
  assert.deepEqual(buckets(), ["photos", "reports"])
  await searchBuckets(mounted, "reports")
  assert.deepEqual(buckets(), ["reports"])
  await click("General purpose")
  assert.deepEqual(buckets(), [])
  await click("All S3 buckets")
  assert.equal(last()?.search, "reports")
  assert.equal(activeMode(), "All S3 buckets")
  assert.deepEqual(buckets(), ["reports"])
  await searchBuckets(mounted, "denied")
  assert.match(container.textContent, /You cannot list buckets/)
  await click("General purpose")
  assert.match(container.textContent, /You cannot list buckets/)
  assert.deepEqual(
    listBucketSummaries.mock.calls
      .filter(({ arguments: [query] }) => query.search === "denied")
      .map(({ arguments: [query] }) => query.kind),
    [undefined, "GENERAL"],
  )
})

test("an expired bucket cursor is discarded before a manual refresh, without replay or legacy reads", async (t) => {
  const mount = await mountBrowser(t, {
    readPage: async ({ pageToken }) => {
      if (pageToken) throw Object.assign(new Error("Expired cursor"), { status: 409 })
      return {
        rows: [{ Name: "test-bucket", CreationDate: "" }],
        nextPageToken: "expired",
      }
    },
  })
  await mount.resolve(0)
  const tokens = () => mount.listBucketSummaries.mock.calls.map((call) => call.arguments[0].pageToken)
  const next = Array.from(mount.container.querySelectorAll("button")).find((button) => button.textContent === "Next")
  assert.ok(next)
  await act(async () => next.click())
  assert.deepEqual(tokens(), [undefined, "expired"])
  assert.equal(mount.container.querySelector("[data-bucket]"), null)
  await mount.refresh()
  assert.deepEqual(tokens(), [undefined, "expired", undefined])
  assert.equal(mount.getBucketPolicyStatus.mock.callCount(), 0)
  assert.equal(mount.listBuckets.mock.callCount(), 0)
})

function accountSession(key: string, isAdmin = false) {
  return accountSnapshot(
    {
      name: "account",
      accessKey: key,
      identityType: "IAM",
      credentialsSource: "IAM",
      status: "ENABLED",
      isAdmin,
      isOwner: false,
      memberOf: [],
      mutable: { password: true, username: false },
      mfa: { enabled: false },
      policies: ["display"],
      policyStatus: { state: "AVAILABLE" },
      policy: { Statement: [{ Effect: "Allow", Action: "*", Resource: "*" }] },
    },
    "SESSION",
    key,
  )
}

test("a sole admin:GetUser grant lets a SESSION identity look up a user without list or reset", async (t) => {
  const mounted = await mountBrowser(t, {
    effective: () => ({ decision: "denied" }),
    admin: {
      getAccountSession: async () => accountSession("first"),
      async checkAccountPermissions(checks) {
        return {
          results: checks.map(({ action, id }) => ({
            id,
            decision: action === "admin:GetUser" ? "ALLOWED" : "DENIED",
          })),
        }
      },
    },
  })
  assert.equal(mounted.firstRoute.route, "/users")
  assert.equal(mounted.permissions.canAccessPath("/users"), true)
  assert.equal(mounted.permissions.canAction("admin:ListUsers"), false)
  assert.equal(mounted.permissions.canAction("admin:EnableUser"), false)
})

test("v5 bootstrap shares the account across routes and only preflight decisions authorize actions", async (t) => {
  const batch: PermissionRequest[][] = []
  const getAccountSession = t.mock.fn(async () => accountSession("first"))
  const getAccountInfo = t.mock.fn(async () => accountSession("first").profile)
  const getAccountAdminStatus = t.mock.fn(async () => true)
  const mounted = await mountBrowser(t, {
    effective: () => ({ decision: "allowed" }),
    admin: {
      getAccountSession,
      getAccountInfo,
      getAccountAdminStatus,
      async checkAccountPermissions(checks) {
        batch.push(checks)
        return {
          results: checks.map(({ action, id }) => ({
            id,
            ...(action === "s3:ListAllMyBuckets"
              ? { decision: "ALLOWED" as const }
              : action === "s3:CreateBucket"
                ? { decision: "UNKNOWN" as const, potential: true }
                : { decision: "DENIED" as const }),
          })),
        }
      },
    },
  })
  assert.equal(mounted.permissions.userInfo?.account_name, "first")
  assert.equal(mounted.permissions.userPolicy, null)
  assert.equal(mounted.permissions.isOwner, false)
  assert.equal(mounted.permissions.canAccessPath("/browser"), true)
  assert.equal(mounted.pollTimers.size, 0, "SESSION does not contain bucket usage to poll")
  assert.equal(mounted.permissions.mayCapability("bucket.create"), true)
  assert.equal(mounted.permissions.canCapability("bucket.create"), false)
  await act(async () => {
    assert.equal(await mounted.permissions.checkAction("s3:CreateBucket"), false)
    assert.equal(await mounted.permissions.checkAction("admin:CreateUser"), false)
  })
  await mounted.navigate("/account")
  assert.equal(mounted.profile.info?.access_key, "first")
  assert.equal(getAccountInfo.mock.callCount(), 1)
  await mounted.navigate("/account/security")
  assert.equal(getAccountSession.mock.callCount(), 1)
  assert.equal(getAccountAdminStatus.mock.callCount(), 0)
  assert.equal(mounted.requests.length + mounted.ownerRequests.length + mounted.permissionRequests.length, 0)
  assert.ok(batch.some((items) => items.length > 1))
  assert.ok(batch.every((items) => new Set(items.map(({ id }) => id)).size === items.length))
  await mounted.navigate("/account")
  await act(async () => mounted.profile.load())
  assert.equal(getAccountSession.mock.callCount(), 2)
  assert.equal(getAccountInfo.mock.callCount(), 3)
})

test("admin status falls back only when discovery reports the method unavailable", async (t) => {
  for (const result of [undefined, false, Object.assign(new Error("Access denied"), { status: 403 })]) {
    await t.test(String(result), async (t) => {
      const getAccountAdminStatus = t.mock.fn(async () => {
        if (result instanceof Error) throw result
        return result
      })
      const mounted = await mountBrowser(t, {
        isAdmin: true,
        admin: { getAccountSession: undefined, checkAccountPermissions: undefined, getAccountAdminStatus },
      })
      assert.equal(getAccountAdminStatus.mock.callCount(), 1)
      assert.equal(mounted.permissions.hasResolvedAdmin, true)
      assert.equal(mounted.permissions.isAdmin, result === undefined)
    })
  }
})

test("an admin status response cannot authorize a replacement identity", async (t) => {
  const stale = Promise.withResolvers<boolean>()
  const mounted = await mountBrowser(t, {
    admin: {
      getAccountSession: undefined,
      checkAccountPermissions: undefined,
      getAccountAdminStatus: () => stale.promise,
    },
  })
  const next = makeApi(false)
  await mounted.changeIdentity({ AccessKeyId: "second", SecretAccessKey: "other", SessionToken: "new" }, next.api, {
    getAccountSession: undefined,
    checkAccountPermissions: undefined,
    getAccountAdminStatus: async () => false,
  })
  await act(async () => stale.resolve(true))
  assert.equal(mounted.permissions.hasResolvedAdmin, true)
  assert.equal(mounted.permissions.isAdmin, false)
})

test("a newer SESSION snapshot supersedes a pending admin status", async (t) => {
  const status = Promise.withResolvers<boolean>()
  const mounted = await mountBrowser(t, {
    admin: {
      getAccountSession: async (refresh) => (refresh ? accountSession("first") : undefined),
      checkAccountPermissions: undefined,
      getAccountAdminStatus: () => status.promise,
    },
  })
  await act(async () => mounted.permissions.fetchUserPolicy())
  await act(async () => status.resolve(true))
  assert.equal(mounted.permissions.sessionIdentity, true)
  assert.equal(mounted.permissions.isAdmin, false)
  assert.equal(mounted.permissions.hasResolvedAdmin, true)
})

test("mixed vector and SESSION opt-ins preserve scoped non-owner controls without carrying grants across identities", async (t) => {
  const requests: string[] = []
  const methods = ["GetAccount", "CheckVectorKeys", "QueryVectorsByKey"]
  const transport: ApiTransport = {
    async fetch(url) {
      requests.push(String(url))
      if (String(url).endsWith("/account?view=SESSION")) {
        const key = requests.length === 2 ? "first" : "second"
        return Response.json({
          name: "account",
          accessKey: key,
          identityType: "IAM",
          credentialsSource: "IAM",
          status: "ENABLED",
          isAdmin: false,
          isOwner: false,
          memberOf: [],
          mutable: { password: false, username: false },
          mfa: { enabled: false },
          policies: ["display"],
          policyStatus: { state: "AVAILABLE" },
          policy: key === "first" ? grant : { Statement: [] },
        })
      }
      return Response.json({
        name: "apiCapabilities",
        apiVersion: "v5",
        methods,
        supportedViews: [{ method: "GetAccount", views: ["BASIC", "SESSION"] }],
      })
    },
  }
  const client = (accessKeyId: string) =>
    createAdminClient(new ApiClient(transport, { baseUrl: "https://console.test/rustfs/admin/v5" }), transport, {
      accessKeyId,
      methods: methods.join(","),
      signal: new AbortController().signal,
      errorHandler: new ApiErrorHandler(),
    })
  const arn = "arn:aws:s3vectors:us-east-1::bucket/docs/index/titles"
  const path = "/vectors/?bucket=docs&index=titles&tab=data"
  const grant = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3vectors:GetVectors", "s3vectors:PutVectors", "s3vectors:QueryVectors"],
        Resource: [arn],
      },
    ],
  }
  const mounted = await mountBrowser(t, { admin: client("first"), effective: () => ({ decision: "denied" }) })
  assert.equal(mounted.permissions.userPolicy, null)
  const access = () => vectorAccess(mounted.permissions.isOwner, mounted.permissions.vectorPolicy)
  assert.equal(mounted.permissions.isOwner, false)
  assert.equal(mounted.permissions.sessionIdentity, true)
  assert.equal(mounted.permissions.canAccessPath("/vectors"), true)
  assert.equal(mounted.permissions.canAccessPath(path), true)
  const index = access().index(arn, "data")
  assert.equal(index.read && index.write && index.query, true)
  assert.equal(index.list, false)
  assert.equal(access().index(arn + "-other", "data").open, false)
  await mounted.navigate(path)
  assert.equal(mounted.requests.length, 0)
  assert.equal(mounted.ownerRequests.length, 0)
  const next = makeApi(false, () => ({ decision: "denied" }))
  await mounted.changeIdentity(
    { AccessKeyId: "second", SecretAccessKey: "other", SessionToken: "new" },
    next.api,
    client("second"),
  )
  assert.equal(mounted.permissions.userPolicy, null)
  assert.equal(next.requests.length, 0)
  assert.equal(mounted.permissions.canAccessPath("/vectors"), false)
  assert.equal(mounted.permissions.canAccessPath(path), false)
  const restricted = access().index(arn, "data")
  assert.equal(restricted.read || restricted.write || restricted.list || restricted.query, false)
  assert.deepEqual(
    requests,
    Array(2)
      .fill([
        "https://console.test/rustfs/admin/v5/apiCapabilities",
        "https://console.test/rustfs/admin/v5/account?view=SESSION",
      ])
      .flat(),
  )
})

test("a failed migration permission probe stays unknown until explicit retry without using legacy checks", async (t) => {
  const view = "bucket.onDemandMigration.view"
  let attempts = 0
  let result: "failure" | "UNKNOWN" | "DENIED" | "ALLOWED" = "failure"
  const mounted = await mountBrowser(t, {
    effective: () => ({ decision: "allowed" }),
    admin: {
      getAccountSession: async () => accountSession("first"),
      async checkAccountPermissions(checks) {
        if (checks.some(({ action }) => action === "admin:GetBucketOnDemandMigration")) {
          attempts++
          if (result === "failure") throw Object.assign(new Error("Unsupported probe"), { status: 501 })
        }
        return {
          results: checks.map(({ id, action }) => ({
            id,
            decision: action === "admin:GetBucketOnDemandMigration" && result !== "failure" ? result : "ALLOWED",
          })),
        }
      },
    },
  })
  // The dashboard route probe has already loaded the migration action.
  const initial = attempts
  assert.ok(initial > 0)
  assert.equal(mounted.permissions.capabilityState(view), "unknown")
  assert.equal(mounted.permissions.canCapability(view), false)
  await act(async () => {
    assert.equal(await mounted.permissions.checkCapability("bucket.onDemandMigration.edit"), true)
  })
  assert.equal(mounted.permissions.permissionServiceStatus, "supported")
  assert.equal(mounted.permissions.capabilityState(view), "unknown")
  assert.equal(attempts, initial)
  for (const outcome of ["UNKNOWN", "DENIED", "ALLOWED"] as const) {
    result = outcome
    await act(async () => mounted.permissions.retryPermissions())
    assert.equal(mounted.permissions.capabilityState(view), outcome.toLowerCase())
    assert.equal(mounted.permissions.canCapability(view), outcome === "ALLOWED")
  }
  assert.equal(attempts, initial + 3)
  assert.equal(mounted.permissionRequests.length, 0)

  const previous = mounted.permissions
  const next = makeApi(false, () => ({ decision: "denied" }))
  const replacement: IdentityClient = {
    getAccountSession: async () => accountSession("other"),
    checkAccountPermissions: async (checks) => ({ results: checks.map(({ id }) => ({ id, decision: "DENIED" })) }),
  }
  const credentials = { AccessKeyId: "first", SecretAccessKey: "secret", SessionToken: "token" }
  await mounted.changeIdentity(credentials, next.api, replacement)
  assert.equal(previous.capabilityState(view), "unknown")
  assert.equal(mounted.permissions.capabilityState(view), "denied")
  assert.equal(mounted.permissions.canCapability(view), false)
  const beforeLogin = mounted.permissions
  await mounted.changeIdentity({ ...credentials, SessionToken: "renewed" }, next.api, replacement)
  assert.equal(beforeLogin.capabilityState(view), "unknown")
  assert.equal(mounted.permissions.capabilityState(view), "denied")
  assert.equal(next.permissionRequests.length, 0)
})

test("a late v5 snapshot or authorization cannot repopulate a different identity", async (t) => {
  const stale = Promise.withResolvers<ReturnType<typeof accountSession>>()
  const oldChecks = Promise.withResolvers<{ results: { id: string; decision: "ALLOWED" }[] }>()
  const mounted = await mountBrowser(t, {
    effective: () => ({ decision: "allowed" }),
    admin: { getAccountSession: () => stale.promise, checkAccountPermissions: () => oldChecks.promise },
  })
  const previous = mounted.permissions
  const action = previous.checkAction("admin:GetUser")
  const next = makeApi(false, () => ({ decision: "allowed" }))
  await mounted.changeIdentity(
    { AccessKeyId: "second", SecretAccessKey: "second-secret", SessionToken: "second-token" },
    next.api,
    {
      getAccountSession: async () => accountSession("second"),
      checkAccountPermissions: async (checks) => ({ results: checks.map(({ id }) => ({ id, decision: "DENIED" })) }),
    },
  )
  await act(async () => {
    stale.resolve(accountSession("first", true))
    oldChecks.resolve({ results: [{ id: "0", decision: "ALLOWED" }] })
    assert.equal(await action, false)
    assert.equal(await previous.checkAction("admin:GetUser"), false)
    assert.equal(await mounted.permissions.checkAction("admin:GetUser"), false)
  })
  assert.equal(mounted.permissions.userInfo?.account_name, "second")
  assert.equal(mounted.permissions.isAdmin, false)
  assert.equal(mounted.permissions.isOwner, false)
  assert.equal(next.requests.length + next.ownerRequests.length + next.permissionRequests.length, 0)
})

test("a failed session cannot fall through to old account reads or grant from a cached policy", async (t) => {
  const getAccountSession = t.mock.fn(async () => {
    throw Object.assign(new Error("Access denied"), { status: 403 })
  })
  const mounted = await mountBrowser(t, {
    effective: () => ({ decision: "denied" }),
    admin: { getAccountSession, checkAccountPermissions: undefined },
  })
  assert.equal(getAccountSession.mock.callCount(), 1)
  assert.equal(mounted.requests.length + mounted.ownerRequests.length, 0)
  assert.equal(mounted.permissions.userInfo, null)
  assert.equal(mounted.permissions.userPolicy, null)
  assert.equal(mounted.permissions.isAdmin, false)
  assert.equal(mounted.permissions.hasFetchedPolicy, true)
})

for (const protocol of ["denied", "timed out"]) {
  test(`${protocol} changing only the API discards an existing grant and never retries a rejected object check`, async (t) => {
    const target = { bucket: "photos", objectKey: "reports/one.txt" }
    const mounted = await mountBrowser(t, { effective: () => ({ decision: "allowed" }) })
    await mounted.resolve(0)
    const render = () => mounted.permissions.canAction("s3:GetObject", target)
    await act(async () => {
      assert.equal(render(), false)
    })
    assert.equal(render(), true)
    const rejected: string[] = []
    const next = makeApi(false, () => ({ decision: "allowed" }))
    const admin: IdentityClient = {
      getAccountSession: async () => accountSession("first"),
      async checkAccountPermissions(checks) {
        if (checks.some((check) => check.object === target.objectKey)) {
          rejected.push("v5")
          if (protocol === "denied") throw Object.assign(new Error("denied"), { status: 403 })
          throw new DOMException("timeout", "TimeoutError")
        }
        return { results: checks.map(({ id }) => ({ id, decision: "ALLOWED" })) }
      },
    }
    await mounted.changeIdentity(
      { AccessKeyId: "first", SecretAccessKey: "secret", SessionToken: "token" },
      next.api,
      admin,
    )
    t.mock.timers.enable({ apis: ["setTimeout"] })
    await act(async () => {
      assert.equal(render(), false)
    })
    await act(async () => {
      t.mock.timers.tick(30000)
      assert.equal(render(), false)
    })
    assert.deepEqual(rejected, ["v5"])
    assert.equal(next.requests.length + next.ownerRequests.length, 0)
  })
}

function allowedSettings(bucket: string) {
  return bucketSettings(bucket, "navigation", {
    name: `buckets/${bucket}/settings`,
    sections: {
      policy: { state: "PERMISSION_DENIED" },
      tags: { state: "NOT_CONFIGURED", etag: '"current"' },
      cors: { state: "PERMISSION_DENIED" },
      encryption: { state: "PERMISSION_DENIED" },
      objectLock: { state: "PERMISSION_DENIED" },
      versioning: { state: "PERMISSION_DENIED" },
      quota: { state: "PERMISSION_DENIED" },
    },
    navigation: ["EVENTS"],
    allowedActions: [],
  })
}

function navigationClient(t: TestContext, read: AdminClient["getBucketSettings"], key = "first") {
  const getBucketSettings = t.mock.fn<AdminClient["getBucketSettings"]>(read)
  const scoped: PermissionRequest[] = []
  const admin: IdentityClient = {
    getAccountSession: async () => accountSession(key),
    getBucketSettings,
    async checkAccountPermissions(checks) {
      scoped.push(...checks.filter((check) => check.bucket))
      return { results: checks.map(({ id }) => ({ id, decision: "ALLOWED" as const })) }
    },
  }
  return { admin, scoped, getBucketSettings }
}

test("the selected bucket route reads one navigation view and never preflights a successful or denied projection", async (t) => {
  const { admin, scoped, getBucketSettings } = navigationClient(t, async (bucket) => {
    if (bucket === "denied") throw Object.assign(new Error("denied"), { status: 403 })
    return allowedSettings(bucket)
  })
  const mounted = await mountBrowser(t, { admin, effective: () => ({ decision: "denied" }) })
  scoped.length = 0 // Start at the click after the browser list has loaded.
  await mounted.navigate("/buckets/?bucket=photos")
  assert.match(mounted.container.textContent, /Other page/)
  assert.equal(getBucketSettings.mock.callCount(), 1)
  await mounted.navigate("/buckets/?bucket=denied")
  assert.doesNotMatch(mounted.container.textContent, /Other page/)
  assert.deepEqual(
    getBucketSettings.mock.calls.map(({ arguments: args }) => args.slice(0, 2)),
    [
      ["photos", "navigation"],
      ["denied", "navigation"],
    ],
  )
  assert.equal(mounted.router.replace.mock.calls.at(-1)?.arguments[0], "/403/")
  assert.equal(scoped.length, 0)
})

test("a navigation read failure stays unavailable until manual retry and an old service keeps its named-bucket guard", async (t) => {
  let attempts = 0
  const { admin, scoped, getBucketSettings } = navigationClient(t, async (bucket) => {
    if (bucket === "legacy") return undefined
    if (++attempts === 1) throw Object.assign(new Error("unavailable"), { status: 503 })
    return allowedSettings(bucket)
  })
  const mounted = await mountBrowser(t, { admin, effective: () => ({ decision: "denied" }) })
  scoped.length = 0
  await mounted.navigate("/buckets?bucket=photos")
  assert.equal(getBucketSettings.mock.callCount(), 1)
  assert.match(mounted.container.textContent, /Unable to check permissions/)
  assert.equal(scoped.length, 0)
  await mounted.refresh()
  assert.equal(getBucketSettings.mock.callCount(), 2)
  assert.match(mounted.container.textContent, /Other page/)
  await mounted.navigate("/buckets?bucket=legacy")
  assert.ok(scoped.some((check) => check.bucket === "legacy" && check.action === "s3:GetBucketPolicy"))
  assert.ok(scoped.every((check) => check.bucket === "legacy"))
})

test("a delayed settings projection cannot authorize another identity or another bucket", async (t) => {
  const pending = Promise.withResolvers<ReturnType<typeof allowedSettings>>()
  const first = navigationClient(t, async () => pending.promise)
  const mounted = await mountBrowser(t, { admin: first.admin, effective: () => ({ decision: "denied" }) })
  await mounted.navigate("/buckets?bucket=photos")
  assert.equal(first.getBucketSettings.mock.callCount(), 1)
  const second = navigationClient(
    t,
    async (bucket) => {
      if (bucket === "photos") throw Object.assign(new Error("denied"), { status: 403 })
      return allowedSettings(bucket)
    },
    "other",
  )
  await mounted.changeIdentity(
    { AccessKeyId: "other", SecretAccessKey: "other", SessionToken: "new" },
    makeApi(false, () => ({ decision: "denied" })).api,
    second.admin,
  )
  assert.equal(first.getBucketSettings.mock.calls[0].arguments[2]?.aborted, true)
  await act(async () => pending.resolve(allowedSettings("photos")))
  assert.doesNotMatch(mounted.container.textContent, /Other page/)
  await mounted.navigate("/buckets/?bucket=other")
  assert.match(mounted.container.textContent, /Other page/)
  assert.deepEqual(
    second.getBucketSettings.mock.calls.map(({ arguments: args }) => args[0]),
    ["photos", "other"],
  )
  assert.equal(second.scoped.length, 0)
})

test("missing account capabilities never send credentials through another route", async (t) => {
  const calls: Array<{ path: string; redirect?: RequestRedirect }> = []
  const api = new ApiClient(
    {
      async fetch(input, options) {
        calls.push({ path: new URL(String(input)).pathname, redirect: options?.redirect })
        throw new TypeError("redirect refused")
      },
    },
    { baseUrl: "https://console.test/rustfs/admin/v5" },
  )
  Reflect.set(globalThis, mocksKey, { useApiOptional: () => api, useAdminOptional: () => undefined })
  t.after(() => {
    Reflect.deleteProperty(globalThis, mocksKey)
  })
  let account!: ReturnType<typeof useAccount>
  function Probe() {
    account = useAccount()
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  await assert.rejects(account.changePassword("existing", "replacement"), /Account operation unavailable/)
  await assert.rejects(account.enrollMfa(), /Account operation unavailable/)
  await assert.rejects(account.activateMfa("123456"), /Account operation unavailable/)
  await assert.rejects(account.disableMfa("123456", "existing"), /Account operation unavailable/)
  await assert.rejects(account.regenerateRecoveryCodes("123456"), /Account operation unavailable/)
  assert.deepEqual(calls, [])
})

test("a cancellation-only session reaches its upload history without a list, read or write grant", async (t) => {
  const mounted = await mountBrowser(t, {
    admin: {
      async getAccountSession() {
        return accountSession("first")
      },
      async checkAccountPermissions(checks) {
        return {
          results: checks.map(({ id, action }) => ({
            id,
            ...(action === "s3:AbortMultipartUpload"
              ? { decision: "UNKNOWN" as const, potential: true }
              : { decision: "DENIED" as const }),
          })),
        }
      },
    },
    readPage: async () => {
      throw Object.assign(new Error("denied"), { status: 403 })
    },
  })
  assert.equal(mounted.permissions.canAccessPath("/browser"), true)
  assert.equal(mounted.permissions.canAccessPath("/browser?bucket=test-bucket"), false)
  assert.equal(mounted.permissions.canAction("s3:ListAllMyBuckets"), false)
  assert.equal(mounted.listBuckets.mock.callCount(), 0)
  assert.equal(mounted.permissions.mayCapability("objects.upload", { bucket: "test-bucket" }), false)
})

for (const surface of ["Browser", "BucketList"] as const) {
  test(`${surface} never uses a native listing or an account snapshot when management discovery fails`, async (t) => {
    const view = await mountBrowser(t, {
      surface,
      readPage: async () => {
        throw new Error("Bucket listing capability changed")
      },
    })
    await view.resolve(0)
    assert.equal(view.listBucketSummaries.mock.callCount(), 1)
    assert.equal(view.listBuckets.mock.callCount(), 0)
    assert.equal(view.getBucketPolicyStatus.mock.callCount(), 0)
    assert.equal(view.requests.length, 1)
  })
}
