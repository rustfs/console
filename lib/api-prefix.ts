const PREFIX_ERROR = "NEXT_PUBLIC_API_PREFIX must be an absolute path with URL-safe segments"
const HOST_PATH_ERROR = "Console server host path must use URL-safe segments"
const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/

export function configuredServerHost(): string {
  return (
    process.env.NEXT_PUBLIC_SERVER_HOST ||
    (process.env.NEXT_PUBLIC_API_BASE_URL ?? "").replace(/\/rustfs\/admin\/v5\/*$/, "")
  )
}

function normalizePath(value: string, errorMessage: string): string {
  const path = value.replace(/\/+$/, "")
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path
      .slice(1)
      .split("/")
      .some((part) => !SAFE_SEGMENT.test(part) || part === "." || part === "..")
  ) {
    throw new Error(errorMessage)
  }
  return path
}

function normalizePrefix(): string {
  const raw = process.env.NEXT_PUBLIC_API_PREFIX
  if (!raw || raw === "/") return ""
  return normalizePath(raw, PREFIX_ERROR)
}

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value)
    return url.protocol === "http:" || url.protocol === "https:" ? url : null
  } catch {
    return null
  }
}

function hostPath(url: URL): string {
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Console server host must not include credentials, query, or fragment")
  }
  const path = url.pathname.replace(/\/+$/, "")
  return path ? normalizePath(path, HOST_PATH_ERROR) : ""
}

function mountPath(path: string, prefix: string): string {
  if (!prefix) return path
  return path === prefix || path.endsWith(prefix) ? path : path + prefix
}

// The effective mount includes every subpath segment shared by the console,
// the reverse proxy and RustFS. It is stripped before signing and prepended
// after signing so both sides see the same service path.
export function getApiPrefix(): string {
  const prefix = normalizePrefix()
  if (!prefix) return ""
  const host = parseHttpUrl(configuredServerHost())
  return host ? mountPath(hostPath(host), prefix) : prefix
}

export function consoleApiBase(serverHost: string): string {
  const url = parseHttpUrl(serverHost)
  if (!url) throw new Error("Console server host must be an absolute HTTP(S) URL")
  return url.origin + mountPath(hostPath(url), normalizePrefix())
}

// The SDK signs the path the upstream receives. Keep the transport prefix
// separate even when the Console host was inferred from a prefixed admin URL.
export function resolveAwsEndpoint(serverHost: string, endpoint: string, runtimeEndpoint = false) {
  // The serving Console publishes complete data and STS URLs, even on a shared origin.
  if (runtimeEndpoint) return { endpoint, prefix: "" }
  const prefix = normalizePrefix()
  if (!prefix) return { endpoint, prefix }

  const consoleUrl = parseHttpUrl(serverHost)
  const target = parseHttpUrl(endpoint)
  if (!consoleUrl || !target || target.origin !== consoleUrl.origin) return { endpoint, prefix: "" }

  const basePath = hostPath(consoleUrl)
  const mount = mountPath(basePath, prefix)
  const targetPath = target.pathname.replace(/\/+$/, "")
  if (targetPath !== "" && targetPath !== basePath && targetPath !== mount) return { endpoint, prefix: "" }
  return { endpoint: target.origin, prefix: mount }
}
