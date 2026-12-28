import type { GetApiCapabilitiesResponse } from "./admin-v5-contract"

function uniqueStrings(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.length > 0 && item.trim() === item) &&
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
