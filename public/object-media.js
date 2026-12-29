// Only local media handles are intercepted. Credentials and ticket URLs stay in the owning tab.
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))
self.addEventListener("message", (event) => {
  if (event.data === "object-media-owner") event.ports[0].postMessage(event.source.id)
})

const prefix = new URL("./private-media/", self.registration.scope).href
self.addEventListener("fetch", (event) => {
  if (!event.request.url.startsWith(prefix)) return
  event.respondWith(stream(event))
})

async function stream({ request, clientId }) {
  const [owner, key, extra] = request.url.slice(prefix.length).split("/")
  if (request.method !== "GET" || !key || extra !== undefined || (clientId && owner !== clientId)) {
    return Response.error()
  }
  const page = await self.clients.get(owner)
  if (!page) return Response.error()
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const timeout = setTimeout(() => {
      port1.close()
      resolve(Response.error())
    }, 60000)
    port1.onmessage = ({ data }) => {
      clearTimeout(timeout)
      port1.close()
      resolve(data?.body ? new Response(data.body, { status: data.status, headers: data.headers }) : Response.error())
    }
    page.postMessage({ media: key, range: request.headers.get("Range") }, [port2])
  })
}
