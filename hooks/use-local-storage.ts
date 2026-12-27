"use client"

import { useCallback, useEffect, useRef, useState } from "react"

type BrowserStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">

function getStorageValue<T>(key: string, defaultValue: T, storage?: BrowserStorage, fallbackValue = defaultValue): T {
  if (typeof window === "undefined") return defaultValue
  try {
    const item = (storage ?? localStorage).getItem(key)
    if (item === null) return defaultValue
    return JSON.parse(item) as T
  } catch {
    return fallbackValue
  }
}

function setStorageValue<T>(key: string, value: T, storage?: BrowserStorage) {
  if (typeof window === "undefined") return false
  try {
    const target = storage ?? localStorage
    if (value === undefined || value === null) {
      target.removeItem(key)
    } else {
      target.setItem(key, JSON.stringify(value))
    }
    return true
  } catch {
    return false
  }
}

export function useLocalStorage<T>(key: string, defaultValue: T, requirePersistence = false, storage?: BrowserStorage) {
  const [value, setValue] = useState<T>(() => getStorageValue(key, defaultValue, storage))
  const valueRef = useRef(value)
  const getStoredValue = useCallback(
    () => getStorageValue(key, defaultValue, storage, valueRef.current),
    [key, defaultValue, storage],
  )

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === key || e.key === null) {
        // A queued event may describe a session that has already been replaced.
        const next = getStorageValue(key, defaultValue, storage)
        valueRef.current = next
        setValue(next)
      }
    }

    window.addEventListener("storage", handleStorage)
    return () => window.removeEventListener("storage", handleStorage)
  }, [defaultValue, key, storage])

  const setStoredValue = useCallback(
    (newValue: T | ((prev: T) => T)) => {
      const next = typeof newValue === "function" ? (newValue as (prev: T) => T)(valueRef.current) : newValue
      // Persist before scheduling React work so a later login cannot be erased by a replayed updater.
      const persisted = setStorageValue(key, next, storage)
      if (!persisted && requirePersistence && next !== undefined && next !== null) {
        throw new Error("Unable to save the session in browser storage")
      }
      valueRef.current = next
      setValue(next)
    },
    [key, requirePersistence, storage],
  )

  return [value, setStoredValue, getStoredValue] as const
}
