import type { GetApiCapabilitiesResponse } from "./admin-v5-contract"
import { getXmlErrorCode } from "./error-handler"

// RustFS 1.1.0 answers the signed discovery GET with this XML error, optionally including a message.
export async function isLegacyAdminDiscovery(response: Response, url: string) {
  if (
    response.status !== 501 ||
    response.redirected ||
    (response.url && response.url !== url) ||
    !/^(?:application|text)\/xml(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")
  )
    return false
  const xml = await response.text()
  return (
    /^\s*(?:<\?xml[^>]*\?>\s*)?<Error>\s*<Code>[^<]+<\/Code>\s*(?:<Message>[^<]*<\/Message>\s*)?<\/Error>\s*$/.test(
      xml,
    ) && getXmlErrorCode(xml) === "NotImplemented"
  )
}

function uniqueStrings(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.length > 0) &&
    new Set(value).size === value.length
  )
}

export function readCapabilities(value: GetApiCapabilitiesResponse) {
  const views = value?.supportedViews === undefined ? [] : value.supportedViews
  if (
    value?.name !== "apiCapabilities" ||
    value.apiVersion !== "v5" ||
    !uniqueStrings(value.methods) ||
    (value.features !== undefined && !uniqueStrings(value.features)) ||
    !Array.isArray(views) ||
    !views.every((item) => typeof item?.method === "string" && uniqueStrings(item.views)) ||
    !uniqueStrings(views.map((item) => item.method))
  )
    throw new Error("Invalid Admin API capabilities")
  return value
}
