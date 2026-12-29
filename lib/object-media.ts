import type { ObjectClient, ObjectMedia } from "./admin-object-client"
import { getAttachmentContentDisposition } from "./content-disposition"
import { downloadUrl } from "./export-file"
import { buildRoute } from "./routes"

type Handle = { url: string; close: () => void }
type StreamHooks = {
  onRequest?: () => void
  onStart?: () => void
  onError?: (err: unknown) => void
}

const maxTimeoutMs = 0x7fffffff
const handshakeTimeoutMs = 10000

let transferableChannel: typeof MessageChannel | undefined
let transferableStreams: boolean | undefined

function supportsTransferableStreams(): boolean {
  const Channel = globalThis.MessageChannel
  if (transferableStreams !== undefined && transferableChannel === Channel) {
    return transferableStreams
  }
  if (typeof Channel !== "function" || typeof ReadableStream !== "function") {
    return false
  }
  const { port1, port2 } = new Channel()
  const stream = new ReadableStream({
    start(controller) {
      controller.close()
    },
  })
  let supported = false
  try {
    port1.postMessage(stream, [stream])
    supported = true
  } catch {
    void stream.cancel().catch(() => {})
    supported = false
  } finally {
    port1.close()
    port2.close()
  }
  transferableChannel = Channel
  transferableStreams = supported
  return supported
}

function ticketDelay(expireTime: string) {
  const remaining = Date.parse(expireTime) - Date.now()
  return Number.isFinite(remaining) ? Math.min(maxTimeoutMs, Math.max(0, remaining)) : 0
}

function relayChunks(
  port: MessagePort,
  body: ReadableStream<Uint8Array>,
  status: number,
  headers: [string, string][],
  signal: AbortSignal,
) {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError")
  }
  const reader = body.getReader()
  try {
    port.postMessage({ chunked: true, status, headers })
  } catch (error) {
    reader.releaseLock()
    throw error
  }
  let closed = false
  let pulling = false

  const cleanup = (cancel: boolean) => {
    if (closed) return
    closed = true
    signal.removeEventListener("abort", onAbort)
    port.onmessage = null
    port.onmessageerror = null
    if (cancel) void reader.cancel().catch(() => {})
    else {
      try {
        reader.releaseLock()
      } catch {}
    }
    port.close()
  }

  const notifyError = () => {
    if (closed) return
    try {
      port.postMessage({ error: true })
    } catch {}
    cleanup(true)
  }

  const onAbort = () => notifyError()
  signal.addEventListener("abort", onAbort, { once: true })

  port.onmessageerror = () => cleanup(true)
  port.onmessage = async ({ data }) => {
    if (closed) return
    if (data === "cancel") {
      cleanup(true)
      return
    }
    if (data !== "pull" || pulling) return
    pulling = true
    try {
      const { done, value } = await reader.read()
      if (closed) return
      if (done) {
        try {
          port.postMessage({ done: true })
        } catch {}
        cleanup(false)
        return
      }
      const bytes = value instanceof Uint8Array ? value : new Uint8Array(value)
      const chunk =
        bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? bytes
          : bytes.slice()
      port.postMessage({ value: chunk }, [chunk.buffer])
    } catch {
      notifyError()
    } finally {
      pulling = false
    }
  }
}

async function owner() {
  if (!("serviceWorker" in navigator) || !globalThis.crypto?.randomUUID) return
  const url = new URL(buildRoute("/object-media.js"), location.href).href
  const existing = navigator.serviceWorker.controller
  if (existing && existing.scriptURL !== url) return
  await navigator.serviceWorker.register(url)
  await navigator.serviceWorker.ready
  if (!navigator.serviceWorker.controller)
    await new Promise<void>((resolve) => {
      navigator.serviceWorker.addEventListener("controllerchange", () => resolve(), { once: true })
      setTimeout(resolve, 2000)
    })
  const worker = navigator.serviceWorker.controller
  if (!worker || worker.scriptURL !== url) return
  const { port1, port2 } = new MessageChannel()
  return new Promise<string | undefined>((resolve) => {
    const timer = setTimeout(() => {
      port1.onmessage = null
      port1.close()
      resolve(undefined)
    }, 3000)
    port1.onmessage = ({ data }) => {
      clearTimeout(timer)
      port1.onmessage = null
      port1.close()
      if (typeof data === "string") {
        resolve(supportsTransferableStreams() && data ? data : undefined)
        return
      }
      if (data && typeof data === "object" && typeof data.id === "string" && data.id) {
        resolve(supportsTransferableStreams() || data.chunked === true ? data.id : undefined)
        return
      }
      resolve(undefined)
    }
    try {
      worker.postMessage("object-media-owner", [port2])
    } catch {
      clearTimeout(timer)
      port1.onmessage = null
      port1.close()
      resolve(undefined)
    }
  })
}

// Native media elements request ranges on demand. The page signs each read independently and
// transfers the response stream, never the session or an externally usable download URL.
async function openStream(
  client: ObjectClient,
  ticket: ObjectMedia,
  filename?: string,
  hooks?: StreamHooks,
): Promise<Handle> {
  const id = await owner().catch(() => undefined)
  if (!id) {
    // Insecure HTTP deployments and browsers without service workers still use the signed endpoint.
    const response = await client.read(ticket)
    const url = URL.createObjectURL(await response.blob())
    return { url, close: () => URL.revokeObjectURL(url) }
  }
  const key = crypto.randomUUID()
  const control = new AbortController()
  const url = buildRoute("/private-media/" + id + "/" + key)
  const respond = async (event: MessageEvent) => {
    if (event.source !== navigator.serviceWorker.controller || event.data?.media !== key) return
    const port = event.ports[0]
    if (!port) return
    hooks?.onRequest?.()
    let response: Response | undefined
    let transferred = false
    try {
      response = await client.read(ticket, { range: event.data.range ?? undefined, scope: control.signal })
      if (!response.body) throw new Error("Missing download stream")
      control.signal.throwIfAborted()
      const headers = new Headers({
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
      })
      for (const name of ["Accept-Ranges", "Content-Length", "Content-Range", "Content-Type"]) {
        const value = response.headers.get(name)
        if (value) headers.set(name, value)
      }
      if (filename) headers.set("Content-Disposition", getAttachmentContentDisposition(filename))
      if (supportsTransferableStreams()) {
        port.postMessage({ body: response.body, status: response.status, headers: [...headers] }, [response.body])
        transferred = true
        port.close()
      } else {
        relayChunks(port, response.body, response.status, [...headers], control.signal)
        transferred = true
      }
    } catch (error) {
      if (!transferred) void response?.body?.cancel().catch(() => {})
      try {
        port.postMessage(null)
      } catch {}
      port.close()
      hooks?.onError?.(error)
      return
    }
    hooks?.onStart?.()
  }
  navigator.serviceWorker.addEventListener("message", respond)
  const remove = () => navigator.serviceWorker.removeEventListener("message", respond)
  // Existing streams may finish after the ticket expires. Only new reads are stopped.
  const timer = setTimeout(remove, ticketDelay(ticket.expireTime))
  return {
    url,
    close: () => {
      clearTimeout(timer)
      remove()
      control.abort()
    },
  }
}

export async function openMedia(client: ObjectClient, ticket: ObjectMedia, filename?: string): Promise<Handle> {
  return openStream(client, ticket, filename)
}

export async function saveMedia(client: ObjectClient, ticket: ObjectMedia, filename: string) {
  let resolveStart!: () => void
  let rejectStart!: (error: unknown) => void
  let requested = false
  let settled = false
  let handshakeTimer: ReturnType<typeof setTimeout> | undefined
  const clearHandshake = () => {
    if (handshakeTimer !== undefined) {
      clearTimeout(handshakeTimer)
      handshakeTimer = undefined
    }
  }
  const started = new Promise<void>((resolve, reject) => {
    resolveStart = () => {
      if (settled) return
      settled = true
      clearHandshake()
      resolve()
    }
    rejectStart = (error: unknown) => {
      if (settled) return
      settled = true
      clearHandshake()
      reject(error)
    }
  })
  const media = await openStream(client, ticket, filename, {
    onRequest: () => {
      requested = true
      clearHandshake()
    },
    onStart: resolveStart,
    onError: rejectStart,
  })
  if (media.url.startsWith("blob:")) {
    downloadUrl(media.url, filename)
    setTimeout(media.close, 60000)
    return
  }
  // Chromium bypasses service workers for anchors with the download attribute.
  // Navigate an iframe instead; the stream sets Content-Disposition: attachment.
  const frame = document.createElement("iframe")
  frame.hidden = true
  frame.src = media.url
  const removeTimer = setTimeout(() => frame.remove(), ticketDelay(ticket.expireTime))
  if (!requested && !settled) {
    handshakeTimer = setTimeout(() => {
      rejectStart(new Error("Download request timed out"))
    }, handshakeTimeoutMs)
  }
  document.body.appendChild(frame)
  try {
    await started
  } catch (error) {
    clearHandshake()
    clearTimeout(removeTimer)
    frame.remove()
    media.close()
    throw error
  }
}
