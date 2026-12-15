import type { PoolConfigCheckPayload } from "./pool-operations"

export interface ExpansionDraft {
  mode: "append" | "full" | "file"
  rows: string[]
  full: string
}

function fullExpression(activeVolumes: string[], rows: string[]) {
  return [...activeVolumes, ...rows]
    .map((row) => row.trim())
    .filter(Boolean)
    .join("\n")
}

export function createExpansionDraft(activeVolumes: string[]): ExpansionDraft {
  return { mode: "append", rows: [""], full: fullExpression(activeVolumes, []) }
}

export function updateExpansionRows(draft: ExpansionDraft, activeVolumes: string[], rows: string[]): ExpansionDraft {
  // Keep the full editor in sync until the user customizes it.
  const full =
    draft.full === fullExpression(activeVolumes, draft.rows) ? fullExpression(activeVolumes, rows) : draft.full
  return { ...draft, rows, full }
}

export function expansionRowErrors(rows: string[], activeVolumes: string[]) {
  const seen = new Set(activeVolumes.map((volume) => volume.trim()))
  return rows.map((row) => {
    const volume = row.trim()
    if (!volume) return "empty"
    if (/\s/.test(volume) || volume.startsWith("#")) return "syntax"
    if (seen.has(volume)) return "duplicate"
    seen.add(volume)
    return null
  })
}

export function expansionPayload(draft: ExpansionDraft, activeVolumes: string[]): PoolConfigCheckPayload | null {
  if (draft.mode === "file") return { mode: "expand" }
  if (draft.mode === "full") {
    const volumesSpec = draft.full.trim()
    return volumesSpec ? { mode: "expand", volumesSpec } : null
  }
  if (!activeVolumes.length || !draft.rows.length || expansionRowErrors(draft.rows, activeVolumes).some(Boolean))
    return null
  return { mode: "expand", volumes: [...activeVolumes, ...draft.rows.map((row) => row.trim())] }
}

export interface PoolExpressionFields {
  host: string
  hostStart: string
  hostEnd: string
  path: string
  diskStart: string
  diskEnd: string
  protocol: string
  port: string
}

type ExpressionError = "host" | "path" | "protocol" | "port" | "number" | "order" | "nodes" | "disks" | "endpoints"

function isIndex(value: string) {
  return /^\d+$/.test(value) && Number.isSafeInteger(Number(value))
}

function range(start: string, end: string, keepEllipsis = false) {
  // RustFS pads to the end bound's width only if the start has a leading zero.
  const width = /^0\d/.test(start) || /^0\d/.test(end) ? Math.max(start.length, end.length) : 0
  const first = start.padStart(width, "0")
  const last = end.padStart(width, "0")
  return first === last && !keepEllipsis ? first : `{${first}...${last}}`
}

export function generatePoolExpression(fields: PoolExpressionFields) {
  const { host, path, protocol, port, hostStart, hostEnd, diskStart, diskEnd } = fields
  const errors: Partial<Record<keyof PoolExpressionFields, ExpressionError>> = {}
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host) || /\.\.|\.-|-\./.test(host)) errors.host = "host"
  if (!/^\/[a-zA-Z0-9_./-]+$/.test(path) || /\/\.{1,2}(\/|$)|\/\//.test(path)) errors.path = "path"
  if (protocol !== "http" && protocol !== "https") errors.protocol = "protocol"
  if (!isIndex(port) || Number(port) < 1 || Number(port) > 65535) errors.port = "port"

  // Server limits per expression. The config check also accounts for all other pools.
  const nodeCount = Number(hostEnd) - Number(hostStart) + 1
  const disksPerNode = Number(diskEnd) - Number(diskStart) + 1
  if (!isIndex(hostStart)) errors.hostStart = "number"
  if (!isIndex(hostEnd)) errors.hostEnd = "number"
  if (!isIndex(diskStart)) errors.diskStart = "number"
  if (!isIndex(diskEnd)) errors.diskEnd = "number"
  if (!errors.hostStart && !errors.hostEnd) {
    if (nodeCount < 1) errors.hostEnd = "order"
    else if (nodeCount > 1024) errors.hostEnd = "nodes"
  }
  if (!errors.diskStart && !errors.diskEnd) {
    if (disksPerNode < 1) errors.diskEnd = "order"
    else if (disksPerNode > 10000) errors.diskEnd = "disks"
    else if (!errors.hostStart && !errors.hostEnd && nodeCount * disksPerNode > 16384) errors.diskEnd = "endpoints"
  }
  if (Object.keys(errors).length) return { expression: null, errors }

  // Even a 1×1 pool needs an ellipsis to be recognized as an independent pool.
  const nodes = range(hostStart, hostEnd)
  const disks = range(diskStart, diskEnd, nodeCount === 1)
  const expression = `${protocol}://${host}${nodes}:${Number(port)}${path}${disks}`
  return { expression, nodeCount, disksPerNode, errors }
}

// Suggest the next range only for the simple numbered layout the generator can edit.
export function suggestPoolExpression(activeVolumes: string[], rows: string[]): PoolExpressionFields {
  const sample = rows.findLast((row) => row.trim())?.trim() || activeVolumes.at(-1) || ""
  const match = sample.match(
    /^(https?):\/\/([a-zA-Z0-9.-]+)\{(\d+)\.\.\.(\d+)\}:(\d+)(\/[a-zA-Z0-9_./-]+)\{(\d+)\.\.\.(\d+)\}$/,
  )
  if (!match) {
    return {
      protocol: activeVolumes[0]?.startsWith("http://") ? "http" : "https",
      port: "9000",
      host: "node",
      hostStart: "5",
      hostEnd: "8",
      path: "/data",
      diskStart: "1",
      diskEnd: "4",
    }
  }
  const [, protocol, host, first, last, port, path, diskStart, diskEnd] = match
  const width = /^0\d/.test(first) ? last.length : 0
  const start = Number(last) + 1
  const end = start + Number(last) - Number(first)
  return {
    protocol,
    port,
    host,
    path,
    diskStart,
    diskEnd,
    hostStart: String(start).padStart(width, "0"),
    hostEnd: String(end).padStart(width, "0"),
  }
}
