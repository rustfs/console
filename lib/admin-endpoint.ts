export function isAdminV5Path(path: string): boolean {
  return path.startsWith("/rustfs/admin/v5/") || path.startsWith("/rustfs/admin/media/v5/")
}

/** Keep an installation's reverse-proxy prefix while selecting an admin API route. */
export function adminEndpoint(apiBase: string, path: string): string {
  const url = new URL(apiBase)
  const base = url.pathname.replace(/\/$/, "")
  const suffix = "/rustfs/admin/v5"
  if (
    !isAdminV5Path(path) ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    /[?#]/.test(url.href) ||
    !base.endsWith(suffix)
  )
    throw new Error("Invalid management endpoint")
  return url.origin + base.slice(0, -suffix.length) + path
}
