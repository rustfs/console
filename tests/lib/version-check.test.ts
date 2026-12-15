import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

import {
  formatDisplayVersion,
  getUpgradeDocsUrl,
  getVersionCheckDisplayState,
  normalizeVersionCheckSnapshot,
} from "../../lib/version-check"

test("normalizeVersionCheckSnapshot parses valid backend payloads", () => {
  assert.deepEqual(
    normalizeVersionCheckSnapshot({
      current_version: "1.0.6",
      latest_version: "1.0.7",
      update_available: true,
    }),
    {
      current_version: "1.0.6",
      latest_version: "1.0.7",
      update_available: true,
    },
  )

  assert.deepEqual(
    normalizeVersionCheckSnapshot({
      current_version: "1.0.7",
      latest_version: null,
      update_available: true,
    }),
    {
      current_version: "1.0.7",
      latest_version: null,
      update_available: false,
    },
  )
})

test("normalizeVersionCheckSnapshot rejects malformed payloads", () => {
  assert.equal(normalizeVersionCheckSnapshot(null), null)
  assert.equal(normalizeVersionCheckSnapshot({}), null)
  assert.equal(normalizeVersionCheckSnapshot({ current_version: "   " }), null)
})

test("formatDisplayVersion normalizes prefixes and preserves commit hashes", () => {
  assert.equal(formatDisplayVersion("1.0.7"), "v1.0.7")
  assert.equal(formatDisplayVersion("v1.0.7"), "v1.0.7")
  assert.equal(formatDisplayVersion("refs/tags/1.0.7"), "v1.0.7")
  assert.equal(formatDisplayVersion("RELEASE.1.0.7"), "v1.0.7")
  assert.equal(formatDisplayVersion("@a1b2c3d"), "@a1b2c3d")
  assert.equal(formatDisplayVersion(null), "-")
  assert.equal(formatDisplayVersion("   "), "-")
})

test("getVersionCheckDisplayState resolves loading, latest, update available, and unavailable", () => {
  assert.equal(getVersionCheckDisplayState(null, true), "loading")
  assert.equal(getVersionCheckDisplayState(null, false), "unavailable")
  assert.equal(
    getVersionCheckDisplayState({ current_version: "1.0.7", latest_version: null, update_available: false }, false),
    "unavailable",
  )
  assert.equal(
    getVersionCheckDisplayState({ current_version: "1.0.7", latest_version: "1.0.7", update_available: false }, false),
    "up_to_date",
  )
  assert.equal(
    getVersionCheckDisplayState({ current_version: "1.0.6", latest_version: "1.0.7", update_available: true }, false),
    "update_available",
  )
})

test("getUpgradeDocsUrl routes Chinese locales to Chinese upgrade docs and others to English", () => {
  assert.equal(getUpgradeDocsUrl("zh-CN"), "https://docs.rustfs.com/zh/operations/upgrade")
  assert.equal(getUpgradeDocsUrl("zh-TW"), "https://docs.rustfs.com/zh/operations/upgrade")
  assert.equal(getUpgradeDocsUrl("en-US"), "https://docs.rustfs.com/en/operations/upgrade")
  assert.equal(getUpgradeDocsUrl("ja-JP"), "https://docs.rustfs.com/en/operations/upgrade")
  assert.equal(getUpgradeDocsUrl(undefined), "https://docs.rustfs.com/en/operations/upgrade")
})

test("SettingsPage displays read-only server version check below module switches without external fetch or disable controls", () => {
  const source = fs.readFileSync("app/(dashboard)/settings/page.tsx", "utf8")

  assert.match(source, /useVersionCheck/)
  assert.match(source, /t\("Version Check"\)/)
  assert.match(source, /t\("Current Version"\)/)
  assert.match(source, /t\("Latest Version"\)/)
  assert.match(source, /t\("update available"\)/)
  assert.match(source, /t\("latest"\)/)
  assert.match(source, /disabled=\{loading \|\| versionLoading \|\| isSaving\}/)
  assert.match(source, /const isSaving = saving \|\| savingStorageUnits/)
  assert.match(source, /rel="noopener noreferrer"/)
  assert.ok(
    source.indexOf("switchItems.map") < source.indexOf('id="version-check-heading"'),
    "Version Check section should appear below the Notify/Audit module switches",
  )
  assert.doesNotMatch(source, /version\.rustfs\.com/)
  assert.doesNotMatch(source, /RUSTFS_CHECK_UPDATE/)
})
