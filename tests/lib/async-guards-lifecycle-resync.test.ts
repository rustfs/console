import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import { getLifecycleActions } from "../../lib/lifecycle-display"
import type {
  SiteReplicationPeerInfo,
  SiteReplicationResyncResponse,
  SiteReplicationResyncPagination,
} from "../../types/site-replication"

type Props = {
  children?: React.ReactNode
  open?: boolean
  show?: boolean
  disabled?: boolean
  type?: "button" | "submit" | "reset"
  onClick?: () => void
  onChange?: (event: { target: { value: string } }) => void
  onValueChange?: (value: string) => void
  onCheckedChange?: (checked: boolean) => void
  id?: string
  name?: string
  value?: unknown
  checked?: boolean
  object?: Record<string, unknown> | null
  bucketName?: string
  [key: string]: unknown
}

const mocksKey = Symbol.for("async-guards-lifecycle-resync")

function moduleUrl(path: string) {
  const base = new URL(`../../${path}`, import.meta.url)
  const source = ts.transpileModule(readFileSync(base, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const rewritten = source
    .replace(/import\s+\*\s+as\s+React\s+from "react"/g, `import * as React from "${import.meta.resolve("react")}"`)
    .replace(/import\s+Link\s+from "next\/link"/g, "const Link = ({ children }) => children")
    .replace(/import\s+\{([^}]+)\}\s+from "([^"]+)"/g, (match, bindings: string, specifier: string) => {
      let url: string
      if (
        specifier.startsWith("@/components/") ||
        specifier.startsWith("@/hooks/") ||
        specifier.startsWith("@/contexts/") ||
        specifier === "next/navigation" ||
        specifier === "react-i18next" ||
        specifier === "@remixicon/react" ||
        specifier === "@/lib/feedback/message" ||
        specifier === "@/lib/feedback/dialog" ||
        specifier === "@aws-sdk/client-s3" ||
        specifier === "@aws-sdk/s3-request-presigner"
      ) {
        const names = bindings
          .split(",")
          .map((name) => name.trim().split(/\s+as\s+/)[0])
          .filter(Boolean)
        const exports = names
          .map(
            (name) =>
              `export function ${name}(...args) { return globalThis[Symbol.for("async-guards-lifecycle-resync")].invoke(${JSON.stringify(specifier)}, ${JSON.stringify(name)}, ...args) }`,
          )
          .join("\n")
        url = `data:text/javascript,${encodeURIComponent(exports)}`
      } else if (specifier.startsWith("@/")) {
        const stem = new URL(`../../${specifier.slice(2)}`, import.meta.url)
        url = ["", ".ts", ".tsx", ".js"].map((ext) => `${stem.href}${ext}`).find((value) => existsSync(new URL(value)))!
      } else {
        url = import.meta.resolve(specifier)
      }
      return match.replace(`"${specifier}"`, `"${url}"`)
    })
    .replace(/from "(react(?:\/jsx-runtime)?)"/g, (_, specifier) => `from "${import.meta.resolve(specifier)}"`)
  return `data:text/javascript,${encodeURIComponent(rewritten)}`
}

const { ObjectInfo } = await import(moduleUrl("components/object/info.tsx"))
const { BrowserContent } = await import(moduleUrl("app/(dashboard)/browser/content.tsx"))
const { LifecycleNewForm } = await import(moduleUrl("components/lifecycle/new-form.tsx"))
const { useSiteReplication } = await import(moduleUrl("hooks/use-site-replication.ts"))
const { SiteResyncDialog } = await import(moduleUrl("components/site-replication/resync-dialog.tsx"))
const { SiteStatusDetails } = await import(moduleUrl("components/site-replication/status-details.tsx"))
const { default: SiteReplicationPage } = await import(moduleUrl("app/(dashboard)/site-replication/page.tsx"))

function setupDom(t: TestContext) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  return { browser, container, root }
}

test("P2-5a: ObjectInfo ignores stale responses from an earlier object selection", async (t) => {
  const { container, root } = setupDom(t)
  const pendingInfo = new Map<string, ReturnType<typeof Promise.withResolvers<Record<string, unknown>>>>()
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)

  const translation = { t: (key: string) => key }
  const formatBytes = (v?: number) => (v == null ? "-" : `${v} B`)
  const feedback = { error: () => {}, success: () => {}, warning: () => {} }
  const dialog = { warning: () => {} }
  const s3Client = {}
  const permissions = { canCapability: () => true, mayCapability: () => true, checkCapability: async () => true }
  const objectApi = {
    inspectObject: async () => undefined,
    headObject: (key: string) => {
      const d = Promise.withResolvers<Record<string, unknown>>()
      pendingInfo.set(key, d)
      return d.promise
    },
    getObjectTags: async (key: string) => [{ Key: "owner", Value: key }],
    getObjectRetention: async () => ({ Mode: "", RetainUntilDate: "" }),
    getObjectLegalHold: async () => ({ Status: "OFF" }),
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useFormatBytes") return formatBytes
      if (name === "useMessage") return feedback
      if (name === "useDialog") return dialog
      if (name === "useS3") return s3Client
      if (name === "useAuth") return { credentials: null }
      if (name === "useBucketKind") return { isDirectoryBucket: false }
      if (name === "useS3ExpressSession") return { zonalClient: null }
      if (name === "useCapabilityChecks") return
      if (name === "usePermissions") return permissions
      if (name === "useObject" || name === "useAdmin") return objectApi
      const props = (args[0] ?? {}) as Props
      if (name === "ObjectSummary") return String((props.object as { Key: string }).Key)
      if (name === "Drawer") return props.open ? passthrough(props) : null
      if (name === "Dialog") return props.open ? passthrough(props) : null
      if (
        name === "ObjectVersions" ||
        name === "ObjectAppendDialog" ||
        name === "DateTimePicker" ||
        name === "CopyInput" ||
        name === "CopyButton" ||
        specifier === "@remixicon/react"
      ) {
        return null
      }
      if (specifier.startsWith("@/components/")) return passthrough(props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })

  await React.act(async () => {
    root.render(
      React.createElement(ObjectInfo, {
        bucketName: "bucket-a",
        objectKey: "slow.txt",
        open: true,
        onOpenChange: () => {},
        onPreview: () => {},
      }),
    )
  })
  await React.act(async () => {
    root.render(
      React.createElement(ObjectInfo, {
        bucketName: "bucket-a",
        objectKey: "fast.txt",
        open: true,
        onOpenChange: () => {},
        onPreview: () => {},
      }),
    )
  })

  // Resolve newer object first, then resolve stale slow.txt later
  await React.act(async () => {
    pendingInfo.get("fast.txt")?.resolve({ Key: "fast.txt", ContentLength: 10, ContentType: "text/plain" })
  })
  assert.match(container.textContent ?? "", /fast\.txt/)

  await React.act(async () => {
    pendingInfo.get("slow.txt")?.resolve({ Key: "slow.txt", ContentLength: 999, ContentType: "text/plain" })
  })
  assert.match(container.textContent ?? "", /fast\.txt/)
  assert.doesNotMatch(container.textContent ?? "", /slow\.txt/)
})

test("P2-5b: BrowserContent ignores stale preview responses when switching previewed objects or closing modal", async (t) => {
  const { root } = setupDom(t)
  const pendingPreview = new Map<string, ReturnType<typeof Promise.withResolvers<Record<string, unknown>>>>()
  let triggerPreview: ((params: { key?: string; data?: Record<string, unknown> }) => Promise<void>) | undefined
  let modalProps: { show?: boolean; object?: Record<string, unknown> | null; onShowChange?: (show: boolean) => void } =
    {}
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)

  const translation = { t: (key: string) => key }
  const router = { push: () => {}, replace: () => {} }
  const searchParams = new URLSearchParams()
  const feedback = { error: () => {}, success: () => {}, warning: () => {} }
  const emptyTasks: unknown[] = []
  const permissions = {
    canAction: () => false,
    canCapability: () => true,
    mayCapability: () => true,
    checkCapability: async () => true,
    retryPermissions: () => {},
  }
  const objectApi = {
    selectObjectEntries: async () => undefined,
    objects: { download: async () => ({ uri: "/rustfs/admin/media/objectDownloads/preview" }) },
    inspectObject: (_bucket: string, { object: key }: { object: string }) => {
      const d = Promise.withResolvers<Record<string, unknown>>()
      pendingPreview.set(key, d)
      return d.promise.then((metadata) => ({ metadata, revision: "g1" }))
    },
    getSignedUrl: async () => "https://example.test/file",
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useRouter") return router
      if (name === "useSearchParams") return searchParams
      if (name === "useMessage") return feedback
      if (name === "useTasks") return emptyTasks
      if (name === "useBucketKind") return { isDirectoryBucket: false }
      if (name === "useS3ExpressSession") return { zonalClient: null }
      if (name === "usePermissions") return permissions
      if (name === "useObject" || name === "useAdmin") return objectApi
      const props = (args[0] ?? {}) as Props
      if (name === "ObjectList") {
        triggerPreview = props.onPreview as typeof triggerPreview
        return null
      }
      if (name === "ObjectPreviewModal") {
        modalProps = {
          show: props.show,
          object: props.object,
          onShowChange: props.onShowChange as ((show: boolean) => void) | undefined,
        }
        return null
      }
      if (["ObjectInfo", "ObjectUploadPicker", "ObjectView", "ObjectPathLinks", "BucketNavigation"].includes(name)) {
        return null
      }
      if (specifier.startsWith("@/components/")) return passthrough(props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  await React.act(async () => {
    root.render(React.createElement(BrowserContent, { bucketName: "demo", keyPath: "" }))
  })
  assert.ok(triggerPreview)

  let slowPromise: Promise<void>
  let fastPromise: Promise<void>
  await React.act(async () => {
    slowPromise = triggerPreview!({ key: "slow.pdf" })
    fastPromise = triggerPreview!({ key: "fast.txt" })
  })

  await React.act(async () => {
    pendingPreview.get("fast.txt")?.resolve({ Key: "fast.txt", ContentType: "text/plain" })
    await fastPromise!
  })
  assert.equal(modalProps.show, true)
  assert.equal(modalProps.object?.Key, "fast.txt")

  // Late resolution of slow.pdf must NOT overwrite fast.txt
  await React.act(async () => {
    pendingPreview.get("slow.pdf")?.resolve({ Key: "slow.pdf", ContentType: "application/pdf" })
    await slowPromise!
  })
  assert.equal(modalProps.object?.Key, "fast.txt")

  // Close modal while a third preview is in-flight; late response must NOT reopen modal
  let closedPromise: Promise<void>
  await React.act(async () => {
    closedPromise = triggerPreview!({ key: "closing.txt" })
  })
  await React.act(async () => {
    modalProps.onShowChange?.(false)
  })
  await React.act(async () => {
    pendingPreview.get("closing.txt")?.resolve({ Key: "closing.txt", ContentType: "text/plain" })
    await closedPromise!
  })
  assert.equal(modalProps.show, false)
  assert.equal(modalProps.object, null)
})

async function exerciseSitePage(
  t: TestContext,
  mode: "legacy" | "native" | "restricted" | "denied" | "failure" | "bootstrap" | "switch" | "repair",
) {
  const { root, container } = setupDom(t)
  const reads: string[] = []
  const pendingResync = Promise.withResolvers<SiteReplicationResyncResponse>()
  const errors: string[] = []
  let onStatusClick: (() => void) | undefined
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)

  const localPeer: SiteReplicationPeerInfo = {
    endpoint: "https://site-a.test",
    name: "site-a",
    deploymentId: "dep-a",
    syncState: "enable",
    defaultBandwidth: { limit: 0, set: false },
    replicateIlmExpiry: false,
    objectNamingMode: "auto",
    skipTlsVerify: false,
    caCertPem: "",
  }
  const remotePeer: SiteReplicationPeerInfo = {
    ...localPeer,
    endpoint: "https://site-b.test",
    name: "site-b",
    deploymentId: "dep-b",
  }

  const translation = { t: (key: string) => key }
  const formatBytes = (v?: number) => `${v ?? 0} B`
  const feedback = { error: (m: string) => errors.push(m), success: () => {}, warning: () => {} }
  const dialog = { warning: () => {}, error: () => {} }
  let allowed = mode !== "denied"
  const oldRead = Promise.withResolvers<void>()
  const permissions = {
    hasFetchedPolicy: mode !== "bootstrap",
    canAction: (action: string) =>
      allowed &&
      (mode !== "restricted" || action === "admin:SiteReplicationInfo") &&
      (mode !== "repair" || action === "admin:SiteReplicationOperation"),
    checkAction: async (action: string) => {
      reads.push(action)
      return true
    },
    hasPendingChecks: () => false,
    retryPermissions: () => {},
  }
  const systemApi = {
    getSystemInfo: async () => {
      reads.push("server")
      return { info: { deploymentID: "dep-a" } }
    },
  }
  const siteReplicationApi = {
    getSiteOverview: async (view: string) => {
      const identity = mode !== "restricted"
      reads.push(view)
      if (mode === "switch" && reads.length === 1) {
        await oldRead.promise
        throw new Error("Stale response from prior identity")
      }
      if (mode === "legacy") return undefined
      if (mode === "failure") throw new Error("Health query failed")
      return {
        enabled: true,
        etag: '"current"',
        name: identity ? "site-a" : "",
        localDeploymentId: identity ? "dep-a" : "",
        sites: [localPeer, remotePeer].map(({ deploymentId, name, endpoint, syncState, replicateIlmExpiry }) => ({
          deploymentId,
          name,
          endpoint,
          syncState,
          replicateIlmExpiry,
          defaultBandwidth: { set: false, limit: 0n },
          etag: '"revision"',
        })),
        health: {
          level: "critical",
          connections: { "dep-b": { state: "offline", downtimeNs: 0 } },
          issues: [{ kind: "peer-offline", deploymentId: "dep-b" }],
          drift: null,
        },
      }
    },
    getSiteReplicationInfo: async () => {
      reads.push("info")
      return {
        enabled: true,
        name: "site-a",
        sites: [localPeer, remotePeer],
        serviceAccountAccessKey: "svc",
      }
    },
    getSiteReplicationStatus: async () => {
      reads.push("status")
      return {
        enabled: true,
        maxBuckets: 1,
        maxUsers: 0,
        maxGroups: 0,
        maxPolicies: 0,
        maxIlmExpiryRules: 0,
        sites: { "dep-a": localPeer, "dep-b": remotePeer },
        statsSummary: {},
        peerStates: {},
        peerErrors: {},
        metrics: {
          activeWorkers: { curr: 0, avg: 0, max: 0 },
          replicaSize: 0,
          replicaCount: 0,
          queued: { curr: { count: 0, bytes: 0 }, avg: { count: 0, bytes: 0 }, max: { count: 0, bytes: 0 } },
          metrics: {},
        },
        bucketStats: {},
        policyStats: {},
        userSites: {},
        groupSites: {},
        ilmExpiryRuleSites: {},
      }
    },
    removeSiteReplication: async () => ({ status: "success", errorDetail: "" }),
    resyncSiteReplication: () => pendingResync.promise,
    setSiteReplicationIlmExpiry: async () => ({ success: true, status: "ok", errorDetail: "" }),
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useFormatBytes") return formatBytes
      if (name === "useMessage") return feedback
      if (name === "useDialog") return dialog
      if (name === "useActionChecks") return
      if (name === "usePermissions") return permissions
      if (name === "useSystem") return systemApi
      if (name === "useSiteReplication") return siteReplicationApi
      if (name === "useDataTable") {
        const opts = args[0] as {
          data: SiteReplicationPeerInfo[]
          columns: Array<{
            id?: string
            cell?: (ctx: { row: { original: SiteReplicationPeerInfo } }) => React.ReactNode
          }>
        }
        const resyncCol = opts.columns.find((c) => c.id === "resync")
        const node = resyncCol?.cell?.({ row: { original: remotePeer } }) as
          | React.ReactElement<{ onClick?: () => void }>
          | undefined
        onStatusClick = node?.props?.onClick
        return { table: {} }
      }
      const props = (args[0] ?? {}) as Props
      if (name === "PageHeader")
        return React.createElement("header", null, props.children, props.actions as React.ReactNode)
      if (name === "SiteRepairLookup") return "Legacy repair"
      if (name === "Badge") return React.createElement("span", null, props.children)
      if (
        [
          "DataTable",
          "SiteResyncDialog",
          "SiteResyncState",
          "SiteReplicationEditForm",
          "SiteReplicationNewForm",
          "CopyButton",
        ].includes(name) ||
        specifier === "@remixicon/react"
      ) {
        return null
      }
      if (specifier.startsWith("@/components/")) return passthrough(props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  const render = async () =>
    React.act(async () => {
      root.render(React.createElement(SiteReplicationPage))
    })
  await render()
  if (mode === "repair") {
    assert.match(container.textContent, /Legacy repair/)
    assert.match(container.textContent, /requires admin:SiteReplicationInfo/)
    allowed = false
    await render()
    assert.doesNotMatch(container.textContent, /Legacy repair/)
    assert.deepEqual(reads, [])
    return
  }
  if (mode === "bootstrap") {
    // The initial policy snapshot invalidates any earlier allow decisions.
    assert.deepEqual(reads, [])
    permissions.hasFetchedPolicy = true
    allowed = false
    await render()
    assert.deepEqual(reads, [])
    allowed = true
    await render()
    assert.deepEqual(reads, ["HEALTH"])
    assert.match(container.textContent, /dep-a/)
    allowed = false
    await render()
    assert.deepEqual(reads, ["HEALTH"])
    assert.doesNotMatch(container.textContent, /dep-a|dep-b/)
    assert.match(container.textContent, /requires admin:SiteReplicationInfo/)
    return
  }
  if (mode === "switch") {
    assert.deepEqual(reads, ["HEALTH"])
    permissions.hasFetchedPolicy = false
    allowed = false
    await render()
    const getOverview = siteReplicationApi.getSiteOverview
    siteReplicationApi.getSiteOverview = (view) => getOverview(view)
    permissions.hasFetchedPolicy = true
    allowed = true
    await render()
    assert.deepEqual(reads, ["HEALTH", "HEALTH"])
    await React.act(async () => oldRead.resolve())
    assert.match(container.textContent, /dep-a/)
    assert.doesNotMatch(container.textContent, /Stale response from prior identity/)
    assert.deepEqual(errors, [])
    return
  }
  if (mode === "denied") {
    assert.deepEqual(reads, [])
    assert.match(container.textContent, /requires admin:SiteReplicationInfo/)
    return
  }
  assert.deepEqual(reads, mode === "legacy" ? ["HEALTH", "admin:ServerInfo", "info", "server", "status"] : ["HEALTH"])
  if (mode === "failure") {
    assert.match(container.textContent, /Health query failed/)
    return
  }
  if (mode !== "legacy") {
    assert.match(
      container.textContent,
      /Management sync with .* is unavailable\. Object replication may still be running\./,
    )
    assert.match(container.textContent, /Consistency cannot be checked/)
    assert.doesNotMatch(container.textContent, /Every site holds|No delivery errors|0 B/)
  }
  if (mode === "restricted") {
    assert.equal(onStatusClick, undefined)
    assert.doesNotMatch(container.textContent, /dep-a|Legacy repair/)
    return
  }
  assert.ok(onStatusClick, "expected resync status click handler")

  await React.act(async () => {
    onStatusClick!()
  })

  // Unmount while resync request is still in-flight, then reject it
  await React.act(async () => {
    root.unmount()
  })
  await React.act(async () => {
    pendingResync.reject(new Error("late failure after unmount"))
    await Promise.resolve()
  })

  assert.deepEqual(errors, [])
}
test("P2-5c: SiteReplicationPage invalidates in-flight resync polling on unmount", (t) => exerciseSitePage(t, "legacy"))
test("the on-demand repair lookup neither loads topology nor survives revocation", (t) => exerciseSitePage(t, "repair"))
test("site overview waits for the account snapshot, reads once and hides data after revocation", (t) =>
  exerciseSitePage(t, "bootstrap"))
test("a slow site response cannot overwrite the next identity's overview", (t) => exerciseSitePage(t, "switch"))
test("site overview uses one HEALTH read for unreachable peers and leaves object counters unknown", (t) =>
  exerciseSitePage(t, "native"))
test("site overview without server identity keeps remote operations unavailable", (t) =>
  exerciseSitePage(t, "restricted"))
test("site overview skips all reads without SiteReplicationInfo", (t) => exerciseSitePage(t, "denied"))
test("site overview reports the failed native read without falling back", (t) => exerciseSitePage(t, "failure"))

test("site details page only after expanding and discard an old next page when the filter changes", async (t) => {
  const { root, container, browser } = setupDom(t)
  const reads: unknown[] = []
  const buttons = new Map<string, () => void>()
  const selects = new Map<string, NonNullable<Props["onValueChange"]>>()
  let rename: Props["onChange"]
  Object.defineProperty(globalThis, mocksKey, {
    configurable: true,
    value: {
      invoke(_specifier: string, name: string, props: Props) {
        if (name === "useTranslation") return { t: (key: string) => key }
        if (name === "Dialog" && !props.open) return null
        if (name === "Button" && props.onClick && !props.disabled) buttons.set(String(props.children), props.onClick)
        if (name === "Input") rename = props.onChange
        if (name === "Select" && props.onValueChange) {
          const first = React.Children.toArray(props.children)[0] as React.ReactElement<Props>
          selects.set(first.props.id!, props.onValueChange)
        }
        return React.createElement("div", null, props.children)
      },
    },
  })
  const response = (name: string) => ({ health: { issues: [], drift: [{ entity: "bucket", name }] } })
  const pending = Promise.withResolvers<ReturnType<typeof response>>()
  const read = async (filter: { bucket?: string }) => {
    reads.push(filter)
    if (filter.bucket) return response(filter.bucket)
    return {
      ...response("first-row"),
      next: () => {
        reads.push("next")
        return pending.promise
      },
    }
  }
  const overview = {
    sites: [
      { name: "A", deploymentId: "a" },
      { name: "B", deploymentId: "b" },
    ],
    localDeploymentId: "a",
  }
  await React.act(async () => {
    root.render(React.createElement(SiteStatusDetails, { overview, read }))
  })
  assert.deepEqual(reads, [])
  await React.act(async () => {
    buttons.get("View details")!()
  })
  assert.deepEqual(reads, [{}])
  assert.match(container.textContent, /first-row/)
  await React.act(async () => {
    buttons.get("Next")!()
  })
  await React.act(async () => {
    selects.get("status-site")!("site/b")
    selects.get("status-type")!("bucket")
  })
  await React.act(async () => {
    rename!({ target: { value: "new-row" } })
  })
  await React.act(async () => {
    container.querySelector("form")!.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
  })
  await React.act(async () => {
    pending.resolve(response("old-row"))
  })
  assert.deepEqual(reads, [{}, "next", { site: "b", bucket: "new-row" }])
  assert.match(container.textContent, /new-row/)
  assert.doesNotMatch(container.textContent, /first-row|old-row/)
})

test("P2-6a: LifecycleNewForm allows 0-day transition and delete-marker-only expiration rules", async (t) => {
  const { browser, container, root } = setupDom(t)
  const savedPayloads: Array<{ rule: Record<string, unknown>; etag: string; kind: string; intent: string }> = []
  const inputs = new Map<string, (event: { target: { value: string } }) => void>()
  const selects = new Map<string, (value: string) => void>()
  const checkboxes = new Map<string, (checked: boolean) => void>()
  let setTab: ((tab: string) => void) | undefined
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)

  const translation = { t: (key: string) => key }
  const feedback = { error: () => {}, success: () => {}, warning: () => {} }
  const permissions = { checkCapability: async () => true }
  const adminLifecycle = {
    versioning: "ENABLED",
    tiers: [{ name: "WARM", provider: "s3" }],
    referencedTiers: [],
    sections: {
      standard: { state: "AVAILABLE", etag: "rev1" },
      versioning: { state: "AVAILABLE" },
      tiers: { state: "AVAILABLE" },
    },
  }
  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useMessage") return feedback
      if (name === "usePermissions") return permissions
      const props = (args[0] ?? {}) as Props
      if (name === "Dialog") return props.open ? passthrough(props) : null
      if (name === "Tabs") {
        setTab = props.onValueChange
        return passthrough(props)
      }
      if (name === "Select") {
        const findId = (node: React.ReactNode): string | undefined => {
          let found: string | undefined
          React.Children.forEach(node, (child) => {
            if (found || !React.isValidElement(child)) return
            const p = child.props as { id?: string; children?: React.ReactNode }
            if (p.id) {
              found = p.id
              return
            }
            found = findId(p.children)
          })
          return found
        }
        const triggerId = findId(props.children) ?? "select"
        if (props.onValueChange) selects.set(triggerId, props.onValueChange)
        return passthrough(props)
      }
      if (name === "Input") {
        if (props.onChange && props.id) inputs.set(props.id, props.onChange)
        return React.createElement("input", { id: props.id, value: String(props.value ?? ""), onChange: () => {} })
      }
      if (name === "Checkbox") {
        if (props.onCheckedChange && props.id) checkboxes.set(props.id, props.onCheckedChange)
        return React.createElement("input", {
          type: "checkbox",
          id: props.id,
          checked: Boolean(props.checked),
          readOnly: true,
        })
      }
      if (name === "Button") {
        return React.createElement(
          "button",
          { type: props.type ?? "button", disabled: props.disabled, onClick: props.onClick },
          props.children,
        )
      }
      if (specifier === "@remixicon/react") return null
      if (specifier.startsWith("@/components/")) return passthrough(props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  await React.act(async () => {
    root.render(
      React.createElement(LifecycleNewForm, {
        open: true,
        onOpenChange: () => {},
        bucketName: "versioned-bucket",
        adminLifecycle,
        saveRule: async (body: (typeof savedPayloads)[number]) => {
          savedPayloads.push(body)
        },
        standardAvailable: true,
        hourlyConfig: null,
      }),
    )
  })

  // Case 1: 0-day transition
  await React.act(async () => {
    setTab?.("transition")
  })
  await React.act(async () => {
    inputs.get("lifecycle-transition-days")?.({ target: { value: "0" } })
    selects.get("lifecycle-storage-type")?.("WARM")
  })
  const form = container.querySelector("form")
  assert.ok(form)
  await React.act(async () => {
    form.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
  })

  assert.equal(savedPayloads.length, 1, "expected 0-day transition rule to pass validation and save")
  assert.deepEqual(savedPayloads[0].rule.transitions, [{ days: 0, storageClass: "WARM" }])

  // Case 2: delete-marker-only rule on Expire tab (days cleared to "")
  await React.act(async () => {
    setTab?.("expire")
  })
  await React.act(async () => {
    checkboxes.get("lifecycle-expired-delete-marker")?.(true)
    inputs.get("lifecycle-expire-days")?.({ target: { value: "" } })
  })
  await React.act(async () => {
    form.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
  })

  assert.equal(savedPayloads.length, 2, "expected delete-marker-only rule to pass validation and save")
  for (const body of savedPayloads) {
    assert.equal(body.etag, "rev1")
    assert.equal(body.kind, "STANDARD")
    assert.equal(body.intent, "CREATE")
  }
  assert.deepEqual(savedPayloads[1].rule.expiration, { days: undefined, expiredObjectDeleteMarker: true })
})

test("P2-6b: lifecycle-display renders AbortIncompleteMultipartUpload and DelMarkerExpiration actions", () => {
  assert.deepEqual(
    getLifecycleActions({
      AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
    } as Parameters<typeof getLifecycleActions>[0]),
    [{ type: "Abort Incomplete Multipart Upload", version: "Multipart Upload", days: 7 }],
  )

  assert.deepEqual(
    getLifecycleActions({
      DelMarkerExpiration: { Days: 14 },
    } as Parameters<typeof getLifecycleActions>[0]),
    [{ type: "Expire", version: "Delete Marker", days: 14, deleteMarker: true }],
  )

  assert.deepEqual(
    getLifecycleActions({
      AbortIncompleteMultipartUpload: {},
      DelMarkerExpiration: {},
    } as Parameters<typeof getLifecycleActions>[0]),
    [],
  )
})

test("site repair checks the original ID and permission on each isolated V5 lookup", async (t) => {
  const { root } = setupDom(t)
  const operationId = "bfd32e9b-a9b2-43b5-a500-9a92200864ea"
  const updatedAt = "2026-02-03T04:05:06Z"
  const receipt = {
    name: "operations/repair-site-replication-" + operationId,
    metadata: { target: "siteReplication/repairStatus", state: "PARTIAL", updateTime: updatedAt },
    done: true,
    response: { completed: "1", failed: "1", sites: { private: "hidden" } },
  }
  let reply: unknown = receipt
  let allowed = true
  const checks: string[] = []
  const requests: unknown[][] = []
  const api = {
    async getSiteRepairOperation(...args: unknown[]) {
      requests.push(args)
      if (reply instanceof Error) throw reply
      return reply
    },
  }
  const permissions = {
    checkAction: async (action: string) => {
      checks.push(action)
      return allowed
    },
  }
  const mocks = {
    invoke(_specifier: string, name: string) {
      if (name === "useTranslation") return { t: (key: string) => key }
      if (name === "useApi") return api
      if (name === "useAdmin") return api
      if (name === "usePermissions") return permissions
      throw new Error(name)
    },
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  let lookup!: (id: string, signal: AbortSignal) => Promise<unknown>
  function HookProbe() {
    lookup = useSiteReplication().getSiteRepair
    return null
  }
  await React.act(async () => {
    root.render(React.createElement(HookProbe))
  })
  const { signal } = new AbortController()
  for (const id of ["", "missing", operationId + "&extra=1"]) await assert.rejects(lookup(id, signal))
  assert.deepEqual(checks, [])
  assert.deepEqual(requests, [])
  assert.deepEqual(await lookup(" " + operationId.toUpperCase() + " ", signal), {
    operationId,
    status: "partial",
    updatedAt,
  })
  assert.deepEqual(requests, [[operationId, signal]])
  allowed = false
  await assert.rejects(lookup(operationId, signal), /Permission required/)
  assert.equal(requests.length, 1)
  allowed = true
  await assert.rejects(lookup(operationId, AbortSignal.abort()), { name: "AbortError" })
  assert.equal(requests.length, 1)
  for (reply of [
    { ...receipt, name: "other" },
    { ...receipt, metadata: { ...receipt.metadata, target: "storage" } },
    { ...receipt, metadata: { ...receipt.metadata, state: "UNKNOWN" } },
    { ...receipt, done: false },
    { ...receipt, response: undefined },
    new Error("denied"),
  ]) {
    const before: number = requests.length
    await assert.rejects(lookup(operationId, signal))
    assert.equal(requests.length, before + 1)
  }
  assert.deepEqual(checks, Array(9).fill("admin:SiteReplicationOperation"))
})

test("P2-7: useSiteReplication parses full SRResyncOpStatus fields and SiteResyncDialog paginates failed bucket details", async (t) => {
  const { container, root } = setupDom(t)
  const failedBucketList = Array.from({ length: 25 }, (_, i) => ({
    bucket: `bucket-${String(i + 1).padStart(2, "0")}`,
    status: "failed",
    errorDetail: `sync error ${i + 1}`,
    failedObjects: i + 1,
    failedBytes: (i + 1) * 1024,
  }))
  const requestedUrls: string[] = []
  let hookResult: ReturnType<typeof useSiteReplication> | undefined
  const reads: unknown[][] = []
  let readResult: SiteReplicationResyncResponse | Error | undefined
  let writeResult: SiteReplicationResyncResponse | Error | undefined
  const writes: unknown[][] = []
  async function apply(...args: unknown[]) {
    writes.push(args)
    if (writeResult instanceof Error) throw writeResult
    return writeResult
  }
  const admin = {
    createSiteResync: apply,
    cancelSiteResync: apply,
    getSiteResync: async (...args: unknown[]) => {
      reads.push(args)
      if (readResult instanceof Error) throw readResult
      return readResult
    },
  }
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)

  const translation = { t: (key: string) => key }
  const formatBytes = (v?: number) => `${v ?? 0} B`
  let allowed = true
  const permissions = { checkAction: async () => allowed }
  const api = {
    put: async (url: string) => {
      requestedUrls.push(url)
      return {
        op: "status",
        id: "resync-99",
        status: "failed",
        state: "running",
        totalBuckets: 40,
        pendingBuckets: 5,
        runningBuckets: 3,
        completedBuckets: 7,
        canceledBuckets: 0,
        failedBuckets: 25,
        replicatedObjects: 120,
        failedObjects: 325,
        replicatedBytes: 8192,
        failedBytes: 4096,
        bucketOffset: 0,
        bucketLimit: 25,
        hasMoreBuckets: true,
        nextBucketOffset: 25,
        buckets: failedBucketList,
        errorDetail: "",
      }
    },
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useFormatBytes") return formatBytes
      if (name === "usePermissions") return permissions
      if (name === "useApi") return api
      if (name === "useAdmin") return admin
      const props = (args[0] ?? {}) as Props
      if (name === "Dialog") return props.open ? passthrough(props) : null
      if (name === "Button") {
        return React.createElement(
          "button",
          { type: props.type ?? "button", disabled: props.disabled, onClick: props.onClick },
          props.children,
        )
      }
      if (specifier === "@remixicon/react") return null
      if (specifier.startsWith("@/components/")) return passthrough(props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })

  function HookProbe() {
    hookResult = useSiteReplication()
    return null
  }
  await React.act(async () => {
    root.render(React.createElement(HookProbe))
  })
  assert.ok(hookResult)

  const peer: SiteReplicationPeerInfo = {
    endpoint: "https://site-b.test",
    name: "site-b",
    deploymentId: "dep-b",
    syncState: "enable",
    defaultBandwidth: { limit: 0, set: false },
    replicateIlmExpiry: false,
    objectNamingMode: "auto",
    skipTlsVerify: false,
    caCertPem: "",
  }
  const resync = await hookResult.resyncSiteReplication("status", peer)
  assert.deepEqual(reads, [])

  assert.equal(resync.pendingBuckets, 5)
  assert.equal(resync.runningBuckets, 3)
  assert.equal(resync.failedBytes, 4096)
  assert.equal(resync.hasMoreBuckets, true)
  assert.equal(resync.nextBucketOffset, 25)

  // Render SiteResyncDialog with the normalized response and check metrics + pagination
  await React.act(async () => {
    root.render(
      React.createElement(SiteResyncDialog, {
        name: "site-b",
        result: resync,
        busy: false,
        onClose: () => {},
        onRefresh: () => {},
        onCancel: () => {},
      }),
    )
  })

  const text = container.textContent ?? ""
  assert.match(text, /Pending buckets/i)
  assert.match(text, /Running buckets/i)
  assert.match(text, /4096 B/)
  // Must paginate the 25 failed buckets instead of rendering all 25 at once
  const renderedItems = container.querySelectorAll("li")
  assert.ok(
    renderedItems.length > 0 && renderedItems.length < 25,
    `expected paginated failures, got ${renderedItems.length}`,
  )
  assert.match(container.textContent ?? "", /1 \/ 3/)

  // Verify pagination options forward offset and limit to the resync status endpoint
  await hookResult.resyncSiteReplication("status", peer, { offset: 25, limit: 25 })
  assert.equal(requestedUrls.at(-1), "/site-replication/resync/op?operation=status&offset=25&limit=25")

  const lookup = hookResult.resyncSiteReplication
  assert.equal(await lookup("status", peer, undefined, { previous: resync, view: "prepare" }), resync)
  assert.deepEqual(reads, [[peer.deploymentId, resync, "refresh"]])
  assert.equal(requestedUrls.length, 2)
  await lookup("status", peer, { continuationToken: "a+/=" }, { previous: resync, view: "next" })
  assert.equal(requestedUrls.at(-1), "/site-replication/resync/op?operation=status&continuationToken=a%2B%2F%3D")
  await lookup("status", peer, undefined, { previous: resync, view: "poll" })
  assert.equal(requestedUrls.at(-1), "/site-replication/resync/op?operation=status")
  await lookup("start", peer)
  await assert.rejects(lookup("cancel", peer), /Configuration changed/)
  await lookup("cancel", peer, undefined, { previous: resync, view: "refresh" })
  assert.deepEqual(requestedUrls.slice(-3), [
    "/site-replication/resync/op?operation=start",
    "/site-replication/resync/op?operation=status",
    "/site-replication/resync/op?operation=cancel",
  ])
  assert.equal(reads.length, 2)

  const native: SiteReplicationResyncResponse = {
    ...resync,
    nativePage: { first: 1n, last: 25n },
    buckets: [],
    replicatedObjects: 18446744073709551615n,
    nextBucketOffset: undefined,
  }
  assert.deepEqual(writes, [[peer.deploymentId], [peer.deploymentId, resync]])
  writeResult = native
  assert.equal(await lookup("start", peer), native)
  assert.equal(await lookup("cancel", peer, undefined, { previous: native, view: "refresh" }), native)
  assert.deepEqual(writes.slice(2), [[peer.deploymentId], [peer.deploymentId, native]])
  writeResult = Object.assign(new Error("private backend detail"), { status: 403 })
  await assert.rejects(lookup("start", peer), { message: "Permission required" })
  writeResult = Object.assign(new Error("private backend detail"), { status: 409 })
  await assert.rejects(
    lookup("cancel", peer, undefined, { previous: native, view: "refresh" }),
    /Configuration changed/,
  )
  readResult = native
  assert.equal(await lookup("status", peer, undefined, { previous: resync, view: "prepare" }), native)
  const pages: unknown[] = []
  await React.act(async () => {
    root.render(
      React.createElement(SiteResyncDialog, {
        name: "site-b",
        result: native,
        busy: false,
        onClose: () => {},
        onRefresh: () => {},
        onCancel: () => {},
        onLoadPage: (page: SiteReplicationResyncPagination) => pages.push(page),
      }),
    )
  })
  assert.ok(container.textContent?.replaceAll(",", "").includes("18446744073709551615"))
  assert.match(container.textContent ?? "", /Buckets 1–25 \/ 40/)
  const loadMore = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Load more")
  assert.ok(loadMore)
  await React.act(async () => loadMore.click())
  assert.deepEqual(pages, [{}])
  assert.equal(await lookup("status", peer, {}, { previous: native, view: "next" }), native)
  assert.deepEqual(reads.at(-1), [peer.deploymentId, native, "next"])
  readResult = Object.assign(new Error("private backend detail"), { status: 403 })
  await assert.rejects(lookup("status", peer, undefined, { previous: native, view: "poll" }), {
    message: "Permission required",
  })
  readResult = new Error("private backend detail")
  await assert.rejects(lookup("status", peer, undefined, { previous: native, view: "refresh" }), {
    message: "Load Failed",
  })
  allowed = false
  await assert.rejects(lookup("status", peer, undefined, { previous: native, view: "poll" }), {
    message: "Permission required",
  })
  await assert.rejects(lookup("start", peer), { message: "Permission required" })
  assert.equal(reads.length, 6)
  assert.equal(writes.length, 6)
  assert.equal(requestedUrls.length, 7)
})
