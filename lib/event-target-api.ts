export type TargetSummary = {
  account_id: string
  service: string
  etag?: string
  status: string
  source?: string
  health_state?: string
  health_reason?: string
}

export function filterTargets(rows: TargetSummary[], search: string) {
  const term = search.trim().toLowerCase()
  if (!term) return rows
  return rows.filter((row) =>
    [row.account_id, row.service, row.source].some((value) => value?.toLowerCase().includes(term)),
  )
}

export function buildEventTargetSubscriptionsPath(service: string, targetName: string) {
  return `/target/${encodeURIComponent(`notify_${service}`)}/${encodeURIComponent(targetName)}/subscriptions`
}

export interface TargetSubscription {
  name?: string
  bucket: string
  id?: string
  events: string[]
  prefix?: string
  suffix?: string
}

export function subscriptionRows(value: unknown, target?: string): TargetSubscription[] {
  if (!Array.isArray(value)) throw new Error("Invalid subscriptions")
  const names = new Set<string>()
  const prefix = `notificationTargets/${target}/subscriptions/`
  for (const row of value) {
    if (
      typeof row?.bucket !== "string" ||
      !row.bucket ||
      !Array.isArray(row.events) ||
      row.events.some((event: unknown) => typeof event !== "string" || !event) ||
      [row.id, row.prefix, row.suffix].some((field) => field !== undefined && typeof field !== "string")
    )
      throw new Error("Invalid subscription")
    if (target !== undefined) {
      if (
        typeof row.name !== "string" ||
        !row.name.startsWith(prefix) ||
        !/^[0-9a-f]{64}$/.test(row.name.slice(prefix.length)) ||
        names.has(row.name) ||
        Object.keys(row).length !== 3 ||
        !row.events.length
      )
        throw new Error("Invalid target subscription")
      names.add(row.name)
    }
  }
  return value
}
