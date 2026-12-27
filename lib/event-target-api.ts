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
