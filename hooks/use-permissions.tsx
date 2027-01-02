"use client"

import { createContext, useContext, useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react"
import {
  hasConsoleScopes,
  hasConsolePermission,
  hasConsoleActionPotential,
  type ConsolePolicy,
} from "@/lib/console-policy-parser"
import {
  hasConsoleCapability,
  isForceCleanupTarget,
  capabilityCheckGroups,
  capabilityDecision,
  type CapabilityCheck,
  type ConsoleCapability,
} from "@/lib/permission-capabilities"
import {
  EffectivePermissionClient,
  type ActionPermissionCheck,
  type PermissionDecision,
  type PermissionServiceStatus,
} from "@/lib/effective-permissions"
import { toBucketArn, type PermissionResourceContext } from "@/lib/permission-resources"
import { validCacheBucket } from "@/lib/kv-cache/workspace"
import { CONSOLE_SCOPES, dashboardActions, PAGE_PERMISSIONS } from "@/lib/console-permissions"
import { scheduleMicrotask } from "@/lib/schedule-microtask"
import { useAuth } from "@/contexts/auth-context"
import { useAdminOptional, useApiOptional } from "@/contexts/api-context"

type QuotaEditMode = "pending" | "v5" | "unavailable"
type CapabilityState = PermissionDecision | "pending"

interface PermissionsContextValue {
  userPolicy: ConsolePolicy | null
  vectorPolicy: ConsolePolicy | null
  userInfo: Record<string, unknown> | null
  isLoading: boolean
  hasResolvedAdmin: boolean
  hasFetchedPolicy: boolean
  sessionIdentity: boolean
  fetchUserPolicy: () => Promise<void>
  hasPermission: (action: string | string[], matchAll?: boolean) => boolean
  capabilityState: (capability: ConsoleCapability, context?: PermissionResourceContext) => CapabilityState
  canCapability: (capability: ConsoleCapability, context?: PermissionResourceContext) => boolean
  mayCapability: (capability: ConsoleCapability, context?: PermissionResourceContext) => boolean
  checkCapability: (capability: ConsoleCapability, context?: PermissionResourceContext) => Promise<boolean>
  canAction: (action: string, context?: PermissionResourceContext) => boolean
  checkAction: (action: string, context?: PermissionResourceContext) => Promise<boolean>
  loadAction: (check: ActionPermissionCheck) => Promise<void>
  registerActionChecks: (checks: ActionPermissionCheck[]) => () => void
  hasPendingChecks: (path?: string) => boolean
  permissionServiceStatus: PermissionServiceStatus
  accountUnavailable: boolean
  quotaEditMode: QuotaEditMode
  hasUnavailableChecks: (path: string) => boolean
  retryPermissions: () => void
  permissionVersion: number
  mayReadDataUsage: () => boolean
  canAccessPath: (path: string) => boolean
  isAdmin: boolean
  isOwner: boolean
  hasResolvedOwner: boolean
  /** True when user has consoleAdmin (or is admin). Only these users can change password per RustFS backend. */
  canChangePassword: boolean
}

const PermissionsContext = createContext<PermissionsContextValue | null>(null)

function isVectorRoute(path: string) {
  return /^\/vectors\/?(?:[?#]|$)/.test(path)
}

function isExpressRoute(path: string) {
  return /^\/s3-express\/?(?:[?#]|$)/.test(path)
}

function kvBucketContext(path: string) {
  if (routeName(path) !== "/kv-cache") return
  const bucket = new URLSearchParams(path.split("?")[1]?.split("#")[0]).get("bucket")
  if (bucket && validCacheBucket(bucket)) return { bucket }
}

const objectReads = ["s3:GetObject", "s3:GetObjectTagging", "s3:GetObjectRetention", "s3:GetObjectLegalHold"] as const

function bucketRouteCheck(path: string): ActionPermissionCheck | null {
  const pathname = path.split(/[?#]/, 1)[0]
  const route = pathname.split("/")[1]
  if (!["browser", "buckets", "replication", "events", "lifecycle"].includes(route)) return null
  const params = new URLSearchParams(path.split("?")[1]?.split("#")[0])
  const scoped = pathname.match(/^\/(browser|buckets|replication|events|lifecycle)\/([^/?#]+)/)
  let bucket: string
  try {
    bucket = scoped ? decodeURIComponent(scoped[2]) : (params.get("bucket") ?? "")
  } catch {
    return null
  }
  if (!bucket) return null
  const previewKey = params.get("preview") === "true" ? params.get("previewKey") : null
  const objectPath = previewKey || params.get("key") || ""
  if (route === "browser" && objectPath && (previewKey || params.get("exact") === "true" || !objectPath.endsWith("/")))
    return { action: "s3:GetObject", context: { bucket, objectKey: objectPath } }
  const action =
    route === "replication"
      ? "s3:GetReplicationConfiguration"
      : route === "events"
        ? "s3:GetBucketNotification"
        : route === "lifecycle"
          ? "s3:GetBucketLifecycle"
          : route === "buckets"
            ? "s3:GetBucketLocation"
            : "s3:ListBucket"
  return { action, context: { bucket, ...(route === "browser" && { prefix: objectPath }) } }
}

// Only use these hints to reach a workspace. The resource and the submit
// action are checked independently once the user supplies the missing context.
const bucketSettingReads = [
  "s3:GetBucketPolicy",
  "s3:GetBucketEncryption",
  "s3:GetBucketCors",
  "s3:GetBucketTagging",
  "s3:GetBucketObjectLockConfiguration",
  "s3:GetBucketVersioning",
  "s3:GetBucketQuota",
]
const quotaWriteAction = "admin:SetBucketQuota"

// Unscoped navigation only. Named targets and submissions still need exact checks.
const sessionEntryActions: Record<string, readonly string[]> = {
  "/browser": [
    "s3:ListAllMyBuckets",
    "s3:AbortMultipartUpload",
    "s3:PutObject",
    ...objectReads,
    "s3:PutObjectLegalHold",
    "s3:PutObjectRetention",
  ],
  "/buckets": ["s3:ListAllMyBuckets", ...bucketSettingReads],
  "/events": ["s3:GetBucketNotification"],
  "/replication": ["s3:GetReplicationConfiguration"],
  "/lifecycle": ["s3:GetLifecycleConfiguration", "s3:GetBucketLifecycle"],
  "/table-catalog": ["admin:GetTableCatalog", "admin:GetTableBucket"],
  "/access-keys": ["admin:ListServiceAccounts"],
  "/policies": ["admin:ListUserPolicies", "admin:CreatePolicy"],
  "/users": ["admin:ListUsers", "admin:CreateUser", "admin:GetUser"],
  "/user-groups": ["admin:ListGroups", "admin:AddUserToGroup"],
  "/import-export": ["admin:ExportIAM", "admin:ImportIAM"],
  "/oidc": ["admin:ServerInfo"],
  "/settings": ["admin:ServerInfo"],
  "/license": ["admin:ServerInfo"],
}

const entryCapabilities: Record<string, ConsoleCapability> = {
  "/browser": "bucket.create",
  "/kv-cache": "kv.discover",
  "/access-keys": "accessKeys.create",
  "/users": "accessKeys.delegate",
  "/sse": "kms.describe",
}

function routeName(path: string) {
  return `/${path.split(/[?#]/, 1)[0].split("/")[1]}`
}

export function PermissionsProvider({ children }: { children: React.ReactNode }) {
  const api = useApiOptional()
  const admin = useAdminOptional()
  const { isAdmin, isAuthenticated, credentials, setIsAdmin } = useAuth()
  const quotaProbe = admin?.supportsBucketQuotaEdits
  const [quotaSupport, setQuotaSupport] = useState<{
    probe: NonNullable<typeof quotaProbe>
    mode: QuotaEditMode
  }>()
  const quotaEditMode = !quotaProbe ? "unavailable" : quotaSupport?.probe === quotaProbe ? quotaSupport.mode : "pending"
  useEffect(() => {
    if (!quotaProbe) return
    let active = true
    void quotaProbe().then(
      (supported) => {
        if (active) setQuotaSupport({ probe: quotaProbe, mode: supported ? "v5" : "unavailable" })
      },
      () => {
        if (active) setQuotaSupport({ probe: quotaProbe, mode: "unavailable" })
      },
    )
    return () => {
      active = false
    }
  }, [quotaProbe])

  const [userPolicy, setUserPolicy] = useState<ConsolePolicy | null>(null)
  const [userInfo, setUserInfo] = useState<Record<string, unknown> | null>(null)
  // undefined while loading, null when the identity request failed.
  const [isOwner, setIsOwner] = useState<boolean | null>()
  const [policyUnavailable, setPolicyUnavailable] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [hasResolvedAdmin, setHasResolvedAdmin] = useState(false)
  const [hasFetchedPolicy, setHasFetchedPolicy] = useState(false)
  const [sessionIdentity, setSessionIdentity] = useState(false)
  const requestEpochRef = useRef(0)
  const sessionAuthorityEpoch = useRef<number | null>(null)
  const userPolicyRequestRef = useRef(0)
  const [permissionRevision, setPermissionRevision] = useState(0)
  const identityKey = JSON.stringify([
    isAuthenticated,
    credentials?.AccessKeyId,
    credentials?.SecretAccessKey,
    credentials?.SessionToken,
  ])
  const permissionClient = useMemo(() => {
    const [authenticated] = JSON.parse(identityKey) as [boolean]
    return new EffectivePermissionClient(
      null,
      () => setPermissionRevision((revision) => revision + 1),
      authenticated && api ? admin : null,
    )
  }, [admin, api, identityKey])
  const activePermissionClient = useRef<EffectivePermissionClient | null>(permissionClient)
  const legacyPolicy = useRef({ client: permissionClient, userPolicy, isAdmin, isOwner })
  useLayoutEffect(() => {
    activePermissionClient.current = permissionClient
    permissionClient.activate()
    return () => {
      activePermissionClient.current = null
      permissionClient.dispose()
    }
  }, [permissionClient])
  useLayoutEffect(() => {
    legacyPolicy.current = { client: permissionClient, userPolicy, isAdmin, isOwner }
  }, [permissionClient, userPolicy, isAdmin, isOwner])

  useLayoutEffect(() => {
    requestEpochRef.current += 1
    setUserInfo(null)
    setUserPolicy(null)
    setIsOwner(undefined)
    setPolicyUnavailable(false)
    setIsLoading(false)
    setHasResolvedAdmin(false)
    setHasFetchedPolicy(false)
    setSessionIdentity(false)
    if (isAuthenticated) {
      setIsAdmin(false)
    }
  }, [
    admin,
    api,
    credentials?.AccessKeyId,
    credentials?.SecretAccessKey,
    credentials?.SessionToken,
    isAuthenticated,
    setIsAdmin,
  ])

  const readSession = useCallback(
    async (refresh: boolean, current: () => boolean) => {
      if (!admin?.getAccountSession) return false
      try {
        const account = await admin.getAccountSession(refresh)
        if (!current()) return false
        if (!account) {
          setSessionIdentity(false)
          return false
        }
        setIsOwner(account.isOwner)
        setIsAdmin(account.profile.is_admin)
        setUserInfo(account.info)
        setPolicyUnavailable(false)
      } catch {
        if (!current()) return false
        setIsOwner(null)
        setIsAdmin(false)
        setUserInfo(null)
        setPolicyUnavailable(true)
      }
      sessionAuthorityEpoch.current = requestEpochRef.current
      setSessionIdentity(true)
      // Never pass a v5 display snapshot to legacy policy-based action checks.
      setUserPolicy(null)
      setHasResolvedAdmin(true)
      setHasFetchedPolicy(true)
      setIsLoading(false)
      if (refresh) permissionClient.invalidate()
      return true
    },
    [admin, permissionClient, setIsAdmin],
  )

  const fetchAdminStatus = useCallback(async () => {
    if (!api) return
    const requestEpoch = requestEpochRef.current
    const requestId = userPolicyRequestRef.current
    const isCurrentIdentity = () =>
      activePermissionClient.current === permissionClient && requestEpoch === requestEpochRef.current
    const canPublishStatus = () => isCurrentIdentity() && sessionAuthorityEpoch.current !== requestEpoch
    if (
      admin?.getAccountSession &&
      (await readSession(false, () => isCurrentIdentity() && requestId === userPolicyRequestRef.current))
    )
      return
    if (!canPublishStatus()) return
    try {
      let isAdmin = admin?.getAccountAdminStatus ? await admin.getAccountAdminStatus() : undefined
      if (!canPublishStatus()) return
      if (isAdmin === undefined) {
        const info = (await api.get("/is-admin")) as { is_admin?: boolean }
        isAdmin = info?.is_admin === true
      }
      if (canPublishStatus()) setIsAdmin(isAdmin)
    } catch (e) {
      if (!canPublishStatus()) return
      console.error("Failed to resolve admin status", e)
      setIsAdmin(false)
    } finally {
      if (canPublishStatus()) setHasResolvedAdmin(true)
    }
  }, [admin, api, permissionClient, readSession, setIsAdmin])

  const loadUserPolicy = useCallback(
    async (refresh: boolean) => {
      // A mutation started by a previous identity can invoke its refresh after an account switch.
      if (!api || activePermissionClient.current !== permissionClient) return
      const requestEpoch = requestEpochRef.current
      const requestId = userPolicyRequestRef.current + 1
      userPolicyRequestRef.current = requestId
      // Same-identity refreshes may overlap; only the newest request can publish.
      const isCurrentRequest = () =>
        activePermissionClient.current === permissionClient &&
        requestEpoch === requestEpochRef.current &&
        requestId === userPolicyRequestRef.current

      setIsLoading(true)
      if (admin?.getAccountSession && (await readSession(refresh, isCurrentRequest))) return
      if (!isCurrentRequest()) return
      // /is-admin includes IAM administrators; /account/info reports caller.is_owner.
      const ownerRequest = api.get("/account/info", { suppress403Redirect: true }).then(
        (info) => {
          if (isCurrentRequest()) setIsOwner((info as { is_admin?: unknown })?.is_admin === true)
        },
        () => {
          if (isCurrentRequest()) setIsOwner(null)
        },
      )
      try {
        const info = (await api.get("/accountinfo?view=snapshot", {
          suppress403Redirect: true,
          dedupe: false,
        })) as Record<string, unknown>
        if (!isCurrentRequest()) return
        const policyStr = info?.policy
        if (policyStr !== undefined && policyStr !== null && typeof policyStr !== "string") {
          throw new SyntaxError("Account policy must be a JSON string")
        }
        const nextPolicy = policyStr ? (JSON.parse(policyStr) as ConsolePolicy) : null
        setPolicyUnavailable(false)
        setUserInfo(info)
        setUserPolicy(nextPolicy)
        // The first snapshot can finish after this session has already checked the active directory.
        if (refresh) permissionClient.invalidate()
      } catch (e) {
        if (!isCurrentRequest()) return
        console.error("Failed to fetch user policy", e)
        const status = e && typeof e === "object" && "status" in e ? e.status : undefined
        const temporaryFailure =
          !(e instanceof SyntaxError) &&
          (status === undefined || (typeof status === "number" && status >= 500 && status < 600))
        // Transient failures retain this identity's last successful snapshot.
        setPolicyUnavailable(temporaryFailure)
        if (!temporaryFailure) {
          setUserInfo(null)
          setUserPolicy(null)
          permissionClient.invalidate()
        }
      } finally {
        if (isCurrentRequest()) {
          setIsLoading(false)
          setHasFetchedPolicy(true)
        }
      }
      await ownerRequest
    },
    [admin, api, permissionClient, readSession],
  )

  const fetchUserPolicy = useCallback(() => loadUserPolicy(true), [loadUserPolicy])

  const loadAction = useCallback(
    async (check: ActionPermissionCheck) => {
      await permissionClient.load(check)
    },
    [permissionClient],
  )
  const registerActionChecks = useCallback(
    (checks: ActionPermissionCheck[]) => {
      const release = permissionClient.pin(checks)
      for (const check of checks) void permissionClient.load(check)
      return release
    },
    [permissionClient],
  )

  const hasPendingChecks = useCallback(
    (path?: string) => {
      if (!path) return permissionClient.hasPending()
      if (isVectorRoute(path) || isExpressRoute(path)) return !hasFetchedPolicy || isOwner === undefined
      const actions = dashboardActions(path)
      if (actions?.some((action) => permissionClient.hasPending({ action }))) return true
      const kv = kvBucketContext(path)
      if (kv && permissionClient.hasPending({ action: "s3:GetObject", context: kv })) return true
      const check = bucketRouteCheck(path)
      if (check?.action === "s3:GetObject")
        return [...objectReads, "s3:PutObjectLegalHold", "s3:PutObjectRetention"].some((action) =>
          permissionClient.hasPending({ action, context: check.context }),
        )
      if (check?.action === "s3:GetBucketLocation")
        return (
          quotaEditMode === "pending" ||
          (quotaEditMode === "v5" &&
            permissionClient.hasPending({ action: quotaWriteAction, context: check.context })) ||
          bucketSettingReads.some((action) => permissionClient.hasPending({ action, context: check.context }))
        )
      const hint = entryCapabilities[routeName(path)]
      if (
        !check &&
        sessionIdentity &&
        sessionEntryActions[routeName(path)]?.some((action) => permissionClient.hasPending({ action }))
      )
        return true
      if (!check)
        return (
          !!hint &&
          capabilityCheckGroups(hint, {}).some(({ checks }) => checks.some((item) => permissionClient.hasPending(item)))
        )
      const upload =
        check.action === "s3:ListBucket"
          ? { action: "s3:PutObject", context: { bucket: check.context?.bucket, authType: "REST-HEADER" as const } }
          : null
      return permissionClient.hasPending(check) || Boolean(upload && permissionClient.hasPending(upload))
    },
    [permissionClient, hasFetchedPolicy, isOwner, sessionIdentity, quotaEditMode],
  )
  const accountUnavailable = policyUnavailable || isOwner === null
  const hasUnavailableChecks = useCallback(
    (path: string) =>
      permissionClient.status === "unavailable" ||
      ((isVectorRoute(path) || isExpressRoute(path)) && accountUnavailable),
    [permissionClient, accountUnavailable],
  )
  const retryPermissions = useCallback(() => {
    if (accountUnavailable) void fetchUserPolicy()
    permissionClient.invalidate()
  }, [accountUnavailable, fetchUserPolicy, permissionClient])

  const legacyAction = useCallback(
    (action: string, context: PermissionResourceContext = {}) => {
      if (activePermissionClient.current !== permissionClient) return false
      const snapshot = legacyPolicy.current
      if (snapshot.client !== permissionClient) return false
      if (snapshot.isAdmin) return true
      const resource = context.keyId
        ? context.keyId
        : context.bucket
          ? `arn:aws:s3:::${context.bucket}${context.objectKey ? `/${context.objectKey}` : ""}`
          : "*"
      return hasConsolePermission(snapshot.userPolicy ?? undefined, action, resource)
    },
    [permissionClient],
  )

  const canAction = useCallback(
    (action: string, context: PermissionResourceContext = {}) => {
      const check = { action, context }
      // Registration is deduplicated and deferred; no React state is changed during rendering.
      void permissionClient.load(check)
      if (permissionClient.status === "unsupported") {
        if (!isAuthenticated) return false
        if (isAdmin) return true
        const resource =
          context.keyId ??
          (context.bucket ? `arn:aws:s3:::${context.bucket}${context.objectKey ? `/${context.objectKey}` : ""}` : "*")
        return hasConsolePermission(userPolicy ?? undefined, action, resource)
      }
      return permissionClient.peek(check)?.decision === "allowed"
    },
    [isAuthenticated, isAdmin, userPolicy, permissionClient],
  )

  const checkAction = useCallback(
    async (action: string, context: PermissionResourceContext = {}) => {
      if (activePermissionClient.current !== permissionClient) return false
      const result = await permissionClient.load({ action, context }, true)
      if (activePermissionClient.current !== permissionClient) return false
      return permissionClient.status === "unsupported" ? legacyAction(action, context) : result.decision === "allowed"
    },
    [legacyAction, permissionClient],
  )

  // Vector controls use scoped ARN hints only. Never promote this projection into action authorization.
  const vectorPolicy = useMemo(() => {
    if (!sessionIdentity) return userPolicy
    const policy = userInfo?.policy as ConsolePolicy | undefined
    if (
      !Array.isArray(policy?.Statement) ||
      !policy.Statement.every(
        (row) =>
          row &&
          (row.Effect === "Allow" || row.Effect === "Deny") &&
          [row.Action, row.NotAction, row.Resource, row.NotResource].every(
            (field) =>
              field === undefined || (Array.isArray(field) && field.every((entry) => typeof entry === "string")),
          ),
      )
    )
      return null
    return policy
  }, [sessionIdentity, userInfo, userPolicy])

  const hasPermission = useCallback(
    (action: string | string[], matchAll: boolean = true) => {
      const actions = Array.isArray(action) ? action : [action]
      const allowed = (item: string) => {
        if (!item.startsWith("console:") && item !== CONSOLE_SCOPES.CONSOLE_ADMIN) return canAction(item)
        if (item === CONSOLE_SCOPES.VIEW_VECTORS) return isOwner || hasConsoleScopes(vectorPolicy ?? undefined, [item])
        if (item === CONSOLE_SCOPES.VIEW_S3_EXPRESS)
          return isAdmin || hasConsoleScopes(vectorPolicy ?? undefined, [item])
        return isAdmin || hasConsoleScopes(userPolicy ?? undefined, [item])
      }
      return matchAll ? actions.every(allowed) : actions.some(allowed)
    },
    [isAdmin, isOwner, userPolicy, vectorPolicy, canAction],
  )

  const capabilityState = useCallback(
    (capability: ConsoleCapability, context: PermissionResourceContext = {}): CapabilityState => {
      if (capability === "objects.forceCleanup" && !isForceCleanupTarget(context)) return "denied"
      const groups = capabilityCheckGroups(capability, context)
      for (const { checks } of groups) for (const check of checks) void permissionClient.load(check)
      if (permissionClient.status === "unsupported") {
        const privileged = capability === "objects.forceCleanup" ? isOwner : isAdmin
        if (privileged || hasConsoleCapability(userPolicy, capability, context)) return "allowed"
        return policyUnavailable ? "unknown" : "denied"
      }
      const decision = capabilityDecision(groups, (check) => permissionClient.peek(check))
      if (
        decision === "unknown" &&
        groups.some(({ checks }) => checks.some((check) => permissionClient.hasPending(check)))
      )
        return "pending"
      return decision
    },
    [isAdmin, isOwner, userPolicy, policyUnavailable, permissionClient],
  )

  const canCapability = useCallback(
    (capability: ConsoleCapability, context?: PermissionResourceContext) =>
      capabilityState(capability, context) === "allowed",
    [capabilityState],
  )

  const mayCapability = useCallback(
    (capability: ConsoleCapability, context: PermissionResourceContext = {}) => {
      if (capability === "objects.forceCleanup" && !isForceCleanupTarget(context)) return false
      const groups = capabilityCheckGroups(capability, context)
      for (const { checks } of groups) for (const check of checks) void permissionClient.load(check)
      if (permissionClient.status === "unsupported")
        return (
          isAdmin ||
          groups.every(({ checks, mode }) =>
            mode === "any"
              ? checks.some(({ action }) => hasConsoleActionPotential(userPolicy, action))
              : checks.every(({ action }) => hasConsoleActionPotential(userPolicy, action)),
          )
        )
      return groups.every(({ checks, mode }) => {
        const possible = (check: ActionPermissionCheck) => {
          const result = permissionClient.peek(check)
          return result?.decision === "allowed" || (result?.decision === "unknown" && result.potential === true)
        }
        return mode === "any" ? checks.some(possible) : checks.every(possible)
      })
    },
    [isAdmin, userPolicy, permissionClient],
  )

  const checkCapability = useCallback(
    async (capability: ConsoleCapability, context: PermissionResourceContext = {}) => {
      if (activePermissionClient.current !== permissionClient) return false
      if (capability === "objects.forceCleanup" && !isForceCleanupTarget(context)) return false
      const groups = capabilityCheckGroups(capability, context)
      const checks = groups.flatMap((group) => group.checks)
      const results = await Promise.all(checks.map((check) => permissionClient.load(check, true)))
      if (activePermissionClient.current !== permissionClient) return false
      if (permissionClient.status === "unsupported") {
        const snapshot = legacyPolicy.current
        if (snapshot.client !== permissionClient) return false
        if (capability === "bucket.create") {
          return snapshot.isAdmin || hasConsoleActionPotential(snapshot.userPolicy, "s3:CreateBucket")
        }
        if (capability === "objects.forceCleanup")
          return snapshot.isOwner || hasConsoleCapability(snapshot.userPolicy, capability, context)
        return snapshot.isAdmin || hasConsoleCapability(snapshot.userPolicy, capability, context)
      }
      const byCheck = new Map(checks.map((check, index) => [JSON.stringify(check), results[index]]))
      return capabilityDecision(groups, (check) => byCheck.get(JSON.stringify(check))) === "allowed"
    },
    [permissionClient],
  )

  const mayReadDataUsage = useCallback(() => {
    if (!isAuthenticated) return false
    const action = "s3:ListBucket"
    const allowed = canAction(action)
    if (canAction("admin:DataUsageInfo")) return true
    // The unfiltered endpoint uses an empty bucket and object. RustFS builds "/"
    // and preserves the trailing slash for S3 wildcard matching against "//".
    const resource = toBucketArn("") + "//"
    if (permissionClient.status === "unsupported")
      return hasConsolePermission(userPolicy ?? undefined, action, resource)
    if (allowed) return true
    if (permissionClient.usesV5) return false
    // A targetless v4 hint can also describe a grant on just one bucket.
    const result = permissionClient.peek({ action })
    return (
      result?.decision === "unknown" &&
      result.potential === true &&
      hasConsoleActionPotential(userPolicy, action, resource)
    )
  }, [canAction, isAuthenticated, permissionClient, userPolicy])

  const canAccessPath = useCallback(
    (path: string) => {
      const route = routeName(path)
      // Resolve the current identity before checking scoped dashboard routes.
      if (!hasResolvedAdmin || (!isAdmin && !hasFetchedPolicy)) return false
      if (isAdmin && route !== "/vectors") {
        // Resolve the unscoped creation hint with the dashboard checks. Admin status alone cannot grant it.
        if (hasFetchedPolicy && route === "/browser" && !bucketRouteCheck(path)) mayCapability("bucket.create")
        return true
      }

      const hint = entryCapabilities[route]
      const actions = dashboardActions(path)
      if (actions) {
        // Register all alternatives in a single batch, including for direct links.
        const allowed = actions.map((action) =>
          route === "/status" && action === "s3:ListBucket" ? mayReadDataUsage() : canAction(action),
        )
        const kv = kvBucketContext(path)
        if (kv && mayCapability("objects.view", kv)) return true
        return allowed.includes(true) || !!(hint && mayCapability(hint))
      }

      const requiredScopes = PAGE_PERMISSIONS[route]
      if (!requiredScopes) return true
      if (isVectorRoute(path)) {
        if (hasPermission(requiredScopes)) return true
        // A bucket policy alone can authorize a named query, but not catalog access.
        if (!isAuthenticated || accountUnavailable || hasPendingChecks(path)) return false
        const params = new URLSearchParams(path.split("?")[1]?.split("#")[0])
        return !!params.get("bucket") && !!params.get("index") && params.get("tab") === "query"
      }

      const check = bucketRouteCheck(path)
      if (check && route === "/buckets") {
        const allowed = bucketSettingReads.map((action) => canAction(action, check.context))
        return (
          allowed.includes(true) ||
          (quotaEditMode === "v5" &&
            permissionClient.status !== "unsupported" &&
            canAction(quotaWriteAction, check.context)) ||
          (permissionClient.status === "unsupported" && hasPermission(requiredScopes))
        )
      }
      if (check && route !== "/browser") {
        return (
          canAction(check.action, check.context) ||
          (permissionClient.status === "unsupported" && hasPermission(requiredScopes))
        )
      }
      if (!check && sessionIdentity && sessionEntryActions[route]) {
        const entries = sessionEntryActions[route].map((action) => {
          const allowed = canAction(action)
          const result = permissionClient.peek({ action })
          return allowed || (result?.decision === "unknown" && result.potential === true)
        })
        const hinted = hint && mayCapability(hint)
        return entries.includes(true) || !!hinted
      }
      if (!check && hint && mayCapability(hint)) return true
      if (!check && route === "/browser" && hasConsoleActionPotential(userPolicy, "s3:AbortMultipartUpload"))
        return true
      if (
        !check &&
        route === "/buckets" &&
        bucketSettingReads.some((action) => hasConsoleActionPotential(userPolicy, action))
      )
        return true
      if (!check && route === "/replication")
        return hasConsoleActionPotential(userPolicy, "s3:GetReplicationConfiguration")
      if (check?.action === "s3:GetObject" && permissionClient.status !== "unsupported") {
        return (
          objectReads.some((action) => canAction(action, check.context)) ||
          mayCapability("objects.legalHold.edit", check.context) ||
          mayCapability("objects.retention.edit", check.context)
        )
      }

      if (!check || permissionClient.status === "unsupported") return hasPermission(requiredScopes)
      // A workspace grant is not a list or upload grant on every named bucket.
      const readable = canAction(check.action, check.context)
      const writable =
        check.action === "s3:ListBucket" && mayCapability("objects.upload", { bucket: check.context?.bucket })
      return readable || writable
    },
    [
      hasFetchedPolicy,
      hasResolvedAdmin,
      isAdmin,
      hasPermission,
      permissionClient,
      quotaEditMode,
      canAction,
      mayCapability,
      mayReadDataUsage,
      sessionIdentity,
      userPolicy,
      isAuthenticated,
      accountUnavailable,
      hasPendingChecks,
    ],
  )

  useEffect(() => {
    let cancelled = false
    if (api && isAuthenticated && !hasResolvedAdmin) {
      scheduleMicrotask(() => {
        if (!cancelled) void fetchAdminStatus()
      })
    }

    return () => {
      cancelled = true
    }
  }, [api, isAuthenticated, hasResolvedAdmin, fetchAdminStatus])

  useEffect(() => {
    if (api && isAuthenticated && hasResolvedAdmin && !hasFetchedPolicy && !isLoading) {
      void loadUserPolicy(false)
    }
  }, [api, isAuthenticated, hasResolvedAdmin, hasFetchedPolicy, isLoading, loadUserPolicy])

  const canChangePassword = isAdmin || hasPermission(CONSOLE_SCOPES.CONSOLE_ADMIN)

  const value = useMemo(
    () => ({
      userPolicy,
      vectorPolicy,
      userInfo,
      sessionIdentity,
      isLoading,
      hasResolvedAdmin,
      hasFetchedPolicy,
      fetchUserPolicy,
      hasPermission,
      capabilityState,
      canCapability,
      mayCapability,
      checkCapability,
      canAction,
      checkAction,
      loadAction,
      registerActionChecks,
      hasPendingChecks,
      hasUnavailableChecks,
      accountUnavailable,
      permissionServiceStatus: permissionClient.status,
      quotaEditMode,
      retryPermissions,
      permissionVersion: permissionRevision,
      mayReadDataUsage,
      canAccessPath,
      isAdmin,
      isOwner: isOwner === true,
      hasResolvedOwner: isOwner !== undefined,
      canChangePassword,
    }),
    [
      userPolicy,
      vectorPolicy,
      userInfo,
      sessionIdentity,
      isLoading,
      hasResolvedAdmin,
      hasFetchedPolicy,
      fetchUserPolicy,
      hasPermission,
      capabilityState,
      canCapability,
      mayCapability,
      checkCapability,
      canAction,
      checkAction,
      loadAction,
      registerActionChecks,
      hasPendingChecks,
      hasUnavailableChecks,
      accountUnavailable,
      retryPermissions,
      permissionRevision,
      permissionClient.status,
      quotaEditMode,
      mayReadDataUsage,
      canAccessPath,
      isAdmin,
      isOwner,
      canChangePassword,
    ],
  )

  return <PermissionsContext.Provider value={value}>{children}</PermissionsContext.Provider>
}

export function useActionChecks(checks: ActionPermissionCheck[]): void {
  const { registerActionChecks } = usePermissions()
  const serialized = JSON.stringify(checks)
  useEffect(() => {
    const entries = JSON.parse(serialized) as ActionPermissionCheck[]
    return registerActionChecks(entries)
  }, [registerActionChecks, serialized])
}

export function useCapabilityChecks(checks: CapabilityCheck[]): void {
  const actions = checks.flatMap(({ capability, context }) =>
    capabilityCheckGroups(capability, context).flatMap((group) => group.checks),
  )
  useActionChecks(actions)
}

export function usePermissions() {
  const ctx = useContext(PermissionsContext)
  if (!ctx) {
    throw new Error("usePermissions must be used within PermissionsProvider")
  }
  return ctx
}
