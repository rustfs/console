import type { SiteConfig } from "@/types/config"
import { getStoredS3Endpoint, normalizeS3Endpoint } from "./config-helpers"

export class InvalidConsoleEndpointError extends Error {
  readonly endpoint: string
  readonly duplicate: boolean

  constructor(endpoint: string, duplicate: boolean) {
    super("Invalid Console endpoint: " + endpoint)
    this.name = "InvalidConsoleEndpointError"
    this.endpoint = endpoint
    this.duplicate = duplicate
  }

  displayMessage(t: (key: string) => string) {
    const detail = this.duplicate ? t("Endpoint must be unique") : t("Enter an absolute HTTP or HTTPS endpoint.")
    return t("Invalid configuration") + " (" + this.endpoint + "). " + detail
  }
}

function readEndpoint(name: "rustfs-s3-endpoint" | "rustfs-sts-endpoint") {
  const tags = window.document.head.querySelectorAll<HTMLMetaElement>('meta[name="' + name + '"]')
  if (!tags.length) return
  if (tags.length !== 1) throw new InvalidConsoleEndpointError(name, true)
  const value = tags[0].content
  try {
    // The URL constructor also accepts incomplete schemes and silently removes control characters.
    if (!/^https?:\/\/[^/@\\\s]+(?:\/|$)/i.test(value) || /[\\\s\u0000-\u001f\u007f-\u009f]/.test(value))
      throw new Error()
    const endpoint = normalizeS3Endpoint(value)
    const { hostname, port } = new URL(endpoint)
    if (/\*|%2a/i.test(hostname) || hostname === "0.0.0.0" || hostname === "[::]" || port === "0") throw new Error()
    return endpoint
  } catch {
    throw new InvalidConsoleEndpointError(name, false)
  }
}

// Only the Console served by the selected management origin can supply its browser routes.
export function applyConsoleEndpoints(config: SiteConfig, hasBuildHost: boolean): SiteConfig {
  if (typeof window === "undefined" || !window.document?.head) return config
  if (!window.document.head.querySelector('meta[name="rustfs-s3-endpoint"],meta[name="rustfs-sts-endpoint"]'))
    return config
  const { origin } = window.location
  if (new URL(config.serverHost).origin !== origin || new URL(config.api.baseURL).origin !== origin) return config

  const builtS3 = process.env.NEXT_PUBLIC_S3_ENDPOINT
  const s3 = !builtS3 && !getStoredS3Endpoint(config.serverHost) && readEndpoint("rustfs-s3-endpoint")
  const sts = !process.env.NEXT_PUBLIC_STS_ENDPOINT && !(hasBuildHost && builtS3) && readEndpoint("rustfs-sts-endpoint")
  return {
    ...config,
    ...(s3 && { s3: { ...config.s3, endpoint: s3, runtimeEndpoint: true } }),
    ...(sts && { stsEndpoint: sts, runtimeStsEndpoint: true }),
  }
}
