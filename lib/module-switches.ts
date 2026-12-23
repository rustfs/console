import type { GetModuleSwitchesResponse } from "./admin-v5-contract"
import { validEtag } from "./admin-values"

type ModuleState = GetModuleSwitchesResponse["switches"][number]
type ModuleAccess = Pick<ModuleState, "canUpdate" | "reason">
export type ModuleSwitchName = "notify" | "audit"
export type ModuleSwitchSource = Lowercase<ModuleState["source"]>

export interface ModuleSwitchSnapshot {
  notify_enabled: boolean
  audit_enabled: boolean
  persisted_notify_enabled?: boolean
  persisted_audit_enabled?: boolean
  notify_source: ModuleSwitchSource
  audit_source: ModuleSwitchSource
  v5?: { etag: string; notify: ModuleAccess; audit: ModuleAccess }
}

export interface ModuleSwitchPayload {
  notify_enabled: boolean
  audit_enabled: boolean
}

function moduleSource(state: ModuleState): ModuleSwitchSource {
  const { enabled, persistedEnabled, canUpdate, reason, source } = state
  if (
    typeof enabled !== "boolean" ||
    typeof canUpdate !== "boolean" ||
    (persistedEnabled !== undefined && typeof persistedEnabled !== "boolean") ||
    (canUpdate && reason !== undefined)
  )
    throw new Error("Invalid module switch state")

  switch (source) {
    case "ENV":
      if (!canUpdate && (reason === undefined || reason === "ENVIRONMENT_OVERRIDE")) return "env"
      break
    case "UNKNOWN":
      if (!canUpdate && (reason === undefined || reason === "RUNTIME_MISMATCH" || reason === "INVALID_ENVIRONMENT"))
        return "unknown"
      break
    case "CONSOLE":
      if (enabled === persistedEnabled && (reason === undefined || reason === "PERMISSION_DENIED")) return "console"
      break
    case "DEFAULT":
      if (persistedEnabled === undefined && (reason === undefined || reason === "PERMISSION_DENIED")) return "default"
  }
  throw new Error("Invalid module switch source")
}

export function readModuleSwitches(value: GetModuleSwitchesResponse): ModuleSwitchSnapshot {
  if (
    value?.name !== "moduleSwitches" ||
    !validEtag(value.etag) ||
    !Array.isArray(value.switches) ||
    value.switches.length !== 2 ||
    "reloadState" in value
  )
    throw new Error("Invalid module switches response")
  const notify = value.switches.find((item) => item?.module === "NOTIFY")
  const audit = value.switches.find((item) => item?.module === "AUDIT")
  if (!notify || !audit) throw new Error("Missing module switch")
  return {
    notify_enabled: notify.enabled,
    audit_enabled: audit.enabled,
    persisted_notify_enabled: notify.persistedEnabled,
    persisted_audit_enabled: audit.persistedEnabled,
    notify_source: moduleSource(notify),
    audit_source: moduleSource(audit),
    v5: {
      etag: value.etag,
      notify: { canUpdate: notify.canUpdate, reason: notify.reason },
      audit: { canUpdate: audit.canUpdate, reason: audit.reason },
    },
  }
}

export function readLegacyModuleSwitches(value: unknown): ModuleSwitchSnapshot {
  const data = value as ModuleSwitchSnapshot
  const sources = ["env", "console", "default"]
  if (
    typeof data?.notify_enabled !== "boolean" ||
    typeof data.audit_enabled !== "boolean" ||
    typeof data.persisted_notify_enabled !== "boolean" ||
    typeof data.persisted_audit_enabled !== "boolean" ||
    !sources.includes(data.notify_source) ||
    !sources.includes(data.audit_source) ||
    "v5" in data
  )
    throw new Error("Invalid legacy module switches response")
  return Object.freeze(data)
}

const MODULE_SWITCH_ENV_KEYS: Record<ModuleSwitchName, string> = {
  notify: "RUSTFS_NOTIFY_ENABLE",
  audit: "RUSTFS_AUDIT_ENABLE",
}

export function isEnvManagedSource(source: ModuleSwitchSource) {
  return source === "env"
}

export function getModuleSwitchEnvKey(moduleName: ModuleSwitchName) {
  return MODULE_SWITCH_ENV_KEYS[moduleName]
}

export function isModuleSwitchEnvConflictError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes("managed by environment variable")
}

// A persisted update can still return an error when a runtime or peer did not apply it.
export function isModuleSwitchConvergenceError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes("module switches persisted but runtime convergence failed")
}
