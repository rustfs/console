"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiRefreshLine, RiDeleteBin7Line, RiEditLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { useBucket } from "@/hooks/use-bucket"
import { useAdmin } from "@/contexts/api-context"
import type { ReplicationReadRule } from "@/lib/admin-replication"
import { usePermissions, useActionChecks } from "@/hooks/use-permissions"
import { useRuntimeCapabilities } from "@/hooks/use-runtime-capabilities"
import { ReplicationNewForm } from "@/components/replication/new-form"
import { ReplicationEditForm, type RemoteReplicationTarget } from "@/components/replication/edit-form"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import {
  getReplicationDestinationBucket,
  isMissingBucketConfiguration,
  normalizeReplicationRulesForRolelessConfig,
  removeMatchingBucketRule,
} from "@/lib/bucket-configuration"
import { isSiteReplicationRule, replicationTargetChoices, unchangedRuleIndex } from "@/lib/bucket-replication-rules"
import type { ColumnDef } from "@tanstack/react-table"

type ReplicationRule = ReplicationReadRule

interface BucketReplicationTabProps {
  bucketName: string
  hideTitle?: boolean
  renderHeader?: (actions: React.ReactNode) => React.ReactNode
}

export function BucketReplicationTab({ bucketName, hideTitle = false, renderHeader }: BucketReplicationTabProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { getBucketReplicationSnapshot } = useAdmin()
  const [protocol, setProtocol] = React.useState<"v5" | "legacy">()
  const [snapshot, setSnapshot] = React.useState<Awaited<ReturnType<typeof getBucketReplicationSnapshot>>>()
  const [nextPageToken, setNextPageToken] = React.useState<string>()
  const [loadingTargets, setLoadingTargets] = React.useState(false)
  const [targetPageError, setTargetPageError] = React.useState(false)
  const {
    canCapability,
    canAction,
    checkCapability,
    checkAction,
    hasFetchedPolicy,
    hasPendingChecks,
    retryPermissions,
  } = usePermissions()
  useActionChecks([
    { action: "s3:GetReplicationConfiguration", context: { bucket: bucketName } },
    { action: "s3:PutReplicationConfiguration", context: { bucket: bucketName } },
    { action: "admin:GetBucketTarget", context: { bucket: bucketName } },
    { action: "admin:SetBucketTarget", context: { bucket: bucketName } },
  ])
  const {
    capabilities,
    discoveryDenied,
    error: capabilitiesError,
    reload: reloadCapabilities,
  } = useRuntimeCapabilities(protocol === "legacy")
  const {
    getBucketReplication,
    putBucketReplication,
    deleteBucketReplication,
    deleteRemoteReplicationTarget,
    listRemoteReplicationTargets,
  } = useBucket()
  const replicationContext = React.useMemo(() => ({ bucket: bucketName }), [bucketName])
  const replicationSupported =
    discoveryDenied || capabilities?.replication.bucketReplication.status.state === "supported"
  const remoteTargetsSupported = discoveryDenied || capabilities?.replication.remoteTargets.status.state === "supported"
  const replicationSupportMessage =
    capabilities?.replication.bucketReplication.status.reason ??
    capabilities?.replication.remoteTargets.status.reason ??
    capabilitiesError ??
    t("Unable to load replication rules. Refresh before making changes.")
  const canReadRules = hasFetchedPolicy && canAction("s3:GetReplicationConfiguration", replicationContext)
  const targetAccess = canReadRules && canAction("admin:GetBucketTarget", replicationContext)
  const legacyTargets = protocol === "legacy" && remoteTargetsSupported && targetAccess
  const canReadTargets = legacyTargets || (protocol === "v5" && targetAccess && snapshot?.targetState === "AVAILABLE")
  const canSetTarget = canAction("admin:SetBucketTarget", replicationContext)
  const deleteTarget = snapshot?.deleteTarget
  const canWriteTargets = legacyTargets && canSetTarget
  const saveRule = protocol === "v5" ? snapshot?.saveRule : undefined
  const canEditLegacyReplication =
    protocol === "legacy" &&
    canReadRules &&
    canCapability("bucket.replication.edit", replicationContext) &&
    replicationSupported
  const canSaveReplication =
    Boolean(saveRule) && canReadRules && canAction("s3:PutReplicationConfiguration", replicationContext)
  const [targetError, setTargetError] = React.useState(false)
  const [role, setRole] = React.useState("")
  const targetsDenied = snapshot?.targetState === "PERMISSION_DENIED"
  const canCreateTarget =
    canWriteTargets || (canSaveReplication && targetAccess && !targetsDenied && canSetTarget && !role)
  const [data, setData] = React.useState<ReplicationRule[]>([])
  const [targets, setTargets] = React.useState<RemoteReplicationTarget[]>([])
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState("")
  const [mutatingRuleId, setMutatingRuleId] = React.useState<string | null>(null)
  const canRemoveRule = React.useCallback(
    (rule: ReplicationRule) =>
      protocol === "v5"
        ? Boolean(snapshot?.removeRule && rule.ruleId && rule.readOnly === false)
        : canEditLegacyReplication,
    [canEditLegacyReplication, protocol, snapshot],
  )
  const canEditRule = React.useCallback(
    (rule: ReplicationRule) =>
      canEditLegacyReplication ||
      (canSaveReplication && Boolean(rule.ruleId && rule.targetArn && rule.readOnly === false)),
    [canEditLegacyReplication, canSaveReplication],
  )
  const [newFormOpen, setNewFormOpen] = React.useState(false)
  const [reuseTarget, setReuseTarget] = React.useState(false)
  const [editing, setEditing] = React.useState<{
    rule: ReplicationRule
    target: RemoteReplicationTarget | null
  } | null>(null)
  const requestVersionRef = React.useRef(0)
  const readRequest = React.useRef<AbortController>(undefined)
  const pagingRequest = React.useRef<symbol>(undefined)
  const normalizedRules = React.useMemo(() => normalizeReplicationRulesForRolelessConfig(data, role), [data, role])
  const targetChoices = React.useMemo(
    () => replicationTargetChoices(normalizedRules, canReadTargets ? targets : []),
    [normalizedRules, canReadTargets, targets],
  )
  const unusedTargets =
    canReadTargets && !role && !loading && !loadError && !targetError
      ? targetChoices.filter((target) => !data.some((rule) => rule.Destination?.Bucket === target.arn))
      : []

  const loadData = React.useCallback(async () => {
    const requestVersion = ++requestVersionRef.current
    readRequest.current?.abort()
    const request = new AbortController()
    readRequest.current = request
    const isCurrent = () => requestVersion === requestVersionRef.current
    setSnapshot(undefined)
    setNextPageToken(undefined)
    setTargetError(false)
    setTargetPageError(false)
    setLoadingTargets(false)
    pagingRequest.current = undefined
    setTargets([])
    if (!canReadRules) {
      setData([])
      setRole("")
      setEditing(null)
      setNewFormOpen(false)
      setLoading(false)
      return
    }
    setLoading(true)
    setLoadError("")
    let legacy = false
    try {
      const read = await getBucketReplicationSnapshot(bucketName, request.signal)
      if (!isCurrent()) return
      if (read) {
        setProtocol("v5")
        setSnapshot(read)
        setNextPageToken(read.nextPageToken)
        setData(read.rules)
        setRole(read.role)
        setTargets(read.targets)
        setTargetError(!["AVAILABLE", "PERMISSION_DENIED"].includes(read.targetState))
        if (read.ruleState === "AVAILABLE" || read.ruleState === "NOT_CONFIGURED") return
        if (read.ruleState === "PERMISSION_DENIED") {
          setLoadError(t("Permission required"))
          return
        }
        throw new Error("Replication rules are unavailable")
      }
      legacy = true
      setProtocol("legacy")
      const res = await getBucketReplication(bucketName)
      if (!isCurrent()) return
      setData(res?.ReplicationConfiguration?.Rules ?? [])
      setRole(res?.ReplicationConfiguration?.Role?.trim() ?? "")
    } catch (error) {
      if (!isCurrent()) return
      setData([])
      setRole("")
      if (!legacy || !isMissingBucketConfiguration(error, "replication")) {
        setLoadError(t("Unable to load replication rules. Refresh before making changes."))
      }
    } finally {
      if (isCurrent()) setLoading(false)
    }
  }, [bucketName, canReadRules, getBucketReplication, getBucketReplicationSnapshot, t])

  React.useEffect(() => {
    if (!legacyTargets || loading || loadError) return
    const requestVersion = requestVersionRef.current
    let cancelled = false
    const isCurrent = () => !cancelled && requestVersion === requestVersionRef.current
    listRemoteReplicationTargets(bucketName)
      .then((targetList) => {
        if (!isCurrent()) return
        if (!Array.isArray(targetList)) throw new Error("Invalid target list")
        setTargets(targetList)
      })
      .catch(() => {
        if (isCurrent()) setTargetError(true)
      })
    return () => {
      cancelled = true
    }
  }, [bucketName, legacyTargets, listRemoteReplicationTargets, loading, loadError])

  const loadMoreTargets = async () => {
    if (!canReadTargets || !snapshot?.nextTargets || !nextPageToken || pagingRequest.current) return
    const requestVersion = requestVersionRef.current
    const pageRequest = Symbol()
    pagingRequest.current = pageRequest
    setLoadingTargets(true)
    setTargetPageError(false)
    try {
      const page = await snapshot.nextTargets(nextPageToken)
      if (requestVersion !== requestVersionRef.current) return
      setTargets((current) =>
        Array.from(new Map([...current, ...page.targets].map((target) => [target.arn, target])).values()),
      )
      setNextPageToken(page.nextPageToken)
    } catch (error) {
      if (requestVersion !== requestVersionRef.current) return
      if ((error as { status?: number })?.status === 403) {
        // Authorized rules retain their destination ARNs, but no target details.
        setSnapshot({ ...snapshot, targetState: "PERMISSION_DENIED", targets: [], nextPageToken: undefined })
        setTargets([])
        setNextPageToken(undefined)
        setEditing((current) => current && { ...current, target: null })
        setTargetError(true)
      } else setTargetPageError(true)
    } finally {
      if (pagingRequest.current === pageRequest) {
        pagingRequest.current = undefined
        setLoadingTargets(false)
      }
    }
  }

  const targetForRule = React.useCallback(
    (rule: ReplicationRule) =>
      canReadTargets
        ? (targets.find(
            (target) => target.arn && target.arn === (rule.targetArn ?? (role || rule.Destination?.Bucket)),
          ) ?? null)
        : null,
    [canReadTargets, role, targets],
  )

  React.useEffect(() => {
    void loadData()
    return () => {
      requestVersionRef.current += 1
      readRequest.current?.abort()
    }
  }, [loadData])

  const handleRowDelete = React.useCallback(
    async (rule: ReplicationRule) => {
      if (!canRemoveRule(rule) || loadError || loading || mutatingRuleId || isSiteReplicationRule(rule)) return
      const mutationKey = rule.ruleId ?? rule.ID ?? JSON.stringify(rule)
      setMutatingRuleId(mutationKey)

      try {
        if (protocol === "v5") {
          if (!snapshot?.removeRule || !rule.ruleId) return
          const result = await snapshot.removeRule(rule.ruleId)
          if (result.state === "PARTIAL") {
            message.warning(t("Rule deleted locally. Some sites still need the update."))
          } else {
            message.success(t("Delete Success"))
          }
          await loadData()
          return
        }
        if (!(await checkAction("s3:GetReplicationConfiguration", { bucket: bucketName })))
          throw new Error(t("Permission required"))
        const currentConfig = await getBucketReplication(bucketName)
        const currentRules = (currentConfig?.ReplicationConfiguration?.Rules ?? []) as ReplicationRule[]
        const remaining = removeMatchingBucketRule(currentRules, rule)
        const currentRole = currentConfig?.ReplicationConfiguration?.Role?.trim() ?? ""
        if (!remaining || unchangedRuleIndex(currentRules, rule) < 0 || role !== currentRole)
          throw new Error(t("Configuration changed. Refresh and try again."))
        const targetArn = rule.Destination?.Bucket
        if (!(await checkCapability("bucket.replication.edit", { bucket: bucketName })))
          throw new Error(t("Permission required"))
        if (remaining.length === 0) {
          await deleteBucketReplication(bucketName)
        } else {
          await putBucketReplication(bucketName, {
            Role: role,
            Rules: remaining,
          })
        }
        if (!role && targetArn && !remaining.some((item) => item.Destination?.Bucket === targetArn)) {
          message.success(t("Rule deleted. Review the unused target before removing it."))
        } else {
          message.success(t("Delete Success"))
        }
        await loadData()
      } catch (error) {
        message.error(
          (error as { status?: number }).status === 409
            ? t("Configuration changed. Refresh and try again.")
            : (error as Error).message || t("Delete Failed"),
        )
      } finally {
        setMutatingRuleId(null)
      }
    },
    [
      canRemoveRule,
      protocol,
      snapshot,
      checkCapability,
      checkAction,
      deleteBucketReplication,
      role,
      bucketName,
      getBucketReplication,
      loadError,
      loading,
      mutatingRuleId,
      putBucketReplication,
      message,
      t,
      loadData,
    ],
  )

  const confirmCleanup = (arn: string, label: string, etag?: string) => {
    dialog.error({
      title: t("Remove unused replication target?"),
      content: `${bucketName} · ${label}. ${t("Replicated objects will be kept.")}`,
      positiveText: t("Remove"),
      negativeText: t("Cancel"),
      onPositiveClick: async () => {
        if (mutatingRuleId || !(canWriteTargets || (canSetTarget && deleteTarget && etag))) return
        setMutatingRuleId(arn)
        try {
          if (protocol === "v5") {
            if (!etag || !deleteTarget) return
            await deleteTarget(arn, etag)
            message.success(t("Delete Success"))
            await loadData()
            return
          }

          if (
            !(await checkAction("s3:GetReplicationConfiguration", replicationContext)) ||
            !(await checkAction("admin:GetBucketTarget", replicationContext))
          )
            throw new Error(t("Permission required"))
          const current = await getBucketReplication(bucketName).catch((error: unknown) => {
            if (isMissingBucketConfiguration(error, "replication")) return null
            throw error
          })
          const config = current?.ReplicationConfiguration
          const previous = targets.find((target) => target.arn === arn)
          const latest = (await listRemoteReplicationTargets(bucketName)) as RemoteReplicationTarget[]
          const match = latest.find((target) => target.arn === arn)
          if (
            !match ||
            !previous ||
            match.endpoint !== previous.endpoint ||
            match.targetbucket !== previous.targetbucket ||
            config?.Role?.trim() ||
            config?.Rules?.some((rule) => rule.Destination?.Bucket === arn)
          ) {
            throw new Error(t("Configuration changed. Refresh and try again."))
          }
          if (!(await checkAction("admin:SetBucketTarget", replicationContext)))
            throw new Error(t("Permission required"))
          await deleteRemoteReplicationTarget(bucketName, arn)
          message.success(t("Delete Success"))
          await loadData()
        } catch (error) {
          message.error(
            (error as { status?: number }).status === 409
              ? t("Configuration changed. Refresh and try again.")
              : (error as Error).message || t("Delete Failed"),
          )
        } finally {
          setMutatingRuleId(null)
        }
      },
    })
  }

  const confirmDelete = React.useCallback(
    (rule: ReplicationRule) => {
      dialog.error({
        title: t("Warning"),
        content: `${t("Are you sure you want to delete this replication rule?")} ${rule.ID ?? t("Unnamed rule")} · ${bucketName}`,
        positiveText: t("Delete Rule"),
        negativeText: t("Cancel"),
        onPositiveClick: () => handleRowDelete(rule),
      })
    },
    [bucketName, dialog, t, handleRowDelete],
  )

  const columns: ColumnDef<ReplicationRule>[] = React.useMemo(
    () => [
      {
        accessorKey: "ID",
        header: () => t("Rule ID"),
        cell: ({ row }) => <span className="break-all font-medium">{row.original.ID || "-"}</span>,
      },
      {
        accessorKey: "Status",
        header: () => t("Status"),
        cell: ({ row }) => (
          <Badge variant={row.original.Status === "Enabled" ? "secondary" : "outline"}>
            {row.original.Status === "Enabled" ? t("Enabled") : t("Disabled")}
          </Badge>
        ),
      },
      {
        accessorKey: "Priority",
        header: () => t("Priority"),
        cell: ({ row }) => <span>{String(row.original.Priority ?? "-")}</span>,
      },
      {
        id: "Filter",
        header: () => t("Prefix"),
        cell: ({ row }) => (
          <span>{row.original.Filter?.And?.Prefix || row.original.Filter?.Prefix || row.original.Prefix || "-"}</span>
        ),
      },
      {
        id: "destination-endpoint",
        header: () => t("Endpoint"),
        cell: ({ row }) => (
          <span className="break-all font-mono text-xs">{targetForRule(row.original)?.endpoint || "-"}</span>
        ),
      },
      {
        id: "destination-bucket",
        header: () => t("Destination Bucket"),
        cell: ({ row }) => {
          const bucket = getReplicationDestinationBucket(
            row.original.Destination?.Bucket,
            targetForRule(row.original)?.targetbucket,
          )
          return (
            <div className="space-y-1">
              <p className="break-all font-medium">{bucket}</p>
            </div>
          )
        },
      },
      {
        id: "replication-mode",
        header: () => t("Mode"),
        cell: ({ row }) => {
          const target = targetForRule(row.original)
          if (target?.replicationSync === undefined) return <span>-</span>
          return <Badge variant="outline">{target.replicationSync ? t("Synchronous") : t("Asynchronous")}</Badge>
        },
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        cell: ({ row }) => {
          if (isSiteReplicationRule(row.original))
            return <Badge variant="outline">{t("Managed by site replication")}</Badge>
          if (!canEditRule(row.original) && !canRemoveRule(row.original))
            return <span className="text-muted-foreground">{t("Read-only")}</span>
          const target = targetForRule(row.original)
          return (
            <div className="flex items-center gap-2">
              {canEditRule(row.original) ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setEditing({ rule: row.original, target })}
                  disabled={
                    Boolean(loadError) ||
                    loading ||
                    mutatingRuleId !== null ||
                    !(role || row.original.Destination?.Bucket)
                  }
                  aria-label={`${t("Edit")} ${row.original.ID ?? t("Unnamed rule")}`}
                >
                  <RiEditLine className="size-4" aria-hidden />
                  <span>{t("Edit")}</span>
                </Button>
              ) : null}
              {canRemoveRule(row.original) ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => confirmDelete(row.original)}
                  disabled={Boolean(loadError) || loading || mutatingRuleId !== null}
                  aria-label={`${t("Delete Rule")} ${row.original.ID ?? t("Unnamed rule")}`}
                >
                  <RiDeleteBin7Line className="size-4" aria-hidden />
                  <span>{t("Delete")}</span>
                </Button>
              ) : null}
            </div>
          )
        },
      },
    ],
    [canEditRule, canRemoveRule, confirmDelete, loadError, loading, mutatingRuleId, role, t, targetForRule],
  )

  const { table } = useDataTable<ReplicationRule>({
    data: canReadRules ? data : [],
    columns,
    getRowId: (row) => row.ruleId ?? row.ID ?? JSON.stringify(row),
  })

  if (!canReadRules) {
    return (
      <>
        {renderHeader?.(null)}
        {hasPendingChecks() ? (
          <p role="status">{t("Loading")}</p>
        ) : (
          <Alert>
            <AlertTitle>{t("Replication rules unavailable")}</AlertTitle>
            <AlertDescription>
              <p>{t("Could not confirm access to this bucket. Check the name and your permissions.")}</p>
              <Button type="button" variant="outline" onClick={retryPermissions}>
                {t("Retry")}
              </Button>
            </AlertDescription>
          </Alert>
        )}
      </>
    )
  }
  const targetPagination =
    canReadTargets && snapshot?.nextTargets && nextPageToken ? (
      <div className="space-y-2">
        {targetPageError ? (
          <p role="alert" className="text-sm text-muted-foreground">
            {t("Target details unavailable")}
          </p>
        ) : null}
        <Button
          type="button"
          variant="outline"
          onClick={loadMoreTargets}
          disabled={loadingTargets || mutatingRuleId !== null}
        >
          {t(loadingTargets ? "Loading" : targetPageError ? "Retry" : "Load more")}
        </Button>
      </div>
    ) : null
  const actions = (
    <>
      {(canEditLegacyReplication || canSaveReplication) && (targetChoices.length > 0 || targetPagination) ? (
        <Button
          variant={canCreateTarget ? "outline" : "default"}
          onClick={() => {
            setReuseTarget(true)
            setNewFormOpen(true)
          }}
          disabled={Boolean(loadError) || loading || mutatingRuleId !== null}
        >
          {t("Reuse a target")}
        </Button>
      ) : null}
      {(canEditLegacyReplication || canSaveReplication) && canCreateTarget ? (
        <Button
          onClick={() => {
            setReuseTarget(false)
            setNewFormOpen(true)
          }}
          disabled={Boolean(loadError) || loading || mutatingRuleId !== null}
        >
          <RiAddLine className="size-4" aria-hidden />
          <span>{t("Add Replication Rule")}</span>
        </Button>
      ) : null}
      <Button
        variant="outline"
        onClick={() => {
          if (protocol === "legacy") reloadCapabilities()
          void loadData()
        }}
        disabled={loading || mutatingRuleId !== null}
      >
        <RiRefreshLine className="size-4" aria-hidden />
        <span>{t("Refresh")}</span>
      </Button>
    </>
  )

  return (
    <div className="flex flex-col gap-4">
      {renderHeader ? (
        renderHeader(actions)
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {hideTitle ? null : <h2 className="text-lg font-medium">{t("Bucket Replication")}</h2>}
          <div className="grid w-full gap-2 sm:ms-auto sm:flex sm:w-auto">{actions}</div>
        </div>
      )}

      {loadError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Replication rules unavailable")}</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}

      {protocol === "legacy" && ((capabilitiesError && !capabilities) || (capabilities && !replicationSupported)) ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Replication rules unavailable")}</AlertTitle>
          <AlertDescription>{replicationSupportMessage}</AlertDescription>
        </Alert>
      ) : null}

      {targetError && targetAccess ? (
        <p className="text-sm text-muted-foreground" role="status">
          {protocol === "v5"
            ? t("Target details unavailable")
            : t("Target details unavailable. You can still manage rules with their existing destinations.")}
        </p>
      ) : null}
      {!loadError ? (
        <div className="hidden md:block">
          <DataTable
            table={table}
            isLoading={loading}
            emptyTitle={t("No replication rules")}
            emptyDescription={t("Add replication rules to sync objects across buckets.")}
          />
        </div>
      ) : null}

      <div className="space-y-3 md:hidden" aria-live="polite">
        {loading && data.length === 0 ? (
          <div className="border p-4 text-sm text-muted-foreground">{t("Loading")}</div>
        ) : data.length === 0 && !loadError ? (
          <div className="border p-4">
            <p className="text-sm font-medium">{t("No replication rules")}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("Add replication rules to sync objects across buckets.")}
            </p>
          </div>
        ) : (
          data.map((rule) => {
            const identity = rule.ruleId ?? rule.ID ?? JSON.stringify(rule)
            const target = targetForRule(rule)
            const bucket = getReplicationDestinationBucket(rule.Destination?.Bucket, target?.targetbucket)
            return (
              <article key={identity} className="space-y-4 border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="break-all text-sm font-medium">{rule.ID ?? t("Unnamed rule")}</h3>
                  </div>
                  <Badge variant={rule.Status === "Enabled" ? "secondary" : "outline"}>
                    {rule.Status === "Enabled" ? t("Enabled") : t("Disabled")}
                  </Badge>
                </div>
                <dl className="grid grid-cols-2 gap-3 text-sm">
                  <div className="col-span-2 min-w-0">
                    <dt className="text-xs text-muted-foreground">{t("Endpoint")}</dt>
                    <dd className="break-all font-mono text-xs">{target?.endpoint || "-"}</dd>
                  </div>
                  <div className="col-span-2 min-w-0">
                    <dt className="text-xs text-muted-foreground">{t("Destination Bucket")}</dt>
                    <dd className="break-all">{bucket}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t("Priority")}</dt>
                    <dd className="tabular-nums">{String(rule.Priority ?? "-")}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-muted-foreground">{t("Prefix")}</dt>
                    <dd className="break-all">
                      {rule.Filter?.And?.Prefix || rule.Filter?.Prefix || rule.Prefix || "-"}
                    </dd>
                  </div>
                </dl>
                {isSiteReplicationRule(rule) ? (
                  <Badge variant="outline">{t("Managed by site replication")}</Badge>
                ) : canEditRule(rule) || canRemoveRule(rule) ? (
                  <div className="space-y-2">
                    {canEditRule(rule) ? (
                      <Button
                        variant="outline"
                        className="min-h-11 w-full whitespace-normal break-all"
                        onClick={() => {
                          setEditing({ rule, target })
                        }}
                        disabled={
                          Boolean(loadError) ||
                          loading ||
                          mutatingRuleId !== null ||
                          !(role || rule.Destination?.Bucket)
                        }
                      >
                        <RiEditLine className="size-4" aria-hidden />
                        {`${t("Edit")}: ${rule.ID ?? t("Unnamed rule")}`}
                      </Button>
                    ) : null}
                    {canRemoveRule(rule) ? (
                      <Button
                        variant="outline"
                        className="min-h-11 w-full whitespace-normal break-all"
                        onClick={() => confirmDelete(rule)}
                        disabled={Boolean(loadError) || loading || mutatingRuleId !== null}
                      >
                        <RiDeleteBin7Line className="size-4" aria-hidden />
                        {`${t("Delete Rule")}: ${rule.ID ?? t("Unnamed rule")}`}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </article>
            )
          })
        )}
      </div>

      {unusedTargets.length > 0 || targetPagination ? (
        <section className="divide-y border bg-card" aria-labelledby="unused-targets">
          <h2 id="unused-targets" className="px-4 py-3 font-medium">
            {t("Unused replication targets")}
          </h2>
          {unusedTargets.map(({ arn, endpoint, targetbucket }) => {
            const label = [getReplicationDestinationBucket(arn, targetbucket), endpoint].filter(Boolean).join(" · ")
            const etag = targets.find((target) => target.arn === arn)?.etag
            return (
              <div className="flex flex-wrap items-center justify-between gap-3 p-4" key={arn}>
                <span className="min-w-0 break-all text-sm">{label}</span>
                {canWriteTargets || (canSetTarget && deleteTarget && etag) ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={mutatingRuleId !== null}
                    onClick={() => confirmCleanup(arn, label, etag)}
                    aria-label={`${t("Remove")} ${label}`}
                  >
                    {t("Remove")}
                  </Button>
                ) : null}
              </div>
            )
          })}
          {targetPagination && <div className="p-4">{targetPagination}</div>}
        </section>
      ) : null}
      {newFormOpen && (canEditLegacyReplication || canSaveReplication) ? (
        <ReplicationNewForm
          choices={targetChoices}
          targetPagination={targetPagination}
          loadingTargets={loadingTargets}
          targetsDenied={targetsDenied}
          allowNewTarget={canCreateTarget && !reuseTarget}
          saveRule={saveRule}
          open={newFormOpen}
          onOpenChange={setNewFormOpen}
          bucketName={bucketName}
          onSuccess={loadData}
        />
      ) : null}

      {editing && canEditRule(editing.rule) ? (
        <ReplicationEditForm
          open={editing !== null}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setEditing(null)
          }}
          bucketName={bucketName}
          rule={editing.rule}
          ruleId={editing.rule.ruleId}
          v5TargetArn={editing.rule.targetArn}
          canUpdateTarget={snapshot?.canUpdateTarget}
          saveRule={saveRule}
          role={role}
          target={canWriteTargets || (canSaveReplication && canReadTargets && canSetTarget) ? editing.target : null}
          sharedTarget={
            (editing.target?.referenceCount ?? 0) > 1 ||
            normalizedRules.filter((item) => (item.targetArn ?? item.Destination?.Bucket) === editing.target?.arn)
              .length > 1
          }
          onSuccess={loadData}
        />
      ) : null}
    </div>
  )
}
