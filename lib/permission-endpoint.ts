/** Keep the configured management origin and proxy prefix when selecting another Admin version. */
export function adminEndpoint(apiBase: string, path: string): string {
  const url = new URL(apiBase)
  const legacy = /\/rustfs\/admin\/v3\/?$/
  if (
    path.startsWith("/rustfs/admin/v5/") &&
    (!["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      /[?#]/.test(url.href) ||
      !legacy.test(url.pathname))
  )
    throw new Error("Invalid management endpoint")
  const prefix = legacy.test(url.pathname) ? url.pathname.replace(legacy, "") : ""
  return url.origin + prefix + path
}

export function permissionEndpoint(apiBase: string): string {
  return adminEndpoint(apiBase, "/rustfs/admin/v4/account/permissions")
}
