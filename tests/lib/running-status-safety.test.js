import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

const hookSource = fs.readFileSync("hooks/use-performance-data.ts", "utf8")
const systemSource = fs.readFileSync("hooks/use-system.ts", "utf8")
const adapterSource = fs.readFileSync("lib/admin-status.ts", "utf8")
const pageSource = fs.readFileSync("app/(dashboard)/status/page.tsx", "utf8")
const serverSource = fs.readFileSync("app/(dashboard)/_components/performance-server-list.tsx", "utf8")
const summarySource = fs.readFileSync("app/(dashboard)/_components/performance-summary-cards.tsx", "utf8")

test("running status never probes diagnostics, performance, scanning, or recovery", () => {
  for (const source of [pageSource, hookSource, systemSource, serverSource, summarySource, adapterSource]) {
    assert.doesNotMatch(
      source,
      /\/realtime|\/metrics|\/heal\/|scanner|replacementRecovery|\/v4\/cluster\/snapshot|GetHealthReport|diagnostics|networkCount/i,
    )
  }
  assert.match(adapterSource, /query.append\("sections", section\)/)
  assert.doesNotMatch(adapterSource, /legacyStatus|datausageinfo|storageinfo/)
  assert.match(hookSource, /getRunningStatus/)
  assert.match(hookSource, /visibilitychange/)
  assert.match(hookSource, /AbortController/)
})

test("running status distinguishes unavailable, stale, denied, and pending statistics", () => {
  assert.match(pageSource, /role="alert"/)
  assert.match(pageSource, /aria-busy=\{refreshing\}/)
  assert.match(pageSource, /lastUpdatedAt/)
  assert.match(pageSource, /Last successful update/)
  assert.match(pageSource, /Access Denied/)
  assert.match(pageSource, /canAccessPath\("\/browser"\)/)
  assert.match(summarySource, /inventory\?\.converged === true/)
  assert.match(summarySource, /Measured objects/)
  assert.match(summarySource, /Measured size/)
  assert.match(summarySource, /Unconfirmed disks/)
})

test("server health is textual, expandable, filterable, and usable on narrow screens", () => {
  assert.match(serverSource, /<DataTable/)
  assert.match(serverSource, /renderExpandedRow=/)
  assert.match(serverSource, /aria-expanded=\{expanded.has\(id\)\}/)
  assert.match(serverSource, /getStateLabel\(state, t\)/)
  assert.match(serverSource, /aria-label=\{t\("Filter servers"\)\}/)
  assert.match(serverSource, /aria-label=\{t\("Sort by"\)\}/)
  assert.match(serverSource, /min-h-11/)
  assert.match(serverSource, /overflow-wrap:anywhere/)
  assert.match(serverSource, /No servers match the current filter/)
  assert.match(serverSource, /No server information was reported/)
  assert.match(serverSource, /state === filterBy \|\| rows\.some/)
  assert.match(serverSource, /Used \/ raw capacity/)
  assert.match(serverSource, /Missing drive identity/)
})

test("storage configuration remains available independently of status totals", () => {
  const sheet = fs.readFileSync("app/(dashboard)/_components/performance-detail-sheet.tsx", "utf8")
  assert.match(pageSource, /PerformanceBackendCard/)
  assert.match(sheet, /<SheetTitle/)
  assert.match(sheet, /<SheetTrigger/)
  assert.match(sheet, /<SheetContent/)
})
