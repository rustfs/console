export function isAdminV5Path(path: string): boolean {
  return path.startsWith("/rustfs/admin/v5/") || path.startsWith("/rustfs/admin/media/v5/")
}

export function isConsolePath(path: string): boolean {
  return /^\/rustfs\/admin\/console(?:Kv|Vectors|Tables)\/[^/?#]/.test(path)
}

/** Keep an installation's reverse-proxy prefix while selecting an admin API route. */
export function adminEndpoint(apiBase: string, path: string): string {
  const url = new URL(apiBase)
  const base = url.pathname.replace(/\/$/, "")
  const suffix = "/rustfs/admin/v5"
  if (
    (!isAdminV5Path(path) && !isConsolePath(path) && path !== "/rustfs/admin/consoleSessions") ||
    /[\u0000-\u001f\u007f\\#]/.test(path) ||
    /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(path.split("?")[0]) ||
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    /[?#]/.test(url.href) ||
    !base.endsWith(suffix)
  )
    throw new Error("Invalid management endpoint")
  return url.origin + base.slice(0, -suffix.length) + path
}
