import { checkPage, pageQuery } from "./admin-listings"
import { objectRequestBody } from "./admin-objects"
import { parseUint64 } from "./admin-values"
import type {
  CreateObjectDeletionRequest as Deletion,
  CreateObjectTransferRequest as Transfer,
  GetOperationResponse as Operation,
  ListOperationResultsResponse as Results,
} from "./admin-v5-contract"

type Item = { object: string; versionId?: string }
type Outcome =
  | "SUCCEEDED"
  | "FAILED"
  | "CANCELLED"
  | "PARTIAL"
  | "UNCONFIRMED"
  | "RUNNING"
  | "COPIED_SOURCE_RETAINED"
  | "COPIED_DELETE_UNCONFIRMED"
export type ObjectJob = {
  name: string
  state: Outcome
  code?: number
  counts?: { deleted: string; failed: string; skipped: string }
  read?: () => Promise<ObjectJob>
  results?: (filter?: "FAILED") => Promise<DeletionPage>
}
export type DeletionPage = {
  filter?: "FAILED"
  items: Array<{ sequence: string; item?: Item; state: Results["results"][number]["state"] }>
  next?: () => Promise<DeletionPage>
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error("Invalid object operation")
}

function validateFile(bucket: string, { object, versionId }: Item, exact = false) {
  objectRequestBody(bucket, { object, versionId })
  check(
    (exact || !object.endsWith("/")) &&
      (versionId === undefined ||
        versionId === "null" ||
        (typeof versionId === "string" &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(versionId) &&
          versionId !== "00000000-0000-0000-0000-000000000000")),
  )
}

export function deletionBody(bucket: string, input: Deletion) {
  check(input.confirm === true && typeof input.allVersions === "boolean" && !("bindingEtag" in input))
  if (input.scope === "PREFIX") {
    check(!("objects" in input || "object" in input || "versionId" in input))
    objectRequestBody(bucket, { object: input.prefix })
    check(input.prefix.endsWith("/") && /[^/]/.test(input.prefix))
  } else if (input.scope === "EXACT") {
    check(!("objects" in input || "prefix" in input) && (!input.allVersions || !("versionId" in input)))
    validateFile(bucket, input, true)
  } else {
    check(
      input.scope === "SELECTION" &&
        !input.allVersions &&
        !("object" in input || "versionId" in input || "prefix" in input),
    )
    check(Array.isArray(input.objects) && input.objects.length > 0 && input.objects.length <= 1000)
    const seen = new Set<string>()
    for (const item of input.objects) {
      check(Object.keys(item).every((key) => key === "object" || key === "versionId"))
      validateFile(bucket, item)
      seen.add(JSON.stringify([item.object, item.versionId]))
    }
    check(seen.size === input.objects.length)
  }
  const body = JSON.stringify(input)
  check(new TextEncoder().encode(body).length <= 1024 * 1024)
  return body
}

export function transferBody(input: Transfer) {
  const { source, destination, mode, expectedSourceContentEtag } = input
  check((mode === "MOVE" || mode === "COPY") && !("versionId" in destination) && !("overwrite" in input))
  validateFile(source.bucket, source)
  validateFile(destination.bucket, destination)
  check(source.bucket !== destination.bucket || source.object !== destination.object)
  check(
    expectedSourceContentEtag === undefined ||
      (typeof expectedSourceContentEtag === "string" && /^[!-~]{1,128}$/.test(expectedSourceContentEtag)),
  )
  return JSON.stringify({ source, destination, mode, expectedSourceContentEtag })
}

function transferOutcome(input: Transfer, { metadata, response }: Operation): Outcome {
  check(response && "@type" in response && response["@type"] === "type.googleapis.com/rustfs.admin.v5.TransferResult")
  const { source, destination, steps, state } = response
  check(
    source.bucket === input.source.bucket &&
      source.object === input.source.object &&
      source.versionId === input.source.versionId &&
      destination?.bucket === input.destination.bucket &&
      destination.object === input.destination.object,
  )
  check(Array.isArray(steps) && steps[0]?.step === "COPY" && steps[0].state === "SUCCEEDED")
  if (input.mode === "COPY") {
    check(metadata.state === "SUCCEEDED" && steps.length === 1 && state === "COPIED")
    return "SUCCEEDED"
  }
  const removal = steps[1]
  check(steps.length === 2 && removal?.step === "DELETE_SOURCE")
  if (state === "MOVED") {
    check(metadata.state === "SUCCEEDED" && removal.state === "SUCCEEDED")
    return "SUCCEEDED"
  }
  check(
    (state === "COPIED_DELETE_UNCONFIRMED" || state === "COPIED_SOURCE_RETAINED") &&
      metadata.state === "PARTIAL" &&
      removal.state === "FAILED" &&
      removal.reason === state.slice("COPIED_".length) &&
      removal.retryable === false,
  )
  return state
}

function deletionItems(input: Deletion): Item[] | undefined {
  if (input.scope === "SELECTION") return input.objects
  if (input.scope === "EXACT" && !input.allVersions) return [input]
}

type Transport = {
  write: () => Promise<Operation>
  read: () => Promise<Operation>
  results: (query: URLSearchParams) => Promise<Results>
}

function resultReader(
  name: string,
  items: Item[] | undefined,
  load: Transport["results"],
  counts?: { total: bigint; failed: bigint },
) {
  async function page(filter?: "FAILED", last = 0n, seen = 0n, pageToken?: string): Promise<DeletionPage> {
    const query = { pageSize: 20, pageToken }
    const params = pageQuery(query)
    if (filter) params.set("filter", 'state = "FAILED"')
    const { results, nextPageToken } = await load(params)
    // A bounded scan can exhaust its budget before it finds a matching row.
    check(Array.isArray(results) && (filter || results.length))
    checkPage(query, results.length, nextPageToken)
    const rows = results.map(({ sequence, name: rowName, inputIndex, state }) => {
      const current = parseUint64(sequence, true)
      const position = current - 1n
      check(rowName === name + "/results/" + position)
      if (filter) check(state === filter && current > last)
      else
        check(current === last + 1n && ["SUCCEEDED", "FAILED", "SKIPPED", "CANCELLED", "UNCONFIRMED"].includes(state))
      last = current
      check(
        inputIndex === undefined ||
          (items && Number.isSafeInteger(inputIndex) && inputIndex < items.length && BigInt(inputIndex) === position),
      )
      return { sequence, item: inputIndex === undefined ? undefined : items?.[inputIndex], state }
    })
    const end = seen + BigInt(rows.length)
    const upper = counts?.total ?? (items && BigInt(items.length))
    check(upper === undefined || (nextPageToken ? last < upper : last <= upper))
    const expected = filter ? counts?.failed : counts?.total
    check(expected === undefined || (nextPageToken ? end <= expected : end === expected))
    return { filter, items: rows, next: nextPageToken ? () => page(filter, last, end, nextPageToken) : undefined }
  }
  return (filter?: "FAILED") => page(filter)
}

export async function objectJob(
  name: string,
  bucket: string,
  input: Transfer | Deletion,
  transport: Transport,
): Promise<ObjectJob> {
  const read = async () => decode(await transport.read())
  function decode({ name: actual, done, metadata, response, error }: Operation): ObjectJob {
    check(
      actual === name &&
        metadata.target === "buckets/" + bucket &&
        typeof done === "boolean" &&
        typeof metadata.resultsAvailable === "boolean" &&
        typeof metadata.cancelable === "boolean",
    )
    const { state, resultsAvailable } = metadata
    const deletion = "scope" in input
    check(deletion || (!resultsAvailable && !metadata.cancelable))
    if (!done) {
      check((state === "PENDING" || state === "RUNNING") && response === undefined && error === undefined)
      return { name, state: "RUNNING", read }
    }
    check(!metadata.cancelable)
    const items = deletion ? deletionItems(input) : undefined
    if (error !== undefined) {
      check(
        (state === "FAILED" || (deletion && state === "CANCELLED")) &&
          response === undefined &&
          Number.isInteger(error.code),
      )
      return {
        name,
        state,
        code: error.code,
        results: resultsAvailable ? resultReader(name, items, transport.results) : undefined,
      }
    }
    if (!deletion) return { name, state: transferOutcome(input, { name, done, metadata, response }) }
    check(response && "@type" in response && response["@type"] === "type.googleapis.com/rustfs.admin.v5.DeletionResult")
    check((state === "SUCCEEDED" || state === "PARTIAL") && state === response.state)
    const { deletedCount: deleted, failedCount: failed, skippedCount: skipped } = response
    const removed = parseUint64(deleted)
    const failedCount = parseUint64(failed)
    const incomplete = failedCount + parseUint64(skipped)
    const total = removed + incomplete
    check(
      (state === "SUCCEEDED" ? incomplete === 0n : removed > 0n && incomplete > 0n) &&
        (!items || total === BigInt(items.length)) &&
        resultsAvailable === total > 0n,
    )
    return {
      name,
      state,
      counts: { deleted, failed, skipped },
      results: resultsAvailable
        ? resultReader(name, items, transport.results, { total, failed: failedCount })
        : undefined,
    }
  }
  try {
    return decode(await transport.write())
  } catch (error) {
    const status = (error as { status?: number })?.status
    if ((error as Error)?.name === "AbortError" || (status && status < 500 && status !== 408)) throw error
    // A lost reply is not permission to repeat the mutation. Its UUID identifies a read-only lookup.
    return { name, state: "UNCONFIRMED", read }
  }
}
