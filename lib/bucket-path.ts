/**
 * Builds the bucket/object path for Next.js navigation (Link, router.push).
 * Returns path WITHOUT basePath - Next.js automatically prepends basePath.
 */
export function buildBucketPath(bucketName: string, path?: string | string[]): string {
  if (!bucketName) {
    return "/browser"
  }

  const params = new URLSearchParams({ bucket: bucketName })
  const pathStr = Array.isArray(path) ? path.join("/") : (path ?? "")
  if (pathStr !== "") {
    const normalizedPath = pathStr.endsWith("/") ? pathStr : `${pathStr}/`
    params.set("key", normalizedPath)
  }

  return `/browser?${params.toString()}`
}

// Object keys are opaque. URLSearchParams encodes them once, including literal
// percent signs, leading spaces and consecutive slashes.
export function buildLocationPath(bucket: string, key: string, exact = false) {
  const params = new URLSearchParams({ bucket })
  if (key) params.set("key", key)
  if (exact && key.endsWith("/")) params.set("exact", "true")
  return `/browser?${params}`
}
