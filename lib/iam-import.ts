const kinds = {
  policies: "IAM Policies",
  users: "Users",
  groups: "User Groups",
  serviceAccounts: "Access Keys",
  userPolicies: "User policies",
  groupPolicies: "Group policies",
  stsPolicies: "STS policies",
} as const
const sections = ["failed", "skipped", "added", "removed"] as const

type Kind = keyof typeof kinds
type Section = (typeof sections)[number]
export type ImportReport = Record<Section, { kind: string; names: string[] }[]>

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

// Import errors can include credentials from the archive. Only retain entity names.
function namesOf(item: unknown, kind: Kind, failed: boolean): string[] | null {
  if (failed) return record(item) && typeof item.name === "string" ? [item.name] : null
  if (kind.endsWith("Policies")) {
    if (!record(item) || !Object.keys(item).length) return null
    return Object.keys(item)
  }
  return typeof item === "string" ? [item] : null
}

// A successful HTTP response can still contain failures or an unrecognized report.
export function readImportReport(response: unknown): ImportReport | null {
  if (!record(response)) return null
  const report: ImportReport = { added: [], removed: [], skipped: [], failed: [] }
  for (const section of sections) {
    const entries = response[section]
    if (!record(entries)) return null
    for (const [key, values] of Object.entries(entries)) {
      if (!Array.isArray(values)) return null
      if (!values.length) continue
      if (!Object.hasOwn(kinds, key)) return null
      const kind = key as Kind
      const names: string[] = []
      for (const item of values) {
        const labels = namesOf(item, kind, section === "failed")
        if (!labels) return null
        names.push(...labels)
      }
      report[section].push({ kind: kinds[kind], names })
    }
  }
  return report
}
