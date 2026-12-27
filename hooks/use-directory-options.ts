"use client"

import { useMemo, useState } from "react"
import type { DirectoryGroup, DirectoryPolicy, DirectoryReader, DirectoryUser } from "@/lib/admin-directory"
import { useDirectoryPage } from "./use-directory-page"

interface Options {
  enabled: boolean
  owner?: string
  known?: string[]
}

export function useDirectoryOptions<Row extends DirectoryGroup | DirectoryPolicy | DirectoryUser>(
  read: DirectoryReader<Row>,
  { enabled, owner, known }: Options,
) {
  const local = known !== undefined
  const scope = useMemo(() => ({ read, enabled, owner, local }), [read, enabled, owner, local])
  const [opened, setOpened] = useState<{ scope: object; search: string }>()
  const search = opened?.scope === scope ? opened.search : undefined
  // Keep a candidate page across popover toggles, never across users or permission changes.
  const directory = useDirectoryPage(read, { enabled: enabled && !local && search !== undefined, search: search ?? "" })
  const options = useMemo(() => {
    if (!enabled) return []
    const names = known ?? directory.rows.map((row) => ("accessKey" in row ? row.accessKey : row.name))
    if (!known && !directory.server) names.sort((a, b) => a.localeCompare(b))
    return names.map((name) => ({ label: name, value: name }))
  }, [enabled, known, directory.rows, directory.server])
  const onSearch = (value: string) => setOpened({ scope, search: value })
  return {
    options,
    onOpen: () => {
      if (enabled && !local && search === undefined) onSearch("")
    },
    page:
      directory.server || directory.pending || directory.error
        ? { ...directory, search: search ?? "", onSearch }
        : undefined,
  }
}
