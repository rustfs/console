export const SUPPORT_EMAIL = "hello@rustfs.com"

export const SUPPORT_SERVICES = [
  "architecture",
  "migration",
  "expansion",
  "operations",
  "capacity",
  "disasterRecovery",
  "deployment",
  "upgrade",
] as const

export type SupportService = (typeof SUPPORT_SERVICES)[number]

export const SERVICE_LABELS: Record<SupportService, string> = {
  architecture: "Architecture review",
  migration: "Data migration",
  expansion: "Cluster expansion",
  operations: "Operational support",
  capacity: "Capacity planning",
  disasterRecovery: "Disaster recovery planning",
  deployment: "Deployment guidance",
  upgrade: "Upgrade support",
}

const workspaces = {
  expand: { service: "expansion", href: "/pool-expand", label: "Expansion" },
  migration: { service: "migration", href: "/on-demand-migration", label: "On-demand migration" },
  site: { service: "disasterRecovery", href: "/site-replication", label: "Site Replication" },
  status: { service: "operations", href: "/status", label: "Running Status" },
  buckets: { service: "capacity", href: "/browser", label: "S3 Buckets" },
} as const satisfies Record<string, { service: SupportService; href: string; label: string }>

export type SupportSource = keyof typeof workspaces

export function supportContext(value: string | null) {
  if (!value || !Object.hasOwn(workspaces, value)) return
  const source = value as SupportSource
  return { source, ...workspaces[source] }
}
