import type { ManagedTask, TaskHandler, TaskLifecycleStatus } from "./task-manager"
import { createTaskId } from "./task-id"
import { getUploadContentType } from "./upload-content-type"
import type { ConsoleCapability } from "./permission-capabilities"
import type { PermissionResourceContext } from "./permission-resources"
import { partChecksum, resourceId, type ObjectClient } from "./admin-object-client"
import { parseUint64, validEtag } from "./admin-values"
import { randomUUID } from "./functions"

export type UploadStatus = "pending" | "running" | "completed" | "failed" | "canceled" | "paused" | "canceling"
const maxPartSize = 128 * 1024 ** 2
const maxParts = 10000
type Upload = { id: string; etag: string; partSize: number; partCount: number }
export interface UploadTask extends ManagedTask<UploadStatus> {
  kind: "upload"
  file: File
  bucketName: string
  key: string
  actionLabel: string
  displayName: string
  createRequestId: string
  createBody?: string
  createMayExist?: boolean
  unconfirmedUploadId?: string
  recoveryReason?: string
  creating?: Promise<void>
  upload?: Upload
  completeRequestId?: string
  cancelRequestId?: string
  cancelEtag?: string
  cancelDenied?: boolean
  bucketEtag?: string
}

export interface UploadTaskConfig {
  chunkSize?: number
  maxRetries?: number
  retryDelay?: number
  checkCapability?: (capability: ConsoleCapability, context: PermissionResourceContext) => Promise<boolean>
}

export interface UploadTaskHelpers {
  handler: TaskHandler<UploadTask>
  createTasks: (
    items: { file: File; key: string; bucketEtag?: string; upload?: Upload }[],
    bucketName: string,
  ) => UploadTask[]
}

const lifecycle: TaskLifecycleStatus<UploadStatus> = {
  pending: "pending",
  running: "running",
  completed: "completed",
  failed: "failed",
  canceled: "canceled",
  paused: "paused",
  canceling: "canceling",
}

type UploadClient = Pick<ObjectClient, "request" | "writePart">

const recoveryDetails = "RECOVERY_DETAILS,UPLOAD_RECOVERY_REASON"

export class UploadUnconfirmed extends Error {
  readonly reason: string
  constructor(state: string, reason?: string) {
    super("Upload unconfirmed (" + state + ")")
    this.name = "UploadUnconfirmed"
    this.reason = reason && /^[A-Z_]{1,96}$/.test(reason) ? reason : state
  }
}

export class UploadExpired extends Error {
  constructor() {
    super("Upload expired")
  }
}

function checkUploadState(value: { state: string; recoveryReason?: string }) {
  if (value.state === "EXPIRED") throw new UploadExpired()
  if (
    ["RESERVED", "PREPARED", "INSTALLING", "FINALIZING", "RECONCILING", "ABORTING", "CLEANUP_PENDING"].includes(
      value.state,
    )
  )
    throw new UploadUnconfirmed(value.state, value.recoveryReason)
}

function part(task: UploadTask, number: number) {
  const { partSize, partCount } = task.upload!
  if (!Number.isSafeInteger(number) || number < 1 || number > partCount) throw new Error("Invalid uploaded part number")
  return task.file.slice((number - 1) * partSize, number * partSize)
}

async function confirmedParts(client: UploadClient, task: UploadTask, scope: AbortSignal) {
  const { id, etag, partCount, partSize } = task.upload!
  const confirmed = new Set<number>()
  const tokens = new Set<string>()
  let revision: string | undefined
  let token: string | undefined
  let total = 0
  do {
    const query = new URLSearchParams({ view: "SESSION", pageSize: "100" })
    if (token && revision) {
      query.set("pageToken", token)
      query.set("partsRevision", revision)
    }
    const state = await client.request("GetObjectUpload", { upload: id, feature: recoveryDetails, query, scope })
    if (state?.name === "objectUploads/" + id) checkUploadState(state)
    if (
      state?.name !== "objectUploads/" + id ||
      state.etag !== etag ||
      state.state !== "OPEN" ||
      state.bucket !== task.bucketName ||
      state.object !== task.key ||
      state.sizeBytes !== String(task.file.size) ||
      state.partCount !== partCount ||
      state.partSizeBytes !== String(partSize) ||
      !Array.isArray(state.parts) ||
      !state.partsRevision ||
      (revision !== undefined && revision !== state.partsRevision)
    )
      throw new Error("Upload session changed")
    revision = state.partsRevision
    for (const receipt of state.parts) {
      const slice = part(task, receipt.partNumber)
      if (
        confirmed.has(receipt.partNumber) ||
        receipt.sizeBytes !== String(slice.size) ||
        !validEtag(receipt.etag) ||
        receipt.sha256 !== (await partChecksum(slice)).hex
      )
        throw new Error("Unexpected upload receipt")
      scope.throwIfAborted()
      confirmed.add(receipt.partNumber)
      total += slice.size
    }
    token = state.nextPageToken
    if (token !== undefined) {
      if (!state.parts.length || typeof token !== "string" || !token || tokens.has(token))
        throw new Error("Invalid upload cursor")
      tokens.add(token)
    } else if (state.receivedBytes !== String(total)) throw new Error("Invalid uploaded size")
  } while (token)
  return confirmed
}

async function cancelUpload(client: UploadClient, task: UploadTask) {
  // A local abort cannot cancel a server-side upload. Wait for an in-flight allocation first.
  try {
    await task.creating
  } catch {}
  const id = task.upload?.id ?? (task.createMayExist ? (task.unconfirmedUploadId ?? task.createRequestId) : undefined)
  if (!id) return
  try {
    await cancelRemoteUpload(client, id, task)
    task.createMayExist = false
    task.unconfirmedUploadId = undefined
  } catch (error) {
    const { status, reason } = error as { status?: number; reason?: string }
    if (
      !task.upload &&
      !task.cancelRequestId &&
      status === 404 &&
      (reason === "NOT_FOUND" || reason === "NO_SUCH_UPLOAD")
    ) {
      task.createMayExist = false
      task.unconfirmedUploadId = undefined
      return
    }
    throw error
  }
}

export async function cancelRemoteUpload(
  client: UploadClient,
  upload: string,
  task: Pick<UploadTask, "cancelRequestId" | "cancelEtag" | "cancelDenied">,
  scope?: AbortSignal,
) {
  const name = "objectUploads/" + upload
  const feature = "UPLOAD_CANCEL_VIEW" as const
  const queryView = (view: string, params: Record<string, string> = {}) =>
    client.request("GetObjectUpload", {
      upload,
      feature,
      scope,
      query: new URLSearchParams({ view, ...params }),
    })
  const result = () => queryView("CANCEL_RESULT", { cancelRequestId: task.cancelRequestId! })
  const send = () =>
    client.request("DeleteObjectUpload", {
      upload,
      feature,
      scope,
      query: new URLSearchParams({ etag: task.cancelEtag!, requestId: task.cancelRequestId! }),
    })
  // Until admission is confirmed, a dropped DELETE may leave no cancellation to poll.
  // A recovered history row has no original condition and can only read its result.
  const reconcile = async () => {
    try {
      return await result()
    } catch (error) {
      const { status, reason } = error as { status?: number; reason?: string }
      if (task.cancelEtag && status === 404 && (reason === "NOT_FOUND" || reason === "NO_SUCH_UPLOAD")) return send()
      throw error
    }
  }
  try {
    let state: { name: string; state: string; retryAfterSeconds?: number }
    if (!task.cancelRequestId) {
      const condition = await queryView("CANCEL_CONDITION")
      if (condition?.name !== name || !validEtag(condition.etag))
        throw new Error("Invalid upload cancellation condition")
      task.cancelRequestId = randomUUID()
      task.cancelEtag = condition.etag
      try {
        state = await send()
      } catch (error) {
        const status = (error as { status?: number }).status
        // Reauthorization can fail after the server has already persisted the cancellation.
        if (status === 403) throw error
        if (status && status >= 400 && status < 500 && ![408, 425, 429].includes(status)) {
          task.cancelRequestId = undefined
          task.cancelEtag = undefined
          throw error
        }
        state = await reconcile()
      }
    } else state = await reconcile()
    if (state?.name === name && ["ABORTING", "CLEANUP_PENDING", "ABORTED"].includes(state.state))
      task.cancelEtag = undefined
    while (state?.name === name && ["ABORTING", "CLEANUP_PENDING"].includes(state.state)) {
      scope?.throwIfAborted()
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(30, Math.max(1, Number(state.retryAfterSeconds) || 1)) * 1000),
      )
      state = await result()
    }
    if (state?.name !== name || state.state !== "ABORTED") throw new Error("Upload cancellation unconfirmed")
  } catch (error) {
    if (!task.cancelRequestId && (error as { status?: number }).status === 403) task.cancelDenied = true
    throw error
  }
}

function uploadPlan(
  value: {
    name: string
    bucket: string
    object: string
    sizeBytes: string
    partSizeBytes: string
    partCount: number
    etag: string
    expireTime: string
    state: string
    recoveryReason?: string
  },
  bucket: string,
  object: string,
  fileSize: number,
): Upload {
  const id = resourceId(value.name, "objectUploads")
  checkUploadState(value)
  const size = Number(parseUint64(value.partSizeBytes, true))
  if (
    value.bucket !== bucket ||
    value.object !== object ||
    value.sizeBytes !== String(fileSize) ||
    !validEtag(value.etag) ||
    !Number.isSafeInteger(size) ||
    size > maxPartSize ||
    value.partCount !== Math.ceil(fileSize / size) ||
    value.partCount > maxParts ||
    !(Date.parse(value.expireTime) > Date.now()) ||
    value.state !== "OPEN"
  )
    throw new Error("Invalid upload session")
  return { id, etag: value.etag, partSize: size, partCount: value.partCount }
}

function checkCompletion(
  receipt: { object?: unknown; sizeBytes?: unknown; revision?: unknown } | undefined,
  object: string,
  sizeBytes: string,
) {
  if (
    receipt?.object !== object ||
    receipt.sizeBytes !== sizeBytes ||
    typeof receipt.revision !== "string" ||
    !receipt.revision.trim()
  )
    throw new Error("Upload completion unconfirmed")
}

export async function recoverUpload(client: UploadClient, id: string, scope: AbortSignal, completeRequestId?: string) {
  // A history row grants no write access. Ask for the authorized SESSION only on explicit resume.
  const value = await client.request("GetObjectUpload", {
    upload: id,
    scope,
    feature: recoveryDetails,
    query: new URLSearchParams({ view: "SESSION", pageSize: "1" }),
  })
  if (value?.name !== "objectUploads/" + id) throw new Error("Invalid upload session")
  if (!completeRequestId || value.state === "EXPIRED") checkUploadState(value)
  if (
    !validEtag(value.etag) ||
    typeof value.bucket !== "string" ||
    !value.bucket ||
    typeof value.object !== "string" ||
    !value.object
  )
    throw new Error("Invalid upload session")
  const size = Number(parseUint64(value.sizeBytes))
  if (!Number.isSafeInteger(size)) throw new Error("Invalid upload size")
  // An authorized session read can settle publication even when completion is no longer offered.
  if (value.state === "COMPLETED") {
    checkCompletion(value.result, value.object, value.sizeBytes)
    return
  }
  if (completeRequestId) {
    const receipt = await client
      .request("CompleteObjectUpload", {
        upload: id,
        body: JSON.stringify({ etag: value.etag, requestId: completeRequestId }),
        scope,
      })
      .catch((error) => {
        if ((error as { status?: number }).status === 503) checkUploadState(value)
        throw error
      })
    checkCompletion(receipt, value.object, value.sizeBytes)
    return
  }
  const bucket: string = value.bucket,
    key: string = value.object
  const upload = uploadPlan(value, bucket, key, size)
  return {
    bucket,
    key,
    size,
    upload,
    recoveryReason: value.recoveryReason === "PART_UNCONFIRMED" ? "PART_UNCONFIRMED" : undefined,
  }
}

export function createUploadTaskHelpers(client: UploadClient, config: UploadTaskConfig = {}): UploadTaskHelpers {
  const chunkSize = Math.max(1, Math.floor((config.chunkSize ?? 8) * 1024 * 1024))
  const maxRetries = config.maxRetries ?? 3
  const retryDelay = config.retryDelay ?? 1000
  const perform: TaskHandler<UploadTask>["perform"] = async (task) => {
    if (task.cancelRequestId) throw new Error("Upload cancellation unconfirmed")
    const { file, bucketName: bucket, key: object } = task
    task.abortController = new AbortController()
    const scope = task.abortController.signal
    const check = async (operation: NonNullable<PermissionResourceContext["operation"]>) => {
      scope.throwIfAborted()
      if (
        config.checkCapability &&
        !(await config.checkCapability("objects.upload", {
          bucket,
          objectKey: object,
          authType: "REST-HEADER",
          operation,
          requestTags: {},
          copySource: null,
          ifMatch: null,
          ifNoneMatch: null,
        }))
      )
        throw new Error("Access Denied")
      scope.throwIfAborted()
    }
    const resuming = !!task.upload
    if (!task.upload) {
      const partSize = Math.max(chunkSize, Math.ceil(file.size / maxParts))
      if (!Number.isSafeInteger(file.size) || file.size < 0 || partSize > maxPartSize) throw new Error("File too large")
      await check(file.size > partSize ? "CreateMultipartUpload" : "PutObject")
      task.createBody ??= JSON.stringify({
        file: {
          object,
          sizeBytes: String(file.size),
          contentType: await getUploadContentType(file, object),
          partSizeBytes: String(partSize),
          writePolicy: "OVERWRITE",
        },
        bucketEtag: task.bucketEtag,
        requestId: task.createRequestId,
      })
      scope.throwIfAborted()
      const hadAmbiguousCreate = !!task.createMayExist
      task.createMayExist = true
      const creating = (async () => {
        try {
          const value = await client.request("CreateObjectUpload", { bucket, body: task.createBody })
          try {
            task.upload = uploadPlan(value, bucket, object, file.size)
            task.createMayExist = false
            task.unconfirmedUploadId = undefined
          } catch (error) {
            if (error instanceof UploadExpired) {
              task.createMayExist = false
              task.unconfirmedUploadId = undefined
            } else if (error instanceof UploadUnconfirmed && typeof value?.name === "string") {
              try {
                task.unconfirmedUploadId = resourceId(value.name, "objectUploads")
              } catch {}
            }
            throw error
          }
        } catch (error) {
          const { status, reason } = error as { status?: number; reason?: string }
          if (
            !hadAmbiguousCreate &&
            status !== undefined &&
            status >= 400 &&
            status < 500 &&
            ![408, 425, 429].includes(status) &&
            !/PENDING|IN_PROGRESS|UNCONFIRMED|RECONCILING/.test(reason ?? "")
          ) {
            task.createMayExist = false
          }
          throw error
        }
      })().finally(() => {
        if (task.creating === creating) task.creating = undefined
      })
      task.creating = creating
      await creating
      scope.throwIfAborted()
    }
    const { id, etag, partCount } = task.upload!
    if (!task.completeRequestId) {
      const received = resuming ? await confirmedParts(client, task, scope) : new Set<number>()
      let bytes = 0
      for (let number = 1; number <= partCount; number++) {
        const chunk = part(task, number)
        if (!received.has(number)) {
          await check(partCount > 1 ? "UploadPart" : "PutObject")
          await client.writePart(id, number, chunk, scope)
        }
        bytes += chunk.size
        task.progress = Math.min(99, Math.floor((bytes * 100) / file.size))
      }
      await check(partCount > 1 ? "CompleteMultipartUpload" : "PutObject")
      task.completeRequestId = randomUUID()
    }
    // Reconcile a lost completion using its original id. Never restart publication or auto-abort it.
    const receipt = await client.request("CompleteObjectUpload", {
      upload: id,
      body: JSON.stringify({ etag, requestId: task.completeRequestId }),
      scope,
    })
    checkCompletion(receipt, object, String(file.size))
    task.progress = 100
  }

  const handler: TaskHandler<UploadTask> = {
    lifecycle,
    async perform(task) {
      task.recoveryReason = undefined
      try {
        await perform(task)
      } catch (error) {
        if (error instanceof UploadUnconfirmed) task.recoveryReason = error.reason
        if (error instanceof UploadExpired) task.recoveryReason = "EXPIRED"
        throw error
      }
    },
    maxRetries,
    retryDelay,
    cancel: (task) => cancelUpload(client, task),
    shouldRetry(task, error) {
      if (
        task.status === lifecycle.canceled ||
        task.cancelRequestId ||
        (task.retryCount ?? 0) >= maxRetries ||
        error instanceof UploadUnconfirmed ||
        error instanceof UploadExpired
      )
        return false
      const { status, message } = error as { status?: number; message?: string }
      if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) return false
      return !/file too large|access denied|forbidden|invalid |unexpected |session changed|not found/i.test(
        message ?? "",
      )
    },
    isCanceledError: (error) => (error as Error)?.name === "AbortError",
  }

  const createTasks: UploadTaskHelpers["createTasks"] = (items, bucketName) => {
    const seen = new Set<string>()
    return items.flatMap(({ file, key, bucketEtag, upload }) => {
      if (seen.has(key)) return []
      seen.add(key)
      return [
        {
          id: createTaskId(key),
          kind: "upload" as const,
          file,
          key,
          bucketName,
          bucketEtag,
          upload,
          status: lifecycle.pending,
          progress: 0,
          actionLabel: "Upload",
          displayName: key.split("/").pop() || key,
          retryCount: 0,
          createRequestId: upload?.id ?? randomUUID(),
        },
      ]
    })
  }
  return { handler, createTasks }
}
