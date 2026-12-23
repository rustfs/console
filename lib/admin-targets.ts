import type { ListAuditTargetsResponse, ListNotificationTargetsResponse } from "./admin-v5-contract"
import type { TargetSummary } from "./event-target-api"

export type TargetMethod = "ListAuditTargets" | "ListNotificationTargets"
type TargetModule =
  | { state: "AVAILABLE"; enabled: boolean }
  | { state: "PERMISSION_DENIED" | "UNAVAILABLE"; enabled?: never }
type TargetList = ListAuditTargetsResponse | ListNotificationTargetsResponse

function moduleState(value: TargetList): TargetModule {
  const state = value?.moduleStatus?.state
  if (state === "AVAILABLE" && typeof value.moduleEnabled === "boolean") return { state, enabled: value.moduleEnabled }
  if ((state === "PERMISSION_DENIED" || state === "UNAVAILABLE") && value.moduleEnabled === undefined) return { state }
  throw new Error("Invalid target module state")
}

// A FULL list describes configuration, not an online ARN candidate or an editable target.
export function targetPage(method: TargetMethod, value: TargetList) {
  const metadata = moduleState(value)
  const audit = method === "ListAuditTargets"
  const items = audit
    ? "auditTargets" in value && value.auditTargets
    : "notificationTargets" in value && value.notificationTargets
  if (!Array.isArray(items)) throw new Error("Invalid target list")

  const names = new Set<string>()
  const rows = items.map((item): TargetSummary => {
    const { name, kind, state, source, enabled, settings, lastError } = item
    const prefix = (audit ? "auditTargets/" : "notificationTargets/") + kind + ":"
    if (
      typeof kind !== "string" ||
      !/^[a-z][a-z0-9_-]*$/.test(kind) ||
      typeof name !== "string" ||
      !name.startsWith(prefix) ||
      names.has(name) ||
      (source !== "CONFIG" && source !== "ENV" && source !== "MIXED") ||
      !settings ||
      typeof settings !== "object" ||
      Array.isArray(settings) ||
      Object.keys(settings).length ||
      (state !== "DISABLED" && state !== "UNKNOWN" && state !== "ERROR") ||
      enabled !== (state === "UNKNOWN") ||
      (lastError !== undefined &&
        (state !== "ERROR" || lastError?.field !== "enabled" || lastError.reason !== "CONFIGURATION_INVALID"))
    )
      throw new Error("Invalid target summary")
    names.add(name)
    const id = name.slice(prefix.length)
    if (!id.trim() || id === "." || id === ".." || /[:\\/\p{Cc}]/u.test(id)) throw new Error("Invalid target ID")
    if (!audit) {
      const arn = "arn" in item && item.arn
      if (
        typeof arn !== "string" ||
        !/^arn:rustfs:sqs:[^:]*:[^:]+:[^:]+$/.test(arn) ||
        !arn.endsWith(":" + id + ":" + kind)
      )
        throw new Error("Mismatched notification target")
    }
    return {
      account_id: id,
      service: kind,
      source: source.toLowerCase(),
      status: state === "ERROR" ? "error" : enabled ? "enable" : "disable",
      health_state: state.toLowerCase(),
      ...(lastError && { health_reason: "configuration_invalid" }),
    }
  })
  return { server: true, rows, metadata, nextPageToken: value.nextPageToken }
}
