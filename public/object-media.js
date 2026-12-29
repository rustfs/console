// Only local media handles are intercepted. Credentials and ticket URLs stay in the owning tab.
self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))
self.addEventListener("message", (event) => {
  if (event.data === "object-media-owner" && event.ports[0] && event.source) {
    event.ports[0].postMessage({ id: event.source.id, chunked: true })
    event.ports[0].close()
  }
})

const prefix = new URL("./private-media/", self.registration.scope).href
self.addEventListener("fetch", (event) => {
  if (!event.request.url.startsWith(prefix)) return
  event.respondWith(stream(event))
})

function chunkedStream(port) {
  let controller
  let closed = false
  let pending
  const settle = () => {
    const resolve = pending
    pending = undefined
    resolve?.()
  }
  const finish = () => {
    if (closed) return
    closed = true
    port.onmessage = null
    port.onmessageerror = null
    port.close()
    settle()
  }
  const fail = (reason) => {
    if (closed) return
    try {
      controller?.error(reason ?? new Error("Media stream interrupted"))
    } catch {}
    finish()
  }
  port.onmessageerror = () => fail(new Error("Media stream interrupted"))
  port.onmessage = ({ data }) => {
    if (closed) return
    if (!data || data.error) {
      fail(new Error("Media stream interrupted"))
      return
    }
    if (data.done) {
      try {
        controller?.close()
      } catch {}
      finish()
      return
    }
    if (data.value !== undefined) {
      const bytes = data.value instanceof Uint8Array ? data.value : new Uint8Array(data.value)
      try {
        controller?.enqueue(bytes)
      } catch (error) {
        try {
          port.postMessage("cancel")
        } catch {}
        fail(error)
        return
      }
      settle()
    }
  }
  return new ReadableStream({
    start(c) {
      controller = c
    },
    pull() {
      if (closed) return
      return new Promise((resolve) => {
        pending = resolve
        try {
          port.postMessage("pull")
        } catch (error) {
          fail(error)
        }
      })
    },
    cancel() {
      if (closed) return
      try {
        port.postMessage("cancel")
      } catch {}
      finish()
    },
  })
}

async function stream({ request, clientId }) {
  const [owner, key, extra] = request.url.slice(prefix.length).split("/")
  if (request.method !== "GET" || !key || extra !== undefined || (clientId && owner !== clientId)) {
    return Response.error()
  }
  const page = await self.clients.get(owner)
  if (!page) return Response.error()
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const abort = () => {
      clearTimeout(timeout)
      port1.onmessage = null
      port1.onmessageerror = null
      port1.close()
      resolve(Response.error())
    }
    const timeout = setTimeout(abort, 60000)
    port1.onmessageerror = abort
    port1.onmessage = ({ data }) => {
      clearTimeout(timeout)
      if (data?.body) {
        port1.onmessage = null
        port1.onmessageerror = null
        port1.close()
        resolve(new Response(data.body, { status: data.status, headers: data.headers }))
        return
      }
      if (data?.chunked) {
        resolve(new Response(chunkedStream(port1), { status: data.status, headers: data.headers }))
        return
      }
      abort()
    }
    page.postMessage({ media: key, range: request.headers.get("Range") }, [port2])
  })
}
