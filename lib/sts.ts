import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts"
import type { AwsCredentialIdentity, AwsCredentialIdentityProvider } from "@aws-sdk/types"
import { resolveAwsEndpoint } from "@/lib/api-prefix"
import { addApiPrefixMiddleware } from "@/lib/api-prefix-middleware"
import { StsEndpointUnavailableError } from "@/lib/sts-error"
import type { SiteConfig } from "@/types/config"

/**
 * Second factor to present alongside the credentials.
 *
 * Carried on `AssumeRole`'s own `SerialNumber`/`TokenCode` fields rather than a
 * custom endpoint: they are part of the STS API, so the AWS SDK sends them
 * unchanged and a script using `aws sts assume-role` can authenticate the same
 * way the console does.
 */
export interface StsSecondFactor {
  /** The management API challenge, echoed back unchanged. */
  challenge?: string
  /** A six-digit TOTP code or a recovery code. */
  code: string
}

export async function getStsToken(
  credentials: AwsCredentialIdentity | AwsCredentialIdentityProvider,
  roleArn: string,
  customConfig: SiteConfig,
  secondFactor?: StsSecondFactor,
) {
  const route = resolveAwsEndpoint(
    customConfig.serverHost,
    customConfig.stsEndpoint ?? customConfig.s3.endpoint,
    customConfig.runtimeStsEndpoint,
  )
  const stsClient = new STSClient({
    endpoint: route.endpoint,
    region: customConfig.s3.region || "us-east-1",
    credentials: credentials,
  })

  addApiPrefixMiddleware(stsClient, route)

  const command = new AssumeRoleCommand({
    RoleArn: roleArn,
    RoleSessionName: "console",
    DurationSeconds: customConfig.session?.durationSeconds || 3600 * 12,
    ...(secondFactor
      ? {
          SerialNumber: secondFactor.challenge,
          TokenCode: secondFactor.code,
        }
      : {}),
  })

  const response = await stsClient.send(command).catch((error: unknown) => {
    const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode
    // Fetch reports connection and CORS failures as TypeErrors with browser-specific messages.
    const fetchFailed =
      error instanceof TypeError &&
      ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed"].includes(error.message)
    if (status === undefined && error instanceof Error && (fetchFailed || error.name === "TimeoutError")) {
      throw new StsEndpointUnavailableError(error)
    }
    throw error
  })

  if (!response.Credentials) {
    throw new Error("Failed to retrieve credentials")
  }

  return response.Credentials
}
