import type { ObjectClient, ObjectMedia } from "./admin-object-client"
import { getAttachmentContentDisposition } from "./content-disposition"
import { downloadUrl } from "./export-file"
import { buildRoute } from "./routes"

type Handle = { url: string; close: () => void }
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
      port1.close()
      resolve(undefined)
    }, 3000)
    port1.onmessage = ({ data }) => {
      clearTimeout(timer)
      port1.close()
      resolve(data)
    }
    worker.postMessage("object-media-owner", [port2])
  })
}

// Native media elements request ranges on demand. The page signs each read independently and
// transfers the response stream, never the session or an externally usable download URL.
export async function openMedia(client: ObjectClient, ticket: ObjectMedia, filename?: string): Promise<Handle> {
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
    try {
      const response = await client.read(ticket, { range: event.data.range ?? undefined, scope: control.signal })
      if (!response.body) throw new Error("Missing download stream")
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
      port.postMessage({ body: response.body, status: response.status, headers: [...headers] }, [response.body])
    } catch {
      port.postMessage(null)
    } finally {
      port.close()
    }
  }
  navigator.serviceWorker.addEventListener("message", respond)
  const remove = () => navigator.serviceWorker.removeEventListener("message", respond)
  // Existing streams may finish after the ticket expires. Only new reads are stopped.
  const timer = setTimeout(remove, Math.max(0, Date.parse(ticket.expireTime) - Date.now()))
  return {
    url,
    close: () => {
      clearTimeout(timer)
      remove()
      control.abort()
    },
  }
}

export async function saveMedia(client: ObjectClient, ticket: ObjectMedia, filename: string) {
  const media = await openMedia(client, ticket, filename)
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
  document.body.appendChild(frame)
  setTimeout(() => frame.remove(), Math.max(0, Date.parse(ticket.expireTime) - Date.now()))
}
