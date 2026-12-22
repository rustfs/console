"use client"

import { useEffect, useState } from "react"
import { configManager } from "@/lib/config"
export function SidebarVersion() {
  const [version, setVersion] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    const loadVersion = async () => {
      try {
        const config = await configManager.loadConfig()
        if (cancelled) return
        setVersion(config.release?.version ?? null)
      } catch {
        if (cancelled) return
        setVersion(null)
      }
    }

    void loadVersion()

    return () => {
      cancelled = true
    }
  }, [])

  return version ? (
    <span className="truncate font-mono text-[11px] text-muted-foreground" title={version}>
      {version}
    </span>
  ) : null
}
