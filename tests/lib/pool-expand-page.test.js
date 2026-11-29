import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

test("pool expansion page integrates single-pool support, permission gating, and maintenance panel", () => {
  const page = fs.readFileSync("app/(dashboard)/pool-expand/page.tsx", "utf8")
  const panel = fs.readFileSync("components/pools/maintenance-panel.tsx", "utf8")
  const navs = fs.readFileSync("config/navs.ts", "utf8")
  const decommission = fs.readFileSync("app/(dashboard)/pool-decommission/page.tsx", "utf8")

  assert.match(navs, /label:\s*"Expansion",\s*to:\s*"\/pool-expand",\s*icon:\s*"ri:add-box-line"/)
  assert.match(
    page,
    /<PoolsOverviewCard\s+overview=\{overview\}\s+operationLabel=\{t\("Pool Expansion"\)\}\s+allowSinglePool\s*\/>/,
  )
  assert.match(page, /canAccessPath\("\/rebalance"\)/)
  assert.match(page, /<PoolMaintenancePanel\s+mode="expand"/)
  assert.match(page, /<TableCaption className="sr-only">/)

  assert.match(
    decommission,
    /<PoolMaintenancePanel[\s\S]*mode="decommission"[\s\S]*completedPoolNames=\{completedPoolNames\}/,
  )

  assert.doesNotMatch(panel, /config-file-path-/)
  assert.match(panel, /canAction\("admin:Decommission"\)/)
  assert.match(panel, /checkAction\("admin:Decommission"\)/)
  assert.match(panel, /enterMaintenanceMode/)
  assert.match(panel, /exitMaintenanceMode/)
  assert.match(panel, /checkPoolConfig/)
  assert.match(panel, /preflightPoolReload/)
  assert.match(panel, /dialog\.warning\(/)
  assert.match(panel, /<TableCaption className="sr-only">/)
})
