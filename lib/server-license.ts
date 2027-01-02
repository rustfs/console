import type { GetServerLicenseResponse } from "./admin-v5-contract"

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function isTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  )
}

export function readServerLicense(value: GetServerLicenseResponse) {
  if (value?.name !== "serverLicense" || typeof value.deploymentId !== "string" || !uuid.test(value.deploymentId)) {
    throw new Error("Invalid support credential")
  }
  const { deploymentId, status, keyId, licenseId, planCode, startsAt, expiresAt } = value
  const configured = typeof keyId === "string" && /^[0-9a-f]{64}$/.test(keyId)
  if (status === "UNCONFIGURED" || status === "MISSING") {
    if (
      (status === "UNCONFIGURED" ? keyId !== null : !configured) ||
      [licenseId, planCode, startsAt, expiresAt].some((field) => field !== null)
    ) {
      throw new Error("Invalid support credential")
    }
    return { deploymentId, status, planCode: null, startsAt: null, expiresAt: null }
  }
  if (
    !configured ||
    !["ACTIVE", "NOT_YET_VALID", "EXPIRED"].includes(status) ||
    typeof licenseId !== "string" ||
    !uuid.test(licenseId) ||
    typeof planCode !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(planCode) ||
    !isTimestamp(startsAt) ||
    !isTimestamp(expiresAt) ||
    Date.parse(startsAt) >= Date.parse(expiresAt)
  )
    throw new Error("Invalid support credential")
  return { deploymentId, status, planCode, startsAt, expiresAt }
}
