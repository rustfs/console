import { resolveAwsEndpoint } from "@/lib/api-prefix"

export interface S3Location {
  s3Uri: string
  arn: string
  url: string
}

export function encodeS3KeyPath(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/")
}

export function resolveS3UrlBase(
  serverHost: string | null | undefined,
  endpoint: string | null | undefined,
  runtimeEndpoint = false,
): string {
  const target = endpoint?.trim()
  if (!target) return ""

  let route: ReturnType<typeof resolveAwsEndpoint>
  try {
    // A malformed Console mount or API prefix suppresses the derived URL instead of corrupting it.
    route = resolveAwsEndpoint(serverHost?.trim() ?? "", target, runtimeEndpoint)
  } catch {
    return ""
  }

  let url: URL
  try {
    url = new URL(route.endpoint.trim())
  } catch {
    return ""
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return ""
  if (url.username || url.password || url.search || url.hash) return ""

  const path = url.pathname.replace(/\/+$/, "")
  return url.origin + route.prefix + path
}

function hasDotPathSegment(key: string): boolean {
  return key.split("/").some((part) => part === "." || part === "..")
}

export function buildS3Location(
  serverHost: string | null | undefined,
  endpoint: string | null | undefined,
  bucket: string,
  key?: string,
  runtimeEndpoint = false,
): S3Location | null {
  if (!bucket || bucket === "." || bucket === "..") return null

  const suffix = key ? `/${key}` : ""
  const base = resolveS3UrlBase(serverHost, endpoint, runtimeEndpoint)
  const resource = key ? `${encodeURIComponent(bucket)}/${encodeS3KeyPath(key)}` : encodeURIComponent(bucket)
  const url = base && !(key && hasDotPathSegment(key)) ? `${base}/${resource}` : ""

  return {
    s3Uri: `s3://${bucket}${suffix}`,
    arn: `arn:aws:s3:::${bucket}${suffix}`,
    url,
  }
}
