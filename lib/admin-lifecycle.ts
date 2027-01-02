import type { GetBucketLifecycleResponse, ListTiersResponse } from "./admin-v5-contract"
import { validEtag } from "./admin-values"
import { parseHourlyLifecycle } from "./hourly-lifecycle"
import type { LifecycleRule } from "./lifecycle-display"

type Sections = GetBucketLifecycleResponse["sections"]
type StandardRule = NonNullable<GetBucketLifecycleResponse["standardRules"]>[number]
type TierChoice = ListTiersResponse["tiers"][number]

export function newStandardAdminRule({
  ID,
  Filter,
  Expiration,
  NoncurrentVersionExpiration,
  Transitions,
  NoncurrentVersionTransitions,
  AbortIncompleteMultipartUpload,
}: LifecycleRule): StandardRule {
  const tag = ({ Key, Value }: { Key?: string; Value?: string }) => ({ key: Key, value: Value })
  return {
    id: ID,
    status: "Enabled",
    filter: Filter && {
      prefix: Filter.Prefix,
      tag: Filter.Tag && tag(Filter.Tag),
      and: Filter.And && { prefix: Filter.And.Prefix, tags: Filter.And.Tags?.map(tag) },
    },
    expiration: Expiration && {
      days: Expiration.Days,
      expiredObjectDeleteMarker: Expiration.ExpiredObjectDeleteMarker,
    },
    noncurrentVersionExpiration: NoncurrentVersionExpiration && {
      noncurrentDays: NoncurrentVersionExpiration.NoncurrentDays,
    },
    transitions: Transitions?.map(({ Days, StorageClass }) => ({ days: Days, storageClass: StorageClass })),
    noncurrentVersionTransitions: NoncurrentVersionTransitions?.map(({ NoncurrentDays, StorageClass }) => ({
      noncurrentDays: NoncurrentDays,
      storageClass: StorageClass,
    })),
    ...(AbortIncompleteMultipartUpload && {
      abortIncompleteMultipartUpload: {
        daysAfterInitiation: AbortIncompleteMultipartUpload.DaysAfterInitiation,
      },
    }),
  }
}

const states = new Set(["AVAILABLE", "NOT_CONFIGURED", "PERMISSION_DENIED", "UNAVAILABLE", "UNSUPPORTED"])

function tierChoices(value: TierChoice[] | undefined) {
  if (
    !Array.isArray(value) ||
    !value.every(
      (tier) => typeof tier?.name === "string" && tier.name && typeof tier.provider === "string" && tier.provider,
    ) ||
    new Set(value.map(({ name }) => name)).size !== value.length
  )
    throw new Error("Invalid tier choices")
  return value
}

export function tierChoicePage(value: ListTiersResponse) {
  return { tiers: tierChoices(value?.tiers), nextPageToken: token(value?.nextPageToken) }
}

function token(value?: string) {
  if (value !== undefined && (typeof value !== "string" || !value || value.length > 16 * 1024))
    throw new Error("Invalid tier page token")
  return value
}

function verifySection(section: Sections[keyof Sections], etag: boolean) {
  if (!section || !states.has(section.state)) throw new Error("Invalid lifecycle section")
  const readable = section.state === "AVAILABLE" || section.state === "NOT_CONFIGURED"
  if (readable && etag ? !validEtag(section.etag) : section.etag !== undefined)
    throw new Error("Invalid lifecycle revision")
  return readable
}

function standardRule(rule: StandardRule) {
  if (!rule || typeof rule.status !== "string" || (rule.id !== undefined && typeof rule.id !== "string"))
    throw new Error("Invalid lifecycle rule")
  const { filter, expiration, noncurrentVersionExpiration, abortIncompleteMultipartUpload, delMarkerExpiration } = rule
  const tag = (value: { key?: string; value?: string }) => ({ Key: value.key, Value: value.value })
  const size = (value?: string) => {
    if (value === undefined) return undefined
    if (typeof value !== "string" || !/^-?\d+$/.test(value)) throw new Error("Invalid lifecycle size")
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) ? parsed : value
  }
  return {
    ID: rule.id,
    ruleHandle: rule.ruleHandle,
    Status: rule.status,
    Prefix: rule.prefix,
    Filter: filter && {
      Prefix: filter.prefix,
      Tag: filter.tag && tag(filter.tag),
      And: filter.and && {
        Prefix: filter.and.prefix,
        Tags: filter.and.tags?.map(tag),
        ObjectSizeGreaterThan: size(filter.and.objectSizeGreaterThan),
        ObjectSizeLessThan: size(filter.and.objectSizeLessThan),
      },
      ObjectSizeGreaterThan: size(filter.objectSizeGreaterThan),
      ObjectSizeLessThan: size(filter.objectSizeLessThan),
    },
    Expiration: expiration && {
      Days: expiration.days,
      Date: expiration.date,
      ExpiredObjectAllVersions: expiration.expiredObjectAllVersions,
      ExpiredObjectDeleteMarker: expiration.expiredObjectDeleteMarker,
    },
    NoncurrentVersionExpiration: noncurrentVersionExpiration && {
      NoncurrentDays: noncurrentVersionExpiration.noncurrentDays,
      NewerNoncurrentVersions: noncurrentVersionExpiration.newerNoncurrentVersions,
    },
    Transitions: rule.transitions?.map((value) => ({
      Date: value.date,
      Days: value.days,
      StorageClass: value.storageClass,
    })),
    NoncurrentVersionTransitions: rule.noncurrentVersionTransitions?.map((value) => ({
      NoncurrentDays: value.noncurrentDays,
      NewerNoncurrentVersions: value.newerNoncurrentVersions,
      StorageClass: value.storageClass,
    })),
    AbortIncompleteMultipartUpload: abortIncompleteMultipartUpload && {
      DaysAfterInitiation: abortIncompleteMultipartUpload.daysAfterInitiation,
    },
    DelMarkerExpiration: delMarkerExpiration && { Days: delMarkerExpiration.days },
  }
}

export function bucketLifecycle(bucket: string, value: GetBucketLifecycleResponse) {
  if (value?.name !== `buckets/${bucket}/lifecycle` || !value.sections) throw new Error("Invalid bucket lifecycle")
  const { sections } = value
  verifySection(sections.standard, true)
  const hourlyReadable = verifySection(sections.hourly, true)
  verifySection(sections.versioning, true)
  verifySection(sections.tiers, false)

  const v = sections.versioning.state
  if (
    v === "AVAILABLE"
      ? value.versioning !== "ENABLED" && value.versioning !== "SUSPENDED"
      : value.versioning !== undefined
  )
    throw new Error("Invalid lifecycle versioning section")
  const standard = sections.standard.state
  if (
    standard === "AVAILABLE"
      ? !Array.isArray(value.standardRules) || value.standardRules.length === 0
      : value.standardRules !== undefined
  )
    throw new Error("Invalid standard lifecycle section")
  const hourly = hourlyReadable ? parseHourlyLifecycle(value.hourly) : undefined
  if (
    hourly
      ? `"${hourly.revision}"` !== sections.hourly.etag ||
        hourly.rules.length > 0 !== (sections.hourly.state === "AVAILABLE")
      : value.hourly !== undefined
  )
    throw new Error("Invalid hourly lifecycle section")
  const tiersAvailable = sections.tiers.state === "AVAILABLE"
  if (
    !tiersAvailable &&
    (value.tierChoices !== undefined || value.referencedTiers !== undefined || value.nextTierPageToken !== undefined)
  )
    throw new Error("Invalid lifecycle tiers section")

  return {
    sections,
    standardRules: value.standardRules?.map(standardRule) ?? [],
    hourly,
    versioning: value.versioning,
    tiers: tiersAvailable ? tierChoices(value.tierChoices) : [],
    referencedTiers: tiersAvailable ? tierChoices(value.referencedTiers) : [],
    nextTierPageToken: token(value.nextTierPageToken),
  }
}
