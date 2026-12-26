import type { EditableReplicationRule, RemoteReplicationTarget } from "@/components/replication/edit-form"
import type {
  GetBucketReplicationResponse,
  GetOperationResponse,
  ListReplicationTargetsResponse,
  SaveBucketReplicationRuleRequest,
} from "./admin-v5-contract"
import { validBucket } from "./admin-listings"
import { validEtag } from "./admin-values"
import { randomUUID } from "./functions"

export type ReplicationReadRule = EditableReplicationRule & {
  ruleId?: string
  readOnly?: boolean
  targetArn?: string
  Prefix?: string
}
type Target = ListReplicationTargetsResponse["replicationTargets"][number]
type SaveRule = SaveBucketReplicationRuleRequest["rule"]
export type ReplicationSaveDraft = Omit<SaveBucketReplicationRuleRequest, "etag" | "requestId">
export type SaveReplicationRule = (draft: ReplicationSaveDraft, requestId: string) => Promise<"SUCCEEDED" | "PARTIAL">

// Empty clears a binding. An invalid address must never be interpreted as a clear.
export function replicationAdminOrigin(value: string) {
  const input = value.trim()
  if (!value) return ""
  if (!/^https?:\/\/[^\\/?#@\s]+\/?$/i.test(input)) return undefined
  try {
    const url = new URL(input)
    return url.port === "0" ? undefined : url.origin
  } catch {
    return undefined
  }
}

export function replicationRepairPatch(
  target: RemoteReplicationTarget,
  adminEndpoint: string,
  credentials: { accessKey: string; secretKey: string },
  confirmSharedChange: boolean,
): ReplicationSaveDraft["destination"] {
  if (adminEndpoint === (target.adminEndpoint ?? "")) return {}
  if (!validEtag(target.etag) || replicationAdminOrigin(adminEndpoint) !== adminEndpoint)
    throw new Error("Invalid replication target")
  if (adminEndpoint && (!credentials.accessKey || !credentials.secretKey))
    throw new Error("Replacement credentials required")
  if ((target.referenceCount ?? 0) > 1 && !confirmSharedChange) throw new Error("Shared target confirmation required")
  return {
    targetEtag: target.etag,
    targetPatch: { options: { adminEndpoint }, ...(adminEndpoint ? { credentials } : {}) },
    ...(confirmSharedChange ? { confirmSharedChange } : {}),
  }
}

export function replicationSaveAttempt(draft: ReplicationSaveDraft, previous?: { body: string; id: string }) {
  const body = JSON.stringify(draft)
  return previous?.body === body ? previous : { body, id: randomUUID() }
}

export function replicationRuleInput(rule: EditableReplicationRule): SaveRule {
  const status = (value?: string) => {
    if (value !== "Enabled" && value !== "Disabled") throw new Error("Invalid replication rule status")
    return value
  }
  const tag = (value: { Key?: string; Value?: string }) => {
    if (!value.Key || value.Value === undefined) throw new Error("Invalid replication filter tag")
    return { key: value.Key, value: value.Value }
  }
  const filter = rule.Filter
  const storageClass = rule.Destination?.StorageClass
  if (storageClass && storageClass !== "STANDARD") throw new Error("Unsupported replication storage class")
  return {
    id: rule.ID,
    status: status(rule.Status),
    priority: rule.Priority,
    prefix: rule.Prefix,
    filter: filter && {
      prefix: filter.Prefix,
      tag: filter.Tag && tag(filter.Tag),
      and: filter.And && { prefix: filter.And.Prefix, tags: filter.And.Tags?.map(tag) },
    },
    destination: storageClass === "STANDARD" ? { storageClass } : undefined,
    deleteMarkerReplication: rule.DeleteMarkerReplication && {
      status:
        rule.DeleteMarkerReplication.Status === undefined ? undefined : status(rule.DeleteMarkerReplication.Status),
    },
    deleteReplication: rule.DeleteReplication && { status: status(rule.DeleteReplication.Status) },
    existingObjectReplication: rule.ExistingObjectReplication && {
      status: status(rule.ExistingObjectReplication.Status),
    },
  }
}

const replicationOperationName =
  /^operations\/(save-replication-rule-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/

export function replicationOperationId(name: string) {
  const id = typeof name === "string" && replicationOperationName.exec(name)?.[1]
  if (!id) throw new Error("Invalid replication operation name")
  return id
}

type ReplicationOperation = Omit<GetOperationResponse, "response"> & {
  response?: Extract<GetOperationResponse["response"], { ruleId: string }>
}

export function replicationOperation(name: string, value: GetOperationResponse, bucket?: string): ReplicationOperation {
  const metadata = value?.metadata
  const target =
    typeof metadata?.target === "string" ? metadata.target.match(/^buckets\/([^/]+)\/replication$/)?.[1] : undefined
  if (
    value?.name !== name ||
    typeof value.done !== "boolean" ||
    !target ||
    !validBucket(target) ||
    (bucket !== undefined && target !== bucket) ||
    typeof metadata.resultsAvailable !== "boolean" ||
    typeof metadata.cancelable !== "boolean"
  )
    throw new Error("Invalid replication operation binding")
  const { response, ...operation } = value
  if (!value.done) {
    if (!["PENDING", "RUNNING"].includes(metadata.state) || response !== undefined || value.error !== undefined)
      throw new Error("Invalid pending replication operation")
    return operation
  } else if (metadata.state === "FAILED") {
    if (response !== undefined || !Number.isInteger(value.error?.code) || typeof value.error?.message !== "string")
      throw new Error("Invalid failed replication operation")
    return operation
  } else if (
    !["SUCCEEDED", "PARTIAL"].includes(metadata.state) ||
    value.error !== undefined ||
    !response ||
    typeof response !== "object" ||
    !("ruleId" in response) ||
    response.state !== metadata.state ||
    typeof response.ruleId !== "string" ||
    !response.ruleId ||
    typeof response.targetArn !== "string" ||
    !response.targetArn ||
    !Array.isArray(response.steps) ||
    !response.steps.some((step) => step?.step === "SAVE_RULE" && step.state === "SUCCEEDED")
  ) {
    throw new Error("Invalid replication operation result")
  }
  return { ...operation, response }
}

const states = new Set(["AVAILABLE", "NOT_CONFIGURED", "PERMISSION_DENIED", "UNAVAILABLE", "UNSUPPORTED"])

function token(value?: string): string | undefined {
  if (value !== undefined && (typeof value !== "string" || !value || value.length > 16 * 1024))
    throw new Error("Invalid replication target page token")
  return value
}

function targetPage(bucket: string, rows: Target[]): RemoteReplicationTarget[] {
  if (!Array.isArray(rows)) throw new Error("Invalid replication targets")
  const names = new Set<string>()
  return rows.map((row) => {
    const adminEndpoint = row?.options?.adminEndpoint
    const origin = typeof adminEndpoint === "string" ? replicationAdminOrigin(adminEndpoint) : undefined
    if (
      typeof row?.arn !== "string" ||
      !row.arn ||
      row.name !== `buckets/${bucket}/replicationTargets/${row.arn}` ||
      names.has(row.name) ||
      (row.etag !== undefined && !validEtag(row.etag)) ||
      row.source?.provider !== "S3" ||
      typeof row.source.bucket !== "string" ||
      (row.source.endpoint !== undefined && typeof row.source.endpoint !== "string") ||
      (row.referenceCount !== undefined && (!Number.isSafeInteger(row.referenceCount) || row.referenceCount < 0)) ||
      (row.options !== undefined && typeof row.options?.replicationSync !== "boolean") ||
      (adminEndpoint !== undefined && !origin)
    )
      throw new Error("Invalid replication target")
    names.add(row.name)
    return {
      arn: row.arn,
      etag: row.etag,
      endpoint: row.source.endpoint,
      adminEndpoint: origin,
      referenceCount: row.referenceCount,
      targetbucket: row.source.bucket,
      replicationSync: row.options?.replicationSync,
    }
  })
}

export function replicationTargetPage(bucket: string, response: ListReplicationTargetsResponse, previousToken: string) {
  const nextPageToken = token(response?.nextPageToken)
  if (nextPageToken === previousToken) throw new Error("Replication target page did not advance")
  return { targets: targetPage(bucket, response?.replicationTargets), nextPageToken }
}

export function bucketReplicationSnapshot(bucket: string, response: GetBucketReplicationResponse) {
  if (response?.name !== `buckets/${bucket}/replication`) throw new Error("Invalid replication bucket")
  for (const section of [response.rules, response.targets, response.capabilities]) {
    if (!section || !states.has(section.state)) throw new Error("Invalid replication section")
  }

  const readable = response.rules.state === "AVAILABLE" || response.rules.state === "NOT_CONFIGURED"
  if (readable ? !validEtag(response.rules.etag) : response.rules.etag !== undefined)
    throw new Error("Invalid replication revision")
  let rules: ReplicationReadRule[] = []
  if (response.rules.state === "AVAILABLE") {
    if (!Array.isArray(response.ruleEntries)) throw new Error("Invalid replication rule list")
    rules = response.ruleEntries.map((entry) => {
      const rule = entry?.rule
      if (
        typeof entry?.ruleId !== "string" ||
        !entry.ruleId ||
        typeof entry.readOnly !== "boolean" ||
        (!entry.readOnly && response.rules.canEdit !== true) ||
        typeof rule?.status !== "string" ||
        typeof rule.destination?.bucket !== "string" ||
        (entry.targetArn !== undefined && typeof entry.targetArn !== "string")
      )
        throw new Error("Invalid replication rule")
      return {
        ruleId: entry.ruleId,
        readOnly: entry.readOnly,
        targetArn: entry.targetArn,
        ID: rule.id,
        Status: rule.status,
        Priority: rule.priority,
        Prefix: rule.prefix,
        Filter: rule.filter && {
          Prefix: rule.filter.prefix,
          Tag: rule.filter.tag && { Key: rule.filter.tag.key, Value: rule.filter.tag.value },
          And: rule.filter.and && {
            Prefix: rule.filter.and.prefix,
            Tags: rule.filter.and.tags?.map((tag) => ({ Key: tag.key, Value: tag.value })),
          },
        },
        Destination: { Bucket: rule.destination.bucket, StorageClass: rule.destination.storageClass },
        DeleteMarkerReplication: rule.deleteMarkerReplication && { Status: rule.deleteMarkerReplication.status },
        DeleteReplication: rule.deleteReplication && { Status: rule.deleteReplication.status },
        ExistingObjectReplication: rule.existingObjectReplication && { Status: rule.existingObjectReplication.status },
      }
    })
  } else if (response.ruleEntries !== undefined || response.role !== undefined) {
    throw new Error("Unexpected replication rules")
  }
  if (response.role !== undefined && typeof response.role !== "string") throw new Error("Invalid replication role")

  let targets: RemoteReplicationTarget[] = []
  let nextPageToken: string | undefined
  if (response.targets.state === "AVAILABLE") {
    targets = [
      ...targetPage(bucket, response.targetChoices ?? []),
      ...targetPage(bucket, response.referencedTargets ?? []),
    ]
    nextPageToken = token(response.nextTargetPageToken)
  } else if (response.targetChoices || response.referencedTargets || response.nextTargetPageToken !== undefined) {
    throw new Error("Unexpected replication targets")
  }
  return {
    rules,
    role: response.role ?? "",
    ruleState: response.rules.state,
    ruleEtag: response.rules.etag,
    targetState: response.targets.state,
    targets,
    nextPageToken,
  }
}
