import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import type { DirectoryPage, DirectoryServiceAccount } from "../../lib/admin-directory.ts"

type Props = {
  children?: React.ReactNode
  open?: boolean
  disabled?: boolean
  type?: "button" | "submit" | "reset"
  onClick?: () => void
  onChange?: (eventOrValue: unknown) => void
  onCheckedChange?: (checked: boolean) => void
  id?: string
  name?: string
  value?: unknown
  checked?: boolean
  [key: string]: unknown
}

const mocksKey = Symbol.for("access-keys-hardening")

function moduleUrl(path: string) {
  const base = new URL(`../../${path}`, import.meta.url)
  const source = ts.transpileModule(readFileSync(base, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const rewritten = source
    .replace(/import\s+\*\s+as\s+React\s+from "react"/g, `import * as React from "${import.meta.resolve("react")}"`)
    .replace(/import\s+dayjs\s+from "dayjs"/g, `import dayjs from "${import.meta.resolve("dayjs")}"`)
    .replace(/import\s+\{([^}]+)\}\s+from "([^"]+)"/g, (match, bindings: string, specifier: string) => {
      let url: string
      if (specifier === "@/hooks/use-bucket-settings-route") {
        url = new URL("../../hooks/use-bucket-settings-route.ts", import.meta.url).href
      } else if (specifier === "@/components/iam-batch-status") {
        url = moduleUrl("components/iam-batch-status.tsx")
      } else if (specifier === "@/hooks/use-iam-batch") {
        url = new URL("../../hooks/use-iam-batch.ts", import.meta.url).href
      } else if (path === "components/user/edit/access-keys.tsx" && specifier === "@/hooks/use-directory-page") {
        url = moduleUrl("hooks/use-directory-page.ts")
      } else if (
        specifier.startsWith("@/components/") ||
        specifier.startsWith("@/hooks/") ||
        specifier.startsWith("@/contexts/") ||
        specifier === "next/navigation" ||
        specifier === "react-i18next" ||
        specifier === "@remixicon/react" ||
        specifier === "@/lib/feedback/message" ||
        specifier === "@/lib/feedback/dialog"
      ) {
        const names = bindings
          .split(",")
          .map((name) => name.trim().split(/\s+as\s+/)[0])
          .filter(Boolean)
        const exports = names
          .map(
            (name) =>
              `export function ${name}(...args) { return globalThis[Symbol.for("access-keys-hardening")].invoke(${JSON.stringify(specifier)}, ${JSON.stringify(name)}, ...args) }`,
          )
          .join("\n")
        url = `data:text/javascript,${encodeURIComponent(exports)}`
      } else if (specifier.startsWith("@/")) {
        const stem = new URL(`../../${specifier.slice(2)}`, import.meta.url)
        url = [".ts", ".tsx", ".js"].map((ext) => `${stem.href}${ext}`).find((value) => existsSync(new URL(value)))!
      } else {
        url = import.meta.resolve(specifier)
      }
      return match.replace(`"${specifier}"`, `"${url}"`)
    })
    .replace(/from "(react(?:\/jsx-runtime)?)"/g, (_, specifier) => `from "${import.meta.resolve(specifier)}"`)
  return `data:text/javascript,${encodeURIComponent(rewritten)}`
}

const { AccessKeysEditItem } = await import(moduleUrl("components/access-keys/edit-item.tsx"))
const { UserEditAccessKeys } = await import(moduleUrl("components/user/edit/access-keys.tsx"))
const { default: AccessKeysPage } = await import(moduleUrl("app/(dashboard)/access-keys/page.tsx"))
const { DashboardAuthGuard } = await import(moduleUrl("components/dashboard-auth-guard.tsx"))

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

test("AccessKeysEditItem preserves an untouched implied policy and recognizes an epoch-zero expiration", async (t) => {
  const { browser, container, root } = setupDom(t)
  const updates: Array<{ accessKey: string; payload: Record<string, unknown> }> = []
  const inputs = new Map<string, (value: unknown) => void>()
  let capturedExpiryValue: unknown = "unset"
  let stale = false
  const patches: unknown[] = []
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)

  const translation = { t: (key: string) => key }
  const feedback = { error: () => {}, success: () => {}, warning: () => {} }
  const permissions = {
    userInfo: { account_name: "alice" },
    canCapability: () => true,
    checkAction: async () => true,
  }
  const accessKeysApi = {
    getServiceAccount: async (accessKey: string) => ({
      changes: {
        update: async (patch: Record<string, unknown>) => {
          if (!stale) {
            updates.push({ accessKey, payload: patch })
            return
          }
          patches.push(patch)
          throw Object.assign(new Error("stale"), { status: 409 })
        },
        rotate: async () => {},
      },
      impliedPolicy: true,
      policy: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["s3:GetObject"] }] },
      expiration: "1970-01-01T00:00:00Z",
      name: "svc-name",
      description: "old-desc",
      accountStatus: "on",
    }),
    updateServiceAccount: async () => assert.fail("Unexpected legacy key update"),
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useMessage") return feedback
      if (name === "usePermissions") return permissions
      if (name === "useIamActions") return { has: () => true }
      if (name === "useAccessKeys") return accessKeysApi
      const props = (args[0] ?? {}) as Props
      if (name === "Dialog") return props.open ? passthrough(props) : null
      if (name === "DateTimePicker") {
        capturedExpiryValue = props.value
        if (props.onChange) inputs.set(String(props.id), props.onChange)
        return React.createElement("input", { id: props.id, value: String(props.value ?? ""), readOnly: true })
      }
      if (name === "Input" || name === "Textarea") {
        if (props.onChange) inputs.set(String(props.id), props.onChange)
        return React.createElement(name === "Input" ? "input" : "textarea", {
          id: props.id,
          value: String(props.value ?? ""),
          onChange: () => {},
        })
      }
      if (name === "Switch") {
        if (props.onCheckedChange) inputs.set(String(props.id), (v) => props.onCheckedChange!(Boolean(v)))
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
      React.createElement(AccessKeysEditItem, {
        open: true,
        onOpenChange: () => {},
        row: { accessKey: "AKIA_SVC_1" },
        onSuccess: () => {},
      }),
    )
  })

  // Epoch-0 sentinel from backend must be treated as no-expiration (null), not 1970.
  assert.equal(capturedExpiryValue, null)

  // Edit only description; leave policy untouched.
  const descHandler = inputs.get("edit-access-key-description")
  assert.ok(descHandler)
  await React.act(async () => {
    descHandler({ target: { value: "new-desc" } })
  })

  const form = container.querySelector("form")
  assert.ok(form)
  await React.act(async () => {
    form.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
  })

  assert.equal(updates.length, 1)
  assert.equal(updates[0].accessKey, "AKIA_SVC_1")
  assert.deepEqual(updates[0].payload, { description: "new-desc" }, "an untouched policy and expiry must be omitted")

  // Editing the policy text explicitly must include newPolicy in the update payload.
  const policyHandler = inputs.get("edit-access-key-policy")
  assert.ok(policyHandler)
  const customPolicy = JSON.stringify(
    { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: ["s3:ListBucket"] }] },
    null,
    2,
  )
  await React.act(async () => {
    policyHandler({ target: { value: customPolicy } })
  })
  await React.act(async () => {
    form.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
  })
  assert.equal(updates.length, 2)
  assert.deepEqual(updates[1].payload.policy, JSON.parse(customPolicy))

  // A different account binds the fresh detail result. A rejected conditional edit must not call the legacy API.
  stale = true
  await React.act(async () =>
    root.render(
      React.createElement(AccessKeysEditItem, {
        open: true,
        onOpenChange: () => {},
        row: { accessKey: "AKIA_SVC_2" },
        onSuccess: () => {},
      }),
    ),
  )
  assert.match(container.textContent ?? "", /Change Secret Key/)
  await React.act(async () => inputs.get("edit-access-key-description")!({ target: { value: "native edit" } }))
  await React.act(async () => {
    container.querySelector("form")!.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
  })
  assert.deepEqual(patches, [{ description: "native edit" }])
  assert.equal(updates.length, 2)
  assert.match(container.textContent ?? "", /Refresh/)
})

test("UserEditAccessKeys sends conditional edits and discards list requests when switching users", async (t) => {
  const { browser, container, root } = setupDom(t)
  const updates: Array<{ accessKey: string; payload: Record<string, unknown> }> = []
  const inputs = new Map<string, (value: unknown) => void>()
  const deletes: string[] = []
  let confirmDelete: (() => Promise<void>) | undefined
  let search: Props | undefined
  type MockTableProps = {
    data: Array<Record<string, unknown>>
    columns: Array<{
      accessorKey?: string
      id?: string
      cell?: (ctx: { row: { original: Record<string, unknown> } }) => React.ReactNode
    }>
  }
  const tableRef: { current: MockTableProps | null } = { current: null }
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)

  type Page = DirectoryPage<DirectoryServiceAccount>
  let bobRequest: { signal: AbortSignal; resolve: (page: Page) => void } | undefined
  const rows = [
    { accessKey: "KEY_EPOCH", expiration: "1970-01-01T00:00:00Z", accountStatus: "on", name: "k1", description: "" },
    { accessKey: "KEY_9999", expiration: "9999-01-01T00:00:00.000Z", accountStatus: "on", name: "k2", description: "" },
    { accessKey: "KEY_FUTURE", expiration: "2030-06-01T00:00:00Z", accountStatus: "on", name: "k3", description: "" },
  ]

  const translation = { t: (key: string) => key }
  const feedback = { error: () => {}, success: () => {}, warning: () => {} }
  const dialog = {
    error: ({ onPositiveClick }: { onPositiveClick: () => Promise<void> }) => {
      confirmDelete = onPositiveClick
    },
    warning: () => {},
  }
  const permissions = {
    userInfo: { account_name: "alice" },
    canCapability: (cap: string) => cap === "accessKeys.edit",
    mayCapability: () => false,
    canAction: (action: string) => action === "admin:ListServiceAccounts",
    checkAction: async (action: string) => action === "admin:UpdateServiceAccount",
    checkCapability: async () => false,
  }
  const usersApi = {
    createAUserServiceAccount: async () => ({}),
  }
  const policiesApi = { getPolicyByUserName: async () => ({ Version: "2012-10-17", Statement: [] }) }
  const accessKeysApi = {
    listUserServiceAccounts: async (user: string, _query: unknown, signal: AbortSignal): Promise<Page> => {
      if (user === "alice") return { server: false, rows }
      if (user === "bob")
        return new Promise((resolve) => {
          bobRequest = { signal, resolve }
        })
      return { server: true, rows: [{ ...rows[0], accessKey: "KEY_CHARLIE" }] }
    },
    getManagedServiceAccount: async (accessKey: string) => ({
      parentPolicy: { Version: "2012-10-17", Statement: [] },
      account: {
        changes: {
          update: async (payload: Record<string, unknown>) => {
            updates.push({ accessKey, payload })
          },
        },
        impliedPolicy: true,
        policy: null,
        expiration: "2030-06-01T00:00:00Z",
        name: "k3",
        description: "d3",
        accountStatus: "on",
      },
    }),
    updateServiceAccount: async () => assert.fail("Unexpected legacy update"),
    prepareServiceAccountDeletion:
      async ([key]: string[]) =>
      async () => {
        deletes.push(key)
      },
  }

  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useMessage") return feedback
      if (name === "useDialog") return dialog
      if (name === "usePermissions") return permissions
      if (name === "useKeyCreation")
        return {
          issue: false,
          canIssue: false,
          disabled: false,
          submit: (_: unknown, legacy: () => unknown) => legacy(),
        }
      if (name === "useUsers") return usersApi
      if (name === "usePolicies") return policiesApi
      if (name === "useIamActions") return { has: () => true }
      if (name === "useAccessKeys") return accessKeysApi
      if (name === "useDataTable") {
        tableRef.current = args[0] as MockTableProps
        return { table: {} }
      }
      const props = (args[0] ?? {}) as Props
      if (name === "DataTable") {
        // Render action buttons from columns so we can click Edit on KEY_FUTURE
        const actionsCol = tableRef.current?.columns.find((c) => c.id === "actions")
        return React.createElement(
          "div",
          null,
          tableRef.current?.data.map((row) =>
            React.createElement(
              "div",
              { key: String(row.accessKey), "data-row": String(row.accessKey) },
              actionsCol?.cell?.({ row: { original: row } }),
            ),
          ),
        )
      }
      if (name === "Dialog") return props.open ? passthrough(props) : null
      if (name === "DateTimePicker") {
        if (props.onChange) inputs.set(String(props.id), props.onChange)
        return React.createElement("input", { id: props.id, value: String(props.value ?? ""), readOnly: true })
      }
      if (name === "Input" || name === "Textarea") {
        if (props.onChange) inputs.set(String(props.id), props.onChange)
        return React.createElement(name === "Input" ? "input" : "textarea", {
          id: props.id,
          value: String(props.value ?? ""),
          onChange: () => {},
        })
      }
      if (name === "Switch") {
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
      if (name === "SearchInput") {
        search = props
        return null
      }
      if (name === "UserNotice" || specifier === "@remixicon/react") return null
      if (specifier.startsWith("@/components/")) return passthrough(props)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }

  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  async function renderUser(userName: string) {
    await React.act(async () => root.render(React.createElement(UserEditAccessKeys, { userName })))
    await React.act(async () => {
      await new Promise((resolve) => browser.setTimeout(resolve, 0))
    })
  }
  await renderUser("alice")

  // Expiration display for epoch-0 and 9999 sentinels must be "-"
  const expirationCol = tableRef.current?.columns.find((col) => col.accessorKey === "expiration")
  assert.ok(expirationCol?.cell)
  assert.equal(expirationCol.cell({ row: { original: rows[0] } }), "-")
  assert.equal(expirationCol.cell({ row: { original: rows[1] } }), "-")

  // Click Edit on KEY_FUTURE (regular user alice editing her own key!)
  const futureRow = container.querySelector('[data-row="KEY_FUTURE"]')
  const editButton = Array.from(futureRow?.querySelectorAll("button") ?? []).find((b) =>
    (b.textContent ?? "").includes("Edit"),
  )
  assert.ok(editButton, "regular IAM user must see Edit button for their own service account")
  await React.act(async () => {
    editButton.click()
  })

  // Clear expiration to null and submit
  const clearExpiry = inputs.get("edit-user-expiry")
  assert.ok(clearExpiry)
  await React.act(async () => {
    clearExpiry(null)
  })

  const form = container.querySelector("form")
  assert.ok(form)
  await React.act(async () => {
    form.dispatchEvent(new browser.Event("submit", { bubbles: true, cancelable: true }))
  })

  assert.equal(updates.length, 1)
  assert.equal(updates[0].accessKey, "KEY_FUTURE")
  assert.deepEqual(updates[0].payload, { expireTime: "1970-01-01T00:00:00Z" })

  await renderUser("alice")
  const deleteButton = Array.from(container.querySelectorAll('[data-row="KEY_FUTURE"] button')).find(
    (button) => button.textContent === "Delete",
  )
  assert.ok(deleteButton)
  await React.act(async () => deleteButton.dispatchEvent(new browser.Event("click", { bubbles: true })))
  assert.ok(confirmDelete)
  await React.act(async () => search?.onChange?.("KEY_FUTURE"))
  assert.equal(container.querySelectorAll("[data-row]").length, 1)

  await renderUser("bob")
  assert.ok(bobRequest)
  assert.equal(search?.value, "")
  assert.equal(container.querySelectorAll("[data-row]").length, 0)
  await renderUser("charlie")
  assert.equal(bobRequest.signal.aborted, true)
  await React.act(async () => bobRequest?.resolve({ server: true, rows }))
  assert.deepEqual(
    Array.from(container.querySelectorAll("[data-row]"), (row) => row.getAttribute("data-row")),
    ["KEY_CHARLIE"],
  )
  await renderUser("alice")
  await confirmDelete()
  assert.deepEqual(deletes, [])
})

test("DashboardAuthGuard allows /access-keys for authenticated regular IAM user without admin scopes", async (t) => {
  const { container, root } = setupDom(t)
  const replaced: string[] = []
  const translation = { t: (key: string) => key }
  const router = { replace: (target: string) => replaced.push(target) }
  const searchParams = new URLSearchParams()
  const auth = {
    isAuthenticated: true,
    getIsLoggingOut: () => false,
    credentials: { AccessKeyId: "AKIAALICE", SecretAccessKey: "sec", SessionToken: "tok" },
  }
  const ready = { isReady: true }
  const permissions = {
    isAdmin: false,
    hasFetchedPolicy: true,
    hasResolvedAdmin: true,
    userInfo: { account_name: "alice", policy: "" },
    canAccessPath: () => false,
    hasPendingChecks: () => false,
    permissionVersion: 1,
    hasUnavailableChecks: () => false,
    retryPermissions: () => {},
  }
  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useRouter") return router
      if (name === "usePathname") return "/access-keys"
      if (name === "useSearchParams") return searchParams
      if (name === "useAuth") return auth
      if (name === "useAdminOptional") return null
      if (name === "useApiReady" || name === "useS3Ready") return ready
      if (name === "usePermissions") return permissions
      const props = (args[0] ?? {}) as Props
      if (specifier.startsWith("@/components/")) return React.createElement("div", null, props.children)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  await React.act(async () => {
    root.render(React.createElement(DashboardAuthGuard, null, React.createElement("main", null, "Own Access Keys")))
  })

  assert.deepEqual(replaced, [])
  assert.match(container.textContent ?? "", /Own Access Keys/)
})

test("DashboardAuthGuard still blocks /access-keys for service account identities without admin scopes", async (t) => {
  const { root } = setupDom(t)
  const replaced: string[] = []
  const translation = { t: (key: string) => key }
  const router = { replace: (target: string) => replaced.push(target) }
  const searchParams = new URLSearchParams()
  const auth = {
    isAuthenticated: true,
    getIsLoggingOut: () => false,
    credentials: { AccessKeyId: "SVC_KEY", SecretAccessKey: "sec", SessionToken: "tok" },
  }
  const ready = { isReady: true }
  const permissions = {
    isAdmin: false,
    hasFetchedPolicy: true,
    hasResolvedAdmin: true,
    userInfo: { account_name: "svc-key", identity_type: "service-account", is_service_account: true },
    canAccessPath: () => false,
    hasPendingChecks: () => false,
    permissionVersion: 1,
    hasUnavailableChecks: () => false,
    retryPermissions: () => {},
  }
  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useRouter") return router
      if (name === "usePathname") return "/access-keys"
      if (name === "useSearchParams") return searchParams
      if (name === "useAuth") return auth
      if (name === "useAdminOptional") return null
      if (name === "useApiReady" || name === "useS3Ready") return ready
      if (name === "usePermissions") return permissions
      const props = (args[0] ?? {}) as Props
      if (specifier.startsWith("@/components/")) return React.createElement("div", null, props.children)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  await React.act(async () => {
    root.render(React.createElement(DashboardAuthGuard, null, React.createElement("main", null, "Blocked")))
  })

  assert.deepEqual(replaced, ["/403/"])
})

test("AccessKeysPage displays epoch-0/9999 as '-' and lets regular IAM users revoke own service accounts", async (t) => {
  const { container, root } = setupDom(t)
  const deleted: string[] = []
  type PageTableProps = {
    data: Array<Record<string, unknown>>
    columns: Array<{
      accessorKey?: string
      id?: string
      cell?: (ctx: { row: { original: Record<string, unknown> } }) => React.ReactNode
    }>
  }
  const tableRef: { current: PageTableProps | null } = { current: null }
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)
  const accounts = [
    { accessKey: "SVC_1", expiration: "1970-01-01T00:00:00Z", name: "k1", description: "", accountStatus: "on" },
    { accessKey: "SVC_2", expiration: "9999-01-01T00:00:00.000Z", name: "k2", description: "", accountStatus: "on" },
  ]

  const translation = { t: (key: string) => key }
  const feedback = { error: () => {}, success: () => {}, warning: () => {} }
  const dialog = { error: (opts: { onPositiveClick?: () => void }) => opts.onPositiveClick?.() }
  const permissions = {
    userInfo: { account_name: "alice" },
    canCapability: () => false,
    mayCapability: () => false,
    checkAction: async () => false,
  }
  const accessKeysApi = {
    listServiceAccounts: async () => ({ rows: accounts, server: false }),
    prepareServiceAccountDeletion:
      async ([key]: string[]) =>
      async () => {
        deleted.push(key)
      },
  }
  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "useTranslation") return translation
      if (name === "useMessage") return feedback
      if (name === "useDialog") return dialog
      if (name === "usePermissions") return permissions
      if (name === "useIamActions") return { has: () => true }
      if (name === "useAccessKeys") return accessKeysApi
      if (name === "useDirectoryPage") return { rows: accounts, server: false, refresh: () => {} }
      if (name === "useDataTable") {
        tableRef.current = args[0] as PageTableProps
        return { table: { resetRowSelection: () => {} }, selectedRowIds: [] }
      }
      const props = (args[0] ?? {}) as Props
      if (name === "DataTable") {
        const actionsCol = tableRef.current?.columns.find((c) => c.id === "actions")
        return React.createElement(
          "div",
          null,
          tableRef.current?.data.map((row) =>
            React.createElement(
              "div",
              { key: String(row.accessKey), "data-row": String(row.accessKey) },
              actionsCol?.cell?.({ row: { original: row } }),
            ),
          ),
        )
      }
      if (name === "Button") {
        return React.createElement(
          "button",
          { type: props.type ?? "button", disabled: props.disabled, onClick: props.onClick },
          props.children,
        )
      }
      if (
        ["AccessKeysNewItem", "AccessKeysEditItem", "UserNotice", "SearchInput", "DataTablePagination"].includes(
          name,
        ) ||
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
    root.render(React.createElement(AccessKeysPage))
  })

  const expCol = tableRef.current?.columns.find((col) => col.accessorKey === "expiration")
  assert.ok(expCol?.cell)
  assert.equal(expCol.cell({ row: { original: accounts[0] } }), "-")
  assert.equal(expCol.cell({ row: { original: accounts[1] } }), "-")

  const row1 = container.querySelector('[data-row="SVC_1"]')
  const deleteBtn = Array.from(row1?.querySelectorAll("button") ?? []).find((b) =>
    (b.textContent ?? "").includes("Delete"),
  )
  assert.ok(deleteBtn, "regular IAM user must see Delete button to revoke own service account")
  await React.act(async () => {
    deleteBtn.click()
  })
  assert.deepEqual(deleted, ["SVC_1"])
})

for (const result of [
  "partial",
  "lost capability",
  "unconfirmed",
  "all failed",
  "complete",
  "unknown",
  "denied",
  "unsupported",
  "read only",
  "changed",
  "mixed",
  "stale",
] as const) {
  test(`AccessKeysPage batch deletion handles ${result} without replaying a write`, async (t) => {
    const { container, root } = setupDom(t)
    const rows = ["first", "second", "unselected"].map((accessKey, index) => ({
      accessKey,
      parent: "users/alice",
      etag: '"' + String(index).repeat(64) + '"',
    }))
    let selectedRows = [rows[1], rows[0]]
    const calls: string[] = []
    let visible: typeof rows = []
    let selection: Record<string, boolean> = {}
    let confirm: (() => Promise<void>) | undefined
    const table = {
      resetRowSelection() {
        selection = {}
      },
      setRowSelection(next: Record<string, boolean>) {
        selection = next
        selectedRows = rows.filter((row) => next[row.accessKey])
      },
    }
    const api = {
      async hasIamBatch(method: string) {
        assert.equal(method, "BatchDeleteServiceAccounts")
        return result !== "unsupported" && !(result === "lost capability" && calls.length > 0)
      },
      async prepareIamBatch(method: string, requests: unknown[], signal: AbortSignal) {
        assert.equal(method, "BatchDeleteServiceAccounts")
        assert.deepEqual(
          requests,
          selectedRows.map((row) => ({ name: "serviceAccounts/" + row.accessKey, etag: row.etag })),
        )
        assert.equal(signal.aborted, false)
        if (result === "changed" || !(await api.hasIamBatch(method))) return undefined
        return async () => {
          calls.push("POST")
          if (result === "stale") throw new Error("Conflict")
          return {
            name: "operations/fixture",
            async check() {
              calls.push("GET")
              if (result === "unknown") throw new Error("Unavailable")
              return {
                done: true,
                failedIndices:
                  result === "all failed"
                    ? [1, 0]
                    : ["partial", "lost capability", "unconfirmed"].includes(result) && requests.length > 1
                      ? [1]
                      : [],
                unconfirmed: result === "unconfirmed",
              }
            },
          }
        }
      },
      async prepareServiceAccountDeletion() {
        calls.push("prepare single")
        return async () => calls.push("single")
      },
    }
    const mocks = {
      invoke(specifier: string, name: string, ...args: unknown[]) {
        if (name === "useTranslation") return { t: (text: string) => text }
        if (name === "useMessage")
          return { success: (text: string) => calls.push(text), error: (text: string) => calls.push(text) }
        if (name === "useDialog")
          return {
            error: (options: { onPositiveClick: () => Promise<void> }) => {
              confirm = options.onPositiveClick
            },
          }
        if (name === "useAccessKeys") return api
        if (name === "useIamActions")
          return { has: (method: string) => result !== "read only" || method === "ListServiceAccounts" }
        if (name === "usePermissions")
          return {
            userInfo: { account_name: "alice", is_service_account: result === "denied" },
            canCapability: () => true,
            mayCapability: () => true,
            checkAction: async () => false,
          }
        if (name === "useDirectoryPage")
          return { rows, server: result !== "mixed", refresh: () => calls.push("refresh") }
        if (name === "useDataTable") {
          visible = (args[0] as { data: typeof rows }).data
          return { table, selectedRows, selectedRowIds: selectedRows.map((row) => row.accessKey) }
        }
        const props = (args[0] ?? {}) as Props
        if (name === "PageHeader") return props.actions
        if (name === "DataTable") return props.toolbar
        if (name === "Button")
          return React.createElement("button", { disabled: props.disabled, onClick: props.onClick }, props.children)
        if (specifier.startsWith("@/components/") || specifier === "@remixicon/react") return props.children ?? null
        throw new Error(`Unexpected mock ${specifier}:${name}`)
      },
    }
    Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
    await React.act(async () => root.render(React.createElement(AccessKeysPage)))
    const button = Array.from(container.querySelectorAll("button")).find(
      (node) => node.textContent === "Delete Selected",
    )
    if (result === "read only") {
      assert.ok(!button)
      assert.doesNotMatch(container.textContent ?? "", /Add Access Key/)
      assert.deepEqual(calls, [])
      return
    }
    assert.ok(button)
    await React.act(async () => button.click())
    if (result === "changed" || result === "mixed") {
      assert.equal(confirm, undefined)
      assert.deepEqual(calls, ["Failed to get data"])
      return
    }
    assert.ok(confirm)
    assert.deepEqual(calls, result === "unsupported" ? ["prepare single"] : [])
    await React.act(async () => {
      await confirm?.()
    })
    if (result === "partial" || result === "lost capability") {
      assert.deepEqual(calls, ["POST", "GET", "Delete Failed (1/2)"])
      assert.deepEqual(selection, { first: true })
      assert.deepEqual(visible, [rows[0], rows[2]])
      const previous = confirm
      await React.act(async () => button.click())
      if (result === "lost capability") {
        assert.equal(confirm, previous)
        assert.deepEqual(calls, ["POST", "GET", "Delete Failed (1/2)", "Failed to get data"])
      } else {
        assert.notEqual(confirm, previous)
        await React.act(async () => {
          await confirm?.()
        })
        assert.deepEqual(calls, ["POST", "GET", "Delete Failed (1/2)", "POST", "GET", "Delete Success", "refresh"])
      }
    } else if (result === "unconfirmed") {
      assert.equal(button.disabled, true)
      assert.deepEqual(calls, ["POST", "GET"])
      const reconcile = Array.from(container.querySelectorAll("button")).find((node) => node.textContent === "Refresh")
      assert.ok(reconcile)
      await React.act(async () => reconcile.click())
      assert.equal(button.disabled, false)
      assert.deepEqual(calls, ["POST", "GET", "refresh"])
      assert.deepEqual(selection, {})
    } else if (result === "all failed") {
      assert.deepEqual(calls, ["POST", "GET", "Delete Failed (2/2)"])
      assert.deepEqual(selection, { first: true, second: true })
      assert.deepEqual(visible, rows)
    } else if (result === "unknown") {
      assert.equal(button.disabled, true)
      assert.equal(container.querySelector("fieldset")?.disabled, true)
      await React.act(async () => button.click())
      assert.deepEqual(calls, ["POST", "GET"])
      assert.deepEqual(visible, rows)
    } else if (result === "denied") assert.deepEqual(calls, ["Access Denied"])
    else if (result === "stale") assert.deepEqual(calls, ["POST", "Conflict"])
    else if (result === "unsupported")
      assert.deepEqual(calls, ["prepare single", "single", "Delete Success", "refresh"])
    else assert.deepEqual(calls, ["POST", "GET", "Delete Success", "refresh"])
  })
}
