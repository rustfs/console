import { joinURL } from "ufo"
import type { IApiErrorHandler } from "@/types/api"
import { redactRequestOptionsForLog } from "./api-request-log"
import { parseApiErrorDetails } from "./error-handler"
import { isSessionError } from "./auth-session"
import { adminEndpoint, isAdminV5Path } from "./admin-endpoint"
import { logger } from "./logger"

type ApiRequestInit = RequestInit & { body?: BodyInit | null; aws?: Record<string, unknown> }

export interface ApiTransport {
  fetch(input: string | Request, init?: ApiRequestInit): Promise<Response>
}

interface ApiClientOptions {
  /** Management requests stay on the endpoint that received the signature. */
  management?: boolean
  directDataEndpoint?: boolean
  baseUrl?: string
  headers?: Record<string, string>
  errorHandler?: IApiErrorHandler
}

interface RequestOptions {
  dataRequest?: boolean
  aws?: { apiPrefix: string }
  method?: string
  redirect?: RequestRedirect
  headers?: Record<string, string>
  body?: unknown
  params?: Record<string, string>
  dedupe?: boolean
  /**
   * If true, 403 errors will throw an error instead of triggering global error handler
   * This allows components to handle permission errors gracefully
   */
  suppress403Redirect?: boolean
  /** Redact the complete body, including user-supplied policy condition values. */
  suppressBodyLogging?: boolean
  signal?: AbortSignal
}

interface HttpError extends Error {
  status: number
  code?: string
}

async function createHttpError(response: Response): Promise<HttpError> {
  const details = await parseApiErrorDetails(response)
  const error = new Error(details.message) as HttpError
  error.status = response.status
  error.code = details.code
  return error
}

export class ApiClient {
  readonly directDataEndpoint: boolean
  private $api: ApiTransport
  private config?: ApiClientOptions
  private errorHandler?: IApiErrorHandler
  private inflightGetRequests = new Map<string, Promise<unknown>>()

  constructor(api: ApiTransport, options?: ApiClientOptions) {
    this.$api = api
    this.directDataEndpoint = !!options?.directDataEndpoint
    this.config = options
    this.errorHandler = options?.errorHandler
  }

  setErrorHandler(handler: IApiErrorHandler): void {
    this.errorHandler = handler
  }

  resolveUrl(url: string): string {
    if (this.config?.baseUrl && isAdminV5Path(url)) {
      return adminEndpoint(this.config.baseUrl, url)
    }
    return new URL(url, this.config?.baseUrl).toString()
  }

  async request(url: string, options: RequestOptions = {}, parseJson: boolean = true) {
    // Admin requests use the typed v5 transport. This shared client only sends data-plane calls.
    if (this.config?.management && !options.dataRequest) throw new Error("Admin API operation unavailable")
    url = this.config?.baseUrl && !/^https?:\/\//i.test(url) ? joinURL(this.config.baseUrl, url) : url
    const { params, suppressBodyLogging, dataRequest, ...providedOptions } = options
    const direct = dataRequest && this.directDataEndpoint
    const requestOptions: RequestOptions = {
      ...providedOptions,
      ...(direct && { aws: { apiPrefix: "" } }),
      headers: { ...this.config?.headers, ...providedOptions.headers },
    }
    const method = (requestOptions.method ?? "GET").toUpperCase()
    requestOptions.method = method
    if (
      requestOptions.body &&
      !(requestOptions.body instanceof FormData) &&
      !(requestOptions.body instanceof Blob) &&
      !(requestOptions.body instanceof ArrayBuffer) &&
      !(requestOptions.body instanceof Uint8Array) &&
      !(requestOptions.body instanceof File)
    ) {
      requestOptions.body = JSON.stringify(requestOptions.body)
    }

    if (params) {
      const queryString = new URLSearchParams(params).toString()
      if (queryString) url += `${url.includes("?") ? "&" : "?"}${queryString}`
    }

    const shouldDedupe =
      method === "GET" &&
      parseJson &&
      requestOptions.dedupe !== false &&
      !providedOptions.headers &&
      !requestOptions.signal
    const dedupeKey = shouldDedupe ? `${method}:${dataRequest ? "data:" : ""}${url}` : null

    const executeRequest = async () => {
      // The legacy heal protocol puts its clientToken in the request and response URLs.
      const privateUrl = params?.clientToken !== undefined
      if (!privateUrl) {
        logger.log("[request] url:", url)
        logger.log("[request] options:", redactRequestOptionsForLog(requestOptions, suppressBodyLogging))
      }

      const response = await this.$api.fetch(url, requestOptions as ApiRequestInit)

      if (!privateUrl) logger.log("[request] response:", response)

      if (!response.ok) {
        const error = await createHttpError(response)
        if (response.status === 401 || isSessionError(error.code)) {
          await this.errorHandler?.handle401(privateUrl ? undefined : url)
        } else if (response.status === 403 && !requestOptions.suppress403Redirect) {
          await this.errorHandler?.handle403(privateUrl ? undefined : url)
        }
        throw error
      }

      if (response.status === 204 || response.headers.get("content-length") === "0" || !response.body) {
        return null
      }

      if (parseJson) {
        return await response.json()
      } else {
        return response
      }
    }

    if (!dedupeKey) {
      return executeRequest()
    }

    const inflight = this.inflightGetRequests.get(dedupeKey)
    if (inflight) {
      return inflight
    }

    const requestPromise = executeRequest()
    this.inflightGetRequests.set(dedupeKey, requestPromise)
    try {
      return await requestPromise
    } finally {
      this.inflightGetRequests.delete(dedupeKey)
    }
  }

  async get(url: string, options?: RequestOptions) {
    return this.request(url, { method: "GET", ...options })
  }

  async *streamRequest(url: string, options: RequestOptions = {}) {
    const response = (await this.request(url, { method: "GET", ...options }, false)) as Response | null

    if (!response?.body) {
      throw new Error("No response body")
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder("utf-8")
    let buffer = ""

    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      // Support NDJSON: each line is a JSON object
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const data = JSON.parse(trimmed) as Record<string, unknown>
          yield data
        } catch {
          // skip invalid JSON
        }
      }
    }
    if (buffer.trim()) {
      try {
        const data = JSON.parse(buffer.trim()) as Record<string, unknown>
        yield data
      } catch {
        // skip trailing incomplete JSON
      }
    }
  }

  async post(url: string, body: unknown, options?: RequestOptions) {
    return this.request(url, { method: "POST", body, ...options })
  }

  async delete(url: string, options?: RequestOptions) {
    return this.request(url, { method: "DELETE", ...options })
  }

  async put(url: string, body: unknown, options?: RequestOptions) {
    return this.request(url, { method: "PUT", body, ...options })
  }

  async patch(url: string, body: unknown, options?: RequestOptions) {
    return this.request(url, { method: "PATCH", body, ...options })
  }
}
