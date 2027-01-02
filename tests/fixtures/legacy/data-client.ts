import { ApiClient as Transport, type ApiTransport } from "@/lib/api-client"

// Only historical data-port contract tests instantiate this adapter.
export class ApiClient extends Transport {
  readonly directDataEndpoint: boolean
  constructor(
    transport: ApiTransport,
    config?: ConstructorParameters<typeof Transport>[1] & { directDataEndpoint?: boolean },
  ) {
    super(transport, config)
    this.directDataEndpoint = !!config?.directDataEndpoint
  }
  override request(
    url: string,
    options: NonNullable<Parameters<Transport["request"]>[1]> & {
      dataRequest?: boolean
      aws?: { apiPrefix: string }
    } = {},
    parseJson = true,
  ) {
    const { dataRequest, ...rest } = options
    return super.request(
      url,
      { ...rest, ...(dataRequest && this.directDataEndpoint && { aws: { apiPrefix: "" } }) },
      parseJson,
    )
  }
}
