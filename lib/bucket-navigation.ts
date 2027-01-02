const BUCKET_NAVIGATION_ITEMS = [
  { route: "/browser", label: "Objects" },
  { route: "/buckets", label: "Bucket Settings" },
  { route: "/events", label: "Events" },
  { route: "/lifecycle", label: "Lifecycle" },
  { route: "/replication", label: "Bucket Replication" },
  { route: "/on-demand-migration", label: "On-demand migration" },
] as const

export const BUCKET_WORKSPACE_ROUTES: readonly string[] = BUCKET_NAVIGATION_ITEMS.map((item) => item.route)

export function getBucketEntryRoute(canAccessPath: (path: string) => boolean): string | null {
  return (
    ["/browser", "/buckets", "/events", "/lifecycle", "/on-demand-migration", "/replication"].find(canAccessPath) ??
    null
  )
}

const DIRECTORY_UNSUPPORTED_ROUTES = new Set<string>(["/replication", "/events", "/on-demand-migration"])

type NavigationHints = { navigation?: readonly string[]; allowedActions?: readonly string[] }

export function settingsRouteVisible(hints: NavigationHints, href: string) {
  const route = href.split("?", 1)[0] ?? ""
  if (route === "/buckets") return true
  if (route === "/on-demand-migration")
    return hints.allowedActions?.includes("admin:GetBucketOnDemandMigration") === true
  const entry = {
    "/browser": "OBJECTS",
    "/events": "EVENTS",
    "/lifecycle": "LIFECYCLE",
    "/replication": "REPLICATION",
  }[route]
  return Boolean(entry && hints.navigation?.includes(entry))
}

export function getBucketNavigationItems(
  bucketName: string,
  canAccessPath: (path: string) => boolean,
  options?: { isDirectoryBucket?: boolean },
) {
  if (!bucketName) return []

  const query = new URLSearchParams({ bucket: bucketName }).toString()
  return BUCKET_NAVIGATION_ITEMS.filter(
    (item) =>
      (!options?.isDirectoryBucket || !DIRECTORY_UNSUPPORTED_ROUTES.has(item.route)) &&
      canAccessPath(`${item.route}?${query}`),
  ).map((item) => ({
    ...item,
    href: `${item.route}?${query}`,
  }))
}

export function isBucketNavigationItemActive(route: string, pathname: string): boolean {
  return pathname === route || pathname.startsWith(`${route}/`)
}
