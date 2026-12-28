export class StsEndpointUnavailableError extends Error {
  constructor(cause: Error) {
    super("Could not reach the STS endpoint", { cause })
    this.name = "StsEndpointUnavailableError"
  }
}
