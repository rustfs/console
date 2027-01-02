import type { AdminClient } from "@/lib/admin-client"
import { DEFAULT_STORAGE_UNIT_SYSTEM, type StorageUnitSystem } from "@/lib/storage-units"

export const STORAGE_UNITS_REFRESH_MS = 60_000

export interface StorageUnitSnapshot {
  mode: StorageUnitSystem
  etag?: string
  canUpdate: boolean
  status: "loading" | "ready" | "unavailable"
  saving: boolean
}

const initialSnapshot: StorageUnitSnapshot = {
  mode: DEFAULT_STORAGE_UNIT_SYSTEM,
  canUpdate: false,
  status: "loading",
  saving: false,
}

function parseSnapshot(value: unknown): StorageUnitSnapshot {
  if (
    !value ||
    typeof value !== "object" ||
    !("mode" in value) ||
    (value.mode !== "binary" && value.mode !== "decimal") ||
    !("can_update" in value) ||
    typeof value.can_update !== "boolean"
  ) {
    throw new Error("Invalid storage unit configuration response")
  }
  return {
    mode: value.mode,
    canUpdate: value.can_update,
    status: "ready",
    saving: false,
    ...("etag" in value && typeof value.etag === "string" && { etag: value.etag }),
  }
}

export function createStorageUnitStore(
  api: (Pick<AdminClient, "updateStorageUnits"> & { getStorageUnits: () => Promise<unknown> }) | null,
) {
  let snapshot = initialSnapshot
  let pending: Promise<void> | undefined
  // A read started before a write cannot overwrite its confirmed result.
  let revision = 0
  const listeners = new Set<() => void>()
  const publish = (value: StorageUnitSnapshot) => {
    snapshot = value
    for (const listener of listeners) listener()
  }

  function refresh() {
    if (!api || snapshot.saving) return Promise.resolve()
    if (pending) return pending
    const startRevision = revision
    // Deduplicate here, not in ApiClient: a post-write read must be a new request.
    const request = api
      .getStorageUnits()
      .then(parseSnapshot)
      .then(
        (value) => {
          if (startRevision === revision) publish(value)
        },
        () => {
          if (startRevision === revision) publish({ ...snapshot, status: "unavailable", canUpdate: false })
        },
      )
      .finally(() => {
        if (pending === request) pending = undefined
      })
    pending = request
    return request
  }

  async function save(mode: StorageUnitSystem) {
    if (!api || snapshot.status !== "ready" || !snapshot.canUpdate || snapshot.saving) {
      throw new Error("Storage unit configuration cannot be updated")
    }
    if (mode === snapshot.mode) return
    const previous = snapshot
    revision++
    pending = undefined
    publish({ ...previous, saving: true })
    try {
      publish(parseSnapshot(await api.updateStorageUnits(mode, previous.etag)))
    } catch (error) {
      // Keep the last confirmed format, but require a fresh read before another edit.
      publish({ ...previous, status: "unavailable", canUpdate: false })
      throw error
    }
  }

  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initialSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    refresh,
    save,
  }
}
