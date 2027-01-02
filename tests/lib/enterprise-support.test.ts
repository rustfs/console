import assert from "node:assert/strict"
import test from "node:test"
import { canAccessDashboardRoute } from "../../lib/dashboard-route-meta"
import { getNavigationBreadcrumbs } from "../../lib/navigation-breadcrumbs"
import { supportContext } from "../../lib/enterprise-support"

test("only the five recognized workspaces preselect an enterprise service", () => {
  for (const [source, [service, href]] of Object.entries({
    expand: ["expansion", "/pool-expand"],
    status: ["operations", "/status"],
    migration: ["migration", "/on-demand-migration"],
    site: ["disasterRecovery", "/site-replication"],
    buckets: ["capacity", "/browser"],
  })) {
    const context = supportContext(source)
    assert.equal(context?.source, source)
    assert.equal(context?.service, service)
    assert.equal(context?.href, href)
  }
  for (const other of [null, "", "private-bucket", "expand?host=internal", "__proto__", "toString"]) {
    assert.equal(supportContext(other), undefined)
  }
})

test("help returns to the S3 bucket list with the same label as the sidebar", () => {
  assert.equal(supportContext("buckets")?.label, "S3 Buckets")
})

test("direct support links are restricted to administrators, including query-only suffixes", () => {
  for (const path of [
    "/support",
    "/support/",
    "/support?source=status",
    "/support/?source=buckets",
    "/support#plans",
  ]) {
    assert.equal(canAccessDashboardRoute(path, { isAdmin: false, canAccessPath: () => true }), false)
    assert.equal(canAccessDashboardRoute(path, { isAdmin: true, canAccessPath: () => false }), true)
  }
  assert.equal(canAccessDashboardRoute("/license", { isAdmin: false, canAccessPath: () => true }), true)
})

test("support breadcrumbs are translated and do not echo the source query", () => {
  const items = getNavigationBreadcrumbs({
    pathname: "/support/",
    searchParams: new URLSearchParams("source=internal"),
    navs: [],
    canAccessPath: () => true,
    t: (key) => "translated:" + key,
  })
  assert.deepEqual(items, [{ label: "translated:Administration" }, { label: "translated:Get Help" }])
})
