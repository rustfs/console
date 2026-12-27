import type {
  GetModuleSwitchesResponse,
  UpdateModuleSwitchesRequest,
  UpdateModuleSwitchesResponse,
} from "./admin-v5-contract"
import { validEtag } from "./admin-values"

type ModuleState = GetModuleSwitchesResponse["switches"][number]
type ModuleAccess = Pick<ModuleState, "canUpdate" | "reason">
export type ModuleSwitchName = "notify" | "audit"
export type ModuleSwitchSource = Lowercase<ModuleState["source"]>

export type ModuleReloadState = NonNullable<UpdateModuleSwitchesResponse["reloadState"]>

export interface ModuleSwitchSnapshot {
  notify_enabled: boolean
  audit_enabled: boolean
  persisted_notify_enabled?: boolean
  persisted_audit_enabled?: boolean
  notify_source: ModuleSwitchSource
  audit_source: ModuleSwitchSource
  v5?: { etag: string; notify: ModuleAccess; audit: ModuleAccess; canSave?: true; reloadState?: ModuleReloadState }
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

const switchRevision = /^"[0-9a-f]{64}"$/

export function readModuleSwitches(value: GetModuleSwitchesResponse, writable = false): ModuleSwitchSnapshot {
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
      ...(writable && switchRevision.test(value.etag) && { canSave: true }),
      notify: { canUpdate: notify.canUpdate, reason: notify.reason },
      audit: { canUpdate: audit.canUpdate, reason: audit.reason },
    },
  }
}

export function moduleSwitchUpdate(
  snapshot: ModuleSwitchSnapshot,
  changes: ModuleSwitchPayload,
): UpdateModuleSwitchesRequest {
  const switches: UpdateModuleSwitchesRequest["switches"] = []
  const revision = snapshot.v5
  if (!revision?.canSave) throw new Error("Module switches are read-only")
  for (const name of ["NOTIFY", "AUDIT"] as const) {
    const key = name === "NOTIFY" ? "notify" : "audit"
    const enabled = changes[`${key}_enabled`]
    if (enabled === snapshot[`${key}_enabled`]) continue
    if (!revision[key].canUpdate) throw new Error("Module switch is read-only")
    switches.push({ module: name, enabled })
  }
  if (!switches.length) throw new Error("No module switch changes")
  return { name: "moduleSwitches", etag: revision.etag, switches }
}

export function readUpdatedModuleSwitches(value: UpdateModuleSwitchesResponse, request: UpdateModuleSwitchesRequest) {
  if (value?.name !== "moduleSwitches" || !switchRevision.test(value.etag) || !Array.isArray(value.switches))
    throw new Error("Invalid module switch update")
  const { reloadState, ...state } = value
  if (reloadState !== "COMPLETE" && reloadState !== "INCOMPLETE" && reloadState !== "UNKNOWN")
    throw new Error("Invalid module reload state")
  // A caller who lost ServerInfo may confirm the commit but cannot see the effective state.
  if (state.switches.length === 0) return { readDenied: true, reloadState } as const
  const snapshot = readModuleSwitches(state, true)
  for (const { module: name, enabled } of request.switches) {
    const key = name === "NOTIFY" ? "notify" : "audit"
    if (
      snapshot[`persisted_${key}_enabled`] !== enabled ||
      (reloadState === "COMPLETE" && snapshot[`${key}_enabled`] !== enabled)
    )
      throw new Error("Unconfirmed module switch change")
  }
  if (snapshot.v5) snapshot.v5.reloadState = reloadState
  return snapshot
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
