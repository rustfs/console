export class SessionEndpointUnavailableError extends Error {
  constructor(cause: Error) {
    super("Could not reach the management endpoint", { cause })
    this.name = "SessionEndpointUnavailableError"
  }
}
