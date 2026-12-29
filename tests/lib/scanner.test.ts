import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  MAX_SCANNER_WALKERS_PER_DISK,
  SCANNER_ATTEMPT_REASON_KEYS,
  SCANNER_ATTEMPT_RESULT_KEYS,
  SCANNER_CHECKPOINT_EVENT_KEYS,
  SCANNER_ETA_REASON_KEYS,
  SCANNER_SPEED_PROFILES,
  normalizeScannerConfig,
  normalizeScannerProgress,
  reconcileScannerConfigDraft,
  scannerAttemptReasonKey,
  scannerAttemptResultKey,
  scannerCheckpointEventKey,
  scannerConfigDraft,
  scannerConfigEnvKey,
  scannerConfigFieldSource,
  scannerConfigUpdate,
  scannerDisabledReasonText,
  scannerEtaReasonKey,
  scannerErrorMessage,
  scannerProgressPercent,
  SCANNER_ERROR_MESSAGES,
  validateScannerConfigDraft,
} from "../../lib/scanner"
import { dashboardActions } from "../../lib/console-permissions"
import { MENU_CONTROLLED_DASHBOARD_ROUTES } from "../../lib/dashboard-route-meta"

function configValue<T>(value: T, source = "config") {
  return { value, source }
}

function configResponse(overrides: Record<string, unknown> = {}) {
  return {
    speed: configValue("default"),
    delay: configValue(0.5),
    max_wait_seconds: configValue(5),
    start_delay_seconds: configValue(null),
    cycle_interval_seconds: configValue(3600),
    max_concurrent_set_scans: configValue(0),
    max_concurrent_disk_scans: configValue(2),
    walkers_per_disk: configValue(4),
    disk_io_budget_iops: configValue("auto"),
    disk_io_budget_bytes_per_sec: configValue("off"),
    can_update: true,
    ...overrides,
  }
}

function progressResponse(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    disabled_reason: null,
    state: "scanning",
    cycle: 7,
    started_at: "2026-12-25T10:00:00Z",
    sampled_at: "2026-12-25T10:01:00Z",
    nodes_total: 4,
    nodes_responded: 3,
    leader: "node-a",
    last_attempt: {
      cycle: 6,
      result: "partial",
      partial_reason: "runtime",
      duration_seconds: 42.5,
    },
    last_success_at: "2026-12-25T09:00:00Z",
    buckets: { total: 10, completed: 4, active: 1, remaining: 5 },
    objects: {
      scanned: 200,
      estimated_total: 1000,
      estimated_remaining: 800,
      observed_rate_per_second: 20.5,
    },
    eta: { state: "available", seconds: 40, reason: null },
    checkpoint: {
      resume_after: "bucket-a/prefix/",
      reason: "objects",
      last_event: "used",
      persisted_sets: 3,
      used: 2,
      ignored: 1,
      stale: 0,
      cleared: 1,
      save_failures: 0,
    },
    ...overrides,
  }
}

test("scanner route is permission-gated and included in dashboard landing routes", () => {
  assert.deepEqual(dashboardActions("/scanner"), ["admin:ServerInfo"])
  assert.equal(MENU_CONTROLLED_DASHBOARD_ROUTES.includes("/scanner"), true)
})

test("normalizes every scanner configuration value and its source", () => {
  const config = normalizeScannerConfig(configResponse())
  assert.ok(config)
  assert.equal(config.speed.value, "default")
  assert.equal(config.speed.source, "config")
  assert.equal(config.walkersPerDisk.value, 4)
  assert.equal(config.diskIoBudgetBytesPerSec.value, "off")
  assert.equal(config.canUpdate, true)
  assert.equal(scannerConfigFieldSource(config, "disk_io_budget_iops"), "config")
})

test("rejects incomplete or invalid scanner configurations", () => {
  assert.equal(normalizeScannerConfig(null), null)
  assert.equal(normalizeScannerConfig(configResponse({ speed: configValue("warp") })), null)
  assert.equal(normalizeScannerConfig(configResponse({ walkers_per_disk: configValue(0) })), null)
  assert.equal(
    normalizeScannerConfig(configResponse({ walkers_per_disk: configValue(MAX_SCANNER_WALKERS_PER_DISK + 1) })),
    null,
  )
  assert.equal(normalizeScannerConfig(configResponse({ max_concurrent_disk_scans: configValue(-1) })), null)
  assert.equal(normalizeScannerConfig(configResponse({ disk_io_budget_iops: configValue("fast") })), null)
  assert.equal(normalizeScannerConfig(configResponse({ can_update: "yes" }))?.canUpdate, false)

  const partial = configResponse()
  delete (partial as Record<string, unknown>).delay
  assert.equal(normalizeScannerConfig(partial), null)
})

test("normalizes scanner progress, checkpoints and ETA", () => {
  const progress = normalizeScannerProgress(progressResponse())
  assert.ok(progress)
  assert.equal(progress.state, "scanning")
  assert.equal(progress.cycle, 7)
  assert.equal(progress.nodesTotal, 4)
  assert.equal(progress.nodesResponded, 3)
  assert.deepEqual(progress.buckets, { total: 10, completed: 4, active: 1, remaining: 5 })
  assert.equal(progress.objects.estimatedRemaining, 800)
  assert.equal(progress.objects.observedRatePerSecond, 20.5)
  assert.deepEqual(progress.eta, { state: "available", seconds: 40 })
  assert.equal(progress.lastAttempt?.result, "partial")
  assert.equal(progress.lastAttempt?.partialReason, "runtime")
  assert.deepEqual(progress.checkpoint, {
    resumeAfter: "bucket-a/prefix/",
    reason: "objects",
    lastEvent: "used",
    persistedSets: 3,
    used: 2,
    ignored: 1,
    stale: 0,
    cleared: 1,
    saveFailures: 0,
  })
})

test("normalizes insufficient-information ETA and unavailable optional sections", () => {
  const progress = normalizeScannerProgress(
    progressResponse({
      state: "idle",
      cycle: null,
      started_at: null,
      leader: null,
      last_attempt: null,
      last_success_at: null,
      buckets: null,
      objects: { scanned: null, estimated_total: null, estimated_remaining: null, observed_rate_per_second: null },
      eta: { state: "insufficient_information", seconds: null, reason: "not_scanning" },
      checkpoint: null,
    }),
  )
  assert.ok(progress)
  assert.equal(progress.state, "idle")
  assert.equal(progress.buckets, undefined)
  assert.equal(progress.objects.scanned, undefined)
  assert.equal(progress.objects.estimatedRemaining, undefined)
  assert.equal(progress.objects.observedRatePerSecond, undefined)
  assert.deepEqual(progress.eta, { state: "insufficient_information", reason: "not_scanning" })
  assert.equal(progress.checkpoint, undefined)
  assert.equal(progress.lastAttempt, undefined)
})

test("drops inconsistent progress fields instead of displaying misleading numbers", () => {
  const progress = normalizeScannerProgress(
    progressResponse({
      nodes_total: 2,
      nodes_responded: 3,
      buckets: { total: 5, completed: 4, active: 2, remaining: 0 },
      objects: {
        scanned: 10,
        estimated_total: 5,
        estimated_remaining: 8,
        observed_rate_per_second: 0,
      },
      eta: { state: "available", seconds: null, reason: null },
      checkpoint: { resume_after: "x", persisted_sets: 1 },
    }),
  )
  assert.ok(progress)
  assert.equal(progress.nodesTotal, undefined)
  assert.equal(progress.nodesResponded, undefined)
  assert.equal(progress.buckets, undefined)
  assert.equal(progress.objects.estimatedRemaining, undefined)
  assert.equal(progress.objects.observedRatePerSecond, undefined)
  assert.deepEqual(progress.eta, { state: "insufficient_information", reason: "unknown" })
  assert.equal(progress.checkpoint, undefined)
})

test("accepts only structurally complete scanner progress responses", () => {
  assert.equal(normalizeScannerProgress(null), null)
  assert.equal(normalizeScannerProgress(progressResponse({ enabled: undefined })), null)
  assert.equal(normalizeScannerProgress(progressResponse({ state: "stopped" })), null)
})

test("computes clamped bucket progress percentages", () => {
  assert.equal(scannerProgressPercent(undefined), undefined)
  assert.equal(scannerProgressPercent({ total: 0, completed: 0, active: 0, remaining: 0 }), undefined)
  assert.equal(scannerProgressPercent({ total: 4, completed: 1, active: 0, remaining: 3 }), 25)
  assert.equal(scannerProgressPercent({ total: 3, completed: 4, active: 0, remaining: 1 }), 100)
})

test("validates editable scanner draft fields at their boundaries", () => {
  const valid = scannerConfigDraft(normalizeScannerConfig(configResponse())!)
  assert.deepEqual(validateScannerConfigDraft(valid), {})
  assert.deepEqual(
    validateScannerConfigDraft({
      ...valid,
      speed: "slowest",
      max_concurrent_set_scans: "0",
      max_concurrent_disk_scans: "12",
      walkers_per_disk: "16",
      disk_io_budget_iops: "0",
      disk_io_budget_bytes_per_sec: "OFF",
    }),
    {},
  )
  assert.deepEqual(validateScannerConfigDraft({ ...valid, walkers_per_disk: "0" }), {
    walkers_per_disk: "Enter a whole number from 1 to 16.",
  })
  assert.deepEqual(
    validateScannerConfigDraft({
      ...valid,
      speed: "",
      max_concurrent_set_scans: "-1",
      max_concurrent_disk_scans: "1.5",
      disk_io_budget_iops: "unlimited",
      disk_io_budget_bytes_per_sec: "",
    }),
    {
      speed: "Choose a scanner speed profile.",
      max_concurrent_set_scans: "Enter 0 or a positive integer.",
      max_concurrent_disk_scans: "Enter 0 or a positive integer.",
      disk_io_budget_iops: "Enter auto, off, or a non-negative integer.",
      disk_io_budget_bytes_per_sec: "Enter auto, off, or a non-negative integer.",
    },
  )
})

test("scanner config updates contain only changed writable fields", () => {
  const config = normalizeScannerConfig(
    configResponse({
      max_concurrent_disk_scans: configValue(2, "env"),
      walkers_per_disk: configValue(4, "scanner_compat_config"),
    }),
  )!
  const draft = scannerConfigDraft(config)
  assert.equal(scannerConfigUpdate(config, draft), null)

  assert.deepEqual(
    scannerConfigUpdate(config, {
      ...draft,
      speed: "fast",
      max_concurrent_set_scans: "8",
      max_concurrent_disk_scans: "9",
      walkers_per_disk: "6",
      disk_io_budget_iops: " 250 ",
      disk_io_budget_bytes_per_sec: "AUTO",
    }),
    {
      speed: "fast",
      max_concurrent_set_scans: 8,
      walkers_per_disk: 6,
      disk_io_budget_iops: "250",
      disk_io_budget_bytes_per_sec: "auto",
    },
  )

  assert.equal(scannerConfigUpdate(config, { ...draft, walkers_per_disk: "99" }), null)
})

test("scanner speed skips changes that would reset local or peer environment pacing overrides", () => {
  const previous = normalizeScannerConfig(configResponse())!
  const draft = { ...scannerConfigDraft(previous), speed: "fast", max_concurrent_set_scans: "6" }
  for (const field of ["delay", "max_wait_seconds", "start_delay_seconds", "cycle_interval_seconds"]) {
    for (const override of [{ [field]: configValue(5, "env") }, { env_managed_config: [field] }]) {
      const config = normalizeScannerConfig(configResponse(override))!
      assert.equal(config.speed.source, "config")
      assert.deepEqual(scannerConfigUpdate(config, draft), { max_concurrent_set_scans: 6 }, JSON.stringify(override))
      assert.equal(scannerConfigFieldSource(config, "speed"), "env")
      assert.deepEqual(reconcileScannerConfigDraft(previous, config, draft), { ...draft, speed: "default" })
    }
  }
  assert.deepEqual(scannerConfigUpdate(previous, draft), { speed: "fast", max_concurrent_set_scans: 6 })
})

test("scanner speed lists explicit peer pacing controls without inventing derived variables", () => {
  const config = normalizeScannerConfig(
    configResponse({
      speed: configValue("slow", "env"),
      delay: configValue(0.5, "env"),
      max_wait_seconds: configValue(3, "env"),
      env_managed_config: ["speed", "start_delay_seconds", "cycle_interval_seconds", "delay"],
    }),
  )!
  const reason = scannerConfigEnvKey(config, "speed") ?? ""
  assert.match(reason, /RUSTFS_SCANNER_SPEED/)
  assert.match(reason, /RUSTFS_SCANNER_START_DELAY_SECS/)
  assert.match(reason, /RUSTFS_SCANNER_CYCLE/)
  assert.match(reason, /RUSTFS_SCANNER_DELAY/)
  assert.doesNotMatch(reason, /RUSTFS_SCANNER_MAX_WAIT_SECS/)
})

test("scanner I/O budgets preserve unsigned 64-bit decimal strings without blocking unrelated edits", () => {
  const maximum = "18446744073709551615"
  const config = normalizeScannerConfig(
    configResponse({
      disk_io_budget_iops: configValue("9007199254740992"),
      disk_io_budget_bytes_per_sec: configValue(maximum),
    }),
  )!
  const draft = scannerConfigDraft(config)
  assert.deepEqual(scannerConfigUpdate(config, { ...draft, speed: "fast" }), { speed: "fast" })
  for (const field of ["disk_io_budget_iops", "disk_io_budget_bytes_per_sec"] as const) {
    const base = normalizeScannerConfig(configResponse())!
    for (const value of ["0", "9007199254740993", maximum]) {
      const update = { ...scannerConfigDraft(base), [field]: " 00" + value + " " }
      assert.deepEqual(scannerConfigUpdate(base, update), { [field]: value })
    }
    for (const value of ["18446744073709551616", "999999999999999999999", "-1", "1.5", "1e3"]) {
      const invalid = { ...draft, [field]: value }
      assert.ok(validateScannerConfigDraft(invalid)[field])
      assert.equal(scannerConfigUpdate(config, invalid), null)
      assert.equal(normalizeScannerConfig(configResponse({ [field]: configValue(value) })), null)
    }
  }
})

test("skips validation for environment-managed scanner fields and reconciles drafts per field", () => {
  const config = normalizeScannerConfig(
    configResponse({
      disk_io_budget_iops: configValue("9007199254740992", "env"),
      walkers_per_disk: configValue(2, "env"),
    }),
  )!
  const draft = {
    ...scannerConfigDraft(config),
    speed: "fast" as const,
    disk_io_budget_iops: "9007199254740992",
    walkers_per_disk: "0",
  }
  assert.deepEqual(validateScannerConfigDraft(draft, config), {})
  assert.deepEqual(scannerConfigUpdate(config, draft), { speed: "fast" })

  const refreshed = normalizeScannerConfig(
    configResponse({
      max_concurrent_set_scans: configValue(8),
      walkers_per_disk: configValue(4, "env"),
      disk_io_budget_iops: configValue("2048", "env"),
    }),
  )!
  assert.deepEqual(reconcileScannerConfigDraft(config, refreshed, draft), {
    ...scannerConfigDraft(refreshed),
    speed: "fast",
  })
})

test("maps every ETA reason and checkpoint event to a translation key", () => {
  for (const [reason, key] of Object.entries(SCANNER_ETA_REASON_KEYS)) {
    assert.equal(scannerEtaReasonKey(reason), key)
  }
  assert.equal(scannerEtaReasonKey("future_reason"), SCANNER_ETA_REASON_KEYS.unknown)
  assert.equal(scannerEtaReasonKey(undefined), SCANNER_ETA_REASON_KEYS.unknown)

  assert.equal(scannerCheckpointEventKey("set"), "Checkpoint set")
  assert.equal(scannerCheckpointEventKey("saved"), "Saved")
  assert.equal(scannerCheckpointEventKey("used"), "Reused")
  assert.equal(scannerCheckpointEventKey("ignored"), "Ignored")
  assert.equal(scannerCheckpointEventKey("stale"), "Stale")
  assert.equal(scannerCheckpointEventKey("cleared"), "Cleared")
  assert.equal(scannerCheckpointEventKey("future_event"), "Not reported")
})

test("maps scanner attempt results and partial reasons to known labels", () => {
  for (const [result, key] of Object.entries(SCANNER_ATTEMPT_RESULT_KEYS)) {
    assert.equal(scannerAttemptResultKey(result), key)
  }
  assert.equal(scannerAttemptResultKey("success"), "success")
  assert.equal(scannerAttemptResultKey("partial"), "Partial scan")
  assert.equal(scannerAttemptResultKey("lock_lost"), "Scanner lock lost")
  assert.equal(scannerAttemptResultKey("cancelled"), "Canceled")
  assert.equal(scannerAttemptResultKey(undefined), "Not reported")
  assert.equal(scannerAttemptResultKey("unknown_result"), "Not reported")
  for (const [reason, key] of Object.entries(SCANNER_ATTEMPT_REASON_KEYS)) {
    assert.equal(scannerAttemptReasonKey(reason), key)
  }
  assert.equal(scannerAttemptReasonKey("entries"), "Directory limit reached")
  assert.equal(scannerAttemptReasonKey("cache_cycle_ahead"), "Cache cycle ahead")
  assert.equal(scannerAttemptReasonKey("activity_unverified"), "Activity unverified")
  assert.equal(scannerAttemptReasonKey("incomplete_coverage"), "Incomplete coverage")
  assert.equal(scannerAttemptReasonKey("cancelled"), "Canceled")
  assert.equal(scannerAttemptReasonKey(undefined), "Unknown")
  assert.equal(scannerAttemptReasonKey("future_reason"), "Unknown")
})

test("localizes known scanner errors and disabled reasons without hiding server messages", () => {
  const t = (key: string) => `t:${key}`
  for (const message of Object.values(SCANNER_ERROR_MESSAGES)) {
    assert.equal(scannerErrorMessage(message, t), `t:${message}`)
  }
  assert.equal(scannerErrorMessage("Access Denied", t), "Access Denied")
  assert.equal(scannerErrorMessage("", t), "")
  assert.equal(scannerErrorMessage(undefined, t), "")

  assert.equal(
    scannerDisabledReasonText("disabled by RUSTFS_SCANNER_ENABLED", t),
    "t:The scanner is disabled by RUSTFS_SCANNER_ENABLED in the deployment environment.",
  )
  assert.equal(scannerDisabledReasonText("custom reason", t), "custom reason")
  assert.equal(scannerDisabledReasonText(undefined, t), "t:The scanner is disabled.")
})

test("every dynamically referenced scanner key exists in the English locale", () => {
  const enUS = JSON.parse(readFileSync(new URL("../../i18n/locales/en-US.json", import.meta.url), "utf8")) as Record<
    string,
    string
  >
  const dynamicKeys = [
    ...SCANNER_SPEED_PROFILES.flatMap((profile) => [profile.labelKey, profile.descriptionKey]),
    ...Object.values(SCANNER_ETA_REASON_KEYS),
    ...Object.values(SCANNER_CHECKPOINT_EVENT_KEYS),
    ...Object.values(SCANNER_ATTEMPT_RESULT_KEYS),
    ...Object.values(SCANNER_ATTEMPT_REASON_KEYS),
    ...Object.values(SCANNER_ERROR_MESSAGES),
    "The scanner is disabled by RUSTFS_SCANNER_ENABLED in the deployment environment.",
    "Not reported",
    "Environment",
    "Configured",
    "Default",
    "Unknown",
  ]
  for (const key of dynamicKeys) {
    assert.equal(typeof enUS[key], "string", key)
    assert.ok(enUS[key].length > 0, key)
  }
})
