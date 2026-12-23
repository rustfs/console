import type { GetBucketNotificationsResponse, ListNotificationTargetsResponse } from "./admin-v5-contract"
import { sectionState } from "./admin-values"
import { checkPage } from "./admin-listings"
import type { NotificationItem } from "./events"

type Snapshot = GetBucketNotificationsResponse
type Choice = Pick<ListNotificationTargetsResponse["notificationTargets"][number], "name" | "arn">

function rules(items: Snapshot["subscriptions"]) {
  if (!Array.isArray(items)) throw new Error("Missing subscriptions")
  const ids = new Set<string>()
  return items.map(({ ruleId, rule, readOnly }): NotificationItem => {
    // Queue, topic and function rules may all point to the same RustFS SQS ARN.
    const { kind, target, events, prefix, suffix } = rule
    if (
      readOnly !== true ||
      typeof ruleId !== "string" ||
      !ruleId.trim() ||
      ids.has(ruleId) ||
      !["QUEUE", "TOPIC", "LAMBDA"].includes(kind) ||
      typeof target !== "string" ||
      !target.trim() ||
      !Array.isArray(events) ||
      !events.length ||
      events.some((event) => typeof event !== "string" || !event.trim()) ||
      (prefix !== undefined && typeof prefix !== "string") ||
      (suffix !== undefined && typeof suffix !== "string")
    )
      throw new Error("Invalid read-only subscription")
    ids.add(ruleId)
    return {
      id: ruleId,
      sourceId: ruleId,
      type: kind === "QUEUE" ? "SQS" : kind === "TOPIC" ? "SNS" : "Lambda",
      arn: target,
      events,
      prefix,
      suffix,
    }
  })
}

export function notificationTargets(items: Choice[] | undefined, nextPageToken?: string, pageToken?: string) {
  if (!Array.isArray(items)) throw new Error("Missing notification targets")
  checkPage({ pageSize: 50, pageToken }, items.length, nextPageToken)
  const names = new Set<string>()
  const rows = items.map(({ name, arn }) => {
    const match = typeof name === "string" && /^notificationTargets\/([a-z][a-z0-9_-]*):([^:/\\\p{Cc}]+)$/u.exec(name)
    if (
      !match ||
      !match[2].trim() ||
      names.has(name) ||
      typeof arn !== "string" ||
      !/^arn:rustfs:sqs:[^:]*:[^:]+:[^:]+$/.test(arn) ||
      !arn.endsWith(":" + match[2] + ":" + match[1])
    )
      throw new Error("Invalid notification destination")
    names.add(name)
    return { name, arn }
  })
  return { rows, nextPageToken }
}

// Decode the two optional grants independently. A broken module or target list cannot hide granted rules.
function section<T>(status: Snapshot["module"], read: () => T) {
  try {
    const state = sectionState(status)
    if (status.stale) throw new Error("Stale notification section")
    return { state, data: state === "AVAILABLE" ? read() : undefined }
  } catch {
    return { state: "UNAVAILABLE" as const, data: undefined }
  }
}

export function bucketNotifications(bucket: string, value: Snapshot) {
  if (value?.name !== "buckets/" + bucket + "/notifications" || value.rules?.canEdit !== false || value.rules.stale)
    throw new Error("Invalid notification snapshot")
  const state = sectionState(value.rules)
  const data = state === "AVAILABLE" ? rules(value.subscriptions) : undefined
  const notify = section(value.module, () => {
    if (typeof value.notifyEnabled !== "boolean") throw new Error("Missing notify status")
    return value.notifyEnabled
  })
  const targets = section(value.targets, () => {
    if (!value.targetChoices?.every((choice) => typeof choice.selectable === "boolean"))
      throw new Error("Invalid notification choices")
    return notificationTargets(value.targetChoices, value.nextTargetPageToken)
  })
  return { rules: { state, data }, module: notify, targets }
}
