import { joinURL } from "ufo"
import { readCapabilities } from "@/lib/admin-capabilities"
import { adminV5, type BeginMfaChallengeResponse } from "@/lib/admin-v5-contract"
import { AwsClient } from "@/lib/aws4fetch"
import { getXmlErrorCode } from "@/lib/error-handler"
import type { MfaChallenge } from "@/lib/mfa"
import { adminEndpoint } from "@/lib/permission-endpoint"
import type { SiteConfig } from "@/types/config"

const JSON_TYPE = /^application\/json(?:\s*;|$)/i
const XML_TYPE = /^(?:application|text)\/xml(?:\s*;|$)/i

/** Sign the pre-session challenge with the credentials entered at login. */
export async function fetchMfaChallenge(
  credentials: { accessKeyId: string; secretAccessKey: string },
  config: SiteConfig,
): Promise<MfaChallenge | undefined> {
  const client = new AwsClient({
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    region: config.s3.region || "us-east-1",
    service: "s3",
  })

  const apiBase = config.api.baseURL
  const authRequest = (url: string, method: string) =>
    client.fetch(url, {
      method,
      headers: { Accept: "application/json" },
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    })
  try {
    const enabled =
      process.env.NEXT_PUBLIC_ADMIN_API_MODE === "auto" &&
      process.env.NEXT_PUBLIC_ADMIN_API_METHODS?.split(",").some((name) => name.trim() === "BeginMfaChallenge")
    if (enabled) {
      const { path, method } = adminV5.GetApiCapabilities
      const capabilities = await authRequest(adminEndpoint(apiBase, path), method)
      const contentType = capabilities.headers.get("Content-Type") ?? ""
      if (capabilities.status === 200 && JSON_TYPE.test(contentType)) {
        if (readCapabilities(await capabilities.json()).methods.includes("BeginMfaChallenge")) {
          const route = adminV5.BeginMfaChallenge
          const response = await authRequest(adminEndpoint(apiBase, route.path), route.method)
          if (response.status !== 200 || !JSON_TYPE.test(response.headers.get("Content-Type") ?? "")) return
          const challenge: BeginMfaChallengeResponse = await response.json()
          if (challenge?.required === false) return { required: false }
          if (
            challenge?.required === true &&
            typeof challenge.challenge === "string" &&
            challenge.challenge.length > 0 &&
            typeof challenge.expireTime === "string" &&
            Number.isFinite(Date.parse(challenge.expireTime))
          )
            return { required: true, challenge: challenge.challenge, expires_at: challenge.expireTime }
          return
        }
      } else {
        if (capabilities.status !== 501 || !XML_TYPE.test(contentType)) return
        const xml = await capabilities.text()
        if (!/^\s*(?:<\?xml[^>]*\?>\s*)?<Error(?:\s|>)/.test(xml) || getXmlErrorCode(xml) !== "NotImplemented") return
      }
    }

    const response = await authRequest(joinURL(apiBase, "/mfa/challenge"), "GET")
    if (response.ok) {
      const challenge: MfaChallenge = await response.json()
      if (typeof challenge?.required === "boolean") return challenge
    }
  } catch {
    // AssumeRole remains authoritative when the challenge status is unknown.
  }
}
