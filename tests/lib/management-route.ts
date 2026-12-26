import { createAdminClient } from "../../lib/admin-client"
import { ApiClient, type ApiTransport } from "../../lib/api-client"
import { ApiErrorHandler } from "../../lib/api-error-handler"

export function managementRoute(
  root: string,
  mode: "legacy" | "auto",
  method: string,
  reply: () => Promise<Response>,
  errorHandler = new ApiErrorHandler(),
) {
  const requests: string[] = []
  const transport: ApiTransport = {
    async fetch(input, init) {
      requests.push(`${init?.method} ${input}`)
      if (input === root + "/v5/apiCapabilities") {
        return Response.json({ name: "apiCapabilities", apiVersion: "v5", methods: [method] })
      }
      return reply()
    },
  }
  const api = new ApiClient(transport, { baseUrl: root + "/v3", errorHandler })
  const session = new AbortController()
  const admin = createAdminClient(api, transport, { mode, methods: method, signal: session.signal, errorHandler })
  return { requests, api, admin, session }
}
