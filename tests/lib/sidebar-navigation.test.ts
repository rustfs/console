import { pageLinks, bucketDestination, matchQuickLinks } from "../../lib/quick-navigation"
import { buildLocationPath } from "../../lib/bucket-path"
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import ts from "typescript"
import type { NavItem } from "../../types/app-config"
import { getVisibleNavigation, groupNavigation, isNavigationItemActive } from "../../lib/sidebar-navigation"
import { getFirstAccessibleDashboardRoute, MENU_CONTROLLED_DASHBOARD_ROUTES } from "../../lib/dashboard-route-meta"
import { getNavigationBreadcrumbs } from "../../lib/navigation-breadcrumbs"

const iconMapSource = ts
  .transpileModule(readFileSync("lib/icon-map.tsx", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext },
  })
  .outputText.replace(/from "@remixicon\/react"/g, `from "${import.meta.resolve("@remixicon/react")}"`)
const { getIconComponent } = (await import(`data:text/javascript,${encodeURIComponent(iconMapSource)}`)) as {
  getIconComponent: (name?: string) => unknown
}

const source = ts
  .transpileModule(readFileSync("config/navs.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext },
  })
  .outputText.replace(
    /import \{ getThemeManifest \} from "@\/lib\/theme\/manifest";/,
    "const getThemeManifest = () => ({ links: {} });",
  )
const { default: navs, footerNavs } = (await import(`data:text/javascript,${encodeURIComponent(source)}`)) as {
  default: NavItem[]
  footerNavs: NavItem[]
}
const allow =
  (...paths: string[]) =>
  (path: string) =>
    paths.includes(path)
const all = () => true
const breadcrumbs = (pathname: string, query = "", canAccessPath: (path: string) => boolean = all) =>
  getNavigationBreadcrumbs({
    pathname,
    searchParams: new URLSearchParams(query),
    navs: [...navs, ...footerNavs],
    t: (key) => key,
    canAccessPath,
  })

test("navigation groups follow the six approved product domains", () => {
  assert.deepEqual(
    groupNavigation(getVisibleNavigation(navs, all)).map((group) => group.label),
    ["Data Management", "Identity", "Cluster Management", "Security and Compliance", "Operations", "Administration"],
  )
})

test("operations includes scanner controls, event destinations and tiered storage", () => {
  const group = groupNavigation(getVisibleNavigation(navs, all)).find((item) => item.label === "Operations")

  assert.deepEqual(
    group?.items.map((item) => item.to),
    ["/status", "/scanner", "/events-target", "/tiers"],
  )
})

test("identity management keeps user groups before users", () => {
  const group = groupNavigation(getVisibleNavigation(navs, all)).find((item) => item.label === "Identity")

  assert.deepEqual(
    group?.items.map((item) => item.to),
    ["/access-keys", "/policies", "/user-groups", "/users", "/import-export", "/oidc"],
  )
})

test("administration contains the license after system settings", () => {
  const group = groupNavigation(getVisibleNavigation(navs, all)).find((item) => item.label === "Administration")

  assert.deepEqual(
    group?.items.map((item) => item.to),
    ["/settings", "/license"],
  )
})

test("event-only users retain a bucket entry without browser access or empty groups", () => {
  const groups = groupNavigation(getVisibleNavigation(navs, allow("/events")))
  assert.deepEqual(
    groups.map((group) => ({ label: group.label, links: group.items.map((item) => [item.label, item.to]) })),
    [{ label: "Data Management", links: [["S3 Buckets", "/events"]] }],
  )
})

test("pool management preserves only the permitted operation", () => {
  const groups = groupNavigation(getVisibleNavigation(navs, allow("/pool-decommission")))
  assert.deepEqual(
    groups[0].items[0].children?.map((item) => item.to),
    ["/pool-decommission"],
  )
})

test("users without pool access have no empty pool menu", () => {
  assert.deepEqual(
    groupNavigation(getVisibleNavigation(navs, allow("/site-replication")))[0].items.map((item) => item.to),
    ["/site-replication"],
  )
})

test("the footer contains only documentation", () => {
  assert.deepEqual(
    footerNavs.map((item) => item.label),
    ["Documentation"],
  )
})

test("documentation remains available without dashboard permissions", () => {
  assert.deepEqual(
    getVisibleNavigation(footerNavs, () => false).map((item) => item.label),
    ["Documentation"],
  )
})

test("users without license permission do not see the license entry", () => {
  const group = groupNavigation(getVisibleNavigation(navs, allow("/settings"))).find(
    (item) => item.label === "Administration",
  )

  assert.deepEqual(
    group?.items.map((item) => item.to),
    ["/settings"],
  )
})

test("license-only users retain its administration entry", () => {
  assert.deepEqual(
    groupNavigation(getVisibleNavigation(navs, allow("/license"))).map((group) => ({
      label: group.label,
      links: group.items.map((item) => [item.label, item.to]),
    })),
    [{ label: "Administration", links: [["License", "/license"]] }],
  )
})

test("pool retirement keeps the approved Decommission label", () => {
  const group = groupNavigation(getVisibleNavigation(navs, all)).find((item) => item.label === "Cluster Management")
  const poolMenu = group?.items.find((item) => item.label === "Pool Management")

  assert.equal(poolMenu?.children?.find((item) => item.to === "/pool-expand")?.label, "Expansion")
  assert.equal(poolMenu?.children?.find((item) => item.to === "/pool-expand")?.badge, "Beta")
  assert.equal(poolMenu?.children?.find((item) => item.to === "/pool-decommission")?.label, "Decommission")
})

test("bucket settings, rules and migration keep the bucket sidebar entry active", () => {
  const bucket = navs.find((item) => item.key === "buckets")!
  for (const path of ["/browser/", "/buckets", "/events/", "/replication", "/lifecycle", "/on-demand-migration/"]) {
    assert.equal(isNavigationItemActive(bucket, path), true, path)
  }
  assert.equal(isNavigationItemActive(bucket, "/events-target"), false)
})

test("navigation matches path boundaries instead of similarly prefixed routes", () => {
  assert.equal(isNavigationItemActive({ label: "Home", to: "/" }, "/browser"), false)
  assert.equal(isNavigationItemActive({ label: "Users", to: "/users" }, "/users-archive"), false)
})

test("all menu destinations participate in permission-aware landing selection", () => {
  const paths = (items: NavItem[]): string[] =>
    items.flatMap((item) => (item.children ? paths(item.children) : item.to?.startsWith("/") ? [item.to] : []))
  for (const path of paths([...navs, ...footerNavs])) {
    assert.equal(MENU_CONTROLLED_DASHBOARD_ROUTES.includes(path), true, path)
    assert.equal(getFirstAccessibleDashboardRoute({ isAdmin: false, canAccessPath: allow(path) }), path)
  }
})

test("landing selection follows operations navigation order when multiple routes are permitted", () => {
  const permittedRoutes = new Set(["/status", "/events-target", "/tiers"])

  assert.equal(
    getFirstAccessibleDashboardRoute({
      isAdmin: false,
      canAccessPath: (path) => permittedRoutes.has(path),
    }),
    "/status",
  )
})

test("bucket-only rule permissions remain valid landing destinations", () => {
  for (const path of ["/events", "/replication", "/lifecycle"]) {
    assert.equal(getFirstAccessibleDashboardRoute({ isAdmin: false, canAccessPath: allow(path) }), path)
  }
})

test("bucket list breadcrumb contains no duplicate bucket label", () => {
  assert.deepEqual(breadcrumbs("/browser/"), [{ label: "S3 Buckets", href: undefined }])
})

test("object breadcrumbs preserve bucket and folder paths with encoded identifiers", () => {
  assert.deepEqual(breadcrumbs("/browser/", "bucket=photos&key=2026%2Fdesign+files%2F"), [
    { label: "S3 Buckets", href: "/browser" },
    { label: "photos", href: "/browser?bucket=photos" },
    { label: "2026", href: "/browser?bucket=photos&key=2026%2F" },
    { label: "design files", href: undefined },
  ])
})

test("event-only breadcrumbs never link to an inaccessible browser page", () => {
  assert.deepEqual(breadcrumbs("/events/", "bucket=photos", allow("/events")), [
    { label: "S3 Buckets", href: "/events" },
    { label: "photos", href: undefined },
    { label: "Events" },
  ])
})

test("old migration deep links retain human labels and bucket context", () => {
  assert.deepEqual(
    breadcrumbs("/on-demand-migration", "bucket=photos").map((item) => item.label),
    ["S3 Buckets", "photos", "On-demand migration"],
  )
})

test("nested pool and administration routes resolve their labels", () => {
  assert.deepEqual(
    breadcrumbs("/pool-expand/").map((item) => item.label),
    ["Pool Management", "Expansion"],
  )
  assert.deepEqual(
    breadcrumbs("/pool-decommission/").map((item) => item.label),
    ["Pool Management", "Decommission"],
  )
  assert.deepEqual(
    breadcrumbs("/license/").map((item) => item.label),
    ["License"],
  )
})

test("every navigation icon in navs and footerNavs resolves via getIconComponent", () => {
  const collectIcons = (items: NavItem[]): string[] =>
    items.flatMap((item) => [...(item.icon ? [item.icon] : []), ...(item.children ? collectIcons(item.children) : [])])

  const icons = collectIcons([...navs, ...footerNavs])
  assert.equal(icons.includes("ri:add-box-line"), true)
  assert.equal(icons.includes("ri:flashlight-line"), true)
  for (const icon of icons) {
    assert.notEqual(getIconComponent(icon), null, `missing icon mapping for ${icon}`)
  }
})

test("data management places S3 Express alongside Buckets, S3 Tables, S3 Vectors, and KV cache buckets with breadcrumbs", () => {
  const group = groupNavigation(getVisibleNavigation(navs, all)).find((item) => item.label === "Data Management")
  assert.deepEqual(
    group?.items.map((item) => [item.label, item.to]),
    [
      ["S3 Buckets", "/browser"],
      ["S3 Express", "/s3-express"],
      ["S3 Tables", "/table-catalog"],
      ["S3 Vectors", "/vectors"],
      ["KV cache buckets", "/kv-cache"],
    ],
  )
  assert.deepEqual(breadcrumbs("/s3-express", "bucket=ml--use1-az1--x-s3&prefix=runs%2Fepoch-1%2F"), [
    { label: "S3 Express", href: "/s3-express" },
    { label: "ml--use1-az1--x-s3", href: "/s3-express?bucket=ml--use1-az1--x-s3" },
    { label: "runs", href: "/s3-express?bucket=ml--use1-az1--x-s3&prefix=runs%2F" },
    { label: "epoch-1", href: undefined },
  ])
})

test("the bucket submenu highlights only accessible migration and replication routes", () => {
  for (const paths of [
    ["/replication"],
    ["/on-demand-migration"],
    ["/browser", "/on-demand-migration", "/replication"],
  ]) {
    const menu = groupNavigation(getVisibleNavigation(navs, allow(...paths)))[0].items[0]
    assert.equal(menu.key, "buckets")
    assert.equal(menu.to, paths[0])
    assert.deepEqual(
      menu.children?.map((child) => child.to),
      paths.filter((path) => path !== "/browser"),
    )
    assert.deepEqual(
      pageLinks(navs, allow(...paths)).map((item) => item.href),
      paths,
    )
  }
})

test("quick navigation distinguishes S3 and KV buckets and groups bucket tools under S3", () => {
  const links = pageLinks(navs, allow("/browser", "/kv-cache", "/events", "/on-demand-migration"))
  assert.deepEqual(
    matchQuickLinks(links, "S3 Buckets", (key) => key).map((item) => item.href),
    ["/browser", "/on-demand-migration", "/events"],
  )
  assert.deepEqual(
    matchQuickLinks(links, "KV Cache Buckets", (key) => key).map((item) => item.href),
    ["/kv-cache"],
  )
})

test("quick navigation translates labels, follows scoped access and never offers an empty group", () => {
  const allowed = allow("/browser", "/events", "/replication")
  const pages = pageLinks(navs, allowed)
  assert.equal(
    matchQuickLinks(pages, "复制", (key) => (key === "Bucket Replication" ? "桶复制" : key))[0]?.href,
    "/replication",
  )
  assert.deepEqual(
    matchQuickLinks(pages, "migration", (key) => key),
    [],
  )
  assert.equal(bucketDestination("demo", allow("/replication?bucket=demo"), "/events"), "/replication?bucket=demo")
  assert.equal(bucketDestination("hidden", allow("/replication?bucket=demo")), undefined)
  assert.deepEqual(pageLinks(navs, allow()), [])
})

test("known object paths survive a single URL decode without normalizing literal separators", () => {
  for (const key of ["", "allowed/", "a//b+%2F%/图片 ?.png", " folder /0"]) {
    const url = new URL(buildLocationPath("demo", key), "https://console.test")
    assert.equal(url.searchParams.get("bucket"), "demo")
    assert.equal(url.searchParams.get("key") ?? "", key)
    assert.equal(url.searchParams.has("exact"), false)
    const exact = new URL(buildLocationPath("demo", key, true), "https://console.test")
    assert.equal(exact.searchParams.get("key") ?? "", key)
    assert.equal(exact.searchParams.get("exact"), key.endsWith("/") ? "true" : null)
  }
})

test("quick navigation can find a help page by its localized support options", () => {
  const help = {
    label: "Get Help",
    section: "Administration",
    href: "/support",
    keywords: ["Enterprise Support", "Slack Channel"],
  }
  const translate = (key: string) => (key === "Enterprise Support" ? "企业支持" : key)
  for (const query of ["get help", "企业支持", "slack", "enterprise"]) {
    assert.deepEqual(matchQuickLinks([help], query, translate), [help])
  }
  assert.deepEqual(matchQuickLinks([help], "storage pool", translate), [])
})
