import type { LifecycleRule } from "./lifecycle-display"

export interface LifecycleFilterTag {
  key: string
  value: string
}

export type BucketVersioningMode = "unversioned" | "enabled" | "suspended"

export const MAX_LIFECYCLE_RULES = 1000

export function getBucketVersioningMode(status?: string): BucketVersioningMode {
  if (status === "Enabled") return "enabled"
  if (status === "Suspended") return "suspended"
  return "unversioned"
}

export function findIncompleteLifecycleTag(tags: LifecycleFilterTag[]): number {
  return tags.findIndex((tag) => Boolean(tag.key.trim()) !== Boolean(tag.value.trim()))
}

export function hasCompleteLifecycleTags(tags: LifecycleFilterTag[]): boolean {
  return tags.some((tag) => Boolean(tag.key.trim()) && Boolean(tag.value.trim()))
}

type LifecycleFilter = NonNullable<LifecycleRule["Filter"]>

export function buildLifecycleFilter(prefix: string, tags: LifecycleFilterTag[]): LifecycleFilter {
  const validTags = tags.filter((tag) => tag.key.trim() && tag.value.trim())
  if (!prefix && validTags.length === 0) return { Prefix: "" }

  const [firstTag] = validTags
  if (firstTag && validTags.length === 1 && !prefix) {
    return { Tag: { Key: firstTag.key, Value: firstTag.value } }
  }

  if (validTags.length > 0) {
    return {
      And: {
        Tags: validTags.map((tag) => ({ Key: tag.key, Value: tag.value })),
        ...(prefix ? { Prefix: prefix } : {}),
      },
    }
  }

  return { Prefix: prefix }
}

export function isValidLifecycleDays(params: {
  tab: "expire" | "transition" | "abort-mpu"
  versionType: string
  days: number | ""
  expiredDeleteMark: boolean
}): boolean {
  const { tab, versionType, days, expiredDeleteMark } = params
  if (tab === "transition") {
    return typeof days === "number" && Number.isInteger(days) && days >= 0
  }
  if (tab === "expire" && versionType === "current" && expiredDeleteMark && (days === "" || days === 0)) {
    return true
  }
  return typeof days === "number" && Number.isInteger(days) && days >= 1
}

export function buildCurrentVersionExpirationRules(
  baseId: string,
  days: number,
  filter: LifecycleFilter,
  cleanupExpiredDeleteMarkers: boolean,
): LifecycleRule[] {
  const rules: LifecycleRule[] = []

  if (days >= 1) {
    rules.push({
      ID: `${baseId}-expiration`,
      Status: "Enabled",
      Filter: filter,
      Expiration: { Days: days },
    })
  }

  if (cleanupExpiredDeleteMarkers) {
    rules.push({
      ID: `${baseId}-delete-marker`,
      Status: "Enabled",
      Filter: filter,
      Expiration: { ExpiredObjectDeleteMarker: true },
    })
  }

  return rules
}

export function buildNoncurrentVersionExpirationRule(
  id: string,
  days: number,
  filter: LifecycleFilter,
  cleanupExpiredDeleteMarkers: boolean,
): LifecycleRule {
  return {
    ID: id,
    Status: "Enabled",
    Filter: filter,
    NoncurrentVersionExpiration: { NoncurrentDays: days },
    ...(cleanupExpiredDeleteMarkers ? { Expiration: { ExpiredObjectDeleteMarker: true } } : {}),
  }
}
