export interface S3Location {
  s3Uri: string
  arn: string
  url: string
}

export function encodeS3KeyPath(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/")
}

export function resolveS3UrlBase(endpoint: string): string {
  const base = endpoint.trim().replace(/\/+$/, "")
  if (!base) return ""

  let url: URL
  try {
    url = new URL(base)
  } catch {
    return base
  }

  const path = url.pathname.replace(/\/+$/, "")
  const prefix = (process.env.NEXT_PUBLIC_API_PREFIX || "").replace(/\/+$/, "")
  const prefixed = prefix && path !== prefix && !path.startsWith(`${prefix}/`) ? `${prefix}${path}` : path
  return url.origin + prefixed
}

function hasDotPathSegment(key: string): boolean {
  return key.split("/").some((part) => part === "." || part === "..")
}

export function buildS3Location(endpoint: string | null | undefined, bucket: string, key?: string): S3Location | null {
  if (!bucket || bucket === "." || bucket === "..") return null

  const suffix = key ? `/${key}` : ""
  const base = resolveS3UrlBase(endpoint ?? "")
  const resource = key ? `${encodeURIComponent(bucket)}/${encodeS3KeyPath(key)}` : encodeURIComponent(bucket)
  const url = base && !(key && hasDotPathSegment(key)) ? `${base}/${resource}` : ""

  return {
    s3Uri: `s3://${bucket}${suffix}`,
    arn: `arn:aws:s3:::${bucket}${suffix}`,
    url,
  }
}
