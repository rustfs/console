import type { IntegrityJob, MrfAction, MrfObservation, MrfResponsibility } from "@/types/recovery"

export const MRF_STATUS_LABELS: Record<string, string> = {
  active: "Pending or checking",
  blocked_delete_generation_conflict: "Delete generation conflict",
  blocked_delete_legacy_ambiguous: "Legacy delete unresolved",
  held_unverified_legacy: "Awaiting verification",
  legacy_generation_unknown: "Source identity unknown",
  legacy_generation_unobserved: "Bucket identity unresolved",
  source_and_current_generation_unknown: "Bucket identity unresolved",
  bucket_incarnation_changed: "Bucket identity changed",
  operator_accepted_unverified: "Risk accepted · unverified",
}

export const JOB_STATUS_LABELS: Record<string, string> = {
  paused: "Paused",
  running: "Last recorded: running",
  pause_requested: "Pause requested",
  cancel_requested: "Cancellation requested",
  cancelled: "Canceled",
  complete: "All items finished",
  failed: "Failed Status",
  pending: "Awaiting execution",
  prepared: "Prepared for checking",
  verified: "Digest matched",
  migrated: "Protected copy created",
  unsupported: "Unsupported",
  unavailable: "Unavailable",
  mismatch: "Digest mismatch",
  stale: "Source changed",
  conflict: "Conflict",
}

export const MRF_GUIDANCE: Record<string, string> = {
  active: "Waiting or checking. If progress stalls, check node availability, drives and quorum.",
  held_unverified_legacy:
    "Check the exact version against a trusted digest or backup. Recheck only when bucket identities match.",
  legacy_generation_unknown: "The original bucket is unknown. Compare historical backups before accepting any risk.",
  legacy_generation_unobserved: "Wait for the identity probe or refresh the bucket identity.",
  source_and_current_generation_unknown: "Wait for the identity probe or refresh the bucket identity.",
  bucket_incarnation_changed: "A different bucket now uses this name. Locate backups of the original bucket.",
  blocked_delete_generation_conflict:
    "Preserve the existing version and delete transaction. Resolve the conflict before rechecking.",
  blocked_delete_legacy_ambiguous:
    "Preserve backups and delete receipts. Resolve the legacy delete or restore a trusted copy before rechecking.",
  operator_accepted_unverified: "Risk acceptance retains this record. Content remains unverified.",
}

export function mrfActionAvailability(row: MrfResponsibility) {
  const { status, sourceBucketIncarnationId: source, bucketIncarnationId: current } = row
  const same = !!source && source === current
  const unresolved = ["legacy_generation_unobserved", "source_and_current_generation_unknown"].includes(status)
  const blocked = ["blocked_delete_generation_conflict", "blocked_delete_legacy_ambiguous"].includes(status)
  const held = status === "held_unverified_legacy"
  const accepted = status === "operator_accepted_unverified" && !!row.accepted
  const unknown = status === "legacy_generation_unknown" && !source && !!current
  const changed = status === "bucket_incarnation_changed" && !!source && !!current && !same
  const eligible = held && !(source && current && !same)
  return {
    refresh: eligible || accepted || unknown || changed || (unresolved && !current),
    recheck: (eligible || accepted || blocked) && same,
    acceptRisk: (eligible && !!current) || unknown || changed,
  }
}

export function sameMrfTarget(snapshot: MrfResponsibility, current: MrfResponsibility) {
  return (
    [
      "responsibilityId",
      "bucket",
      "object",
      "versionId",
      "sourceBucketIncarnationId",
      "poolIndex",
      "setIndex",
      "deleteTransactionId",
    ] as const
  ).every((key) => snapshot[key] === current[key])
}

export function riskConfirmationMatches(snapshot: MrfResponsibility, current: MrfResponsibility | null): boolean {
  return Boolean(
    current &&
    sameMrfTarget(snapshot, current) &&
    snapshot.bucketIncarnationId === current.bucketIncarnationId &&
    snapshot.status === current.status &&
    snapshot.accepted?.requestId === current.accepted?.requestId,
  )
}

export function acceptedRequestMatches(row: MrfResponsibility, action: MrfAction): boolean {
  const request = action.request
  const accepted = row.accepted
  return Boolean(
    request.action === "acceptUnverifiedRisk" &&
    row.responsibilityId === request.responsibilityId &&
    row.bucketIncarnationId === request.expectedBucketIncarnationId &&
    row.status === "operator_accepted_unverified" &&
    accepted &&
    accepted.actor.trim() &&
    accepted.acceptedAtMs > 0 &&
    accepted.requestId === request.requestId &&
    accepted.reason === request.reason &&
    accepted.reference === request.reference &&
    accepted.acknowledgedUnknownSourceIncarnation === request.acknowledgeUnknownSourceIncarnation &&
    accepted.acknowledgedIncarnationMismatch === request.acknowledgeBucketIncarnationMismatch,
  )
}

export function mrfActionConfirmed(observation: MrfObservation, request: MrfAction): boolean {
  const node = observation.nodes.find((node) => node.nodeId === request.nodeId)
  const reply = node?.reply
  const expectedState = { refresh: "refreshed", recheck: "active", acceptUnverifiedRisk: "operatorAcceptedUnverified" }[
    request.request.action
  ]
  return Boolean(
    observation.pageComplete &&
    observation.nodes.length === 1 &&
    node?.state === "ok" &&
    reply?.result === "action" &&
    reply.action.responsibilityId === request.request.responsibilityId &&
    reply.action.state === expectedState &&
    reply.action.dataVerified === false &&
    reply.action.durableResponsibilityRetained === true,
  )
}

export function integrityLink(origin: MrfResponsibility, job: IntegrityJob, index: number) {
  const matches = job.request.items.filter(
    (item) => item.key === origin.object && item.version_id === (origin.versionId ?? "null"),
  )
  const item = job.request.items[index]
  if (
    !origin.sourceBucketIncarnationId ||
    origin.sourceBucketIncarnationId !== job.bucket_incarnation ||
    job.bucket !== origin.bucket ||
    matches.length !== 1 ||
    matches[0] !== item
  )
    return "Reference only · no unique match to the original bucket and version"
  if (!origin.versionId || origin.versionId === "null") return "Reference only · the null slot can be overwritten"
  return "Same source bucket, key and version. The recovery record remains independent."
}

export function resultGuidance(state: string) {
  switch (state) {
    case "verified":
      return "Check the trustworthiness of the original digest."
    case "migrated":
      return "Check the target version. Cancellation does not remove published copies."
    case "mismatch":
      return "Preserve the source and compare against a trusted backup."
    case "stale":
      return "The source changed. Rebuild the inventory before checking again."
    case "unsupported":
      return "Review object format and eligibility before retrying."
    case "conflict":
      return "Check the target conflict. Do not overwrite the existing copy."
    case "pending":
    case "prepared":
    case "failed":
    case "unavailable":
      return "Restore dependencies and check the job again before resuming through the CLI."
    default:
      return "Unknown state. Read only. Check the server version."
  }
}

export function integrityEvidenceLabel(source: string | null | undefined): string {
  if (source === "administrator_supplied_sha256") return "Administrator-supplied SHA-256"
  if (source === "stored_sha256") return "Stored SHA-256"
  return "Evidence source unknown"
}
