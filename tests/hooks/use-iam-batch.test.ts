import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { Window } from "happy-dom"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { useIamBatch } from "@/hooks/use-iam-batch"
import type { IamBatchReceipt } from "@/lib/admin-iam-batches"

async function mount(t: TestContext) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const root = createRoot(browser.document.createElement("div") as unknown as Element)
  let batch!: ReturnType<typeof useIamBatch>
  function Probe({ session }: { session: object }) {
    batch = useIamBatch(session)
    return null
  }
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const changeSession = () => act(async () => root.render(createElement(Probe, { session: {} })))
  await changeSession()
  return {
    get batch() {
      return batch
    },
    changeSession,
  }
}

test("an interrupted query keeps the receipt, admits only a refresh and reports the original indices once", async (t) => {
  const page = await mount(t)
  let writes = 0,
    reads = 0
  const completed: number[][] = []
  const submit = async (): Promise<IamBatchReceipt> => {
    writes++
    return {
      name: "operations/batch",
      async check() {
        if (++reads === 1) throw new Error("offline")
        return { done: true, failedIndices: [1, 3], unconfirmed: false }
      },
    }
  }
  const run = () =>
    page.batch.run(submit, (indices) => {
      completed.push(indices)
    })
  await act(async () => {
    await Promise.all([run(), run()])
  })
  assert.equal(page.batch.name, "operations/batch")
  assert.equal(page.batch.failed, true)
  await act(async () => {
    await run()
  })
  assert.equal(writes, 1)
  await act(async () => {
    await Promise.all([page.batch.refresh(), page.batch.refresh()])
  })
  assert.equal(reads, 2)
  assert.equal(page.batch.pending, false)
  assert.deepEqual(completed, [[1, 3]])
})

test("unknown outcomes block resubmission and changing the session discards late results", async (t) => {
  const page = await mount(t)
  let writes = 0
  const unexpected = () => assert.fail("unconfirmed or stale selection was reconciled")
  const run = () =>
    page.batch.run(async () => {
      writes++
      return {
        name: "operations/batch",
        check: async () => ({ done: true as const, failedIndices: [1], unconfirmed: true }),
      }
    }, unexpected)
  await act(run)
  assert.equal(page.batch.unconfirmed, true)
  await act(run)
  assert.equal(writes, 1)
  let refreshes = 0
  const original = page.batch
  await act(async () => {
    original.reconcile(() => {
      refreshes++
    })
    original.reconcile(() => {
      refreshes++
    })
  })
  assert.equal(refreshes, 1)
  assert.equal(page.batch.pending, false)
  await page.changeSession()
  assert.equal(page.batch.pending, false)
  const receipt = Promise.withResolvers<IamBatchReceipt>()
  let pending!: Promise<void>
  await act(async () => {
    pending = page.batch.run(() => receipt.promise, unexpected)
  })
  await page.changeSession()
  receipt.resolve({ name: "old", check: async () => ({ done: true, failedIndices: [], unconfirmed: false }) })
  await act(async () => {
    await pending
  })
  assert.equal(page.batch.pending, false)
})

test("a permanently unavailable receipt can be left by refreshing the list without replaying a write", async (t) => {
  const page = await mount(t)
  let writes = 0,
    reads = 0,
    refreshes = 0
  await act(async () =>
    page.batch.run(
      async () => {
        writes++
        return {
          name: "operations/missing",
          check: async () => {
            reads++
            throw Object.assign(new Error("Missing"), { status: 404 })
          },
        }
      },
      () => assert.fail("No receipt was confirmed"),
    ),
  )
  assert.equal(page.batch.failed, true)
  const initial = page.batch
  await act(async () => {
    const retry = initial.refresh()
    initial.reconcile(() => assert.fail("A lookup is still running"))
    await retry
  })
  assert.equal(page.batch.failed, true)
  const failed = page.batch
  await act(async () => {
    failed.reconcile(() => {
      refreshes++
    })
    await failed.refresh()
  })
  assert.deepEqual({ writes, reads, refreshes }, { writes: 1, reads: 2, refreshes: 1 })
  assert.equal(page.batch.pending, false)
})

test("a changed batch target keeps failed rows locked until an explicit refresh clears the selection", async (t) => {
  const page = await mount(t)
  let writes = 0,
    reads = 0,
    reloads = 0
  const reported: number[][] = []
  const run = () =>
    page.batch.run(
      async () => {
        writes++
        return {
          name: "operations/partial",
          check: async () => {
            reads++
            return { done: true as const, failedIndices: [1, 2], conflictIndices: [2], unconfirmed: false }
          },
        }
      },
      (failed, conflicts) => {
        reported.push(failed, conflicts)
      },
    )
  await act(run)
  assert.deepEqual(reported, [[1, 2], [2]])
  assert.equal(page.batch.conflict, true)
  assert.equal(page.batch.pending, true)
  await act(run)
  await act(page.batch.refresh)
  assert.equal(writes, 1)
  assert.equal(reads, 1)
  await act(async () => {
    page.batch.reconcile(() => {
      reloads++
    })
  })
  assert.equal(reloads, 1)
  assert.equal(page.batch.pending, false)
  assert.equal(page.batch.name, undefined)
})
