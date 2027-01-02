"use client"

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type PropsWithChildren } from "react"
import { useTranslation } from "react-i18next"
import { useAdminOptional } from "@/contexts/api-context"
import { createStorageUnitStore, STORAGE_UNITS_REFRESH_MS, type StorageUnitSnapshot } from "@/lib/storage-unit-settings"
import { createByteFormatter, type StorageUnitSystem } from "@/lib/storage-units"

const StorageUnitContext = createContext<
  | (StorageUnitSnapshot & {
      refresh: () => Promise<void>
      save: (system: StorageUnitSystem) => Promise<void>
    })
  | null
>(null)

export function StorageUnitProvider({ children }: PropsWithChildren) {
  const api = useAdminOptional()
  // Do not reuse in-memory settings or in-flight requests across API sessions.
  const store = useMemo(() => createStorageUnitStore(api), [api])
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot)

  useEffect(() => {
    if (!api) return
    void store.refresh()
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") void store.refresh()
    }
    const timer = window.setInterval(refreshWhenVisible, STORAGE_UNITS_REFRESH_MS)
    document.addEventListener("visibilitychange", refreshWhenVisible)
    window.addEventListener("focus", refreshWhenVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refreshWhenVisible)
      window.removeEventListener("focus", refreshWhenVisible)
    }
  }, [api, store])

  const value = useMemo(() => ({ ...snapshot, refresh: store.refresh, save: store.save }), [snapshot, store])
  return <StorageUnitContext.Provider value={value}>{children}</StorageUnitContext.Provider>
}

export function useStorageUnitSystem() {
  const settings = useContext(StorageUnitContext)
  if (!settings) throw new Error("StorageUnitProvider is missing")
  return settings
}

export function useFormatBytes() {
  const { mode } = useStorageUnitSystem()
  const { i18n } = useTranslation()
  const locale = i18n.resolvedLanguage
  return useMemo(() => createByteFormatter(mode, locale), [mode, locale])
}
