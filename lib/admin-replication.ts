import type { EditableReplicationRule, RemoteReplicationTarget } from "@/components/replication/edit-form"
import type { GetBucketReplicationResponse, ListReplicationTargetsResponse } from "./admin-v5-contract"
import { validEtag } from "./admin-values"

export type ReplicationReadRule = EditableReplicationRule & {
  ruleId?: string
  readOnly?: boolean
  targetArn?: string
  Prefix?: string
}
type Target = ListReplicationTargetsResponse["replicationTargets"][number]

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
    if (
      typeof row?.arn !== "string" ||
      !row.arn ||
      row.name !== `buckets/${bucket}/replicationTargets/${row.arn}` ||
      names.has(row.name) ||
      (row.etag !== undefined && !validEtag(row.etag)) ||
      row.source?.provider !== "S3" ||
      typeof row.source.bucket !== "string" ||
      (row.source.endpoint !== undefined && typeof row.source.endpoint !== "string") ||
      (row.options !== undefined && typeof row.options.replicationSync !== "boolean")
    )
      throw new Error("Invalid replication target")
    names.add(row.name)
    return {
      arn: row.arn,
      etag: row.etag,
      endpoint: row.source.endpoint,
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
          And: rule.filter.and && { Prefix: rule.filter.and.prefix },
        },
        Destination: { Bucket: rule.destination.bucket, StorageClass: rule.destination.storageClass },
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
