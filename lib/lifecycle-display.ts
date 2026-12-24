export interface LifecycleRule {
  ruleHandle?: string
  ID?: string
  Status?: string
  hourlyHours?: number
  Filter?: {
    Prefix?: string
    Tag?: { Key?: string; Value?: string }
    And?: { Prefix?: string; Tags?: Array<{ Key?: string; Value?: string }> }
  }
  Expiration?: {
    Days?: number
    Date?: string | Date
    ExpiredObjectDeleteMarker?: boolean
  }
  NoncurrentVersionExpiration?: {
    NoncurrentDays?: number
    NewerNoncurrentVersions?: number
  }
  Transitions?: Array<{ Days?: number; Date?: string | Date; StorageClass?: string }>
  NoncurrentVersionTransitions?: Array<{ NoncurrentDays?: number; StorageClass?: string }>
  AbortIncompleteMultipartUpload?: {
    DaysAfterInitiation?: number
  }
  DelMarkerExpiration?: {
    Days?: number
  }
}

export interface LifecycleAction {
  type: "Expire" | "Transition" | "Abort Incomplete Multipart Upload"
  version: "Current Version" | "Non-current Version" | "Multipart Upload" | "Delete Marker"
  days?: number
  hours?: number
  date?: string | Date
  tier?: string
  deleteMarker?: boolean
  newerNoncurrentVersions?: number
}

function hasExpirationAction(expiration?: LifecycleRule["Expiration"]) {
  return (
    expiration?.Days !== undefined ||
    expiration?.Date !== undefined ||
    expiration?.ExpiredObjectDeleteMarker !== undefined
  )
}

function hasNoncurrentExpirationAction(expiration?: LifecycleRule["NoncurrentVersionExpiration"]) {
  return (
    expiration?.NoncurrentDays !== undefined ||
    (expiration?.NewerNoncurrentVersions !== undefined && expiration.NewerNoncurrentVersions > 0)
  )
}

export function getLifecycleActions(rule: LifecycleRule): LifecycleAction[] {
  if (rule.hourlyHours !== undefined) {
    return [{ type: "Expire", version: "Current Version", hours: rule.hourlyHours }]
  }
  const actions: LifecycleAction[] = []
  if (hasExpirationAction(rule.Expiration)) {
    actions.push({
      type: "Expire",
      version: "Current Version",
      days: rule.Expiration?.Days,
      date: rule.Expiration?.Date,
      deleteMarker: rule.Expiration?.ExpiredObjectDeleteMarker,
    })
  }
  if (hasNoncurrentExpirationAction(rule.NoncurrentVersionExpiration)) {
    actions.push({
      type: "Expire",
      version: "Non-current Version",
      days: rule.NoncurrentVersionExpiration?.NoncurrentDays,
      newerNoncurrentVersions: rule.NoncurrentVersionExpiration?.NewerNoncurrentVersions,
    })
  }
  for (const transition of rule.Transitions ?? []) {
    if (transition.Days === undefined && transition.Date === undefined && transition.StorageClass === undefined)
      continue
    actions.push({
      type: "Transition",
      version: "Current Version",
      days: transition.Days,
      date: transition.Date,
      tier: transition.StorageClass,
    })
  }
  for (const transition of rule.NoncurrentVersionTransitions ?? []) {
    if (transition.NoncurrentDays === undefined && transition.StorageClass === undefined) continue
    actions.push({
      type: "Transition",
      version: "Non-current Version",
      days: transition.NoncurrentDays,
      tier: transition.StorageClass,
    })
  }
  if (rule.AbortIncompleteMultipartUpload?.DaysAfterInitiation !== undefined) {
    actions.push({
      type: "Abort Incomplete Multipart Upload",
      version: "Multipart Upload",
      days: rule.AbortIncompleteMultipartUpload.DaysAfterInitiation,
    })
  }
  if (rule.DelMarkerExpiration?.Days !== undefined) {
    actions.push({
      type: "Expire",
      version: "Delete Marker",
      days: rule.DelMarkerExpiration.Days,
      deleteMarker: true,
    })
  }
  return actions
}

export function lifecycleRowKey(rule: LifecycleRule) {
  return `${rule.hourlyHours === undefined ? "standard" : "hourly"}:${rule.ID || rule.ruleHandle || JSON.stringify(rule)}`
}
