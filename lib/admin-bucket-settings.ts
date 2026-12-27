import type {
  GetBucketQuotaResponse,
  GetBucketSettingsResponse,
  UpdateBucketSettingsRequest,
} from "./admin-v5-contract"
import { parseUint64, validEtag, readTags, sectionState } from "./admin-values"
import { normalizeBucketCorsConfig, type BucketCorsConfiguration } from "./bucket-cors"
import type { CacheTag } from "./kv-cache/settings"

export interface BucketQuota {
  quota: number | bigint | null
  size: number | bigint | null
  etag?: string
}

export type BucketTagRevision = { etag: string; bindingEtag?: string }
export type BucketPolicyRevision = { etag: string; bindingEtag?: string }
type BucketObjectLock = NonNullable<GetBucketSettingsResponse["objectLock"]>
export type BucketDefaultRetention = NonNullable<BucketObjectLock["defaultRetention"]>
type BucketPolicySettings =
  | { state: "AVAILABLE" | "NOT_CONFIGURED"; policy: string; revision: BucketPolicyRevision }
  | { state: "PERMISSION_DENIED" | "UNAVAILABLE" }

function readPolicyDocument(raw: NonNullable<GetBucketSettingsResponse["policy"]>) {
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid bucket policy")
  return JSON.stringify(raw)
}

export function readBucketPolicySettings(
  bucket: string,
  value: GetBucketSettingsResponse,
  requireBinding = false,
): BucketPolicySettings {
  const section = value?.sections?.policy
  if (
    value?.name !== `buckets/${bucket}/settings` ||
    !section ||
    Object.keys(value.sections).some((key) => key !== "policy")
  )
    throw new Error("Invalid bucket policy settings")
  const state = sectionState(section)
  if (state === "PERMISSION_DENIED" || state === "UNAVAILABLE") {
    if (section.etag !== undefined || value.policy !== undefined || value.bindingEtag !== undefined)
      throw new Error("Invalid unreadable bucket policy")
    return { state }
  }
  if (section.stale || !validEtag(section.etag)) throw new Error("Invalid bucket policy revision")
  if ((requireBinding || value.bindingEtag !== undefined) && !validEtag(value.bindingEtag))
    throw new Error("Invalid bucket policy binding")
  const revision = { etag: section.etag, bindingEtag: value.bindingEtag }
  if (state === "NOT_CONFIGURED" && value.policy === undefined) return { state, policy: "", revision }
  if (state !== "AVAILABLE" || value.policy == null) throw new Error("Invalid bucket policy state")
  return { state, policy: readPolicyDocument(value.policy), revision }
}

function readObjectLock({ enabled, defaultRetention: retention }: BucketObjectLock) {
  if (enabled !== true) throw new Error("Invalid object lock")
  if (
    retention !== undefined &&
    (!retention ||
      !["GOVERNANCE", "COMPLIANCE"].includes(retention.mode) ||
      (retention.days === undefined) === (retention.years === undefined) ||
      !Number.isSafeInteger(retention.days ?? retention.years) ||
      (retention.days ?? retention.years ?? 0) < 1 ||
      (retention.days ?? 0) > 36500 ||
      (retention.years ?? 0) > 100)
  )
    throw new Error("Invalid object lock retention")
  return {
    ObjectLockConfiguration: {
      ObjectLockEnabled: "Enabled",
      Rule: retention
        ? { DefaultRetention: { Mode: retention.mode, Days: retention.days, Years: retention.years } }
        : undefined,
    },
  }
}

type BucketObjectLockSettings =
  | { state: "AVAILABLE"; etag: string; configuration: ReturnType<typeof readObjectLock> }
  | { state: "NOT_CONFIGURED" | "PERMISSION_DENIED" | "UNAVAILABLE" }

export function readBucketObjectLockSettings(
  bucket: string,
  value: GetBucketSettingsResponse,
): BucketObjectLockSettings {
  const section = value?.sections?.objectLock
  if (
    value?.name !== `buckets/${bucket}/settings` ||
    !section ||
    Object.keys(value.sections).some((key) => key !== "objectLock") ||
    value.bindingEtag !== undefined
  )
    throw new Error("Invalid object lock settings")
  const state = sectionState(section)
  if (state === "AVAILABLE") {
    if (section.stale || !validEtag(section.etag) || value.objectLock == null)
      throw new Error("Invalid object lock revision")
    return { state, etag: section.etag, configuration: readObjectLock(value.objectLock) }
  }
  if (
    state === "UNSUPPORTED" ||
    state === "UNKNOWN" ||
    value.objectLock !== undefined ||
    (state === "NOT_CONFIGURED" ? section.stale || !validEtag(section.etag) : section.etag !== undefined)
  )
    throw new Error("Invalid object lock section")
  return { state }
}

export type BucketVersioningStatus = NonNullable<GetBucketSettingsResponse["versioning"]>

function readVersioning(status: BucketVersioningStatus) {
  if (status !== "ENABLED" && status !== "SUSPENDED") throw new Error("Invalid versioning status")
  return { Status: status === "ENABLED" ? "Enabled" : "Suspended" }
}

type BucketVersioningSettings =
  | { state: "AVAILABLE"; etag: string; versioning: ReturnType<typeof readVersioning> }
  | { state: "NOT_CONFIGURED"; etag: string }
  | { state: "PERMISSION_DENIED" | "UNAVAILABLE" }

export function readBucketVersioningSettings(
  bucket: string,
  value: GetBucketSettingsResponse,
): BucketVersioningSettings {
  const section = value?.sections?.versioning
  if (
    value?.name !== `buckets/${bucket}/settings` ||
    !section ||
    Object.keys(value.sections).some((key) => key !== "versioning") ||
    value.bindingEtag !== undefined
  )
    throw new Error("Invalid versioning settings")
  const state = sectionState(section)
  if (state === "AVAILABLE" || state === "NOT_CONFIGURED") {
    if (section.stale || !validEtag(section.etag)) throw new Error("Invalid versioning revision")
    if (state === "AVAILABLE" && value.versioning !== undefined)
      return { state, etag: section.etag, versioning: readVersioning(value.versioning) }
    if (state === "NOT_CONFIGURED" && value.versioning === undefined) return { state, etag: section.etag }
    throw new Error("Invalid versioning section")
  }
  if (
    (state === "PERMISSION_DENIED" || state === "UNAVAILABLE") &&
    value.versioning === undefined &&
    section.etag === undefined
  )
    return { state }
  throw new Error("Invalid versioning section")
}

type BucketTagSettings =
  | { state: "AVAILABLE" | "NOT_CONFIGURED"; tags: CacheTag[]; revision: BucketTagRevision }
  | { state: "PERMISSION_DENIED" | "UNAVAILABLE" }

export function readBucketTagSettings(
  bucket: string,
  value: GetBucketSettingsResponse,
  requireBinding = false,
): BucketTagSettings {
  const section = value?.sections?.tags
  if (value?.name !== `buckets/${bucket}/settings` || !section) throw new Error("Invalid bucket tag settings")
  const state = sectionState(section)
  if (state === "PERMISSION_DENIED" || state === "UNAVAILABLE") {
    if (section.etag !== undefined || value.tags !== undefined || value.bindingEtag !== undefined)
      throw new Error("Invalid unreadable bucket tags")
    return { state }
  }
  if (section.stale || !validEtag(section.etag)) throw new Error("Invalid bucket tag revision")
  if ((requireBinding || value.bindingEtag !== undefined) && !validEtag(value.bindingEtag))
    throw new Error("Invalid bucket tag binding")
  const revision: BucketTagRevision = { etag: section.etag, bindingEtag: value.bindingEtag }
  if (state === "NOT_CONFIGURED" && value.tags === undefined) return { state, tags: [], revision }
  if (state !== "AVAILABLE") throw new Error("Invalid bucket tag state")
  const tags = readTags(value.tags)
  if (!tags.length) throw new Error("Missing bucket tags")
  return { state, tags, revision }
}

type BucketCorsSettings =
  | { state: "AVAILABLE" | "NOT_CONFIGURED"; config: BucketCorsConfiguration | null; etag: string }
  | { state: "PERMISSION_DENIED" | "UNAVAILABLE" }

function readCors({ rules }: NonNullable<GetBucketSettingsResponse["cors"]>) {
  return normalizeBucketCorsConfig({
    CORSRules: rules.map((rule) => ({
      ID: rule.id,
      AllowedOrigins: rule.allowedOrigins,
      AllowedMethods: rule.allowedMethods,
      AllowedHeaders: rule.allowedHeaders,
      ExposeHeaders: rule.exposeHeaders,
      MaxAgeSeconds: rule.maxAgeSeconds,
    })),
  })
}

export function readBucketCorsSettings(bucket: string, value: GetBucketSettingsResponse): BucketCorsSettings {
  const section = value?.sections?.cors
  if (
    value?.name !== `buckets/${bucket}/settings` ||
    !section ||
    Object.keys(value.sections).some((key) => key !== "cors") ||
    value.bindingEtag !== undefined
  )
    throw new Error("Invalid bucket CORS settings")
  const state = sectionState(section)
  if (state === "PERMISSION_DENIED" || state === "UNAVAILABLE") {
    if (section.etag !== undefined || value.cors !== undefined) throw new Error("Invalid unreadable bucket CORS")
    return { state }
  }
  if (section.stale || !validEtag(section.etag)) throw new Error("Invalid bucket CORS revision")
  if (state === "NOT_CONFIGURED" && value.cors === undefined) return { state, config: null, etag: section.etag }
  if (state === "AVAILABLE" && value.cors) return { state, config: readCors(value.cors), etag: section.etag }
  throw new Error("Invalid bucket CORS state")
}

export function bucketCorsDocument(config: BucketCorsConfiguration) {
  return {
    rules: config.CORSRules.map((rule) => ({
      allowedOrigins: rule.AllowedOrigins ?? [],
      allowedMethods: rule.AllowedMethods ?? [],
      allowedHeaders: rule.AllowedHeaders ?? [],
      exposeHeaders: rule.ExposeHeaders ?? [],
      id: rule.ID,
      maxAgeSeconds: rule.MaxAgeSeconds,
    })),
  }
}

export type BucketEncryptionWrite = Extract<UpdateBucketSettingsRequest, { encryption: unknown }>["encryption"]

function readEncryption({ rules }: NonNullable<GetBucketSettingsResponse["encryption"]>) {
  if (!Array.isArray(rules) || !rules.length) throw new Error("Missing encryption settings")
  return {
    ServerSideEncryptionConfiguration: {
      Rules: rules.map((rule) => {
        if (
          rule.sseAlgorithm === undefined
            ? !Array.isArray(rule.blockedEncryptionTypes)
            : !["AES256", "aws:kms", "aws:kms:dsse"].includes(rule.sseAlgorithm)
        )
          throw new Error("Invalid encryption settings")
        if (
          (rule.kmsMasterKeyId !== undefined && typeof rule.kmsMasterKeyId !== "string") ||
          (rule.bucketKeyEnabled !== undefined && typeof rule.bucketKeyEnabled !== "boolean") ||
          (rule.blockedEncryptionTypes !== undefined &&
            (!Array.isArray(rule.blockedEncryptionTypes) ||
              rule.blockedEncryptionTypes.some((type) => typeof type !== "string")))
        )
          throw new Error("Invalid encryption rule fields")
        return {
          ApplyServerSideEncryptionByDefault: rule.sseAlgorithm
            ? { SSEAlgorithm: rule.sseAlgorithm, KMSMasterKeyID: rule.kmsMasterKeyId }
            : undefined,
          BucketKeyEnabled: rule.bucketKeyEnabled,
          BlockedEncryptionTypes: rule.blockedEncryptionTypes,
        }
      }),
    },
  }
}

type BucketEncryptionConfig = ReturnType<typeof readEncryption>
type BucketEncryptionSettings =
  | {
      state: "AVAILABLE" | "NOT_CONFIGURED"
      config: BucketEncryptionConfig | null
      etag: string
      writable?: BucketEncryptionWrite
    }
  | { state: "PERMISSION_DENIED" | "UNAVAILABLE" }

export type BucketEncryptionRevision = { etag: string; config: BucketEncryptionWrite | null }

function writableEncryption(
  config: NonNullable<GetBucketSettingsResponse["encryption"]>,
): BucketEncryptionWrite | undefined {
  if (Object.keys(config).some((key) => key !== "rules")) return undefined
  const rules: BucketEncryptionWrite["rules"] = []
  for (const rule of config.rules) {
    const { sseAlgorithm, kmsMasterKeyId, bucketKeyEnabled, blockedEncryptionTypes } = rule
    if (
      Object.keys(rule).some(
        (key) => !["sseAlgorithm", "kmsMasterKeyId", "bucketKeyEnabled", "blockedEncryptionTypes"].includes(key),
      )
    )
      return undefined
    if (sseAlgorithm !== "AES256" && sseAlgorithm !== "aws:kms") return undefined
    if (sseAlgorithm === "AES256" && kmsMasterKeyId) return undefined
    rules.push({ sseAlgorithm, kmsMasterKeyId, bucketKeyEnabled, blockedEncryptionTypes })
  }
  return { rules }
}

export function readBucketEncryptionSettings(
  bucket: string,
  value: GetBucketSettingsResponse,
): BucketEncryptionSettings {
  const section = value?.sections?.encryption
  if (
    value?.name !== `buckets/${bucket}/settings` ||
    !section ||
    Object.keys(value.sections).some((key) => key !== "encryption") ||
    value.bindingEtag !== undefined
  )
    throw new Error("Invalid bucket encryption settings")
  const state = sectionState(section)
  if (state === "PERMISSION_DENIED" || state === "UNAVAILABLE") {
    if (section.etag !== undefined || value.encryption !== undefined)
      throw new Error("Invalid unreadable bucket encryption")
    return { state }
  }
  if (section.stale || !validEtag(section.etag)) throw new Error("Invalid bucket encryption revision")
  if (state === "NOT_CONFIGURED" && value.encryption === undefined) return { state, config: null, etag: section.etag }
  if (state === "AVAILABLE" && value.encryption) {
    return {
      state,
      config: readEncryption(value.encryption),
      etag: section.etag,
      writable: writableEncryption(value.encryption),
    }
  }
  throw new Error("Invalid bucket encryption state")
}

export function readQuota(bucket: string, value: GetBucketQuotaResponse): BucketQuota & { etag: string } {
  if (
    value?.name !== `buckets/${bucket}/quota` ||
    !validEtag(value.etag) ||
    (value.mode !== "HARD" && value.mode !== "UNLIMITED") ||
    (value.mode === "UNLIMITED" && value.limitBytes !== undefined) ||
    (value.usageState !== "MEASURED" && value.usageState !== "UNKNOWN") ||
    (value.usageState === "UNKNOWN" && value.usedBytes !== undefined) ||
    (value.reservationProtocol !== undefined && ![1, 2].includes(value.reservationProtocol))
  )
    throw new Error("Invalid bucket quota")
  return {
    quota: value.mode === "HARD" ? parseUint64(value.limitBytes, true) : null,
    size: value.usageState === "MEASURED" ? parseUint64(value.usedBytes, false) : null,
    etag: value.etag,
  }
}

function uniqueStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string") && new Set(value).size === value.length
}

// Adapt an authorized projection to the same per-setting results as the legacy reads.
// A missing or malformed section cannot erase its siblings or supply an empty edit draft.
export function bucketSettings(bucket: string, view: "kv" | "all" | "navigation", value: GetBucketSettingsResponse) {
  if (value?.name !== "buckets/" + bucket + "/settings" || !value.sections) throw new Error("Invalid settings bucket")

  function setting<K extends keyof GetBucketSettingsResponse["sections"], T>(
    key: K,
    decode: (raw: NonNullable<GetBucketSettingsResponse[K]>) => T,
  ): PromiseSettledResult<T | null> {
    try {
      const section = value.sections[key]
      if (!section) throw new Error("Missing setting")
      const state = sectionState(section)
      if (state === "PERMISSION_DENIED") return { status: "rejected", reason: { status: 403 } }
      if (section.stale || !validEtag(section.etag)) throw new Error("Invalid settings revision")
      if (state === "NOT_CONFIGURED" && value[key] === undefined) return { status: "fulfilled", value: null }
      const raw = value[key]
      if (state !== "AVAILABLE" || raw == null) throw new Error("Unavailable setting")
      return { status: "fulfilled", value: decode(raw) }
    } catch (reason) {
      return { status: "rejected", reason }
    }
  }

  const policy = setting("policy", (raw) => ({ Policy: readPolicyDocument(raw) }))
  const policyEtag = value.sections.policy?.etag
  const policyRevision =
    policy.status === "fulfilled" &&
    validEtag(policyEtag) &&
    (value.bindingEtag === undefined || validEtag(value.bindingEtag))
      ? { etag: policyEtag, bindingEtag: value.bindingEtag }
      : undefined
  const tags = setting("tags", (raw) => ({ TagSet: readTags(raw) }))
  const tagSection = value.sections.tags
  const tagRevision =
    tags.status === "fulfilled" &&
    validEtag(tagSection?.etag) &&
    (value.bindingEtag === undefined || validEtag(value.bindingEtag))
      ? { etag: tagSection.etag, bindingEtag: value.bindingEtag }
      : undefined
  if (view === "kv") {
    if ((policy.status === "fulfilled" || tags.status === "fulfilled") && !validEtag(value.bindingEtag))
      throw new Error("Missing KV binding")
    return { view, policy, policyRevision, tags, tagRevision, bindingEtag: value.bindingEtag }
  }
  const encryption = setting("encryption", readEncryption)
  const encryptionEtag = value.sections.encryption?.etag
  const writable = encryption.status === "fulfilled" && value.encryption ? writableEncryption(value.encryption) : null
  const encryptionRevision =
    encryption.status === "fulfilled" && validEtag(encryptionEtag) && writable !== undefined
      ? { etag: encryptionEtag, config: writable }
      : undefined
  const cors = setting("cors", readCors)
  const corsSection = value.sections.cors
  const corsEtag = cors.status === "fulfilled" && validEtag(corsSection?.etag) ? corsSection.etag : undefined
  const objectLock = setting("objectLock", readObjectLock)
  const lockEtag = value.sections.objectLock?.etag
  const objectLockEtag =
    objectLock.status === "fulfilled" && value.objectLock?.enabled === true && validEtag(lockEtag)
      ? lockEtag
      : undefined
  const versioning = setting("versioning", readVersioning)
  const versioningEtag = value.sections.versioning?.etag
  const quota = setting("quota", (raw) => {
    if (value.sections.quota?.etag !== raw.etag) throw new Error("Mismatched quota revision")
    return readQuota(bucket, raw)
  })
  const actions = value.allowedActions
  const navigation = view === "navigation" ? value.navigation : undefined
  let writeOnly = false
  if (view === "navigation") {
    if (!uniqueStrings(actions) || !uniqueStrings(navigation)) throw new Error("Invalid bucket settings navigation")
    const sections = ["policy", "encryption", "cors", "tags", "objectLock", "versioning", "quota"] as const
    const states = sections.map((key) => {
      const section = value.sections[key]
      if (!section) throw new Error("Missing setting")
      return sectionState(section)
    })
    writeOnly = states.every((state) => state === "PERMISSION_DENIED")
    if (writeOnly && !actions.includes("admin:SetBucketQuota"))
      throw Object.assign(new Error("Access denied"), { status: 403 })
  }
  return {
    view: "all" as const,
    // Only absence means an older server. Malformed hints cannot grant controls.
    allowedActions: actions === undefined || uniqueStrings(actions) ? actions : [],
    navigation,
    writeOnly,
    policy,
    policyRevision,
    encryption,
    encryptionRevision,
    cors,
    corsEtag,
    tags,
    tagRevision,
    objectLock,
    objectLockEtag,
    versioning,
    versioningEtag: versioning.status === "fulfilled" && validEtag(versioningEtag) ? versioningEtag : undefined,
    quota,
  }
}
