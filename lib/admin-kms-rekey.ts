import type { KmsRekeyJobSnapshot, KmsRekeyStartRequest } from "@/types/kms"
import {
  adminV5,
  type CancelOperationRequest,
  type GetKmsRekeyStatusResponse,
  type RekeyKmsRequest,
  type RekeyKmsResponse,
} from "./admin-v5-contract"
import { parseUint64 } from "./admin-values"
import { randomUUID } from "./functions"

export const kmsRekeyMethods = ["RekeyKms", "GetKmsRekeyStatus", "CancelOperation"] as const
type Method = (typeof kmsRekeyMethods)[number] | "GetOperation"
type Send = (
  route: (typeof adminV5)[Method],
  options: { id?: string; body?: string; query?: URLSearchParams },
) => Promise<unknown>

export class KmsRekeyUnconfirmed extends Error {}

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid KMS rekey response")
}

function jobId(operation: string) {
  check(
    typeof operation === "string" &&
      /^operations\/kms-rekey-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(operation),
  )
  return operation.slice("operations/kms-rekey-".length)
}

function snapshot(value: GetKmsRekeyStatusResponse, expected?: string): KmsRekeyJobSnapshot {
  check(value?.name === "kms/rekeyStatus" && (!expected || value.operation === expected))
  const id = jobId(value.operation)
  const { details, progress } = value
  check(
    details &&
      Array.isArray(details.buckets) &&
      details.buckets.every((bucket) => typeof bucket === "string" && bucket.length > 0),
  )
  check(details.currentBucket === undefined || details.buckets.includes(details.currentBucket))
  check(progress && ["RUNNING", "CANCELLED", "SUCCEEDED", "PARTIAL"].includes(progress.state))
  const failed = parseUint64(details.failed)
  if (progress.state === "SUCCEEDED" || progress.state === "PARTIAL")
    check(failed > 0n === (progress.state === "PARTIAL"))
  return {
    job_id: id,
    operation: value.operation,
    state: progress.state === "RUNNING" ? "running" : progress.state === "CANCELLED" ? "cancelled" : "completed",
    buckets: details.buckets,
    current_bucket: details.currentBucket ?? null,
    scanned: parseUint64(progress.completed),
    rewrapped: parseUint64(details.rewrapped),
    already_current: parseUint64(details.alreadyCurrent),
    not_applicable: parseUint64(details.notApplicable),
    failed,
  }
}

export function kmsRekeyClient(supports: (method: Method, view?: string) => Promise<boolean>, send: Send) {
  async function available() {
    return (
      (await supports("GetKmsRekeyStatus", "FULL")) &&
      (await supports("RekeyKms")) &&
      (await supports("GetOperation")) &&
      (await supports("CancelOperation"))
    )
  }

  async function read(expected?: string) {
    const query = new URLSearchParams({ view: "FULL" })
    const result = await send(adminV5.GetKmsRekeyStatus, { query })
    return snapshot(result as GetKmsRekeyStatusResponse, expected)
  }

  async function getKmsRekeyStatus(expected?: string) {
    if (!(await available())) {
      if (expected) throw new Error("KMS rekey status unavailable")
      return undefined
    }
    try {
      return await read(expected)
    } catch (error) {
      const failure = error as { status?: number; code?: string; reason?: string }
      if (failure?.status !== 404) throw error
      if (!expected && failure.code === "NOT_FOUND" && failure.reason === "NOT_FOUND") return null
      throw new Error("KMS rekey status unavailable", { cause: error })
    }
  }

  // Only the live FULL status has per-version counters. Never attribute a newer sweep to a write.
  async function write(submit: () => Promise<string>) {
    let accepted = false
    try {
      const operation = await submit()
      accepted = true
      return await read(operation)
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (!accepted && status && ((status >= 400 && status < 500 && status !== 408) || status === 501)) throw error
      throw new KmsRekeyUnconfirmed("Could not confirm the KMS rekey sweep", { cause: error })
    }
  }

  async function rekeyKms({ buckets = [], prefix }: KmsRekeyStartRequest) {
    if (!(await available())) return undefined
    check(
      Array.isArray(buckets) &&
        buckets.every((bucket) => typeof bucket === "string" && bucket.trim()) &&
        new Set(buckets).size === buckets.length,
    )
    check(
      prefix === undefined ||
        (typeof prefix === "string" && !prefix.includes("\0") && new TextEncoder().encode(prefix).length <= 1024),
    )
    const body = JSON.stringify({
      buckets,
      ...(buckets.length === 0 && { allBuckets: true }),
      prefix,
      requestId: randomUUID(),
    } satisfies RekeyKmsRequest)
    return write(async () => {
      const job = (await send(adminV5.RekeyKms, { body })) as RekeyKmsResponse
      jobId(job?.name)
      check(
        job.metadata?.target === "kms/rekeyStatus" &&
          job.metadata.state === "RUNNING" &&
          job.metadata.cancelable === true &&
          job.metadata.resultsAvailable === false &&
          job.done === false &&
          job.error === undefined &&
          job.response === undefined,
      )
      return job.name
    })
  }

  async function cancelKmsRekey(current: KmsRekeyJobSnapshot) {
    const { operation } = current
    check(current.state === "running" && operation && jobId(operation) === current.job_id)
    if (!(await available())) throw new Error("KMS rekey cancellation unavailable")
    const body = JSON.stringify({ requestId: randomUUID() } satisfies CancelOperationRequest)
    return write(async () => {
      const result = await send(adminV5.CancelOperation, { id: operation.slice("operations/".length), body })
      check(result && typeof result === "object" && !Array.isArray(result) && !Object.keys(result).length)
      return operation
    })
  }

  return { getKmsRekeyStatus, rekeyKms, cancelKmsRekey }
}
