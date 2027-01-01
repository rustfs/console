import type { AwsCredentialIdentity, AwsCredentialIdentityProvider } from "@aws-sdk/types"
import type { SiteConfig } from "@/types/config"
import { adminEndpoint } from "./admin-endpoint"
import { adminRequestHeaders } from "./admin-request-headers"
import { objectContract } from "./admin-object-contract"
import { AwsClient } from "./aws4fetch"
import { ERR_MFA_REQUIRED } from "./mfa"
import { SessionEndpointUnavailableError } from "./session-error"

export async function createConsoleSession(
  credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider,
  config: SiteConfig,
  secondFactor?: { challenge?: string; code: string },
) {
  const identity = typeof credentials === "function" ? await credentials() : credentials
  const client = new AwsClient({
    accessKeyId: identity.accessKeyId,
    secretAccessKey: identity.secretAccessKey,
    sessionToken: identity.sessionToken,
    region: config.s3.region || "us-east-1",
    service: "s3",
    retries: 0,
  })
  const body = JSON.stringify({
    durationSeconds: config.session?.durationSeconds || 3600 * 12,
    challenge: secondFactor?.challenge,
    code: secondFactor?.code,
  })
  const url = adminEndpoint(config.api.baseURL, "/rustfs/admin/consoleSessions")
  let response: Response
  try {
    response = await client.fetch(url, {
      method: "POST",
      headers: { ...adminRequestHeaders("POST", body), "X-RustFS-Admin-Contract": objectContract },
      body: new TextEncoder().encode(body),
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    })
  } catch (error) {
    if (error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError"))
      throw new SessionEndpointUnavailableError(error)
    throw error
  }
  if (response.status !== 200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") ?? ""))
    throw new Error("Console login failed")
  const result = await response.json()
  if (result?.state === "MFA_REQUIRED") throw new Error(ERR_MFA_REQUIRED)
  const current = result?.state === "CURRENT" && !!identity.sessionToken
  const issued = current ? identity : result
  if (
    (!current && (result?.state !== "AUTHENTICATED" || identity.sessionToken)) ||
    !Number.isSafeInteger(result.expiresAt) ||
    result.expiresAt <= Date.now() / 1000 ||
    !Number.isFinite(new Date(result.expiresAt * 1000).getTime()) ||
    ![issued.accessKeyId, issued.secretAccessKey, issued.sessionToken].every(
      (value) => typeof value === "string" && value.length > 0,
    )
  )
    throw new Error("Invalid console session")
  return {
    AccessKeyId: issued.accessKeyId as string,
    SecretAccessKey: issued.secretAccessKey as string,
    SessionToken: issued.sessionToken as string,
    Expiration: new Date(result.expiresAt * 1000),
  }
}
