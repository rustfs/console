"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  RiAddLine,
  RiArrowLeftRightLine,
  RiDeleteBin5Line,
  RiFileList3Line,
  RiMore2Line,
  RiRefreshLine,
  RiRestartLine,
  RiUploadCloud2Line,
} from "@remixicon/react"
import type { ColumnDef } from "@tanstack/react-table"
import { Page } from "@/components/page"
import { EnterpriseSupportPrompt } from "@/components/enterprise/entry"
import { PageHeader } from "@/components/page-header"
import { CopyButton } from "@/components/copy-button"
import { DataTable } from "@/components/data-table/data-table"
import { SiteRepairLookup } from "@/components/site-replication/repair-lookup"
import { SiteResyncDialog, SiteResyncState } from "@/components/site-replication/resync-dialog"
import { SiteStatusDetails } from "@/components/site-replication/status-details"
import {
  siteActions,
  sitePermissions,
  resyncActivity,
  removalProblem,
  SiteResyncReadError,
} from "@/lib/site-replication-operations"
import { SiteReplicationEditForm } from "@/components/site-replication/edit-form"
import { SiteReplicationNewForm } from "@/components/site-replication/new-form"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Spinner } from "@/components/ui/spinner"
import { useDataTable } from "@/hooks/use-data-table"
import { usePermissions, useActionChecks } from "@/hooks/use-permissions"
import { SiteChangeUnconfirmed } from "@/lib/admin-site-actions"
import { useSiteReplication } from "@/hooks/use-site-replication"
import { useSystem } from "@/hooks/use-system"
import { formatDateTime, formatDuration, formatInteger } from "@/lib/functions"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { siteReplicationResyncAdvice } from "@/lib/site-replication-edit"
import {
  assessSiteReplicationHealth,
  siteReplicationFailures,
  type SiteReplicationBucketMismatch,
  type SiteReplicationConnection,
  type SiteReplicationDriftEntity,
  type SiteReplicationDriftItem,
  type SiteReplicationHealthIssue,
  type SiteReplicationHealthLevel,
} from "@/lib/site-replication-health"
import type { SiteListPeer, SiteOverview } from "@/lib/admin-site-overview"
import { replicationAdminOrigin } from "@/lib/admin-replication"
import { extractServerDeploymentId, resolveSiteReplicationLocalSite } from "@/lib/site-replication-local-site"
import { isHttpsSiteReplicationEndpoint } from "@/lib/site-replication-tls"
import { cn } from "@/lib/utils"
import type {
  SiteReplicationInfo,
  SiteReplicationPeerInfo,
  SiteReplicationResyncOperation,
  SiteReplicationResyncPagination,
  SiteReplicationResyncResponse,
  SiteReplicationStatus,
  SiteReplicationVolume,
} from "@/types/site-replication"

const STATUS_QUERY = {
  buckets: "true",
  policies: "true",
  users: "true",
  groups: "true",
  metrics: "true",
  "peer-state": "true",
  "ilm-expiry-rules": "true",
}

const AUTO_REFRESH_MS = 30_000
const DRIFT_PREVIEW_LIMIT = 10

type Translate = (key: string, options?: Record<string, unknown>) => string

function isNotImplementedError(error: unknown) {
  const message = (error as Error | undefined)?.message ?? ""
  return /notimplemented|not implemented/i.test(message)
}

// The sync flag is a per-peer setting, not link health, so it must not look
// like a status badge (the connection column carries health).
function formatSyncSetting(t: Translate, syncState: SiteReplicationPeerInfo["syncState"]) {
  const label = syncState === "enable" ? t("Enabled") : syncState === "disable" ? t("Disabled") : t("Unknown")
  return <span className="text-xs text-muted-foreground">{label}</span>
}

const HEALTH_BADGES: Record<
  SiteReplicationHealthLevel,
  { label: string; variant: "secondary" | "destructive" | "outline"; className?: string }
> = {
  healthy: { label: "Healthy", variant: "secondary" },
  degraded: { label: "Needs attention", variant: "outline", className: "border-amber-500/40 bg-amber-500/10" },
  critical: { label: "Unhealthy", variant: "destructive" },
  unknown: { label: "Unknown", variant: "outline" },
}

function HealthBadge({ t, level }: { t: Translate; level: SiteReplicationHealthLevel }) {
  const badge = HEALTH_BADGES[level]
  return (
    <Badge variant={badge.variant} className={badge.className}>
      {t(badge.label)}
    </Badge>
  )
}

function ConnectionCell({ t, connection }: { t: Translate; connection?: SiteReplicationConnection }) {
  if (!connection || connection.state === "unknown") {
    return <Badge variant="outline">{t("Unknown")}</Badge>
  }
  if (connection.state === "online") {
    return <Badge variant="secondary">{t("Online")}</Badge>
  }

  return (
    <div className="space-y-1">
      <Badge variant="destructive">{t("Offline")}</Badge>
      {connection.lastOnline ? (
        <p className="text-xs text-muted-foreground">
          {t("Last Online")}: {formatDateTime(connection.lastOnline)}
        </p>
      ) : null}
      {connection.downtimeNs > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t("Downtime")}: {formatDuration(connection.downtimeNs / 1e9, t)}
        </p>
      ) : null}
    </div>
  )
}

const OPERATION_LABELS: Record<string, string> = {
  remove: "Site removal",
  "endpoint-refresh": "Endpoint update",
  "rotate-svc-acct": "Service account rotation",
}

function describeIssue(t: Translate, issue: SiteReplicationHealthIssue, siteName: (deploymentId: string) => string) {
  switch (issue.kind) {
    case "peer-offline":
      return t("Management sync with {site} is unavailable. Object replication may still be running.", {
        site: siteName(issue.deploymentId),
      })
    case "pending-operation": {
      const { operation, pendingPeers } = issue.operation
      const label = OPERATION_LABELS[operation] ? t(OPERATION_LABELS[operation]) : operation
      return pendingPeers.length
        ? t("{operation} has not finished; waiting for {sites}.", {
            operation: label,
            sites: pendingPeers.map(siteName).join(", "),
          })
        : t("{operation} has not finished.", { operation: label })
    }
    case "retry-backlog":
      return t("Configuration changes waiting to be delivered to peer sites: {pending} (failed: {failed}).", {
        pending: issue.retryStats.pending,
        failed: issue.retryStats.failed,
      })
    case "recent-failures":
      return t("Object replication failures in the last hour: {count}.", { count: issue.count })
    case "drift":
      return t("Buckets, IAM entities, or expiry rules that differ between sites: {count}.", { count: issue.count })
  }
}

// Server errors can be long debug strings; they are shown clamped, in full on hover.
function issueError(issue: SiteReplicationHealthIssue) {
  if (issue.kind === "peer-offline") return issue.error
  if (issue.kind === "retry-backlog") return issue.retryStats.lastError || undefined
  return undefined
}

const DRIFT_ENTITY_LABELS: Record<SiteReplicationDriftEntity, string> = {
  bucket: "Bucket",
  policy: "Policy",
  user: "User",
  group: "Group",
  ilmExpiryRule: "ILM Expiry Rule",
}

const DRIFT_MISMATCH_LABELS: Record<SiteReplicationBucketMismatch | "content", string> = {
  markedDeleted: "Marked for deletion",
  tags: "Tags",
  versioning: "Versioning",
  objectLock: "Object Lock",
  policy: "Bucket Policy",
  encryption: "Encryption",
  replication: "Replication",
  quota: "Quota",
  cors: "CORS",
  content: "Policy document",
}

function describeDrift(t: Translate, item: SiteReplicationDriftItem, siteName: (deploymentId: string) => string) {
  return [
    item.missingOn.length ? t("Missing on {sites}", { sites: item.missingOn.map(siteName).join(", ") }) : "",
    item.mismatches.length
      ? t("Differs: {settings}", {
          settings: item.mismatches.map((mismatch) => t(DRIFT_MISMATCH_LABELS[mismatch])).join(", "),
        })
      : "",
  ]
    .filter(Boolean)
    .join("; ")
}

function formatTlsVerification(t: (key: string) => string, peer: SiteListPeer) {
  if (!isHttpsSiteReplicationEndpoint(peer.endpoint)) {
    return <span className="text-muted-foreground">-</span>
  }

  if ("etag" in peer) return <span className="text-muted-foreground">{t("Unknown")}</span>
  if (peer.skipTlsVerify) {
    return <Badge variant="destructive">{t("Skip TLS verification")}</Badge>
  }

  if (peer.caCertPem) {
    return <Badge variant="secondary">{t("Custom CA certificate")}</Badge>
  }

  return <Badge variant="outline">{t("Default certificate verification")}</Badge>
}

function SummaryStat({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value}</p>
    </div>
  )
}

export default function SiteReplicationPage() {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const formatVolume = (volume: SiteReplicationVolume) =>
    `${formatInteger(volume.count)} (${formatBytes(volume.bytes)})`
  const dialog = useDialog()
  const message = useMessage()
  const { canAction, checkAction, hasFetchedPolicy, hasPendingChecks, retryPermissions } = usePermissions()
  useActionChecks(Object.values(siteActions).map((action) => ({ action })))
  const {
    getSiteOverview,
    getSiteReplicationInfo,
    getSiteReplicationStatus,
    removeSiteReplication,
    resyncSiteReplication,
    setSiteReplicationIlmExpiry,
  } = useSiteReplication()
  const { getSystemInfo } = useSystem()

  const [legacyInfo, setInfo] = useState<SiteReplicationInfo | null>(null)
  const [projection, setProjection] = useState<SiteOverview>()
  const info = projection ?? legacyInfo
  const [status, setStatus] = useState<SiteReplicationStatus | null>(null)
  const [serverDeploymentId, setServerDeploymentId] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [featureUnavailable, setFeatureUnavailable] = useState(false)
  const [statusUnavailable, setStatusUnavailable] = useState(false)
  const [newFormOpen, setNewFormOpen] = useState(false)
  const [editingPeer, setEditingPeer] = useState<SiteListPeer | null>(null)
  const [pendingResyncDeploymentId, setPendingResyncDeploymentId] = useState("")
  const [job, setJob] = useState<{
    deploymentId: string
    result: SiteReplicationResyncResponse
    error?: string
    pollingPaused?: boolean
  } | null>(null)
  const [jobOpen, setJobOpen] = useState(false)
  const [operationNotice, setOperationNotice] = useState("")
  const resyncRequestIdRef = useRef(0)
  const requestIdRef = useRef(0)
  const [pendingRemoveDeploymentId, setPendingRemoveDeploymentId] = useState("")
  const [pendingIlmToggle, setPendingIlmToggle] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null)
  const loadingRef = useRef(false)

  // The initial account snapshot invalidates earlier permission checks.
  const rights = sitePermissions((action) => hasFetchedPolicy && canAction(action))
  const { canReadSites, canResyncSites } = rights
  const canManageSites = rights.canManageSites && !projection?.needsRefresh
  const canRemoveSites = rights.canRemoveSites && !projection?.needsRefresh
  const acceptChange = useCallback(
    (next: SiteOverview) => {
      requestIdRef.current += 1
      loadingRef.current = false
      setLoading(false)
      setInfo(null)
      setStatus(null)
      setProjection(next)
      setServerDeploymentId(next.localDeploymentId)
      setStatusUnavailable(next.enabled && !next.health)
      setOperationNotice(
        next.needsRefresh ? t("Refresh and check the site registrations and topology before retrying.") : "",
      )
      setUpdatedAt(new Date())
    },
    [t],
  )

  const loadData = useCallback(
    async ({ quiet = false }: { quiet?: boolean } = {}) => {
      if (!canReadSites || (quiet && loadingRef.current)) return
      const request = ++requestIdRef.current
      loadingRef.current = true
      if (!quiet) setLoading(true)
      try {
        // HEALTH checks ServerInfo on the server. A later legacy permission
        // decision must not start another inventory scan.
        const overview = await getSiteOverview("HEALTH")
        if (request !== requestIdRef.current) return
        if (overview) {
          setProjection(overview)
          if (!quiet) setOperationNotice("")
          setInfo(null)
          setStatus(null)
          setStatusUnavailable(overview.enabled && !overview.health)
          setServerDeploymentId(overview.localDeploymentId)
          setFeatureUnavailable(false)
          setError(null)
          setUpdatedAt(new Date())
          return
        }
        // Resolving the local peer does not require server inventory access.
        const identity = checkAction("admin:ServerInfo")
          .then((allowed) =>
            allowed
              ? getSystemInfo(undefined, { suppress403Redirect: true, includeInventory: false }).then(
                  extractServerDeploymentId,
                )
              : "",
          )
          .catch(() => "")
        const nextInfo = await getSiteReplicationInfo()
        if (request !== requestIdRef.current) return
        setFeatureUnavailable(false)
        const result = nextInfo.enabled ? await Promise.allSettled([getSiteReplicationStatus(STATUS_QUERY)]) : []
        const deploymentId = await identity
        if (request !== requestIdRef.current) return
        const details = result[0]
        setProjection(undefined)
        setInfo(nextInfo)
        setServerDeploymentId(deploymentId)
        setStatus(details?.status === "fulfilled" ? details.value : null)
        setStatusUnavailable(details?.status === "rejected")
        setError(
          details?.status === "rejected" && !isNotImplementedError(details.reason)
            ? (details.reason as Error)?.message || t("Load Failed")
            : null,
        )
        setUpdatedAt(new Date())
      } catch (loadError) {
        if (request !== requestIdRef.current) return
        setProjection(undefined)
        setInfo(null)
        setStatus(null)
        setServerDeploymentId("")
        setFeatureUnavailable(isNotImplementedError(loadError))
        setError((loadError as Error).message || t("Load Failed"))
      } finally {
        if (request === requestIdRef.current) {
          loadingRef.current = false
          setLoading(false)
        }
      }
    },
    [canReadSites, checkAction, getSiteOverview, getSiteReplicationInfo, getSiteReplicationStatus, getSystemInfo, t],
  )

  useEffect(() => {
    void loadData()
    return () => {
      requestIdRef.current += 1
      loadingRef.current = false
    }
  }, [loadData])

  useEffect(() => {
    return () => {
      resyncRequestIdRef.current += 1
    }
  }, [])

  const replicationEnabled = canReadSites && !!(info?.enabled || legacyInfo?.pendingOperation)
  useEffect(() => {
    if (!replicationEnabled || newFormOpen || editingPeer || pendingRemoveDeploymentId || pendingIlmToggle) return
    const refresh = () => {
      if (document.visibilityState === "visible") void loadData({ quiet: true })
    }
    const interval = window.setInterval(refresh, AUTO_REFRESH_MS)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [loadData, replicationEnabled, newFormOpen, editingPeer, pendingRemoveDeploymentId, pendingIlmToggle])

  const peers = useMemo<SiteListPeer[]>(() => (canReadSites ? (info?.sites ?? []) : []), [canReadSites, info])
  const pendingOperation = status?.pendingOperation ?? legacyInfo?.pendingOperation
  const retryStats = status?.retryStats ?? info?.retryStats
  const ilmExpiryEnabled = peers.some((peer) => peer.replicateIlmExpiry)
  // Never pick the local site by array or key position: every site returns
  // the same list in the same order (issue rustfs/rustfs#7072).
  const localSite = resolveSiteReplicationLocalSite({
    serverDeploymentId,
    localName: info?.name,
    peers,
  })
  const localDeploymentId = localSite.deploymentId
  const localPeer = peers.find((peer) => peer.deploymentId === localDeploymentId) ?? null
  const localSummary = (localDeploymentId && status?.statsSummary[localDeploymentId]) || null
  const localMetric = (localDeploymentId && status?.metrics.metrics[localDeploymentId]) || null
  const health = useMemo(
    () => projection?.health ?? assessSiteReplicationHealth({ info: legacyInfo, status, localDeploymentId }),
    [legacyInfo, projection, status, localDeploymentId],
  )
  const failures = siteReplicationFailures(status)
  const siteName = (deploymentId: string) =>
    peers.find((peer) => peer.deploymentId === deploymentId)?.name || deploymentId

  const jobPeer =
    canResyncSites && localPeer && job
      ? peers.find((peer) => peer.deploymentId === job.deploymentId && peer !== localPeer)
      : null

  const handleResync = useCallback(
    async (
      peer: SiteListPeer,
      operation: SiteReplicationResyncOperation,
      quiet = false,
      pagination?: SiteReplicationResyncPagination,
    ) => {
      if (!canResyncSites || !localDeploymentId || !peer.deploymentId || peer.deploymentId === localDeploymentId) return
      const request = ++resyncRequestIdRef.current
      setPendingResyncDeploymentId(peer.deploymentId)
      let initial: SiteReplicationResyncResponse | undefined
      try {
        const previous =
          operation !== "start" && job?.deploymentId === peer.deploymentId && job.result.resyncId
            ? job.result
            : undefined
        if (operation === "cancel" && !previous) return
        let result = await resyncSiteReplication(
          operation,
          peer,
          pagination,
          previous ? { previous, view: pagination ? "next" : quiet ? "poll" : "refresh" } : undefined,
        )
        if (request !== resyncRequestIdRef.current) return
        // A legacy lookup supplies the job ID, but its continuation is unusable on v5.
        if (
          !previous &&
          !pagination &&
          !result.nativePage &&
          result.resyncId &&
          (result.hasMoreBuckets || resyncActivity(result).running)
        ) {
          initial = result
          result = await resyncSiteReplication("status", peer, undefined, { previous: result, view: "prepare" })
          if (request !== resyncRequestIdRef.current) return
        }
        setJob({ deploymentId: peer.deploymentId, result })
        if (!quiet) setJobOpen(true)
        if (!result.nativePage && (operation !== "status" || !resyncActivity(result).running))
          void loadData({ quiet: true })
      } catch (resyncError) {
        if (request !== resyncRequestIdRef.current) return
        const error = (resyncError as Error).message || t("Operation Failed")
        const pollingPaused = resyncError instanceof SiteResyncReadError
        if (initial) {
          setJob({ deploymentId: peer.deploymentId, result: initial, error, pollingPaused })
          setJobOpen(true)
        } else {
          setJob((previous) =>
            previous?.deploymentId === peer.deploymentId ? { ...previous, error, pollingPaused } : previous,
          )
          if (!quiet && operation === "status" && job?.deploymentId === peer.deploymentId) setJobOpen(true)
        }
        if (!quiet) message.error(error)
      } finally {
        if (request === resyncRequestIdRef.current) setPendingResyncDeploymentId("")
      }
    },
    [canResyncSites, job, localDeploymentId, loadData, message, resyncSiteReplication, t],
  )

  useEffect(() => {
    if (!jobPeer) {
      resyncRequestIdRef.current += 1
    }
  }, [jobPeer])

  useEffect(() => {
    if (!jobPeer || !job || job.pollingPaused || pendingResyncDeploymentId || !resyncActivity(job.result).running)
      return
    const update = () => {
      if (document.visibilityState === "visible") void handleResync(jobPeer, "status", true)
    }
    const timer = window.setInterval(update, job.error ? AUTO_REFRESH_MS : 8000)
    document.addEventListener("visibilitychange", update)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", update)
    }
  }, [job, jobPeer, pendingResyncDeploymentId, handleResync])

  const confirmResync = useCallback(
    (peer: SiteListPeer, operation: "start" | "cancel") => {
      const label = operation === "start" ? t("Start Resync") : t("Cancel Resync")
      dialog.warning({
        title: label,
        content: `${peer.name} · ${peer.endpoint}`,
        positiveText: label,
        negativeText: t("Cancel"),
        onPositiveClick: () => handleResync(peer, operation),
      })
    },
    [dialog, handleResync, t],
  )

  // Edits do not replay writes made while the old address was unreachable, so
  // an endpoint change is followed by the resync that recovers them.
  const handleEditSuccess = (peer: SiteListPeer, nextEndpoint: string, next?: SiteOverview) => {
    if (next) acceptChange(next)
    else void loadData()

    const advice = siteReplicationResyncAdvice({
      isLocal: peer.deploymentId === localDeploymentId,
      previousEndpoint: peer.endpoint,
      nextEndpoint,
    })

    if (advice === "resync-from-peers") {
      dialog.warning({
        title: t("Resync Recommended"),
        content: t(
          "This site's address changed. Objects written on other sites while the old address was unreachable were not replicated here. Start a resync toward this site from each peer site's console.",
        ),
        positiveText: t("Close"),
      })
    } else if (advice === "resync-peer") {
      dialog.warning({
        title: t("Resync Recommended"),
        content: t(
          "The address of {name} changed. Objects written on this site while the old address was unreachable were not replicated to it. Run a resync for this site to copy them.",
          { name: peer.name || peer.endpoint },
        ),
        ...(canResyncSites
          ? {
              positiveText: t("Start Resync"),
              negativeText: t("Later"),
              onPositiveClick: () => void handleResync({ ...peer, endpoint: nextEndpoint }, "start"),
            }
          : { positiveText: t("Close") }),
      })
    }
  }

  const ensureCurrentSites = useCallback(async () => {
    const changed = () => new Error(t("Configuration changed. Refresh and try again."))
    if (projection && (await getSiteOverview("BASIC"))?.etag !== projection.etag) throw changed()
    // Legacy writes require the full peer, including the TLS and naming settings
    // omitted from the read-only v5 topology.
    const current = await getSiteReplicationInfo()
    if (!info || current.enabled !== info.enabled || current.pendingOperation?.id !== legacyInfo?.pendingOperation?.id)
      throw changed()
    if (projection) {
      if (
        current.sites.length !== projection.sites.length ||
        projection.sites.some((peer) => {
          const full = current.sites.find((item) => item.deploymentId === peer.deploymentId)
          return (
            !full ||
            full.name !== peer.name ||
            replicationAdminOrigin(full.endpoint) !== replicationAdminOrigin(peer.endpoint)
          )
        })
      )
        throw changed()
    } else if (JSON.stringify(current.sites) !== JSON.stringify(info.sites)) throw changed()
    return current
  }, [getSiteOverview, getSiteReplicationInfo, info, legacyInfo, projection, t])

  const openPeerEdit = useCallback(
    async (peer: SiteListPeer) => {
      if (!("etag" in peer) || projection?.actions?.update) {
        setEditingPeer(peer)
        return
      }
      try {
        const current = await ensureCurrentSites()
        const full = current.sites.find((item) => item.deploymentId === peer.deploymentId)
        if (
          !full ||
          !Number.isSafeInteger(full.defaultBandwidth.limit) ||
          BigInt(full.defaultBandwidth.limit) !== peer.defaultBandwidth.limit
        )
          throw new Error(t("Configuration changed. Refresh and try again."))
        setEditingPeer(full)
      } catch (error) {
        message.error((error as Error).message || t("Load Failed"))
      }
    },
    [ensureCurrentSites, message, projection, t],
  )

  const reportRemoval = useCallback(
    (response: Awaited<ReturnType<typeof removeSiteReplication>>) => {
      const problem = removalProblem(response)
      if (problem !== null) {
        setOperationNotice(problem || t("Operation Failed"))
        message.warning(t("Check the removal status on the peer sites."))
      } else {
        message.success(t("Delete Success"))
        setOperationNotice("")
      }
    },
    [message, t],
  )

  const confirmRemoveSite = useCallback(
    async (peer?: SiteListPeer) => {
      const id = peer?.deploymentId ?? "__all__"
      let commit: (() => Promise<SiteOverview>) | undefined
      if (projection?.actions?.previewRemoval) {
        const selected = projection.sites.filter((site) =>
          peer ? site.deploymentId === peer.deploymentId : site.deploymentId !== localDeploymentId,
        )
        setPendingRemoveDeploymentId(id)
        try {
          commit = await projection.actions.previewRemoval(selected)
        } catch {
          message.error(t("Refresh and check the site registrations and topology before retrying."))
          return
        } finally {
          setPendingRemoveDeploymentId("")
        }
      }
      dialog.error({
        title: t("Warning"),
        content: peer
          ? `${t("Are you sure you want to remove this site from the replication group?")} ${peer.name} · ${peer.endpoint}`
          : t("Are you sure you want to remove all sites from site replication?"),
        positiveText: t("Confirm"),
        negativeText: t("Cancel"),
        onPositiveClick: async () => {
          setPendingRemoveDeploymentId(id)
          try {
            if (commit) {
              acceptChange(await commit())
              message.success(t("Delete Success"))
              return
            }
            await ensureCurrentSites()
            reportRemoval(await removeSiteReplication({ siteNames: peer ? [peer.name] : [], removeAll: !peer }))
            await loadData()
          } catch (error) {
            if (commit) {
              const operation = error instanceof SiteChangeUnconfirmed ? error.operation : ""
              setOperationNotice(
                [t("Check the removal status on the peer sites."), operation].filter(Boolean).join(" "),
              )
            }
            message.error(commit ? t("Delete Failed") : (error as Error).message || t("Delete Failed"))
          } finally {
            setPendingRemoveDeploymentId("")
          }
        },
      })
    },
    [
      acceptChange,
      dialog,
      ensureCurrentSites,
      loadData,
      localDeploymentId,
      message,
      projection,
      removeSiteReplication,
      reportRemoval,
      t,
    ],
  )

  const confirmToggleIlmExpiry = (enabled: boolean) => {
    dialog.error({
      title: t("Warning"),
      content: enabled
        ? t("Enable ILM expiry rule replication for every site?")
        : t("Disable ILM expiry rule replication for every site?"),
      positiveText: t("Confirm"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        setPendingIlmToggle(true)
        try {
          if (projection?.actions?.setExpiry) {
            acceptChange(await projection.actions.setExpiry(enabled))
            message.success(t("Save Success"))
            return
          }
          await ensureCurrentSites()
          const response = await setSiteReplicationIlmExpiry(enabled)
          if (!response.success) {
            throw new Error(response.errorDetail || response.status || t("Save Failed"))
          }
          if (response.errorDetail) message.warning(response.errorDetail)
          else message.success(t("Save Success"))
          await loadData()
        } catch (toggleError) {
          if (projection?.actions?.setExpiry) {
            setOperationNotice(t("Refresh and check the site registrations and topology before retrying."))
            message.error(t("Save Failed"))
          } else message.error((toggleError as Error).message || t("Save Failed"))
        } finally {
          setPendingIlmToggle(false)
        }
      },
    })
  }

  const columns: ColumnDef<SiteListPeer>[] = useMemo(
    () => [
      {
        id: "site",
        header: () => t("Site"),
        cell: ({ row }) => {
          const peer = row.original
          const isLocal = !!localDeploymentId && peer.deploymentId === localDeploymentId

          return (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{peer.name || t("Unnamed Site")}</span>
                {isLocal ? <Badge variant="secondary">{t("Current Site")}</Badge> : null}
              </div>
              <p className="text-xs text-muted-foreground">
                {("objectNamingMode" in peer && peer.objectNamingMode) || t("Peer site")}
              </p>
            </div>
          )
        },
      },
      {
        id: "connection",
        header: () => t("Management sync"),
        cell: ({ row }) =>
          row.original.deploymentId === localDeploymentId ? (
            <span className="text-xs text-muted-foreground">-</span>
          ) : (
            <ConnectionCell t={t} connection={health.connections[row.original.deploymentId]} />
          ),
      },
      {
        id: "resync",
        header: () => t("Resync Status"),
        cell: ({ row }) =>
          canResyncSites &&
          localPeer &&
          row.original.deploymentId &&
          row.original.deploymentId !== localDeploymentId ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={Boolean(pendingResyncDeploymentId)}
              onClick={() => void handleResync(row.original, "status")}
            >
              {job?.deploymentId === row.original.deploymentId && job.result.status !== "not-found" ? (
                <SiteResyncState result={job.result} />
              ) : (
                t("View")
              )}
            </Button>
          ) : (
            "—"
          ),
      },
      {
        id: "endpoint",
        header: () => t("S3 Endpoint"),
        accessorKey: "endpoint",
        cell: ({ row }) => <span className="font-mono text-xs break-all">{row.original.endpoint || "-"}</span>,
      },
      {
        id: "deploymentId",
        header: () => t("Deployment ID"),
        accessorKey: "deploymentId",
        cell: ({ row }) => <span className="font-mono text-xs break-all">{row.original.deploymentId || "-"}</span>,
      },
      {
        id: "tlsVerification",
        header: () => t("TLS Verification"),
        cell: ({ row }) => formatTlsVerification(t, row.original),
      },
      {
        id: "syncState",
        header: () => t("Sync Setting"),
        accessorKey: "syncState",
        cell: ({ row }) => formatSyncSetting(t, row.original.syncState),
      },
      {
        id: "ilmExpiry",
        header: () => t("ILM Expiry"),
        cell: ({ row }) =>
          row.original.replicateIlmExpiry ? (
            <Badge>{t("Enabled")}</Badge>
          ) : (
            <Badge variant="outline">{t("Disabled")}</Badge>
          ),
      },
      {
        id: "bandwidth",
        header: () => t("Default Bandwidth"),
        cell: ({ row }) =>
          row.original.defaultBandwidth.set
            ? formatBytes(row.original.defaultBandwidth.limit ?? 0, "--", "/s")
            : t("Not configured"),
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        cell: ({ row }) => {
          const peer = row.original
          const isLocal = !!localDeploymentId && peer.deploymentId === localDeploymentId
          const isBusy = !!pendingRemoveDeploymentId || !!pendingResyncDeploymentId || pendingIlmToggle
          const remote = !!localPeer && !!peer.deploymentId && !isLocal
          const removable = remote && !!peer.name && peers.filter((item) => item.name === peer.name).length === 1
          const currentJob = job?.deploymentId === peer.deploymentId ? job.result : null
          const running = currentJob && resyncActivity(currentJob).running

          // The local site's stored endpoint is only inferred when replication
          // is set up, so it must stay editable for address changes; resync and
          // removal still only make sense for remote peers.
          if (isLocal && !canManageSites) {
            return <span className="text-xs text-muted-foreground">{t("Managed automatically")}</span>
          }

          if (!canManageSites && !(remote && canResyncSites) && !(canRemoveSites && removable)) {
            return <span className="text-xs text-muted-foreground">{t("Read-only")}</span>
          }
          return (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button type="button" variant="ghost" size="icon" disabled={isBusy}>
                    <RiMore2Line className="size-4" aria-hidden />
                    <span className="sr-only">{t("Actions")}</span>
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{peer.name || (isLocal ? t("Current Site") : t("Peer site"))}</DropdownMenuLabel>
                  {canManageSites ? (
                    <DropdownMenuItem onClick={() => void openPeerEdit(peer)}>
                      <RiArrowLeftRightLine className="size-4" aria-hidden />
                      {t("Edit Site")}
                    </DropdownMenuItem>
                  ) : null}
                  {canResyncSites && !isLocal && remote && !running ? (
                    <DropdownMenuItem onClick={() => confirmResync(peer, "start")}>
                      <RiRestartLine className="size-4" aria-hidden />
                      {t("Start Resync")}
                    </DropdownMenuItem>
                  ) : null}
                  {canResyncSites && !isLocal && remote && running && currentJob?.state !== "canceling" ? (
                    <DropdownMenuItem onClick={() => confirmResync(peer, "cancel")}>
                      <RiRefreshLine className="size-4" aria-hidden />
                      {t("Cancel Resync")}
                    </DropdownMenuItem>
                  ) : null}
                  {canResyncSites && !isLocal && remote ? (
                    <DropdownMenuItem onClick={() => void handleResync(peer, "status")}>
                      <RiFileList3Line className="size-4" aria-hidden />
                      {t("Resync Status")}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuGroup>
                {canRemoveSites && !isLocal && removable ? <DropdownMenuSeparator /> : null}
                {canRemoveSites && !isLocal && removable ? (
                  <DropdownMenuItem variant="destructive" onClick={() => confirmRemoveSite(peer)}>
                    <RiDeleteBin5Line className="size-4" aria-hidden />
                    {t("Remove Site")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          )
        },
      },
    ],
    [
      canManageSites,
      canRemoveSites,
      canResyncSites,
      confirmRemoveSite,
      openPeerEdit,
      formatBytes,
      handleResync,
      health.connections,
      localDeploymentId,
      pendingRemoveDeploymentId,
      pendingResyncDeploymentId,
      confirmResync,
      job,
      localPeer,
      peers,
      pendingIlmToggle,
      t,
    ],
  )

  const { table } = useDataTable<SiteListPeer>({
    data: peers,
    columns,
    getRowId: (row) => row.deploymentId || row.endpoint,
  })

  const showSetup =
    info?.enabled === false &&
    (!peers.length || (peers.length === 1 && peers[0].deploymentId === projection?.localDeploymentId)) &&
    !legacyInfo?.pendingOperation &&
    !info.retryStats
  const remotePeers = localPeer ? peers.filter((peer) => peer.deploymentId !== localDeploymentId) : []

  const repairLookup = rights.canReadRepairs ? <SiteRepairLookup /> : null

  if (!canReadSites) {
    return (
      <Page>
        <PageHeader
          actions={
            <>
              {repairLookup}
              {canManageSites ? (
                <Button type="button" onClick={() => setNewFormOpen(true)}>
                  <RiAddLine aria-hidden />
                  {t("Add Site")}
                </Button>
              ) : null}
              <Button type="button" variant="outline" onClick={retryPermissions}>
                <RiRefreshLine aria-hidden />
                {t("Refresh")}
              </Button>
            </>
          }
        >
          <h1>{t("Site Replication")}</h1>
        </PageHeader>
        <p role="status" className="border bg-card p-5 text-sm text-muted-foreground">
          {!hasFetchedPolicy || hasPendingChecks()
            ? t("Loading")
            : t("Viewing the site list requires admin:SiteReplicationInfo.")}
        </p>
        {canManageSites ? (
          <SiteReplicationNewForm
            canReadSites={false}
            open={newFormOpen}
            onOpenChange={setNewFormOpen}
            isConfigured
            onSuccess={(issue) => {
              if (issue) message.warning(issue)
            }}
          />
        ) : null}
      </Page>
    )
  }
  if (featureUnavailable && !loading) {
    return (
      <Page>
        <PageHeader
          actions={
            <>
              {repairLookup}
              <Button
                type="button"
                variant="outline"
                className="inline-flex items-center gap-2"
                onClick={() => void loadData()}
              >
                <RiRefreshLine className="size-4" aria-hidden />
                <span>{t("Refresh")}</span>
              </Button>
            </>
          }
        >
          <h1>{t("Site Replication")}</h1>
        </PageHeader>

        <Card className="shadow-none">
          <CardHeader>
            <CardTitle>{t("Site Replication Is Not Available")}</CardTitle>
            <CardDescription>{t("This server does not provide site replication information.")}</CardDescription>
          </CardHeader>
        </Card>
      </Page>
    )
  }

  if (!info && !status && (loading || !error)) {
    return (
      <Page>
        <PageHeader>
          <h1>{t("Site Replication")}</h1>
        </PageHeader>
        <div className="flex items-center justify-center py-24">
          <Spinner className="size-8 text-muted-foreground" />
        </div>
      </Page>
    )
  }

  if (error && !info && !status) {
    return (
      <Page>
        <PageHeader
          actions={
            <>
              {repairLookup}
              <Button variant="outline" onClick={() => void loadData()}>
                <RiRefreshLine className="size-4" aria-hidden />
                <span>{t("Refresh")}</span>
              </Button>
            </>
          }
        >
          <h1>{t("Site Replication")}</h1>
        </PageHeader>

        <div className="rounded-none border border-destructive/40 bg-destructive/10 p-6">
          <p className="text-sm text-destructive">{error}</p>
        </div>
      </Page>
    )
  }

  return (
    <Page>
      <PageHeader
        actions={
          <>
            {repairLookup}
            {canManageSites && !showSetup ? (
              <Button type="button" className="inline-flex items-center gap-2" onClick={() => setNewFormOpen(true)}>
                <RiAddLine className="size-4" aria-hidden />
                <span>{t("Add Site")}</span>
              </Button>
            ) : null}
            {canRemoveSites && peers.length > 1 ? (
              <Button
                type="button"
                variant="outline"
                className="inline-flex items-center gap-2"
                onClick={() => void confirmRemoveSite()}
                disabled={pendingRemoveDeploymentId === "__all__"}
              >
                <RiDeleteBin5Line className="size-4" aria-hidden />
                <span>{t("Remove All Sites")}</span>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="outline"
              className="inline-flex items-center gap-2"
              onClick={() => void loadData()}
              disabled={loading}
            >
              <RiRefreshLine className="size-4" aria-hidden />
              <span>{t("Refresh")}</span>
            </Button>
          </>
        }
      >
        <h1>{t("Site Replication")}</h1>
      </PageHeader>

      {operationNotice ? (
        <div role="alert" className="flex items-start justify-between gap-4 border bg-muted/30 p-4 text-sm">
          <p className="min-w-0 break-all">{operationNotice}</p>
          <Button variant="outline" size="sm" onClick={() => setOperationNotice("")}>
            {t("Dismiss")}
          </Button>
        </div>
      ) : null}
      {error ? (
        <div className="rounded-none border border-destructive/40 bg-destructive/10 p-4">
          <p className="text-sm text-destructive">{error}</p>
        </div>
      ) : null}

      {statusUnavailable && !error && !projection ? (
        <div className="rounded-none border border-border bg-muted/30 p-4">
          <p className="text-sm text-muted-foreground">
            {t(
              "Detailed site replication status is not available on this server yet. Basic peer information is still shown below.",
            )}
          </p>
        </div>
      ) : null}

      {showSetup ? (
        <section className="grid items-start gap-10 border-y py-10 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <div className="max-w-xl space-y-5">
            <Badge variant="outline">{t("Not configured")}</Badge>
            <h2 className="font-heading text-2xl font-semibold leading-snug">
              {t("Add a remote site to initialize site replication for this deployment.")}
            </h2>
            <p className="text-sm text-muted-foreground">
              {t(
                "The current site is detected automatically by the server. Add one or more remote sites to join the replication group.",
              )}
            </p>
            {canManageSites ? (
              <Button onClick={() => setNewFormOpen(true)}>
                <RiAddLine className="size-4" aria-hidden />
                {t("Add Site")}
              </Button>
            ) : null}
          </div>
          <dl className="space-y-6 bg-muted/30 p-6">
            <div>
              <dt className="text-xs text-muted-foreground">{t("Current Site")}</dt>
              <dd className="mt-2 break-all font-medium">{info?.name || t("Unknown")}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("Deployment ID")}</dt>
              <dd className="mt-2 break-all font-mono text-xs">{localDeploymentId || t("Unknown")}</dd>
            </div>
          </dl>
        </section>
      ) : (
        <>
          <section
            className={cn(
              "space-y-3 border p-5",
              health.level === "critical" && "border-destructive/40 bg-destructive/10",
              health.level === "degraded" && "border-amber-500/40 bg-amber-500/10",
            )}
            role="status"
            aria-live="polite"
            aria-labelledby="replication-health-title"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <h2 id="replication-health-title" className="text-base font-semibold">
                  {projection ? t("Management sync") : t("Replication Health")}
                </h2>
                <HealthBadge t={t} level={health.level} />
              </div>
              <p className="text-xs text-muted-foreground">
                {t("Updated")}: {formatDateTime(updatedAt)} · {t("Refreshes every 30 seconds")}
              </p>
            </div>
            {health.issues.length ? (
              <ul className="list-disc space-y-1 ps-5 text-sm">
                {health.issues.map((issue, index) => {
                  const error = issueError(issue)
                  return (
                    <li key={`${issue.kind}-${index}`} className="break-words">
                      {issue.kind === "drift" && projection ? (
                        <>
                          {t("Consistency")} · {issue.count}
                          {projection.moreDrift ? "+" : ""}
                        </>
                      ) : (
                        describeIssue(t, issue, siteName)
                      )}
                      {error ? (
                        <p className="line-clamp-2 break-all text-xs text-muted-foreground" title={error}>
                          {t("Last error")}: {error}
                        </p>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">
                {health.level === "healthy"
                  ? projection
                    ? t("Reachable")
                    : t("All peer sites are reachable. No delivery errors were reported.")
                  : t("Peer reachability is not reported by this server, so replication health cannot be confirmed.")}
              </p>
            )}
          </section>

          <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <section className="site-topology border bg-card p-6" aria-label={t("Site Replication")}>
              <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs font-medium text-muted-foreground">{t("Current Site")}</p>
                {pendingOperation || retryStats?.pending || retryStats?.failed ? (
                  <Badge variant="outline">{t("Pending delivery")}</Badge>
                ) : info?.enabled ? (
                  <Badge>{t("Configured")}</Badge>
                ) : (
                  <Badge variant="outline">{t("Not configured")}</Badge>
                )}
              </div>
              <div className="grid gap-6 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:items-center">
                <div className="min-w-0 space-y-3">
                  <h2 className="break-words font-heading text-2xl font-semibold">{info?.name || t("Unknown")}</h2>
                  <p className="break-all font-mono text-xs text-muted-foreground">
                    {localPeer?.endpoint || localMetric?.endpoint || "--"}
                  </p>
                </div>
                <RiArrowLeftRightLine className="size-6 text-muted-foreground rtl:-scale-x-100" aria-hidden />
                <div className="min-w-0 space-y-3">
                  {!localPeer ? (
                    <span className="text-sm text-muted-foreground">{t("Unknown")}</span>
                  ) : remotePeers.length ? (
                    remotePeers.slice(0, 3).map((peer) => (
                      <div key={peer.deploymentId} className="border-s-2 border-brand ps-4">
                        <p className="break-words text-sm font-medium">{peer.name || t("Unknown")}</p>
                        <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{peer.endpoint}</p>
                      </div>
                    ))
                  ) : (
                    <p className="text-sm leading-relaxed text-muted-foreground">
                      {t("Add a remote site to initialize site replication for this deployment.")}
                    </p>
                  )}
                  {remotePeers.length > 3 ? (
                    <a href="#peer-sites" className="text-xs text-link hover:underline">
                      {t("Peer Sites")} ({peers.length})
                    </a>
                  ) : null}
                </div>
              </div>
              <div className="mt-6 border-t pt-4">
                <SummaryStat
                  label={t("Deployment ID")}
                  value={
                    <span className="break-all font-mono text-xs text-muted-foreground">
                      {localDeploymentId || "--"}
                    </span>
                  }
                />
                {info?.enabled && !localDeploymentId ? (
                  <p className="mt-3 text-xs text-muted-foreground" role="note">
                    {localSite.ambiguousName
                      ? t("Multiple peers share the local site name, so the current site cannot be identified.")
                      : t(
                          "The current site could not be identified because the server did not report its deployment ID.",
                        )}
                  </p>
                ) : null}
              </div>
            </section>
            <section className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-base font-semibold">{t("Object replication")}</h2>
                <p className="max-w-xl text-sm text-muted-foreground">
                  {t("Object counters come from the node that answered this request and reset when it restarts.")}
                </p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <SummaryStat label={t("Queued now")} value={status ? formatVolume(status.metrics.queued.curr) : "--"} />
                <SummaryStat label={t("Queued peak")} value={status ? formatVolume(status.metrics.queued.max) : "--"} />
                <SummaryStat
                  label={t("Failed in the last hour")}
                  value={status ? formatVolume(failures.lastHour) : "--"}
                />
                <SummaryStat label={t("Failed since start")} value={status ? formatVolume(failures.totals) : "--"} />
                <SummaryStat
                  label={t("Active workers")}
                  value={
                    status
                      ? `${formatInteger(status.metrics.activeWorkers.curr)} / ${formatInteger(status.metrics.activeWorkers.max)}`
                      : "--"
                  }
                />
                <SummaryStat
                  label={t("Replicated Objects")}
                  value={
                    localMetric
                      ? formatVolume({ count: localMetric.replicatedCount, bytes: localMetric.replicatedSize })
                      : "--"
                  }
                />
              </div>
              <SummaryStat
                label={t("Configuration deliveries")}
                value={
                  retryStats
                    ? t("{pending} waiting, {failed} failed", {
                        pending: retryStats.pending,
                        failed: retryStats.failed,
                      })
                    : "--"
                }
              />
            </section>
          </div>

          <section id="peer-sites" className="scroll-mt-24 space-y-4" aria-labelledby="peer-sites-title">
            <h2 id="peer-sites-title" className="font-heading text-lg font-semibold">
              {t("Peer Sites")}
            </h2>
            <DataTable
              caption={t("Peer Sites")}
              table={table}
              isLoading={loading}
              emptyTitle={t("No Data")}
              emptyDescription={t("Add a remote site to initialize site replication for this deployment.")}
            />
          </section>

          <div className="grid gap-10 border-t pt-8 xl:grid-cols-2">
            <section className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-base font-semibold">{t("Replicated Scope")}</h2>
                <p className="max-w-xl text-sm text-muted-foreground">
                  {projection
                    ? statusUnavailable
                      ? t("Unavailable")
                      : t("Management sync")
                    : statusUnavailable
                      ? t("This server does not provide the detailed site replication status endpoint yet.")
                      : t(
                          "Current backend status for replicated buckets, users, groups, policies, and lifecycle expiry rules.",
                        )}
                </p>
              </div>
              {status || projection?.health ? (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">{t("Consistency")}</p>
                  {health.drift === null ? (
                    <p className="text-sm text-muted-foreground">
                      {t("Consistency cannot be checked until every peer site is reachable.")}
                    </p>
                  ) : health.drift.length === 0 ? (
                    <p className="text-sm">
                      {projection
                        ? t("Synced")
                        : t("Every site holds the same buckets, IAM entities, and expiry rules.")}
                    </p>
                  ) : (
                    <ul className="space-y-1 text-sm">
                      {health.drift.slice(0, DRIFT_PREVIEW_LIMIT).map((item) => (
                        <li key={`${item.entity}:${item.name}`} className="break-words">
                          <span className="text-muted-foreground">{t(DRIFT_ENTITY_LABELS[item.entity])}</span>{" "}
                          <span className="font-mono text-xs">{item.name}</span>
                          {projection ? null : <> — {describeDrift(t, item, siteName)}</>}
                        </li>
                      ))}
                      {projection?.moreDrift ? (
                        <li className="text-muted-foreground">{t("Partial")}</li>
                      ) : health.drift.length > DRIFT_PREVIEW_LIMIT ? (
                        <li className="text-muted-foreground">
                          {t("and {count} more", { count: health.drift.length - DRIFT_PREVIEW_LIMIT })}
                        </li>
                      ) : null}
                    </ul>
                  )}
                </div>
              ) : null}
              {projection?.details ? (
                <SiteStatusDetails
                  key={projection.etag + projection.localDeploymentId}
                  overview={projection}
                  read={projection.details}
                />
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <SummaryStat
                  label={t("Buckets")}
                  value={status?.maxBuckets ?? localSummary?.totalBucketsCount ?? "—"}
                />
                <SummaryStat label={t("Users")} value={status?.maxUsers ?? localSummary?.totalUsersCount ?? "—"} />
                <SummaryStat label={t("Groups")} value={status?.maxGroups ?? localSummary?.totalGroupsCount ?? "—"} />
                <SummaryStat
                  label={t("Policies")}
                  value={status?.maxPolicies ?? localSummary?.totalIamPoliciesCount ?? "—"}
                />
                <SummaryStat
                  label={t("ILM Expiry Rules")}
                  value={status?.maxIlmExpiryRules ?? localSummary?.totalIlmExpiryRulesCount ?? "—"}
                />
              </div>
            </section>
            <section className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-base font-semibold">{t("Replication Controls")}</h2>
                <p className="max-w-xl text-sm text-muted-foreground">
                  {t(
                    "Service account and global lifecycle expiry replication settings for the site replication group.",
                  )}
                </p>
                {legacyInfo?.serviceAccountAccessKey ? (
                  <CopyButton value={legacyInfo.serviceAccountAccessKey} iconOnly />
                ) : null}
              </div>
              <div className="grid gap-4">
                <SummaryStat
                  label={t("Service Account Access Key")}
                  value={
                    legacyInfo?.serviceAccountAccessKey ? (
                      <span className="font-mono text-xs break-all">{legacyInfo.serviceAccountAccessKey}</span>
                    ) : (
                      t("Created automatically after the first remote site is added")
                    )
                  }
                />
                <SummaryStat
                  label={t("ILM Expiry")}
                  value={
                    ilmExpiryEnabled ? <Badge>{t("Enabled")}</Badge> : <Badge variant="outline">{t("Disabled")}</Badge>
                  }
                />
                {canManageSites ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="inline-flex items-center gap-2"
                      onClick={() => confirmToggleIlmExpiry(!ilmExpiryEnabled)}
                      disabled={!info?.enabled || pendingIlmToggle}
                    >
                      <RiUploadCloud2Line className="size-4" aria-hidden />
                      <span>{ilmExpiryEnabled ? t("Disable ILM Expiry") : t("Enable ILM Expiry")}</span>
                    </Button>
                  </div>
                ) : null}
              </div>
            </section>
          </div>
        </>
      )}

      {showSetup && canManageSites && !loading && !error && !operationNotice && !newFormOpen && (
        <EnterpriseSupportPrompt source="site" />
      )}

      {job && jobOpen && jobPeer ? (
        <SiteResyncDialog
          name={jobPeer.name || jobPeer.endpoint}
          result={job.result}
          busy={!!pendingResyncDeploymentId}
          error={job.error}
          onClose={() => setJobOpen(false)}
          onRefresh={() => void handleResync(jobPeer, "status")}
          onCancel={() => confirmResync(jobPeer, "cancel")}
          onLoadPage={
            job.pollingPaused ? undefined : (pagination) => void handleResync(jobPeer, "status", false, pagination)
          }
        />
      ) : null}

      {canManageSites ? (
        <SiteReplicationNewForm
          open={newFormOpen}
          onOpenChange={setNewFormOpen}
          onSuccess={(issue) => {
            setOperationNotice(issue ? `${t("Configuration saved with synchronization errors.")} ${issue}` : "")
            void loadData()
          }}
          isConfigured={!!info?.enabled}
          topology={projection}
          onNativeSuccess={acceptChange}
        />
      ) : null}

      {canManageSites ? (
        <SiteReplicationEditForm
          open={!!editingPeer}
          onOpenChange={(open) => {
            if (!open) {
              setEditingPeer(null)
            }
          }}
          peer={editingPeer}
          nativeUpdate={projection?.actions?.update}
          isLocal={!!editingPeer && editingPeer.deploymentId === localDeploymentId}
          onSuccess={(endpoint, next) => {
            if (editingPeer) handleEditSuccess(editingPeer, endpoint, next)
          }}
        />
      ) : null}
    </Page>
  )
}
