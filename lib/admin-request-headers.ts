import forge from "node-forge"

/** V5 mutations sign the exact payload, including an empty POST or DELETE. */
export function adminRequestHeaders(method: string, body?: string): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" }
  if (body !== undefined) headers["Content-Type"] = "application/json"
  if (method !== "GET")
    headers["X-Amz-Content-Sha256"] = forge.md.sha256
      .create()
      .update(body ?? "", "utf8")
      .digest()
      .toHex()
  return headers
}
