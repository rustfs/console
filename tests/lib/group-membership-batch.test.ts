import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test, { type TestContext } from "node:test"
import { Window } from "happy-dom"
import * as React from "react"
import { createRoot } from "react-dom/client"
import ts from "typescript"
import { groupDirectory } from "@/lib/admin-directory"
import { iamBatchClient } from "@/lib/admin-iam-batches"
import { adminV5, type BatchModifyGroupMembersRequest } from "@/lib/admin-v5-contract"

const method = "BatchModifyGroupMembers"
const groups = ["qa+%2F", "support"].map((name, i) => ({
  name,
  etag: '"' + (i ? "a" : "b").repeat(64) + '"',
  bindingEtag: '"' + "c".repeat(64) + '"',
}))
const users = ["alice", "dev+%2F"]
const requests = groups.map(({ name, etag }) => ({
  name: "groups/" + name,
  etag,
  add: users.map((id) => "users/" + id),
}))
const signal = new AbortController().signal

test("membership changes validate the whole delta before sending it and preserve literal IDs", async () => {
  const writes: BatchModifyGroupMembersRequest[] = []
  const client = iamBatchClient(
    async () => true,
    async (route, { body }) => {
      assert.equal(route, adminV5.BatchModifyGroupMembers)
      writes.push(JSON.parse(body!))
    },
    signal,
  )
  const [first, second] = requests
  for (const items of [
    [],
    [first, first],
    [{ ...first, name: "users/alice" }],
    [{ ...first, etag: "" }],
    [{ ...first, add: [] }],
    [{ ...first, add: ["groups/qa"] }],
    [{ ...first, add: ["users/.."] }],
    [{ ...first, add: ["users/" + "汉".repeat(86)] }],
    [{ ...first, add: ["users/one", "users/one"] }],
    [{ ...first, remove: ["users/alice"] }],
    [{ ...first, add: Array.from({ length: 101 }, (_, i) => "users/u" + i) }],
  ])
    await assert.rejects(client.prepareIamBatch(method, items))
  assert.equal(writes.length, 0)
  const valid = [first, { ...second, add: ["users/alice"], remove: ["users/bob"] }]
  const submit = await client.prepareIamBatch(method, valid)
  assert.ok(submit)
  const receipt = await submit()
  await assert.rejects(submit())
  assert.equal(writes.length, 1)
  assert.equal(receipt.name, "operations/batch-modify-group-members-" + writes[0].requestId)
  assert.deepEqual(writes[0].requests, valid)
})

test("group batches require all capabilities, recheck before sending and never replay a lost POST", async () => {
  const calls: string[] = []
  let missing = ""
  const client = iamBatchClient(
    async (name) => missing !== name,
    async (route, { id }) => {
      calls.push(id ?? route.path)
      throw new Error("Lost response")
    },
    signal,
  )
  for (const name of [method, "ListGroups", "GetOperation"]) {
    missing = ""
    const start = await client.prepareIamBatch(method, requests)
    assert.ok(start)
    missing = name
    assert.equal(await client.prepareIamBatch(method, requests), undefined)
    await assert.rejects(start())
  }
  assert.deepEqual(calls, [])
  missing = ""
  const submit = await client.prepareIamBatch(method, requests)
  assert.ok(submit)
  const receipt = await submit()
  await assert.rejects(receipt.check())
  await assert.rejects(receipt.check())
  const id = receipt.name.slice("operations/".length)
  assert.deepEqual(calls, [adminV5.BatchModifyGroupMembers.path, id, id])
})

const key = Symbol.for("group-membership-form")
function loadComponent(path: string) {
  const url = new URL("../../components/" + path + ".tsx", import.meta.url)
  const code = ts
    .transpileModule(readFileSync(url, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/from "(react(?:\/jsx-runtime)?)"/g, (_, id) => `from "${import.meta.resolve(id)}"`)
    .replace(/import \{([^}]+)\} from "([^"]+)"/g, (statement, names: string, id: string) => {
      if (id.startsWith("file:")) return statement
      if (id === "@/hooks/use-iam-batch" || id === "@/lib/user-group-memberships") {
        return statement.replace(id, new URL("../../" + id.slice(2) + ".ts", import.meta.url).href)
      }
      return names
        .split(",")
        .map(
          (name) =>
            `const ${name} = (...args) => globalThis[Symbol.for("group-membership-form")].${name.trim()}(...args)`,
        )
        .join("\n")
    })
  return import("data:text/javascript," + encodeURIComponent(code))
}

type Picker = {
  value: string[]
  onChange: (names: string[]) => void
  disabled: boolean
  isDisabled: (name: string) => boolean
}
async function openForm(
  t: TestContext,
  outcome:
    | "partial"
    | "conflict"
    | "unconfirmed"
    | "single-conflict"
    | "single-unknown"
    | "single-partial"
    | "single"
    | "unsupported"
    | "minimal"
    | "binding-only",
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  Object.assign(globalThis, globals)
  const root = createRoot(browser.document.body as unknown as Element)
  t.after(async () => {
    await React.act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, key)
    for (const [name, description] of saved) {
      if (description) Object.defineProperty(globalThis, name, description)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  const writes: BatchModifyGroupMembersRequest[] = []
  const legacy: string[] = []
  const singles: Array<{ id?: string; body: unknown }> = []
  const state = {
    allowed: true,
    available: !outcome.startsWith("single") && outcome !== "unsupported",
    closed: false,
    refreshed: 0,
    lists: 0,
  }
  const admin = iamBatchClient(
    async (name) =>
      state.available || (outcome.startsWith("single") && (name === "AddGroupMembers" || name === "ListGroups")),
    async (route, { body, id }) => {
      if (route.path === adminV5.AddGroupMembers.path) {
        singles.push({ id, body: JSON.parse(body!) })
        if (singles.length === 2 && outcome === "single-conflict")
          throw Object.assign(new Error("Conflict"), { status: 409 })
        if (singles.length === 2 && outcome === "single-unknown") throw new Error("Response lost")
        if (singles.length === 2 && outcome === "single-partial")
          throw Object.assign(new Error("Denied"), { status: 403 })
        return { name: "groups/" + id, status: "ENABLED" }
      }
      assert.equal(route, adminV5.BatchModifyGroupMembers)
      const item = JSON.parse(body!) as BatchModifyGroupMembersRequest
      writes.push(item)
      const partial = writes.length === 1
      const failure =
        outcome === "unconfirmed"
          ? { code: 2, message: "Check membership" }
          : outcome === "conflict"
            ? { code: 10, message: "Group changed. Refresh before retrying." }
            : { code: 14, message: "Change could not be started." }
      return {
        name: "operations/batch-modify-group-members-" + item.requestId,
        done: true,
        response: {},
        metadata: {
          target: "groups",
          totalCount: item.requests.length,
          succeededCount: 1,
          cancelable: false,
          resultsAvailable: true,
          state: partial ? "PARTIAL" : "SUCCEEDED",
          failedRequests: partial ? { "1": failure } : {},
        },
      }
    },
    signal,
  )
  const listGroup = async () => {
    state.lists++
    return groups.map(({ name }) => name)
  }
  const page = {
    ...groupDirectory.page({
      groups: groups.map(({ name, etag, bindingEtag }) => ({
        name: "groups/" + name,
        status: "ENABLED",
        ...(outcome === "minimal"
          ? { etag }
          : outcome === "binding-only"
            ? { bindingEtag }
            : { etag, bindingEtag, memberCount: "1" }),
      })),
    }),
    pending: false,
    error: false,
  }
  let picker!: Picker
  const children = ({ children }: { children: React.ReactNode }) => children
  const { IamBatchStatus } = await loadComponent("iam-batch-status")
  Reflect.set(globalThis, key, {
    useAdmin: () => admin,
    useMessage: () => ({ success: () => {}, error: () => {} }),
    useTranslation: () => ({ t: (text: string) => text }),
    usePermissions: () => ({ checkAction: async (name: string) => state.allowed && name === "admin:AddUserToGroup" }),
    useDirectoryPage: () => page,
    useGroups: () => ({
      listGroup,
      updateGroupMembers: async ({ group }: { group: string }) => {
        legacy.push(group)
        if (legacy.length === 2) throw Object.assign(new Error("Denied"), { status: 403 })
      },
    }),
    UserEditGroups: (props: Picker) => {
      picker = props
      return null
    },
    IamBatchStatus,
    Dialog: children,
    DialogContent: children,
    DialogHeader: children,
    DialogTitle: children,
    DialogBody: children,
    DialogFooter: children,
    Badge: children,
    Button: (props: React.ComponentProps<"button">) => React.createElement("button", props),
    Spinner: () => null,
    RiRefreshLine: () => null,
  })
  const { UserAddToGroupForm } = await loadComponent("user/add-to-group-form")
  const render = async (open: boolean) =>
    React.act(async () =>
      root.render(
        React.createElement(UserAddToGroupForm, {
          selectedUsers: users,
          open,
          onOpenChange: (open: boolean) => {
            state.closed = !open
          },
          onSuccess: () => {
            state.refreshed++
          },
        }),
      ),
    )
  await render(true)
  await React.act(async () =>
    picker.onChange(groups.map(({ name }) => name).filter((name) => !picker.isDisabled(name))),
  )
  const button = () => [...browser.document.querySelectorAll("button")].find((element) => element.type === "submit")!
  const save = async () =>
    React.act(async () => {
      button().click()
    })
  return {
    state,
    writes,
    legacy,
    singles,
    save,
    page,
    picker: () => picker,
    render,
    refresh: async () =>
      React.act(async () => {
        const reload = [...browser.document.querySelectorAll("button")].find(
          (element) => element.textContent === "Refresh",
        )
        assert.ok(reload)
        reload.click()
      }),
    button,
  }
}

test("the form retries only a transient group failure at the original revision after rechecking permission", async (t) => {
  const view = await openForm(t, "partial")
  view.state.allowed = false
  await view.save()
  assert.equal(view.writes.length, 0)
  view.state.allowed = true
  await view.save()
  assert.deepEqual(view.writes[0].requests, requests)
  assert.deepEqual(view.picker().value, [groups[1].name])
  view.page.rows = [{ ...groups[1], etag: groups[0].etag }]
  view.state.available = false
  await view.save()
  assert.equal(view.writes.length, 1)
  assert.deepEqual(view.legacy, [])
  view.state.available = true
  await view.save()
  assert.deepEqual(
    view.writes.map((item) => item.requests),
    [requests, [requests[1]]],
  )
  assert.notEqual(view.writes[0].requestId, view.writes[1].requestId)
  assert.equal(view.state.closed, true)
})

test("a membership conflict requires a reload and explicit reselection before using the new revision", async (t) => {
  const view = await openForm(t, "conflict")
  await view.save()
  assert.deepEqual(view.picker().value, [groups[1].name])
  assert.ok(view.button().disabled)
  assert.ok(view.picker().disabled)
  const refreshed = { ...groups[1], etag: '"' + "d".repeat(64) + '"' }
  view.page.rows = [refreshed]
  await view.save()
  assert.deepEqual(
    view.writes.map((item) => item.requests),
    [requests],
  )
  assert.equal(view.state.closed, false)
  const before = view.state.refreshed
  await view.refresh()
  assert.equal(view.state.closed, true)
  assert.equal(view.state.refreshed, before + 1)
  assert.deepEqual(view.picker().value, [])
  await view.render(false)
  await view.render(true)
  assert.deepEqual(view.picker().value, [])
  assert.ok(view.button().disabled)
  assert.equal(view.writes.length, 1)
  await React.act(async () => view.picker().onChange([refreshed.name]))
  await view.save()
  assert.deepEqual(
    view.writes.map((item) => item.requests),
    [requests, [{ ...requests[1], etag: refreshed.etag }]],
  )
  assert.deepEqual(view.legacy, [])
})

test("an unconfirmed membership result prevents another save", async (t) => {
  const view = await openForm(t, "unconfirmed")
  await view.save()
  assert.ok(view.button().disabled)
  assert.ok(view.picker().disabled)
  await view.save()
  assert.equal(view.writes.length, 1)
  assert.deepEqual(view.legacy, [])
  assert.equal(view.state.closed, false)
})

test("conditional adds pin their protocol for a retry and do not repeat a confirmed success", async (t) => {
  const view = await openForm(t, "single-partial")
  await view.save()
  assert.deepEqual(view.picker().value, [groups[1].name])
  view.state.available = true
  await view.save()
  assert.deepEqual(
    view.singles.map(({ id }) => id),
    [groups[0].name, groups[1].name, groups[1].name],
  )
  assert.deepEqual(view.legacy, [])
  assert.deepEqual(view.writes, [])
})

test("a membership-only group revision is sufficient without a count, a binding revision or readable details", async (t) => {
  const view = await openForm(t, "minimal")
  assert.equal(view.button().disabled, false)
  await view.save()
  assert.deepEqual(
    view.writes.map((batch) => batch.requests),
    [requests],
  )
  assert.deepEqual(view.legacy, [])
})

test("a policy binding revision cannot authorize a membership change", async (t) => {
  const view = await openForm(t, "binding-only")
  assert.equal(view.button().disabled, true)
  assert.ok(groups.every((group) => view.picker().isDisabled(group.name)))
  await view.save()
  assert.deepEqual(view.writes, [])
  assert.deepEqual(view.legacy, [])
})

test("an unsupported Add to Group never loads the retired directory or dispatches a write", async (t) => {
  const view = await openForm(t, "unsupported")
  await view.save()
  assert.equal(view.state.lists, 0)
  assert.ok(view.button().disabled)
  assert.deepEqual(view.legacy, [])
  assert.deepEqual(view.writes, [])
})

test("without a batch method the form keeps each selected revision for conditional V5 adds", async (t) => {
  const view = await openForm(t, "single")
  view.page.rows = [{ ...groups[1], etag: groups[0].etag }]
  await view.save()
  assert.deepEqual(
    view.singles,
    groups.map(({ name, etag }) => ({ id: name, body: { etag, members: users.map((user) => "users/" + user) } })),
  )
  assert.equal(view.state.lists, 0)
  assert.deepEqual(view.legacy, [])
  assert.ok(view.state.closed)
})

test("conditional additions require their own revision, remain one-shot and stop when support is lost", async () => {
  const writes: string[] = []
  let supported = true
  const client = iamBatchClient(
    async (name) => supported && (name === "AddGroupMembers" || name === "ListGroups"),
    async (route, { id }) => {
      assert.equal(route, adminV5.AddGroupMembers)
      writes.push(id!)
      return { name: "groups/" + id, status: "DISABLED" }
    },
    signal,
  )
  const group = { ...groups[0], status: "disabled" }
  assert.throws(() => client.prepareGroupAddition({ ...group, etag: undefined }, users, signal))
  assert.throws(() => client.prepareGroupAddition(group, ["alice", "alice"], signal))
  const submit = client.prepareGroupAddition(group, users, signal)
  supported = false
  await assert.rejects(submit())
  assert.deepEqual(writes, [])
  supported = true
  const next = client.prepareGroupAddition(group, users, signal)
  await next()
  await assert.rejects(next())
  assert.deepEqual(writes, [group.name])
})

for (const outcome of ["single-conflict", "single-unknown"] as const) {
  test("conditional membership " + outcome + " requires reconciliation instead of another write", async (t) => {
    const view = await openForm(t, outcome)
    view.state.allowed = false
    await view.save()
    assert.deepEqual(view.singles, [])
    view.state.allowed = true
    await view.save()
    assert.equal(view.singles.length, 2)
    assert.deepEqual(view.picker().value, [groups[1].name])
    assert.ok(view.button().disabled)
    assert.ok(view.picker().disabled)
    await view.save()
    assert.equal(view.singles.length, 2)
    assert.deepEqual(view.legacy, [])
  })
}
