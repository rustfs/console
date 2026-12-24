import type { GetBucketQuotaResponse, GetBucketSettingsResponse } from "./admin-v5-contract"
import { parseUint64, validEtag, readTags, sectionState } from "./admin-values"
import { normalizeBucketCorsConfig } from "./bucket-cors"

export interface BucketQuota {
  quota: number | bigint | null
  size: number | bigint | null
  etag?: string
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

// Adapt an authorized projection to the same per-setting results as the legacy reads.
// A missing or malformed section cannot erase its siblings or supply an empty edit draft.
export function bucketSettings(bucket: string, view: "kv" | "all", value: GetBucketSettingsResponse) {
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

  const policy = setting("policy", (raw) => {
    if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid bucket policy")
    return { Policy: JSON.stringify(raw) }
  })
  const tags = setting("tags", (raw) => ({ TagSet: readTags(raw) }))
  if (view === "kv") {
    if ((policy.status === "fulfilled" || tags.status === "fulfilled") && !validEtag(value.bindingEtag))
      throw new Error("Missing KV binding")
    return { view, policy, tags, bindingEtag: value.bindingEtag }
  }
  const encryption = setting("encryption", ({ rules }) => {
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
  })
  const cors = setting("cors", ({ rules }) =>
    normalizeBucketCorsConfig({
      CORSRules: rules.map((rule) => ({
        ID: rule.id,
        AllowedOrigins: rule.allowedOrigins,
        AllowedMethods: rule.allowedMethods,
        AllowedHeaders: rule.allowedHeaders,
        ExposeHeaders: rule.exposeHeaders,
        MaxAgeSeconds: rule.maxAgeSeconds,
      })),
    }),
  )
  const objectLock = setting("objectLock", ({ enabled, defaultRetention: retention }) => {
    if (enabled !== true) throw new Error("Invalid object lock")
    if (
      retention &&
      (!["GOVERNANCE", "COMPLIANCE"].includes(retention.mode) ||
        (retention.days === undefined) === (retention.years === undefined) ||
        !Number.isSafeInteger(retention.days ?? retention.years) ||
        (retention.days ?? retention.years ?? 0) < 1)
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
  })
  const versioning = setting("versioning", (status) => {
    if (status !== "ENABLED" && status !== "SUSPENDED") throw new Error("Invalid versioning status")
    return { Status: status === "ENABLED" ? "Enabled" : "Suspended" }
  })
  const quota = setting("quota", (raw) => {
    if (value.sections.quota?.etag !== raw.etag) throw new Error("Mismatched quota revision")
    return readQuota(bucket, raw)
  })
  return { view, policy, encryption, cors, tags, objectLock, versioning, quota }
}
