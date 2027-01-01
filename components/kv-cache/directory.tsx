"use client"

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { useAdmin } from "@/contexts/api-context"
import { usePermissions } from "@/hooks/use-permissions"
import { kvRouteForKnownBucket } from "@/lib/kv-cache/workspace"
import { Button } from "@/components/ui/button"

type Directory = { names: ReadonlySet<string>; record: (name: string, confirmed: boolean) => void }
const Context = createContext<Directory | null>(null)
export function useKvDirectory() {
  const value = useContext(Context)
  if (!value) throw new Error("KV directory provider is required")
  return value
}

// Keep only names confirmed in this authenticated client. Never probe ListBuckets results.
export function KvDirectoryProvider({ children }: { children: ReactNode }) {
  const client = useAdmin()
  const [state, setState] = useState(() => ({ client, names: new Set<string>(), generation: 0 }))
  if (state.client !== client) setState({ client, names: new Set(), generation: state.generation + 1 })
  const record = useCallback(
    (name: string, confirmed: boolean) => {
      setState((current) => {
        if (current.client !== client || current.names.has(name) === confirmed) return current
        const names = new Set(current.names)
        if (confirmed) names.add(name)
        else names.delete(name)
        return { ...current, names }
      })
    },
    [client],
  )
  const value = useMemo(() => ({ names: state.names, record }), [state.names, record])
  return (
    <Context.Provider key={state.generation} value={value}>
      {children}
    </Context.Provider>
  )
}

export function BucketWorkspace({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const { names } = useKvDirectory()
  const router = useRouter()
  const path = usePathname()
  const bucket = useSearchParams().get("bucket") || ""
  const { canAccessPath } = usePermissions()
  const href = kvRouteForKnownBucket(path, bucket, names)
  if (!href) return children
  return (
    <section className="space-y-4 py-6">
      <h1 className="break-all text-xl font-semibold">{bucket}</h1>
      <p className="text-sm text-muted-foreground">{t("kvCache.dedicated")}</p>
      {canAccessPath(href) && <Button onClick={() => router.replace(href)}>{t("KV cache buckets")}</Button>}
    </section>
  )
}
