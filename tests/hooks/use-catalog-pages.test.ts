import assert from "node:assert/strict"
import test from "node:test"
import { useCatalogPages } from "@/hooks/use-catalog-pages"
import { mountHook } from "./mount-hook"

function row(name: string) {
  return { namespace: ["team.sales", "east"], name }
}

test("Iceberg tabs opt in independently and retain earlier pages for cross-page filtering", async (t) => {
  const calls: string[] = []
  let active = "tables"
  const tables = async (token?: string) => {
    calls.push("tables:" + (token ?? "first"))
    return token
      ? { items: [row("report-new")] }
      : { items: [row("report-old"), row("customers")], nextPageToken: "opaque" }
  }
  const views = async () => {
    calls.push("views")
    throw new Error("NO ACCESS")
  }
  const ui = await mountHook(t, () => ({
    tables: useCatalogPages(tables, true, active === "tables"),
    views: useCatalogPages(views, true, active === "views"),
  }))
  assert.deepEqual(calls, ["tables:first"])
  await ui.update(ui.current.tables.more!)
  const matches = ui.current.tables.items.filter(({ name }) => name.includes("report"))
  assert.deepEqual(matches, [row("report-old"), row("report-new")])
  active = "views"
  await ui.update()
  assert.equal(ui.current.views.error, true)
  assert.equal(ui.current.tables.error, false)
  active = "tables"
  await ui.update()
  assert.equal(ui.current.tables.items.length, 3)
  assert.deepEqual(calls, ["tables:first", "tables:opaque", "views"])
})

test("a changed parent or permission discards pending Iceberg children and never follows their token", async (t) => {
  const calls: string[] = []
  let enabled = true
  let firstSignal: AbortSignal | undefined
  let complete!: () => void
  const pending = new Promise<void>((resolve) => {
    complete = resolve
  })
  let read = async (_: string | undefined, signal: AbortSignal) => {
    firstSignal = signal
    calls.push("old")
    await pending
    return { items: [row("old")], nextPageToken: "old cursor" }
  }
  const ui = await mountHook(t, () => useCatalogPages(read, enabled))
  assert.equal(ui.current.loading, true)
  read = async () => {
    calls.push("new")
    return { items: [row("new")], nextPageToken: "another page" }
  }
  await ui.update()
  assert.equal(firstSignal?.aborted, true)
  await ui.update(complete)
  assert.deepEqual(ui.current.items, [row("new")])
  enabled = false
  await ui.update()
  assert.equal(ui.current.items.length, 0)
  assert.equal(ui.current.more, undefined)
  assert.deepEqual(calls, ["old", "new"])
})

test("a repeated catalog cursor stops on that page and refresh starts over only on request", async (t) => {
  const calls: (string | undefined)[] = []
  const read = async (token?: string) => {
    calls.push(token)
    return { items: [row(token ?? "first")], nextPageToken: "repeated" }
  }
  const ui = await mountHook(t, () => useCatalogPages(read, true))
  await ui.update(ui.current.more!)
  assert.equal(ui.current.error, true)
  assert.equal(ui.current.more, undefined)
  assert.deepEqual(calls, [undefined, "repeated"])
  await ui.update(ui.current.refresh)
  assert.equal(ui.current.error, false)
  assert.deepEqual(calls, [undefined, "repeated", undefined])
})
