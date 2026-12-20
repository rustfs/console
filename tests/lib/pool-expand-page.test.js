import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

test("pool expansion page integrates single-pool support, permission gating, actual stripe geometry, and expansion wizard", () => {
  const page = fs.readFileSync("app/(dashboard)/pool-expand/page.tsx", "utf8")
  const panel = fs.readFileSync("hooks/use-pool-expansion.ts", "utf8")
  const wizard = fs.readFileSync("components/pools/expansion-wizard.tsx", "utf8")
  const navs = fs.readFileSync("config/navs.ts", "utf8")
  const sidebar = fs.readFileSync("components/app-sidebar.tsx", "utf8")
  const decommission = fs.readFileSync("app/(dashboard)/pool-decommission/page.tsx", "utf8")
  const rebalance = fs.readFileSync("app/(dashboard)/rebalance/page.tsx", "utf8")

  assert.match(navs, /label:\s*"Expansion",\s*to:\s*"\/pool-expand",\s*icon:\s*"ri:add-box-line",\s*badge:\s*"Beta"/)
  assert.match(sidebar, /<NavBadge label=\{item\.badge\} \/>/)
  assert.match(sidebar, /<NavBadge label=\{child\.badge\} \/>/)
  assert.match(page, /<Badge variant="outline">\{t\("Beta"\)\}<\/Badge>/)
  assert.match(page, /<ExpansionWizard /)
  assert.match(page, /canAccessPath\("\/rebalance"\)/)
  assert.match(page, /usePoolExpansion\(\)/)
  assert.match(panel, /getMaintenanceStatus/)
  assert.match(page, /Erasure Stripe Geometry/)
  assert.match(page, /formatPoolStripeGeometry\(geometry\)/)
  assert.match(page, /caption=\{t\("Active cluster storage pools"\)\}/)
  assert.doesNotMatch(decommission, /ExpansionWizard|usePoolExpansion/)
  // Issue #3412 #3: Hot-expansion maintenance panel must only be shown on /pool-expand, never on /pool-decommission
  assert.doesNotMatch(decommission, /PoolMaintenancePanel/)
  assert.doesNotMatch(decommission, /components\/pools\/maintenance-panel/)

  // Rebalance page also surfaces actual erasure stripe geometry and operation conflict alerts
  assert.match(rebalance, /getMaintenanceStatus/)
  assert.match(rebalance, /Erasure Stripe Geometry/)
  assert.match(rebalance, /formatPoolStripeGeometry\(geometry\)/)
  assert.match(rebalance, /Cluster maintenance mode is active/)
  assert.match(rebalance, /actionError/)

  assert.doesNotMatch(panel, /config-file-path-/)
  assert.match(panel, /canAction\("admin:Decommission"\)/)
  assert.match(panel, /checkAction\("admin:Decommission"\)/)
  assert.match(panel, /enterMaintenanceMode/)
  assert.match(panel, /exitMaintenanceMode/)
  assert.match(panel, /checkPoolConfig/)
  assert.match(panel, /preflightPoolReload/)
  assert.match(wizard, /dialog\.warning\(/)
  assert.match(wizard, /<ExpansionTopology/)
  assert.match(wizard, /<ExpansionEditor/)
  assert.match(wizard, /<ExpansionReport/)
  assert.match(wizard, /w\.actionError && \(\s*<Alert variant="destructive">/)
})
