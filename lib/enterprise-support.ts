export const SUPPORT_EMAIL = "hello@rustfs.com"

export const SUPPORT_SERVICES = [
  "architecture",
  "migration",
  "expansion",
  "operations",
  "capacity",
  "integration",
] as const

export type SupportService = (typeof SUPPORT_SERVICES)[number]

export const SERVICE_LABELS: Record<SupportService, string> = {
  architecture: "Architecture review",
  migration: "Data migration",
  expansion: "Cluster expansion",
  operations: "Operational support",
  capacity: "Capacity planning",
  integration: "Custom integration",
}

const sourceServices = {
  expand: "expansion",
  migration: "migration",
  site: "architecture",
  status: "operations",
  buckets: "capacity",
} as const satisfies Record<string, SupportService>

export type SupportSource = keyof typeof sourceServices

export function supportContext(value: string | null) {
  if (!value || !Object.hasOwn(sourceServices, value)) return
  const source = value as SupportSource
  return { source, service: sourceServices[source] }
}
