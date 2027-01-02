import forge from "node-forge"
import type { ApiClient, ApiTransport } from "./api-client"
import {
  adminV5,
  type CreateIamImportRequest,
  type CreateUploadRequest,
  type CreateUploadResponse,
  type WriteUploadResponse,
  type ListOperationResultsResponse,
} from "./admin-v5-contract"
import { randomUUID } from "./functions"
import { checkPage, pageQuery } from "./admin-listings"

const imports = ["CreateIamImport", "CreateUpload", "WriteUpload", "GetOperation"] as const
const exports = ["CreateIamExport", "DownloadArtifact"] as const
export const iamArchiveMethods = [...exports, "CreateIamImport", "CreateUpload", "WriteUpload"] as const

type Method = (typeof iamArchiveMethods)[number] | "GetOperation" | "ListOperationResults"
type Send = (
  route: (typeof adminV5)[Method],
  options: { id?: string; body?: string; query?: URLSearchParams; scope?: AbortSignal },
) => Promise<unknown>

export const maxIamArchiveSize = 10 * 1024 * 1024

export type IamImportCounts = { applied: number; skipped: number; failed: number; unconfirmed: number }
const targets = {
  policies: "IAM Policies",
  users: "Users",
  groups: "User Groups",
  serviceAccounts: "Access Keys",
  userPolicyBindings: "User policies",
  groupPolicyBindings: "Group policies",
  stsPolicyBindings: "STS policies",
} as const
const outcomes = { SUCCEEDED: "applied", SKIPPED: "skipped", FAILED: "failed", UNCONFIRMED: "unconfirmed" } as const

type ResultReader = (request?: AbortSignal) => Promise<IamImportPage>
export type IamImportPage = {
  items: { name: string; sequence: string; kind: string; state: keyof IamImportCounts }[]
  next?: ResultReader
}
export type IamImportPreview = {
  name: string
  counts: IamImportCounts
  results?: ResultReader
  apply?: () => Promise<IamImportPreview>
}

export class IamImportLookup extends Error {
  readonly operation: string
  readonly read: () => Promise<IamImportPreview>

  constructor(operation: string, read: () => Promise<IamImportPreview>) {
    super("IAM import status unavailable")
    this.operation = operation
    this.read = read
  }
}

function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error("Invalid IAM archive response")
}

function sha256(buffer: ArrayBuffer) {
  const hash = forge.md.sha256.create()
  const bytes = new Uint8Array(buffer)
  // Keep binary strings below the argument limit, including on insecure HTTP origins.
  for (let i = 0; i < bytes.length; i += 32768) hash.update(String.fromCharCode(...bytes.subarray(i, i + 32768)))
  return hash.digest().toHex()
}

function count(value: unknown) {
  requireValid(typeof value === "string" && /^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value)))
  return Number(value)
}

function record(value: unknown): Record<string, unknown> {
  requireValid(value && typeof value === "object" && !Array.isArray(value))
  return value as Record<string, unknown>
}

export function iamArchiveClient(
  supports: (method: Method) => Promise<boolean>,
  send: Send,
  api: Pick<ApiClient, "resolveUrl">,
  transport: ApiTransport,
  signal: AbortSignal,
  unauthorized: (url: string) => Promise<void>,
) {
  async function available(methods: readonly Method[]) {
    for (const method of methods) if (!(await supports(method))) return false
    return true
  }

  async function transfer(path: string, bytes?: ArrayBuffer, digest?: string) {
    const url = api.resolveUrl(path)
    const scope = AbortSignal.any([signal, AbortSignal.timeout(60_000)])
    scope.throwIfAborted()
    const response = await transport.fetch(url, {
      method: bytes ? "PUT" : "GET",
      signal: scope,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      ...(bytes && { body: bytes }),
      headers:
        bytes && digest
          ? { Accept: "application/json", "Content-Type": "application/octet-stream", "X-Amz-Content-Sha256": digest }
          : { Accept: "application/zip" },
    })
    scope.throwIfAborted()
    if (response.status === 401) await unauthorized(url)
    requireValid(
      response.status === 200 &&
        response.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase() ===
          (bytes ? "application/json" : "application/zip"),
    )
    return response
  }

  async function exportIamArchive() {
    if (!(await available(exports))) return undefined
    const requestId = randomUUID()
    const operation = record(
      await send(adminV5.CreateIamExport, { body: "{}", query: new URLSearchParams({ requestId }) }),
    )
    const metadata = record(operation.metadata)
    requireValid(
      operation.name === "operations/create-iam-export-" + requestId &&
        operation.done === true &&
        metadata.target === "iamExports" &&
        metadata.state === "SUCCEEDED" &&
        !operation.error,
    )
    const artifact = record(operation.response)
    const size = count(artifact.sizeBytes)
    requireValid(
      artifact.name === "artifacts/" + requestId &&
        artifact.mediaType === "application/zip" &&
        size > 0 &&
        size <= maxIamArchiveSize &&
        typeof artifact.expireTime === "string" &&
        Date.parse(artifact.expireTime) > Date.now(),
    )
    const response = await transfer(adminV5.DownloadArtifact.path.replace("{artifact}", requestId))
    requireValid(
      response.headers
        .get("Cache-Control")
        ?.split(",")
        .some((value) => value.trim().toLowerCase() === "no-store") &&
        response.headers.get("Content-Length") === String(size),
    )
    const bytes = await response.arrayBuffer()
    signal.throwIfAborted()
    requireValid(bytes.byteLength === size && sha256(bytes) === artifact.sha256)
    return new Blob([bytes], { type: "application/zip" })
  }

  function resultReader(id: string, counts: IamImportCounts): ResultReader {
    const total = counts.applied + counts.skipped + counts.failed + counts.unconfirmed
    const read =
      (offset: number, remaining: IamImportCounts, pageToken?: string): ResultReader =>
      async (request) => {
        const scope = request ? AbortSignal.any([signal, request]) : signal
        scope.throwIfAborted()
        requireValid(await supports("ListOperationResults"))
        const query = { pageSize: 20, pageToken }
        const { results, nextPageToken } = (await send(adminV5.ListOperationResults, {
          id,
          scope,
          query: pageQuery(query),
        })) as ListOperationResultsResponse
        scope.throwIfAborted()
        requireValid(Array.isArray(results))
        checkPage(query, results.length, nextPageToken)
        const left = { ...remaining }
        const items: IamImportPage["items"] = []
        for (const { name, sequence, inputIndex, state, target, retryable } of results) {
          requireValid(
            inputIndex !== undefined &&
              Number.isSafeInteger(inputIndex) &&
              inputIndex >= 0 &&
              name === "operations/" + id + "/results/" + inputIndex &&
              sequence === String(inputIndex + 1) &&
              typeof target === "string" &&
              Object.hasOwn(targets, target) &&
              state !== "CANCELLED" &&
              Object.hasOwn(outcomes, state) &&
              retryable === false,
          )
          // Result names are the operation plus the zero-based archive index.
          if (inputIndex < offset + items.length) continue
          const outcome = outcomes[state]
          requireValid(inputIndex === offset + items.length && left[outcome]-- > 0)
          items.push({ name, sequence, kind: targets[target as keyof typeof targets], state: outcome })
        }
        const end = offset + items.length
        requireValid(items.length && (nextPageToken ? end < total : end === total))
        return { items, next: nextPageToken ? read(end, left, nextPageToken) : undefined }
      }
    return read(0, counts)
  }

  async function submit(input: CreateIamImportRequest, expireTime: string): Promise<IamImportPreview> {
    const requestId = randomUUID()
    const id = "create-iam-import-" + requestId
    const name = "operations/" + id
    let consumed = false
    async function poll(scope: AbortSignal, first?: Record<string, unknown>): Promise<IamImportPreview> {
      let receipt = first
      for (;;) {
        if (!receipt) {
          scope.throwIfAborted()
          requireValid(await supports("GetOperation"))
          receipt = record(await send(adminV5.GetOperation, { id, scope }))
        }
        const metadata = record(receipt.metadata)
        requireValid(
          receipt.name === name &&
            metadata.target === "iamImports" &&
            metadata.validateOnly === input.validateOnly &&
            !receipt.error,
        )
        if (receipt.done === true) {
          const result = record(receipt.response)
          const counts = {
            applied: count(result.applied),
            skipped: count(result.skipped),
            failed: count(result.failed),
            unconfirmed: count(result.unconfirmed),
          }
          const partial = counts.failed || counts.unconfirmed || (!input.validateOnly && counts.skipped)
          requireValid(
            metadata.state === (partial ? "PARTIAL" : "SUCCEEDED") &&
              counts.applied + counts.skipped + counts.failed + counts.unconfirmed === metadata.totalCount &&
              (!input.validateOnly || counts.applied === 0) &&
              (input.validateOnly
                ? partial || (typeof result.planId === "string" && /^[a-f0-9]{64}$/.test(result.planId))
                : result.planId === input.planId),
          )
          const summary: IamImportPreview = { name, counts }
          if (
            metadata.resultsAvailable === true &&
            metadata.totalCount > 0 &&
            (await supports("ListOperationResults"))
          ) {
            summary.results = resultReader(id, counts)
          }
          if (input.validateOnly && !partial) {
            summary.apply = async () => {
              requireValid(!consumed)
              consumed = true
              requireValid(Date.parse(expireTime) > Date.now() && (await available(imports)))
              return submit({ upload: input.upload, validateOnly: false, planId: result.planId as string }, expireTime)
            }
          }
          return summary
        }
        requireValid(
          receipt.done === false && (metadata.state === "RUNNING" || metadata.state === "PENDING") && !receipt.response,
        )
        await new Promise((resolve) => setTimeout(resolve, 500))
        receipt = undefined
      }
    }

    const timeout = () => AbortSignal.any([signal, AbortSignal.timeout(60_000)])
    const scope = timeout()
    let accepted = false
    try {
      const response = await send(adminV5.CreateIamImport, {
        body: JSON.stringify(input),
        query: new URLSearchParams({ requestId }),
        scope,
      })
      accepted = true
      return await poll(scope, record(response))
    } catch (error) {
      const status = (error as { status?: number })?.status
      if (signal.aborted || (!accepted && status && status < 500 && status !== 408)) throw error
      // The operation ID is known even if the POST response was lost. Never repeat the upload or create.
      throw new IamImportLookup(name, () => poll(timeout()))
    }
  }

  async function prepare(file: File): Promise<IamImportPreview> {
    requireValid(file.size > 0 && file.size <= maxIamArchiveSize && (await available(imports)))
    const bytes = await file.arrayBuffer()
    requireValid(bytes.byteLength === file.size)
    const requestId = randomUUID()
    const binding: CreateUploadRequest = {
      purpose: "IAM_IMPORT",
      target: "iamImports",
      sizeBytes: String(file.size),
      sha256: sha256(bytes),
    }
    const upload = (await send(adminV5.CreateUpload, {
      query: new URLSearchParams({ requestId }),
      body: JSON.stringify(binding),
    })) as CreateUploadResponse
    requireValid(
      upload?.name === "uploads/" + requestId &&
        upload.state === "PENDING" &&
        upload.purpose === binding.purpose &&
        upload.target === binding.target &&
        upload.sha256 === binding.sha256 &&
        upload.sizeBytes === binding.sizeBytes &&
        Date.parse(upload.expireTime) > Date.now(),
    )
    const response = await transfer(adminV5.WriteUpload.path.replace("{upload}", requestId), bytes, binding.sha256)
    const stored: WriteUploadResponse = await response.json()
    signal.throwIfAborted()
    requireValid(
      stored?.name === upload.name &&
        stored.state === "READY" &&
        stored.sha256 === binding.sha256 &&
        stored.sizeBytes === binding.sizeBytes,
    )
    return submit({ upload: upload.name, validateOnly: true }, upload.expireTime)
  }

  async function getIamImporter() {
    return (await available(imports)) ? prepare : undefined
  }
  return { exportIamArchive, getIamImporter }
}
