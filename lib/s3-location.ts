export interface S3Location {
  s3Uri: string
  arn: string
  url: string
}

export function encodeS3KeyPath(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/")
}

export function buildS3Location(endpoint: string | null | undefined, bucket: string, key?: string): S3Location | null {
  if (!bucket) return null

  const suffix = key ? `/${key}` : ""
  const base = (endpoint ?? "").trim().replace(/\/+$/, "")
  const resource = key ? `${encodeURIComponent(bucket)}/${encodeS3KeyPath(key)}` : encodeURIComponent(bucket)

  return {
    s3Uri: `s3://${bucket}${suffix}`,
    arn: `arn:aws:s3:::${bucket}${suffix}`,
    url: base ? `${base}/${resource}` : "",
  }
}
