import type { GetReleaseInfoResponse } from "./admin-v5-contract"

export interface VersionCheckSnapshot {
  current_version: string
  latest_version: string | null
  update_available: boolean
}

export type VersionCheckDisplayState = "loading" | "update_available" | "up_to_date" | "unavailable"

const UPGRADE_DOCS_URL_EN = "https://docs.rustfs.com/en/operations/upgrade"
const UPGRADE_DOCS_URL_ZH = "https://docs.rustfs.com/zh/operations/upgrade"

function normalizeVersionValue(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export function normalizeVersionCheckSnapshot(raw: unknown): VersionCheckSnapshot | null {
  if (typeof raw !== "object" || raw === null) return null

  const record = raw as Record<string, unknown>
  const currentVersion = normalizeVersionValue(record.current_version)
  if (!currentVersion) return null

  const latestVersion = normalizeVersionValue(record.latest_version)
  const updateAvailable = Boolean(record.update_available) && Boolean(latestVersion)

  return {
    current_version: currentVersion,
    latest_version: latestVersion,
    update_available: updateAvailable,
  }
}

export function formatDisplayVersion(version: string | null | undefined): string {
  if (!version) return "-"
  const trimmed = version
    .trim()
    .replace(/^refs\/tags\//, "")
    .replace(/^RELEASE\./, "")
  if (!trimmed) return "-"
  if (trimmed.startsWith("@") || trimmed.startsWith("v") || trimmed.startsWith("V")) {
    return trimmed
  }
  return `v${trimmed}`
}

export function getVersionCheckDisplayState(
  snapshot: VersionCheckSnapshot | null,
  loading: boolean,
): VersionCheckDisplayState {
  if (loading && !snapshot) return "loading"
  if (!snapshot || !snapshot.latest_version) return "unavailable"
  return snapshot.update_available ? "update_available" : "up_to_date"
}

export function getUpgradeDocsUrl(language?: string): string {
  if (language && language.toLowerCase().startsWith("zh")) {
    return UPGRADE_DOCS_URL_ZH
  }
  return UPGRADE_DOCS_URL_EN
}

export function readReleaseInfo(value: GetReleaseInfoResponse): VersionCheckSnapshot {
  const current = normalizeVersionValue(value?.currentVersion)
  const available = normalizeVersionValue(value?.availableVersion)
  if (
    value?.name !== "releaseInfo" ||
    !current ||
    (value.availableVersion !== undefined && !available) ||
    (value.checkTime !== undefined &&
      (typeof value.checkTime !== "string" || !Number.isFinite(Date.parse(value.checkTime))))
  ) {
    throw new Error("Invalid release information")
  }
  return {
    current_version: current,
    latest_version: available ?? (value.checkTime ? current : null),
    update_available: available !== null,
  }
}
