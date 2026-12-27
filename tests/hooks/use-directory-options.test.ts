import assert from "node:assert/strict"
import test from "node:test"
import { mountHook as mount } from "./mount-hook"
import { useDirectoryOptions } from "@/hooks/use-directory-options"
import type { DirectoryGroup, DirectoryPolicy, DirectoryReader, DirectoryUser } from "@/lib/admin-directory"

test("group and policy candidates open independently, keep their cursor and search one page at a time", async (t) => {
  const calls: unknown[] = []
  let owner = "alice"
  const groups: DirectoryReader<DirectoryGroup> = async ({ pageSize, pageToken, search }) => {
    calls.push(["groups", pageSize, pageToken, search])
    return {
      server: true,
      rows: [{ name: search || (pageToken ? "second" : "first") }],
      nextPageToken: !search && !pageToken ? "cursor" : undefined,
    }
  }
  const policies: DirectoryReader<DirectoryPolicy> = async ({ pageSize }) => {
    calls.push(["policies", pageSize])
    return { server: true, rows: [{ name: "reader", builtIn: false }] }
  }
  const ui = await mount(t, () => ({
    groups: useDirectoryOptions(groups, { enabled: true, owner }),
    policies: useDirectoryOptions(policies, { enabled: true, owner }),
  }))
  assert.deepEqual(calls, [])
  await ui.update(ui.current.groups.onOpen)
  assert.deepEqual(ui.current.groups.options, [{ label: "first", value: "first" }])
  await ui.update(ui.current.groups.page!.next!)
  await ui.update(ui.current.policies.onOpen)
  await ui.update(ui.current.groups.onOpen)
  assert.equal(ui.current.groups.page?.page, 2)
  assert.equal(ui.current.groups.options[0].value, "second")
  await ui.update(() => ui.current.groups.page!.onSearch("new"))
  assert.equal(ui.current.groups.page?.page, 1)
  assert.equal(ui.current.groups.options[0].value, "new")
  assert.equal(ui.current.policies.options[0].value, "reader")
  owner = "bob"
  await ui.update()
  assert.deepEqual(ui.current.groups.options, [])
  assert.deepEqual(ui.current.policies.options, [])
  assert.deepEqual(calls, [
    ["groups", 50, undefined, ""],
    ["groups", 50, "cursor", ""],
    ["policies", 50],
    ["groups", 50, undefined, "new"],
  ])
})

test("only known members are offered without ListUsers and legacy names stay local after one successful read", async (t) => {
  let calls = 0
  let known: string[] | undefined = []
  let enabled = true
  const users: DirectoryReader<DirectoryUser> = async () => {
    calls++
    return { server: false, rows: ["z", "a"].map((accessKey) => ({ accessKey, status: "enabled" })) }
  }
  const ui = await mount(t, () => useDirectoryOptions(users, { enabled, known }))
  await ui.update(ui.current.onOpen)
  known = ["member"]
  await ui.update()
  await ui.update(ui.current.onOpen)
  assert.deepEqual(ui.current.options, [{ label: "member", value: "member" }])
  assert.equal(calls, 0)
  known = undefined
  await ui.update()
  assert.equal(ui.current.options.length, 0)
  await ui.update(ui.current.onOpen)
  await ui.update(ui.current.onOpen)
  assert.equal(calls, 1)
  assert.deepEqual(
    ui.current.options.map((option) => option.value),
    ["a", "z"],
  )
  assert.equal(ui.current.page, undefined)
  enabled = false
  await ui.update()
  await ui.update(ui.current.onOpen)
  assert.equal(ui.current.options.length, 0)
  assert.equal(calls, 1)
})

test("a failed member page keeps its retry local and discards stale rows after a session change", async (t) => {
  let calls = 0
  let users: DirectoryReader<DirectoryUser> = async ({ pageToken }) => {
    calls++
    if (pageToken) throw new Error("unavailable")
    return { server: true, rows: [{ accessKey: "alice", status: "enabled" }], nextPageToken: "more" }
  }
  const ui = await mount(t, () => useDirectoryOptions(users, { enabled: true }))
  await ui.update(ui.current.onOpen)
  assert.deepEqual(ui.current.options, [{ label: "alice", value: "alice" }])
  await ui.update(ui.current.page!.next!)
  assert.equal(ui.current.page?.error, true)
  assert.equal(ui.current.options.length, 0)
  await ui.update(ui.current.onOpen)
  assert.equal(calls, 2)
  await ui.update(ui.current.page!.refresh)
  assert.equal(calls, 3)
  assert.equal(ui.current.page?.error, false)
  users = async () => ({ server: true, rows: [{ accessKey: "bob", status: "enabled" }] })
  await ui.update()
  assert.equal(ui.current.options.length, 0)
  await ui.update(ui.current.onOpen)
  assert.deepEqual(ui.current.options, [{ label: "bob", value: "bob" }])
})
