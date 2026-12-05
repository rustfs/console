import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

test("pool decommission page renders pool selection as a table instead of a select", () => {
  const source = fs.readFileSync("app/(dashboard)/pool-decommission/page.tsx", "utf8")

  assert.equal(source.includes('from "@/components/ui/table"'), true)
  assert.equal(source.includes('from "@/components/ui/select"'), false)
  assert.doesNotMatch(source, /<Select\b/)
  assert.match(source, /<Table\b/)
  assert.match(source, /poolRows\.map/)
})

test("pool decommission page keeps status panel independent from list clicks and hides idle progress", () => {
  const source = fs.readFileSync("app/(dashboard)/pool-decommission/page.tsx", "utf8")

  assert.doesNotMatch(source, /{t\("Rebalance Status"\)}/)
  assert.match(source, /if \(selectionLocked\) return/)
  assert.match(source, /setSelectedPoolId\(pool\.id\)/)
  assert.doesNotMatch(source, /onClick=\{\(\) => setActivePoolId\(pool\.id\)\}/)
  assert.match(source, /function hasDecommissionProgress\(state: DecommissionDisplayState\)/)
  assert.match(source, /const showProgress = Boolean\(rowStatus\) && hasDecommissionProgress\(rowState\)/)
  assert.match(source, /showProgress \?/)
  assert.match(source, /\{t\("Available"\)\}: \{formatBytesValue\(pool\.available\)\}/)
  assert.match(source, /className="space-y-3 md:hidden"/)
  assert.match(source, /return row\.displayState === "ready" && !selectionLocked/)
  assert.doesNotMatch(source, /\["ready", "failed", "canceled", "completed"\]\.includes\(rowState\)/)
})

test("pool decommission page gates start, cancel, and clear by decommission state", () => {
  const source = fs.readFileSync("app/(dashboard)/pool-decommission/page.tsx", "utf8")

  assert.match(
    source,
    /function canStartDecommission\(row: PoolRow, selectionLocked: boolean, activePoolCount: number\)/,
  )
  assert.match(
    source,
    /return row\.displayState === "ready" && !selectionLocked && isActivePool\(row\.pool\) && activePoolCount > 1/,
  )
  assert.match(source, /function canClearDecommission\(row: PoolRow\)/)
  assert.match(source, /return row\.displayState === "failed" \|\| row\.displayState === "canceled"/)
  assert.match(source, /if \(row\.displayState === "running"\)/)
  assert.match(source, /disabled=\{interactionLocked\}/)
  assert.match(source, /clearDecommission/)
  assert.match(source, /t\("Clear Decommission"\)/)
  assert.match(source, /dialog\.warning\(/)
  assert.match(source, /dialog\.error\(/)
})

test("locked mobile pool cards keep a default cursor without disabling task actions", () => {
  const source = fs.readFileSync("app/(dashboard)/pool-decommission/page.tsx", "utf8")
  const card = source.match(/<div\s+key=\{row\.pool\.id\}\s+role="button"([\s\S]*?)>/)?.[1] ?? ""

  assert.match(card, /selectionLocked && "cursor-default"/)
  assert.doesNotMatch(card, /aria-disabled=/)
  assert.match(card, /tabIndex=\{selectionLocked \? undefined : 0\}/)
})

test("pool decommission page excludes hot-expansion maintenance panel and surfaces stripe geometry and conflict alerts", () => {
  const source = fs.readFileSync("app/(dashboard)/pool-decommission/page.tsx", "utf8")

  assert.doesNotMatch(source, /PoolMaintenancePanel/)
  assert.doesNotMatch(source, /components\/pools\/maintenance-panel/)
  assert.match(source, /Pool decommission completed/)
  assert.match(source, /Erasure Stripe Geometry/)
  assert.match(source, /formatPoolStripeGeometry\(/)
  assert.match(source, /Cluster maintenance mode is active/)
  assert.match(source, /const \[actionError, setActionError\] = useState<string \| null>\(null\)/)
  assert.match(source, /\{actionError \? \(\s*<Alert variant="destructive">/)
})
