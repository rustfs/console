import type { ObjectClient, ObjectMedia } from "./admin-object-client"

export function createHlsPreviewSource(
  ticket: ObjectMedia,
  client: Pick<ObjectClient, "signMedia">,
  origin = window.location.origin,
) {
  const source = new URL(ticket.uri, origin)
  return {
    url: source.href,
    async request(value: string, init: RequestInit) {
      init.signal?.throwIfAborted()
      const raw = value.split("?")[0]
      if (raw !== source.href && raw !== source.pathname) throw new Error("Invalid private playlist resource")
      const url = new URL(value, source)
      const keys = [...url.searchParams.keys()]
      const resource = url.searchParams.get("resource")
      if (
        url.origin !== source.origin ||
        url.username ||
        url.password ||
        url.pathname !== source.pathname ||
        url.hash ||
        (url.search && (keys.length !== 1 || keys[0] !== "resource" || !resource))
      )
        throw new Error("Invalid private playlist resource")
      return client.signMedia(ticket, {
        resource: resource ?? undefined,
        range: new Headers(init.headers).get("Range") ?? undefined,
        scope: init.signal ?? undefined,
      })
    },
  }
}
