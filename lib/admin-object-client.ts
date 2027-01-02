import forge from "node-forge"
import { objectContract, objectRoutes, type ObjectMethod } from "./admin-object-contract"
import { adminV5 } from "./admin-v5-contract"
import { adminRequestHeaders } from "./admin-request-headers"
import { validBucket } from "./admin-listings"
import { objectRequestBody } from "./admin-objects"
import { randomUUID } from "./functions"
import type { ApiClient, ApiTransport } from "./api-client"

type Selector = { object: string; versionId?: string; revision?: string }
export type ProtectionChange =
  | { legalHoldEnabled: boolean }
  | { clearRetention: true }
  | { retention: { mode: "GOVERNANCE" | "COMPLIANCE"; retainUntilTime: string } }
type Options = {
  bucket?: string
  upload?: string
  partNumber?: number
  query?: URLSearchParams
  body?: string
  scope?: AbortSignal
  feature?: "UPLOAD_CANCEL_VIEW" | "RECOVERY_DETAILS,UPLOAD_RECOVERY_REASON"
}
export type ObjectMedia = {
  uri: string
  revision?: string
  fileName?: string
  contentType?: string
  sizeBytes?: string
  expireTime: string
}
export type ObjectClient = ReturnType<typeof createObjectClient>
const mediaPrefix = "/rustfs/admin/media/objectDownloads/"
const contract = { "X-RustFS-Admin-Contract": objectContract }

export function resourceId(name: string, collection: string) {
  const [group, id, ...suffix] = name.split("/")
  if (group !== collection || suffix.length || !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,1023}$/.test(id ?? ""))
    throw new Error("Invalid object resource")
  return id
}

function validateMedia(ticket: ObjectMedia) {
  if (
    typeof ticket.uri !== "string" ||
    !ticket.uri.startsWith(mediaPrefix) ||
    !(Date.parse(ticket.expireTime) > Date.now())
  )
    throw new Error("Invalid or expired object download")
  return resourceId(ticket.uri.slice("/rustfs/admin/media/".length), "objectDownloads")
}

function matchesRange(range: string, response: Response, total?: string) {
  const bytes = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range") ?? "")
  if (!bytes) return false
  const [start, end, length] = bytes.slice(1).map(BigInt)
  const [from, to] = range.slice(6).split("-")
  const first = from ? BigInt(from) : length > BigInt(to) ? length - BigInt(to) : 0n
  const last = from && to && BigInt(to) < length ? BigInt(to) : length - 1n
  const size = response.headers.get("Content-Length")
  return (
    start === first &&
    end === last &&
    start <= end &&
    (!total || total === bytes[3]) &&
    (size === null || String(end - start + 1n) === size)
  )
}

export async function partChecksum(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
    return { hex: forge.util.bytesToHex(String.fromCharCode(...digest)), base64: btoa(String.fromCharCode(...digest)) }
  }
  const hash = forge.md.sha256.create()
  for (let offset = 0; offset < bytes.length; offset += 32768)
    hash.update(String.fromCharCode(...bytes.subarray(offset, offset + 32768)))
  const sum = hash.digest()
  return { hex: sum.toHex(), base64: forge.util.encode64(sum.bytes()) }
}

export function createObjectClient(
  endpoint: Pick<ApiClient, "resolveUrl">,
  transport: ApiTransport & Partial<Pick<import("./aws4fetch").AwsClient, "sign">>,
  session: AbortSignal,
  unauthorized: (url: string) => Promise<unknown> | void,
  responseError: (response: Response) => Promise<Error>,
  requireMethod?: (name: ObjectMethod) => Promise<void>,
) {
  function management(path: string) {
    // The configured management endpoint may be mounted below an installation prefix.
    const discovery = adminV5.GetApiCapabilities.path
    const base = endpoint.resolveUrl(discovery)
    if (!base.endsWith(discovery)) throw new Error("Invalid management endpoint")
    return base.slice(0, -discovery.length) + path
  }

  const scoped = (signal?: AbortSignal) => (signal ? AbortSignal.any([session, signal]) : session)
  async function check(response: Response, url: string) {
    if (!response.ok) {
      if (response.status === 401) await unauthorized(url)
      throw await responseError(response)
    }
  }

  async function request(
    name: Exclude<ObjectMethod, "ReadObjectDownload">,
    { bucket, upload, partNumber, body, query, scope, feature }: Options = {},
    part?: { file: Blob; hash: Awaited<ReturnType<typeof partChecksum>> },
  ) {
    const route = objectRoutes[name]
    const signal = AbortSignal.any([scoped(scope), AbortSignal.timeout(part ? 300000 : 60000)])
    signal.throwIfAborted()
    if (route.path.includes("{bucket}") && (!bucket || !validBucket(bucket) || !/^[-A-Za-z0-9._]+$/.test(bucket)))
      throw new Error("Invalid object bucket")
    if (route.path.includes("{upload}")) resourceId("objectUploads/" + (upload ?? ""), "objectUploads")
    if (
      (route.method === "PUT") !== !!part ||
      (part && (!partNumber || !Number.isSafeInteger(partNumber) || partNumber < 1))
    )
      throw new Error("Invalid part")
    if ((route.method === "POST") !== (body !== undefined)) throw new Error("Invalid object request body")
    const path = route.path
      .replace("{bucket}", bucket ?? "")
      .replace("{upload}", upload ?? "")
      .replace("{partNumber}", String(partNumber))
    const url = management(path + (query?.size ? "?" + query.toString().replaceAll("+", "%20") : ""))
    if (name === "CreateObjectDownload" || name === "CreateObjectZipDownload")
      await requireMethod?.("ReadObjectDownload")
    await requireMethod?.(name)
    signal.throwIfAborted()
    const response = await transport.fetch(url, {
      ...(part && { aws: { allHeaders: true } }),
      method: route.method,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal,
      headers: {
        ...contract,
        ...(feature && { "X-RustFS-Admin-Features": feature }),
        ...(part
          ? {
              Accept: "application/json",
              "Content-Type": "application/octet-stream",
              "Content-Digest": "sha-256=:" + part.hash.base64 + ":",
              "X-Amz-Content-Sha256": part.hash.hex,
            }
          : adminRequestHeaders(route.method, body)),
      },
      body: part?.file ?? body,
    })
    await check(response, url)
    const asynchronous = name === "CreateObjectDeletion" || name === "CreateObjectTransfer"
    if (
      (response.status !== 200 && !(asynchronous && response.status === 202)) ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get("Content-Type") ?? "")
    )
      throw new Error("Expected an Admin API JSON response")
    const result = await response.json()
    signal.throwIfAborted()
    return result
  }

  async function download(bucket: string, input: Selector, intent: "DOWNLOAD" | "PREVIEW", scope?: AbortSignal) {
    const body = objectRequestBody(bucket, { ...input, intent, requestId: randomUUID() } as Selector)
    const ticket = await request("CreateObjectDownload", { bucket, body, scope })
    const id = validateMedia(ticket)
    if (
      ticket.name !== "objectDownloads/" + id ||
      ticket.intent !== intent ||
      ticket.object !== input.object ||
      (input.versionId !== undefined && ticket.versionId !== input.versionId) ||
      (input.revision !== undefined && ticket.revision !== input.revision)
    )
      throw new Error("Unexpected object download")
    return ticket as ObjectMedia
  }

  async function mediaRequest(
    ticket: ObjectMedia,
    { range, scope, resource }: { range?: string; scope?: AbortSignal; resource?: string } = {},
  ) {
    const id = validateMedia(ticket)
    await requireMethod?.("ReadObjectDownload")
    const path = objectRoutes.ReadObjectDownload.path.replace("{download}", id)
    if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) throw new Error("Invalid object byte range")
    const url = management(path + (resource ? "?resource=" + encodeURIComponent(resource) : ""))
    const signal = scoped(scope)
    signal.throwIfAborted()
    const init = {
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal,
      headers: { ...contract, ...(range && { Range: range }) },
      aws: { allHeaders: true },
    } as const
    return { url, init }
  }
  async function read(ticket: ObjectMedia, options?: Parameters<typeof mediaRequest>[1]) {
    const { url, init } = await mediaRequest(ticket, options)
    const response = await transport.fetch(url, init)
    await check(response, url)
    if (
      response.status !== (options?.range ? 206 : 200) ||
      (options?.range && !matchesRange(options.range, response, options.resource ? undefined : ticket.sizeBytes))
    ) {
      await response.body?.cancel()
      throw new Error("Unexpected object stream status")
    }
    return response
  }

  async function signMedia(ticket: ObjectMedia, options?: Parameters<typeof mediaRequest>[1]) {
    const { url, init } = await mediaRequest(ticket, options)
    if (!transport.sign) throw new Error("Media signing unavailable")
    return transport.sign(url, init)
  }

  async function writePart(upload: string, partNumber: number, file: Blob, scope?: AbortSignal) {
    const hash = await partChecksum(file)
    const receipt = await request("WriteObjectUploadPart", { upload, partNumber, scope }, { file, hash })
    if (
      receipt?.partNumber !== partNumber ||
      receipt.sizeBytes !== String(file.size) ||
      receipt.sha256 !== hash.hex ||
      !receipt.etag
    )
      throw new Error("Unexpected object part receipt")
    return hash.hex
  }

  // A lost reply is ambiguous. Reusing its ID keeps bindCurrent and restore tied to
  // the original generation even if another client has since replaced this key.
  const pending = new Map<string, { intent: string; requestId: string }>()
  session.addEventListener("abort", () => pending.clear(), { once: true })
  async function update(
    bucket: string,
    method: "UpdateObjectProtection" | "CreateEmptyObject" | "RestoreObjectVersion",
    input: Selector & Record<string, unknown>,
  ) {
    session.throwIfAborted()
    const key = JSON.stringify([bucket, method, input.object])
    const intent = objectRequestBody(bucket, input)
    const previous = pending.get(key)
    const attempt = previous?.intent === intent ? previous : { intent, requestId: randomUUID() }
    const body = objectRequestBody(bucket, { ...input, requestId: attempt.requestId })
    pending.set(key, attempt)
    const result = await request(method, { bucket, body }).catch((error) => {
      const { status, reason } = error as { status?: number; reason?: string }
      // Keep ambiguous failures, including timeouts and in-progress claims, pending for reconciliation.
      if (
        status &&
        status >= 400 &&
        status < 500 &&
        ![408, 425, 429].includes(status) &&
        !/PENDING|IN_PROGRESS|UNCONFIRMED|RECONCILING/.test(reason ?? "") &&
        pending.get(key) === attempt
      )
        pending.delete(key)
      throw error
    })
    if (
      result?.object !== input.object ||
      !result.revision ||
      (method === "UpdateObjectProtection" && input.versionId !== undefined && input.versionId !== result.versionId) ||
      (method === "CreateEmptyObject" && result.sizeBytes !== "0")
    )
      throw new Error("Invalid object mutation receipt")
    if (pending.get(key) === attempt) pending.delete(key)
    return result
  }

  return { request, download, read, signMedia, writePart, update }
}
