import forge from "node-forge"
import {
  actionState,
  asRecoveryError,
  canonicalEndpoint,
  nodeFailure,
  nodeId,
  RecoveryError,
  uuid,
  type RecoveryClient,
} from "./recovery"
import {
  acceptedRequestMatches,
  mrfActionAvailability,
  mrfActionConfirmed,
  riskConfirmationMatches,
  sameMrfTarget,
} from "./recovery-display"
import type { MrfAction, MrfObservation, MrfReceipt, MrfResponsibility } from "@/types/recovery"

export interface RecoveryTarget {
  nodeId: string
  host: string
  responsibilityId: string
  responsibility?: MrfResponsibility
  topology?: string
  revision?: string
}

export type Snapshot = RecoveryTarget & { responsibility: MrfResponsibility; topology: string }

export interface Attempt {
  localId: string
  target: RecoveryTarget
  command: MrfAction
  receipt: "preflight" | "sending" | "acknowledged" | "rejected" | "unknown" | "not_sent"
  observation: "unread" | "active" | "parked" | "absent" | "unavailable" | "changed"
  observedAtMs?: number
  latest?: MrfResponsibility | null
  error?: RecoveryError
  readError?: RecoveryError
  receiptError?: RecoveryError
  source?: "direct" | "acceptance" | "receipt"
  checking?: boolean
  imported?: boolean
  released?: boolean
}

export function targetsMatch(a: RecoveryTarget, b: RecoveryTarget) {
  return a.nodeId === b.nodeId && a.responsibilityId === b.responsibilityId
}

export function blocksAction(a: Attempt) {
  return a.receipt === "preflight" || a.receipt === "sending" || (a.receipt === "unknown" && !a.released && !a.imported)
}

export function selectObservation(result: MrfObservation, target: RecoveryTarget) {
  const node = result.nodes[0]
  if (!node || result.nodes.length !== 1 || node.nodeId !== target.nodeId) throw new RecoveryError("invalid-response")
  if (node.state !== "ok" || node.reply?.result !== "get") throw nodeFailure(node)
  const current = node.reply.observation
  if (current.responsibility && current.responsibility.responsibilityId !== target.responsibilityId)
    throw new RecoveryError("conflict")
  return current
}

/** Rebuild the exact UTF-8 tuple persisted by the owner, never a hash supplied by the file. */
export function storedReceiptMatches(command: MrfAction, receipt: MrfReceipt): boolean {
  const { request, expectedRevision } = command
  const { actor, requestDigest, action } = receipt
  if (
    !actor?.trim() ||
    !action ||
    !expectedRevision ||
    !request.requestId ||
    !requestDigest ||
    receipt.expectedRevision !== expectedRevision ||
    receipt.requestId !== request.requestId.toLowerCase() ||
    receipt.responsibilityId !== request.responsibilityId.toLowerCase() ||
    receipt.responsibilityId !== action.responsibilityId ||
    action.state !== actionState(command) ||
    action.dataVerified !== false ||
    action.durableResponsibilityRetained !== true
  )
    return false
  const audit =
    request.action === "acceptUnverifiedRisk"
      ? [
          request.reason,
          request.reference,
          request.acknowledgeUnknownSourceIncarnation,
          request.acknowledgeBucketIncarnationMismatch,
        ]
      : null
  const tuple = [
    receipt.responsibilityId,
    receipt.requestId,
    expectedRevision,
    actor,
    action.state,
    request.expectedBucketIncarnationId?.toLowerCase() ?? null,
    audit,
  ]
  return forge.md.sha256.create().update(JSON.stringify(tuple), "utf8").digest().toHex() === requestDigest
}

export function applyObservation(previous: Attempt, result: MrfObservation): Attempt {
  const target = previous.target
  const { responsibility: current, observedAtMs } = selectObservation(result, target)
  const same = !!current && (!target.responsibility || sameMrfTarget(target.responsibility, current))
  const changed =
    (target.topology && result.topologyFingerprint !== target.topology) ||
    !same ||
    (target.responsibility && target.responsibility.bucketIncarnationId !== current?.bucketIncarnationId)
  const accepted =
    previous.receipt === "unknown" &&
    !previous.command.expectedRevision &&
    !changed &&
    current &&
    acceptedRequestMatches(current, previous.command)
  return {
    ...previous,
    observedAtMs,
    latest: current,
    readError: undefined,
    observation: !current ? "absent" : changed ? "changed" : current.status === "active" ? "active" : "parked",
    ...(accepted ? { receipt: "acknowledged", source: "acceptance", error: undefined } : {}),
  }
}

export function reconciliationPackage(attempt: Attempt, endpoint: string) {
  return {
    kind: "mrf-reconciliation",
    formatVersion: 1,
    endpoint: canonicalEndpoint(endpoint),
    ...attempt.command,
    receipt: attempt.receipt,
    observation: attempt.observation,
    observedAtMs: attempt.observedAtMs,
    target: attempt.target.responsibility,
    exportedAt: new Date().toISOString(),
  }
}

function validRisk(request: MrfAction["request"]) {
  const fits = (value: unknown, max: number) =>
    typeof value === "string" && !!value.trim() && new TextEncoder().encode(value).length <= max
  return (
    uuid(request.requestId) &&
    fits(request.reason, 1024) &&
    fits(request.reference, 256) &&
    request.acknowledgeUnverifiedDataRisk === true &&
    typeof request.acknowledgeUnknownSourceIncarnation === "boolean" &&
    typeof request.acknowledgeBucketIncarnationMismatch === "boolean"
  )
}

export function parseReconciliation(value: unknown, endpoint: string): MrfAction {
  const data = value as MrfAction & { kind: string; formatVersion: number; endpoint: string }
  try {
    const req = data?.request
    if (
      data?.kind !== "mrf-reconciliation" ||
      data.formatVersion !== 1 ||
      typeof data.endpoint !== "string" ||
      canonicalEndpoint(data.endpoint) !== canonicalEndpoint(endpoint) ||
      !nodeId(data.nodeId) ||
      !req ||
      !uuid(req.responsibilityId) ||
      !["refresh", "recheck", "acceptUnverifiedRisk"].includes(req.action) ||
      !(
        uuid(req.expectedBucketIncarnationId) ||
        (req.action === "refresh" && req.expectedBucketIncarnationId === null)
      ) ||
      (data.expectedRevision !== undefined && (!nodeId(data.expectedRevision) || !uuid(req.requestId))) ||
      (req.action === "acceptUnverifiedRisk" ? !validRisk(req) : req.requestId !== undefined && !uuid(req.requestId))
    )
      throw new RecoveryError("receipt-mismatch")
    const request: MrfAction["request"] = {
      action: req.action,
      responsibilityId: req.responsibilityId.toLowerCase(),
      expectedBucketIncarnationId: req.expectedBucketIncarnationId,
      requestId: req.requestId?.toLowerCase(),
    }
    if (req.action === "acceptUnverifiedRisk")
      Object.assign(request, {
        reason: req.reason,
        reference: req.reference,
        acknowledgeUnverifiedDataRisk: true,
        acknowledgeUnknownSourceIncarnation: req.acknowledgeUnknownSourceIncarnation,
        acknowledgeBucketIncarnationMismatch: req.acknowledgeBucketIncarnationMismatch,
      })
    return { nodeId: data.nodeId, expectedRevision: data.expectedRevision, request }
  } catch {
    throw new RecoveryError("receipt-mismatch")
  }
}

export function canSubmit(target: Snapshot, action: MrfAction, observed: MrfObservation) {
  const { responsibility: row, revision } = selectObservation(observed, target)
  const req = action.request
  if (
    !row ||
    !riskConfirmationMatches(target.responsibility, row) ||
    observed.topologyFingerprint !== target.topology ||
    revision !== target.revision ||
    revision !== action.expectedRevision ||
    action.nodeId !== target.nodeId ||
    req.responsibilityId !== row.responsibilityId ||
    row.bucketIncarnationId !== req.expectedBucketIncarnationId
  )
    return false
  const allowed = mrfActionAvailability(row)
  if (req.action !== "acceptUnverifiedRisk") return allowed[req.action]
  return (
    allowed.acceptRisk &&
    validRisk(req) &&
    req.acknowledgeUnknownSourceIncarnation === !row.sourceBucketIncarnationId &&
    req.acknowledgeBucketIncarnationMismatch === (row.status === "bucket_incarnation_changed")
  )
}

export async function sendAction(client: RecoveryClient, attempt: Attempt) {
  try {
    const result = await client.mrfAction(attempt.command)
    if (!mrfActionConfirmed(result, attempt.command)) throw new RecoveryError("invalid-response", true)
    return { ...attempt, receipt: "acknowledged", source: "direct" } as const
  } catch (cause) {
    const error = cause instanceof RecoveryError ? asRecoveryError(cause) : new RecoveryError("network", true)
    return { ...attempt, error, receipt: error.outcomeUnknown ? "unknown" : "rejected" } as const
  }
}
