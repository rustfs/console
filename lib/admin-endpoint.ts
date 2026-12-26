/** Keep an installation's reverse-proxy prefix while selecting an admin API route. */
export function adminEndpoint(apiBase: string, path: string): string {
  const url = new URL(apiBase)
  const base = url.pathname.replace(/\/$/, "")
  const admin = /^(.*\/rustfs\/admin)\/v[34]$/.exec(base)?.[1] ?? "/rustfs/admin"
  const suffix = path.startsWith("/rustfs/admin") ? path.slice("/rustfs/admin".length) : path
  const target = new URL(suffix.startsWith("/") ? suffix : `/${suffix}`, url.origin)
  url.pathname = `${admin}${target.pathname}`
  url.search = target.search
  url.hash = ""
  return url.toString()
}
