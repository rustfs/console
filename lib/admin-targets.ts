import type {
  ListAuditTargetsResponse,
  ListNotificationTargetsResponse,
  ListTargetSubscriptionsResponse,
  CreateAuditTargetRequest,
  UpdateAuditTargetRequest,
} from "./admin-v5-contract"
import { adminV5 } from "./admin-v5-contract"
import { checkPage, pageQuery, type PageRequest } from "./admin-listings"
import { subscriptionRows, type TargetSummary } from "./event-target-api"
import { validEtag } from "./admin-values"
import { randomUUID } from "./functions"
import { isTargetSecret } from "./target-form"

export const targetMethods = {
  ListAuditTargets: ["CreateAuditTarget", "UpdateAuditTarget", "DeleteAuditTarget"],
  ListNotificationTargets: ["CreateNotificationTarget", "UpdateNotificationTarget", "DeleteNotificationTarget"],
} as const
type TargetWrite = (typeof targetMethods)[keyof typeof targetMethods][number]
type Values = Array<{ key: string; value: string }>
type Dispatch = (method: TargetWrite, input: { id?: string; query: URLSearchParams; body?: string }) => Promise<unknown>
export type TargetChanges = {
  create?: (kind: string, id: string, fields: Values) => Promise<void>
  update?: (row: TargetSummary, fields: Values, enabled?: boolean) => Promise<void>
  remove?: (row: TargetSummary) => Promise<void>
}

export type TargetMethod = "ListAuditTargets" | "ListNotificationTargets"
type TargetModule = { changes?: TargetChanges } & (
  | { state: "AVAILABLE"; enabled: boolean }
  | { state: "PERMISSION_DENIED" | "UNAVAILABLE"; enabled?: never }
)
type TargetList = ListAuditTargetsResponse | ListNotificationTargetsResponse

function moduleState(value: TargetList): TargetModule {
  const state = value?.moduleStatus?.state
  if (state === "AVAILABLE" && typeof value.moduleEnabled === "boolean") return { state, enabled: value.moduleEnabled }
  if ((state === "PERMISSION_DENIED" || state === "UNAVAILABLE") && value.moduleEnabled === undefined) return { state }
  throw new Error("Invalid target module state")
}

// FULL contains no reusable settings. Only a revision from the selected page can back a conditional write.
export function targetPage(
  method: TargetMethod,
  value: TargetList,
  writes?: { available: (name: TargetWrite) => boolean; send: Dispatch },
) {
  const metadata = moduleState(value)
  const audit = method === "ListAuditTargets"
  const items = audit
    ? "auditTargets" in value && value.auditTargets
    : "notificationTargets" in value && value.notificationTargets
  if (!Array.isArray(items)) throw new Error("Invalid target list")

  const names = new Set<string>()
  const rows = items.map((item) => {
    const summary = targetSummary(audit, item)
    if (names.has(item.name)) throw new Error("Duplicate target")
    names.add(item.name)
    return summary
  })
  if (writes && metadata.enabled && !value.moduleStatus?.stale && targetMethods[method].some(writes.available)) {
    metadata.changes = targetChanges(method, rows, writes.available, writes.send)
  }
  return { server: true, rows, metadata, nextPageToken: value.nextPageToken }
}

type Item =
  | ListAuditTargetsResponse["auditTargets"][number]
  | ListNotificationTargetsResponse["notificationTargets"][number]
function checkTargetId(id: string) {
  if (!id.trim() || id === "." || id === ".." || /[:\\/\p{Cc}]/u.test(id)) throw new Error("Invalid target ID")
}

function targetSummary(audit: boolean, item: Item): TargetSummary {
  const { name, kind, state, source, enabled, settings, lastError } = item
  const prefix = (audit ? "auditTargets/" : "notificationTargets/") + kind + ":"
  if (
    typeof kind !== "string" ||
    !/^[a-z][a-z0-9_-]*$/.test(kind) ||
    typeof name !== "string" ||
    !name.startsWith(prefix) ||
    (item.etag !== undefined && !validEtag(item.etag)) ||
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
  const id = name.slice(prefix.length)
  checkTargetId(id)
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
    ...(item.etag && { etag: item.etag }),
    service: kind,
    source: source.toLowerCase(),
    status: state === "ERROR" ? "error" : enabled ? "enable" : "disable",
    health_state: state.toLowerCase(),
    ...(lastError && { health_reason: "configuration_invalid" }),
  }
}

function splitFields(fields: Values) {
  const credentials: Values = []
  const settings: Record<string, string> = {}
  const seen = new Set<string>()
  for (const field of fields) {
    const { key, value } = field
    if (
      !/^[a-z][a-z0-9_]*$/.test(key) ||
      key === "enable" ||
      seen.has(key) ||
      typeof value !== "string" ||
      value === "***redacted***"
    )
      throw new Error("Invalid target field")
    seen.add(key)
    if (isTargetSecret(key)) credentials.push({ key, value })
    else settings[key] = value
  }
  return { settings, credentials }
}

function targetChanges(
  method: TargetMethod,
  rows: TargetSummary[],
  available: (name: TargetWrite) => boolean,
  send: Dispatch,
): TargetChanges {
  const [create, update, remove] = targetMethods[method]
  const audit = method === "ListAuditTargets"
  const prefix = audit ? "auditTargets/" : "notificationTargets/"
  function selected(row: TargetSummary) {
    if (!rows.includes(row) || row.source !== "config" || !validEtag(row.etag))
      throw new Error("Missing target revision")
    return { id: row.service + ":" + row.account_id, etag: row.etag }
  }
  function confirm(value: unknown, id: string, enabled: boolean) {
    const item = value as Item
    const row = targetSummary(audit, item)
    if (
      item.name !== prefix + id ||
      row.source !== "config" ||
      !row.etag ||
      item.enabled !== enabled ||
      item.state === "ERROR"
    )
      throw new Error("Unexpected target response")
  }
  const changes: TargetChanges = {}
  if (available(create))
    changes.create = async (kind, id, fields) => {
      if (!/^[a-z][a-z0-9_-]*$/.test(kind) || !/^[A-Za-z0-9_]+$/.test(id) || id === "_" || !fields.length)
        throw new Error("Invalid target")
      const targetId = kind + ":" + id.toLowerCase()
      const { settings, credentials } = splitFields(fields)
      const body: CreateAuditTargetRequest = { kind, settings, ...(credentials.length && { credentials }) }
      const query = new URLSearchParams({ targetId, requestId: randomUUID() })
      confirm(await send(create, { query, body: JSON.stringify(body) }), targetId, true)
    }
  if (available(update))
    changes.update = async (row, fields, enabled) => {
      const { id, etag } = selected(row)
      const { settings, credentials } = splitFields(fields)
      const selectedFields = {
        ...(Object.keys(settings).length && { settings }),
        ...(credentials.length && { credentials }),
        ...(enabled !== undefined && { enabled }),
      }
      const updateMask = Object.keys(selectedFields).join(",")
      if (!updateMask) throw new Error("Missing target changes")
      const body: UpdateAuditTargetRequest = { name: prefix + id, etag, ...selectedFields }
      const query = new URLSearchParams({ updateMask, requestId: randomUUID() })
      confirm(await send(update, { id, query, body: JSON.stringify(body) }), id, enabled ?? row.status === "enable")
    }
  if (available(remove))
    changes.remove = async (row) => {
      const { id, etag } = selected(row)
      const value = await send(remove, { id, query: new URLSearchParams({ etag, requestId: randomUUID() }) })
      if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length)
        throw new Error("Unexpected target deletion response")
    }
  return changes
}

export function targetSubscriptions(
  supports: (method: "ListTargetSubscriptions") => Promise<boolean>,
  send: (
    route: typeof adminV5.ListTargetSubscriptions,
    options: { id: string; query: URLSearchParams; scope: AbortSignal },
  ) => Promise<unknown>,
  session: AbortSignal,
) {
  return (service: string, target: string) => {
    // A cursor, including a return to page one, belongs to this target and protocol.
    let started = false
    return async (query: PageRequest, request: AbortSignal) => {
      const scope = AbortSignal.any([session, request])
      scope.throwIfAborted()
      const available = await supports("ListTargetSubscriptions")
      scope.throwIfAborted()
      if (!available) {
        if (started || query.pageToken !== undefined) throw new Error("Subscription capability changed")
        return undefined
      }
      if (!/^[a-z][a-z0-9_-]*$/.test(service)) throw new Error("Invalid target service")
      checkTargetId(target)
      const id = service + ":" + target
      started = true
      const value = (await send(adminV5.ListTargetSubscriptions, {
        id,
        query: pageQuery(query),
        scope,
      })) as ListTargetSubscriptionsResponse
      const rows = subscriptionRows(value?.subscriptions, id)
      checkPage(query, rows.length, value.nextPageToken)
      return { server: true, rows, nextPageToken: value.nextPageToken }
    }
  }
}
