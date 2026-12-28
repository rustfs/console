export function isAdminV5Path(path: string): boolean {
  return path.startsWith("/rustfs/admin/v5/") || path.startsWith("/rustfs/admin/media/v5/")
}

/** Keep an installation's reverse-proxy prefix while selecting an admin API route. */
export function adminEndpoint(apiBase: string, path: string): string {
  const url = new URL(apiBase)
  const base = url.pathname.replace(/\/$/, "")
  if (
    isAdminV5Path(path) &&
    (!["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      /[?#]/.test(url.href) ||
      !base.endsWith("/rustfs/admin/v3"))
  )
    throw new Error("Invalid management endpoint")
  const admin = /^(.*\/rustfs\/admin)\/v[34]$/.exec(base)?.[1] ?? "/rustfs/admin"
  const suffix = path.startsWith("/rustfs/admin") ? path.slice("/rustfs/admin".length) : path
  // V5 callers expand route templates after selecting the management endpoint.
  return url.origin + admin + (suffix.startsWith("/") ? suffix : `/${suffix}`)
}
