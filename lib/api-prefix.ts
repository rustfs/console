export function configuredServerHost(): string {
  return (
    process.env.NEXT_PUBLIC_SERVER_HOST ||
    (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(/\/rustfs\/admin\/v3\/*$/, "")
  )
}

// Only plain path segments are shared by the browser, the proxy and RustFS.
export function getApiPrefix(): string {
  const raw = process.env.NEXT_PUBLIC_API_PREFIX
  if (!raw || raw === "/") return ""
  const prefix = raw.replace(/\/+$/, "")
  if (
    !prefix.startsWith("/") ||
    prefix
      .slice(1)
      .split("/")
      .some((part) => !/^[A-Za-z0-9._~-]+$/.test(part) || part === "." || part === "..")
  ) {
    throw new Error("NEXT_PUBLIC_API_PREFIX must be an absolute path with URL-safe segments")
  }
  // An explicit admin URL can include an outer mount. Strip that same
  // complete path for admin signing and SDK requests.
  const host = configuredServerHost()
  const mount = host ? new URL(host).pathname.replace(/\/+$/, "") : ""
  return mount.endsWith(prefix) ? mount : prefix
}

export function consoleApiBase(serverHost: string): string {
  const url = new URL(serverHost)
  const prefix = getApiPrefix()
  const path = url.pathname.replace(/\/+$/, "")
  url.pathname = path.endsWith(prefix) ? path : path + prefix
  return url.origin + url.pathname.replace(/\/$/, "")
}

// The SDK signs the path the upstream receives. Keep the transport prefix
// separate even when the Console host was inferred from a prefixed admin URL.
export function resolveAwsEndpoint(serverHost: string, endpoint: string) {
  const prefix = getApiPrefix()
  if (!prefix) return { endpoint, prefix }

  const consoleUrl = new URL(serverHost)
  const target = new URL(endpoint)
  const path = target.pathname.replace(/\/+$/, "")
  const base = consoleUrl.pathname.replace(/\/+$/, "")
  if (target.origin !== consoleUrl.origin || (path !== base && path !== prefix && path !== "")) {
    return { endpoint, prefix: "" }
  }
  if (path.endsWith(prefix)) return { endpoint: target.origin, prefix: path }
  return { endpoint, prefix }
}
