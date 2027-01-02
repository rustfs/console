export interface ConsoleStatement {
  Effect: "Allow" | "Deny"
  Action?: string[]
  NotAction?: string[]
  Resource?: string[]
  NotResource?: string[]
  Condition?: Record<string, unknown>
}

export interface ConsolePolicy {
  Version: string
  Statement: ConsoleStatement[]
}

export type ConsoleScope = string

export const CONSOLE_SCOPES = {
  CONSOLE_ADMIN: "consoleAdmin",
  VIEW_BROWSER: "console:Browser",
  VIEW_S3_EXPRESS: "console:S3Express",
  VIEW_TABLE_CATALOG: "console:TableCatalog",
  VIEW_VECTORS: "console:Vectors",
  VIEW_ACCESS_KEYS: "console:AccessKeys",
  VIEW_POLICIES: "console:Policies",
  VIEW_USERS: "console:Users",
  VIEW_USER_GROUPS: "console:UserGroups",
  VIEW_IMPORT_EXPORT: "console:ImportExport",
  VIEW_PERFORMANCE: "console:Performance",
  VIEW_REBALANCE: "console:Rebalance",
  VIEW_POOL_DECOMMISSION: "console:PoolDecommission",
  VIEW_SITE_REPLICATION: "console:SiteReplication",
  VIEW_BUCKET_EVENTS: "console:BucketEvents",
  VIEW_BUCKET_REPLICATION: "console:BucketReplication",
  VIEW_BUCKET_LIFECYCLE: "console:BucketLifecycle",
  VIEW_TIERED_STORAGE: "console:TieredStorage",
  VIEW_EVENT_DESTINATIONS: "console:EventDestinations",
  VIEW_SSE_SETTINGS: "console:SSESettings",
  VIEW_OIDC_SETTINGS: "console:OIDCSettings",
  VIEW_SETTINGS: "console:Settings",
  VIEW_LICENSE: "console:License",
} as const

export const PAGE_PERMISSIONS: Record<string, ConsoleScope[]> = {
  "/browser": [CONSOLE_SCOPES.VIEW_BROWSER],
  "/buckets": [CONSOLE_SCOPES.VIEW_BROWSER],
  "/s3-express": [CONSOLE_SCOPES.VIEW_S3_EXPRESS],
  "/table-catalog": [CONSOLE_SCOPES.VIEW_TABLE_CATALOG],
  "/vectors": [CONSOLE_SCOPES.VIEW_VECTORS],
  "/access-keys": [CONSOLE_SCOPES.VIEW_ACCESS_KEYS],
  "/policies": [CONSOLE_SCOPES.VIEW_POLICIES],
  "/users": [CONSOLE_SCOPES.VIEW_USERS],
  "/user-groups": [CONSOLE_SCOPES.VIEW_USER_GROUPS],
  "/import-export": [CONSOLE_SCOPES.VIEW_IMPORT_EXPORT],
  "/events": [CONSOLE_SCOPES.VIEW_BUCKET_EVENTS],
  "/replication": [CONSOLE_SCOPES.VIEW_BUCKET_REPLICATION],
  "/lifecycle": [CONSOLE_SCOPES.VIEW_BUCKET_LIFECYCLE],
  "/oidc": [CONSOLE_SCOPES.VIEW_OIDC_SETTINGS],
  "/settings": [CONSOLE_SCOPES.VIEW_SETTINGS],
  "/license": [CONSOLE_SCOPES.VIEW_LICENSE],
}

// These workspaces depend on concrete, independent server actions. A navigation
// scope for browsing objects or viewing diagnostics cannot grant these actions.
export const PAGE_ANY_ACTION: Record<string, readonly string[]> = {
  "/kv-cache": ["s3:GetObject", "s3:CreateBucket"],
  "/on-demand-migration": ["admin:GetBucketOnDemandMigration"],
  "/site-replication": [
    "admin:SiteReplicationInfo",
    "admin:SiteReplicationAdd",
    "admin:SiteReplicationRemove",
    "admin:SiteReplicationResync",
    "admin:SiteReplicationOperation",
  ],
  "/tiers": ["admin:ListTier", "admin:SetTier"],
  "/events-target": ["admin:GetBucketTarget", "admin:SetBucketTarget"],
  "/audit-target": ["admin:GetBucketTarget", "admin:SetBucketTarget"],
  "/sse": [
    "kms:ListKeys",
    "kms:Configure",
    "kms:ServiceControl",
    "kms:ClearCache",
    "kms:Rekey",
    "kms:Backup",
    "kms:Restore",
  ],
  "/status": ["admin:ServerInfo", "admin:StorageInfo", "admin:DataUsageInfo", "s3:ListBucket"],
  "/scanner": ["admin:ServerInfo"],
  "/rebalance": ["admin:Rebalance"],
  "/pool-expand": ["admin:ServerInfo", "admin:Decommission"],
  "/pool-decommission": ["admin:ServerInfo", "admin:Decommission"],
}

export function dashboardActions(path: string): readonly string[] | undefined {
  const route = path.split(/[?#]/, 1)[0].split("/")[1]
  return PAGE_ANY_ACTION[`/${route}`]
}
