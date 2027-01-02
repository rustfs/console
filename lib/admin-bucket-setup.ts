import type { GetOperationResponse, ProvisionBucketRequest, ResumeBucketProvisioningRequest } from "./admin-v5-contract"
import { parseUint64, validEtag } from "./admin-values"
import { getBucketNameError } from "./bucket-name"
import { randomUUID } from "./functions"

type Input = Omit<ProvisionBucketRequest, "requestId">
type Step = "CREATE" | "CREATE_WITH_LOCK" | "VERSIONING" | "RETENTION" | "QUOTA" | "RELOAD"
type Continue = () => Promise<BucketSetupResult>
export type BucketSetupResult =
  | { state: "SUCCEEDED" }
  | { state: "FAILED"; status?: number }
  | { state: "PENDING" | "UNCONFIRMED"; next: Continue }
  | { state: "PARTIAL"; failed: Step[]; next?: Continue }

type BucketSetup = Extract<
  NonNullable<GetOperationResponse["response"]>,
  { "@type": "type.googleapis.com/rustfs.admin.v5.BucketSetup" }
>

function requestedSteps({ bucket, objectLock, versioning, retention, quota }: Input) {
  if (
    getBucketNameError(bucket) ||
    bucket.trim() !== bucket ||
    typeof objectLock !== "boolean" ||
    typeof versioning !== "boolean" ||
    (objectLock && !versioning)
  )
    throw new Error("Invalid bucket setup")
  const steps: Step[] = [objectLock ? "CREATE_WITH_LOCK" : "CREATE"]
  if (versioning) steps.push("VERSIONING")
  if (retention !== undefined) {
    const { days, years, mode } = retention
    const length = days ?? years
    if (
      !objectLock ||
      !["COMPLIANCE", "GOVERNANCE"].includes(mode) ||
      (days === undefined) === (years === undefined) ||
      !length ||
      !Number.isInteger(length) ||
      length < 1 ||
      length > (days === undefined ? 100 : 36500)
    )
      throw new Error("Invalid bucket retention")
    steps.push("RETENTION")
  }
  if (quota !== undefined) {
    parseUint64(quota.limitBytes, true)
    if (quota.reservationProtocol !== undefined && ![1, 2].includes(quota.reservationProtocol))
      throw new Error("Invalid quota protocol")
    steps.push("QUOTA")
  }
  return steps
}

function isBucketSetup(value: GetOperationResponse["response"]): value is BucketSetup {
  return (
    typeof value === "object" &&
    value !== null &&
    "@type" in value &&
    value["@type"] === "type.googleapis.com/rustfs.admin.v5.BucketSetup"
  )
}

function checkSetup(
  value: GetOperationResponse,
  operation: string,
  bucket: string,
  requested: Step[],
  previous?: BucketSetup,
) {
  const { metadata, response, error, done } = value
  if (
    value.name !== "operations/" + operation ||
    typeof done !== "boolean" ||
    metadata?.target !== "buckets/" + bucket ||
    typeof metadata.resultsAvailable !== "boolean" ||
    typeof metadata.cancelable !== "boolean"
  )
    throw new Error("Mismatched bucket operation")
  if (!done) {
    if (!["PENDING", "RUNNING"].includes(metadata.state) || response !== undefined || error !== undefined)
      throw new Error("Invalid pending bucket operation")
    return
  }
  if (error !== undefined) {
    if (response !== undefined || metadata.state !== "FAILED" || !Number.isInteger(error?.code))
      throw new Error("Invalid failed bucket operation")
    return { status: error.code === 7 ? 403 : [6, 9, 10].includes(error.code) ? 409 : 500 }
  }
  if (!isBucketSetup(response)) throw new Error("Missing bucket setup")
  const setup = response
  if (
    setup.bucket !== bucket ||
    !/^bucketSetups\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(setup.name) ||
    (previous && previous.name !== setup.name) ||
    !validEtag(setup.etag) ||
    setup.state !== metadata.state ||
    !Array.isArray(setup.steps)
  )
    throw new Error("Invalid bucket setup identity")
  // A failed metadata reload is reported separately only for buckets without an initial quota.
  const reload =
    !requested.includes("QUOTA") &&
    setup.state === "PARTIAL" &&
    setup.steps.some((step) => step?.step === "RELOAD" && step.state === "FAILED")
  const expected: Step[] = reload ? [...requested, "RELOAD"] : requested
  if (setup.steps.length !== expected.length) throw new Error("Invalid bucket setup steps")
  const failed: Step[] = []
  for (const name of expected) {
    const step = setup.steps.find((item) => item?.step === name)
    if (
      !step ||
      !["SUCCEEDED", "FAILED"].includes(step.state) ||
      (step.retryable !== undefined && typeof step.retryable !== "boolean") ||
      (step.reason !== undefined && typeof step.reason !== "string")
    )
      throw new Error("Invalid bucket setup step")
    if (step.state === "FAILED") {
      if (name === requested[0] || previous?.steps.some((item) => item.step === name && item.state === "SUCCEEDED"))
        throw new Error("Inconsistent bucket setup progress")
      failed.push(name)
    }
  }
  if (setup.state !== (failed.length ? "PARTIAL" : "SUCCEEDED")) throw new Error("Inconsistent bucket setup result")
  return { setup, failed }
}

export function bucketProvisioner(
  available: () => Promise<boolean>,
  write: (body: string, setup?: string) => Promise<GetOperationResponse>,
  read: (operation: string) => Promise<GetOperationResponse>,
) {
  return async (input: Input): Promise<BucketSetupResult> => {
    const { bucket } = input
    const requested = requestedSteps(input)
    function attempt(previous?: BucketSetup): Continue {
      const requestId = randomUUID()
      const operation = (previous ? "resume-bucket-provisioning-" : "provision-bucket-") + requestId
      const request: ProvisionBucketRequest | ResumeBucketProvisioningRequest = previous
        ? { etag: previous.etag, requestId }
        : { ...input, requestId }
      const body = JSON.stringify(request)
      if (new TextEncoder().encode(body).length > 16 * 1024) throw new Error("Bucket setup request too large")

      function result(value: GetOperationResponse): BucketSetupResult {
        const checked = checkSetup(value, operation, bucket, requested, previous)
        if (!checked) return { state: "PENDING", next: async () => result(await read(operation)) }
        if ("status" in checked) return { state: "FAILED", status: checked.status }
        const { setup, failed } = checked
        if (!failed.length) return { state: "SUCCEEDED" }
        const retryable = setup.steps.every((item) => item.state !== "FAILED" || item.retryable === true)
        return { state: "PARTIAL", failed, next: retryable ? attempt(setup) : undefined }
      }
      // A transport failure can follow a committed change. Only an explicit confirmation may send these same bytes again.
      return async function send() {
        if (!(await available())) throw new Error("Bucket provisioning unavailable")
        let response: GetOperationResponse
        try {
          response = await write(body, previous?.name.slice("bucketSetups/".length))
        } catch (error) {
          const status = (error as { status?: number })?.status
          if ((error as Error)?.name === "AbortError" || (status && status < 500 && status !== 408)) throw error
          return { state: "UNCONFIRMED", next: send }
        }
        return result(response)
      }
    }
    return attempt()()
  }
}
export type BucketProvisioner = ReturnType<typeof bucketProvisioner>
