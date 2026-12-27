"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiRefreshLine, RiDeleteBin5Line } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { useBucket } from "@/hooks/use-bucket"
import { useAdmin } from "@/contexts/api-context"
import { usePermissions } from "@/hooks/use-permissions"
import { LifecycleNewForm } from "@/components/lifecycle/new-form"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { isMissingBucketConfiguration, removeMatchingBucketRule } from "@/lib/bucket-configuration"
import { getLifecycleActions, lifecycleRowKey, type LifecycleRule, type LifecycleAction } from "@/lib/lifecycle-display"
import {
  getHourlyLifecycleError,
  toHourlyLifecycleRow,
  type HourlyLifecycleConfiguration,
} from "@/lib/hourly-lifecycle"
import type { ColumnDef } from "@tanstack/react-table"
import type { BucketLifecycleRead } from "@/lib/admin-client"
import type { SaveBucketLifecycleRuleRequest } from "@/lib/admin-v5-contract"

interface BucketLifecycleTabProps {
  bucketName: string
  hideTitle?: boolean
  renderHeader?: (actions: React.ReactNode) => React.ReactNode
}

export function BucketLifecycleTab({ bucketName, hideTitle = false, renderHeader }: BucketLifecycleTabProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const dialog = useDialog()
  const { canCapability, checkCapability } = usePermissions()
  const { getBucketLifecycle, removeBucketLifecycleRule, saveBucketLifecycleRule } = useAdmin()
  const {
    getBucketLifecycleConfiguration,
    deleteBucketLifecycle,
    putBucketLifecycleConfiguration,
    getBucketHourlyLifecycle,
    putBucketHourlyLifecycle,
  } = useBucket()
  const lifecycleContext = React.useMemo(() => ({ bucket: bucketName }), [bucketName])
  const canEditLifecycle = canCapability("bucket.lifecycle.edit", lifecycleContext)

  const [standardRules, setStandardRules] = React.useState<LifecycleRule[]>([])
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState("")
  const [hourlyConfig, setHourlyConfig] = React.useState<HourlyLifecycleConfiguration | null>(null)
  const [hourlyLoading, setHourlyLoading] = React.useState(true)
  const [hourlyLoadError, setHourlyLoadError] = React.useState("")
  const [adminLifecycle, setAdminLifecycle] = React.useState<BucketLifecycleRead>()
  const [mutatingRuleId, setMutatingRuleId] = React.useState<string | null>(null)
  const [newFormOpen, setNewFormOpen] = React.useState(false)
  const requestVersionRef = React.useRef(0)
  const readRequest = React.useRef<AbortController>(undefined)

  const applyAdminLifecycle = React.useCallback(
    (response: BucketLifecycleRead) => {
      setAdminLifecycle(response)
      setStandardRules(response.standardRules)
      setHourlyConfig(response.hourly ?? null)
      const sectionError = (state: (typeof response.sections)["standard"]["state"]) => {
        if (state === "AVAILABLE" || state === "NOT_CONFIGURED") return ""
        return state === "PERMISSION_DENIED"
          ? t("Permission required")
          : t("Unable to load lifecycle rules. Refresh before making changes.")
      }
      setLoadError(sectionError(response.sections.standard.state))
      setHourlyLoadError(sectionError(response.sections.hourly.state))
      setLoading(false)
      setHourlyLoading(false)
    },
    [t],
  )

  const loadData = React.useCallback(
    async (requireV5 = false) => {
      const requestVersion = ++requestVersionRef.current
      readRequest.current?.abort()
      const request = new AbortController()
      readRequest.current = request
      setLoading(true)
      setHourlyLoading(true)
      setAdminLifecycle(undefined)
      const isCurrent = () => requestVersion === requestVersionRef.current

      try {
        const response = await getBucketLifecycle(bucketName, request.signal)
        if (!isCurrent()) return
        if (response) {
          applyAdminLifecycle(response)
          return
        }
        if (requireV5) throw new Error("Lifecycle capability changed")
      } catch {
        if (!isCurrent()) return
        const error = t("Unable to load lifecycle rules. Refresh before making changes.")
        setStandardRules([])
        setHourlyConfig(null)
        setLoadError(error)
        setHourlyLoadError(error)
        setLoading(false)
        setHourlyLoading(false)
        return
      }

      await Promise.all([
        getBucketLifecycleConfiguration(bucketName)
          .then((response) => {
            if (!isCurrent()) return
            setStandardRules(response?.Rules ?? [])
            setLoadError("")
          })
          .catch((error) => {
            if (!isCurrent()) return
            if (isMissingBucketConfiguration(error, "lifecycle")) {
              setStandardRules([])
              setLoadError("")
            } else {
              setLoadError(t("Unable to load lifecycle rules. Refresh before making changes."))
            }
          })
          .finally(() => {
            if (isCurrent()) setLoading(false)
          }),
        getBucketHourlyLifecycle(bucketName)
          .then((config) => {
            if (!isCurrent()) return
            setHourlyConfig(config)
            setHourlyLoadError("")
          })
          .catch((error) => {
            if (!isCurrent()) return
            setHourlyLoadError(
              getHourlyLifecycleError(error) === "forbidden"
                ? t("Permission required")
                : t("Unable to load lifecycle rules. Refresh before making changes."),
            )
          })
          .finally(() => {
            if (isCurrent()) setHourlyLoading(false)
          }),
      ])
    },
    [applyAdminLifecycle, bucketName, getBucketLifecycle, getBucketLifecycleConfiguration, getBucketHourlyLifecycle, t],
  )

  React.useEffect(() => {
    loadData()
    return () => {
      requestVersionRef.current += 1
      readRequest.current?.abort()
    }
  }, [loadData])

  const data = React.useMemo(
    () =>
      [...standardRules, ...(hourlyConfig?.rules ?? []).map(toHourlyLifecycleRow)].sort((a, b) =>
        (a.ID ?? "").localeCompare(b.ID ?? ""),
      ),
    [standardRules, hourlyConfig],
  )
  const hourlyAvailable =
    !hourlyLoading && !hourlyLoadError && !!hourlyConfig && adminLifecycle?.sections.hourly.editable !== false
  const standardAvailable = !loading && !loadError && adminLifecycle?.sections.standard.editable !== false
  const canDeleteRule = React.useCallback(
    (row: LifecycleRule) =>
      canEditLifecycle &&
      mutatingRuleId === null &&
      !newFormOpen &&
      (row.hourlyHours === undefined
        ? standardAvailable &&
          (!adminLifecycle ||
            (Boolean(row.ID || (adminLifecycle.canRemoveRule && row.ruleHandle)) &&
              (row.Status === "Enabled" || row.Status === "Disabled")))
        : hourlyAvailable),
    [adminLifecycle, canEditLifecycle, standardAvailable, hourlyAvailable, mutatingRuleId, newFormOpen],
  )

  const loadMoreTiers = async () => {
    if (!adminLifecycle?.nextTiers || !adminLifecycle.nextTierPageToken) return
    try {
      const page = await adminLifecycle.nextTiers(adminLifecycle.nextTierPageToken)
      setAdminLifecycle((current) =>
        current === adminLifecycle
          ? { ...current, tiers: [...current.tiers, ...page.tiers], nextTierPageToken: page.nextPageToken }
          : current,
      )
    } catch (error) {
      if ((error as { status?: number })?.status === 403) {
        setAdminLifecycle((current) =>
          current === adminLifecycle
            ? {
                ...current,
                sections: { ...current.sections, tiers: { state: "PERMISSION_DENIED" } },
                tiers: [],
                referencedTiers: [],
                nextTierPageToken: undefined,
              }
            : current,
        )
      }
      throw error
    }
  }

  const saveRule = async (body: SaveBucketLifecycleRuleRequest) => {
    if (!adminLifecycle?.canSaveRule)
      throw new Error(t("Unable to load lifecycle rules. Refresh before making changes."))
    const version = requestVersionRef.current
    const result = await saveBucketLifecycleRule(bucketName, body)
    if (version === requestVersionRef.current) applyAdminLifecycle({ ...adminLifecycle, ...result })
  }

  const handleRowDelete = React.useCallback(
    async (row: LifecycleRule) => {
      if (!canDeleteRule(row)) return
      setMutatingRuleId(lifecycleRowKey(row))

      const version = requestVersionRef.current
      const native = adminLifecycle?.canRemoveRule
      try {
        if (native) {
          const section = row.hourlyHours === undefined ? "standard" : "hourly"
          const etag = adminLifecycle.sections[section].etag
          const ruleId = row.ID || row.ruleHandle
          if (!etag || !ruleId) throw new Error(t("Configuration changed. Refresh and try again."))
          const result = await removeBucketLifecycleRule(bucketName, {
            kind: section === "standard" ? "STANDARD" : "HOURLY",
            ruleId,
            etag,
          })
          if (version !== requestVersionRef.current) return
          applyAdminLifecycle({ ...adminLifecycle, ...result })
          message.success(t("Delete Success"))
          return
        }
        if (!(await checkCapability("bucket.lifecycle.edit", { bucket: bucketName })))
          throw new Error(t("Permission required"))
        if (row.hourlyHours !== undefined) {
          if (!hourlyConfig) throw new Error(t("Hourly lifecycle rules unavailable"))
          const remaining = hourlyConfig.rules.filter(({ id }) => id !== row.ID)
          await putBucketHourlyLifecycle(bucketName, hourlyConfig.revision, remaining)
        } else {
          const current = await getBucketLifecycleConfiguration(bucketName)
          const remaining = removeMatchingBucketRule<LifecycleRule>(current?.Rules ?? [], row)
          if (!remaining) throw new Error(t("Configuration changed. Refresh and try again."))

          if (remaining.length === 0) {
            await deleteBucketLifecycle(bucketName)
          } else {
            await putBucketLifecycleConfiguration(bucketName, { Rules: remaining })
          }
        }
        message.success(t("Delete Success"))
        await loadData()
      } catch (error) {
        if (version !== requestVersionRef.current) return
        const rejected = error as Error & { status?: number; reason?: string }
        if (native) {
          const conflict = rejected.status === 409 && rejected.reason === "ETAG_MISMATCH"
          message.error(
            t(
              conflict
                ? "Configuration changed. Refresh and try again."
                : rejected.status === 403
                  ? "Permission required"
                  : "Delete Failed",
            ),
          )
          if (conflict || !rejected.status || rejected.status >= 500) await loadData(true)
          return
        }
        const hourlyError = row.hourlyHours !== undefined ? getHourlyLifecycleError(error) : "failed"
        if (hourlyError === "conflict") {
          message.error(t("Configuration changed. Refresh and try again."))
          await loadData()
        } else if (hourlyError === "unconfirmed") {
          message.error(t("This operation may have taken effect. Refresh its status without submitting it again."))
        } else if (hourlyError === "forbidden") {
          message.error(t("Permission required"))
        } else if (hourlyError === "unavailable" || hourlyError === "unsupported") {
          message.error(t("Hourly lifecycle rules unavailable"))
        } else {
          message.error((error as Error).message || t("Delete Failed"))
        }
      } finally {
        setMutatingRuleId(null)
      }
    },
    [
      adminLifecycle,
      applyAdminLifecycle,
      bucketName,
      canDeleteRule,
      checkCapability,
      deleteBucketLifecycle,
      getBucketLifecycleConfiguration,
      loadData,
      hourlyConfig,
      message,
      putBucketHourlyLifecycle,
      putBucketLifecycleConfiguration,
      removeBucketLifecycleRule,
      t,
    ],
  )

  const confirmDelete = React.useCallback(
    (row: LifecycleRule) => {
      dialog.error({
        title: t("Warning"),
        content: `${t("Are you sure you want to delete this rule?")} ${row.ID ?? t("Unnamed rule")} · ${bucketName}`,
        positiveText: t("Delete Rule"),
        negativeText: t("Cancel"),
        onPositiveClick: () => handleRowDelete(row),
      })
    },
    [bucketName, dialog, t, handleRowDelete],
  )

  const actionValue = React.useCallback(
    (action: LifecycleAction, field: "type" | "version" | "deleteMarker" | "tier" | "timeCycle") => {
      switch (field) {
        case "type":
          return t(action.type)
        case "version":
          return t(action.version)
        case "deleteMarker":
          return action.deleteMarker ? t("On") : t("Off")
        case "tier":
          return action.tier ?? "--"
        default:
          if (action.hours != null) return `${action.hours} ${t("Hours")}`
          return action.days != null
            ? `${action.days} ${t("Days")}`
            : ((action.date instanceof Date ? action.date.toISOString() : action.date) ?? "--")
      }
    },
    [t],
  )

  const columns: ColumnDef<LifecycleRule>[] = React.useMemo(
    () => [
      {
        accessorKey: "ID",
        header: () => t("Rule ID"),
        cell: ({ row }) => <span className="break-all font-medium">{row.original.ID || t("Unnamed rule")}</span>,
      },
      {
        id: "prefix",
        header: () => t("Prefix"),
        accessorFn: (row) => row.Filter?.Prefix || row.Filter?.And?.Prefix || "",
        cell: ({ row }) => (
          <span className="break-all font-mono text-xs">
            {row.original.Filter?.Prefix || row.original.Filter?.And?.Prefix || "--"}
          </span>
        ),
      },
      {
        id: "lifecycle-actions",
        header: () => t("Actions"),
        enableSorting: false,
        cell: ({ row }) => (
          <div className="min-w-64 divide-y">
            {getLifecycleActions(row.original).map((action, index) => (
              <div key={index} className="flex items-start justify-between gap-6 py-3 first:pt-0 last:pb-0">
                <div className="space-y-1">
                  <p className="font-medium">{actionValue(action, "type")}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("Version")}: {actionValue(action, "version")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("Expiration Delete Mark")}: {actionValue(action, "deleteMarker")}
                  </p>
                  {action.tier ? (
                    <p className="text-xs text-muted-foreground">
                      {t("Tier")}: {actionValue(action, "tier")}
                    </p>
                  ) : null}
                </div>
                <div className="shrink-0 text-end">
                  <p className="text-xs text-muted-foreground">{t("Time Cycle")}</p>
                  <p className="mt-1 tabular-nums">{actionValue(action, "timeCycle")}</p>
                </div>
              </div>
            ))}
          </div>
        ),
      },
      {
        id: "status",
        header: () => t("Status"),
        accessorFn: (row) => row.Status ?? "-",
        cell: ({ row }) => (
          <Badge variant={row.original.Status === "Enabled" ? "secondary" : "destructive"}>
            {row.original.Status ?? "-"}
          </Badge>
        ),
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            {canEditLifecycle ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => confirmDelete(row.original)}
                disabled={!canDeleteRule(row.original)}
                aria-label={`${t("Delete Rule")} ${row.original.ID ?? t("Unnamed rule")}`}
              >
                <RiDeleteBin5Line className="size-4" aria-hidden />
                <span>{t("Delete")}</span>
              </Button>
            ) : null}
          </div>
        ),
      },
    ],
    [actionValue, canDeleteRule, canEditLifecycle, confirmDelete, t],
  )

  const { table } = useDataTable<LifecycleRule>({
    data,
    columns,
    getRowId: lifecycleRowKey,
  })

  const actions = (
    <>
      {canEditLifecycle ? (
        <Button
          onClick={() => setNewFormOpen(true)}
          disabled={(!standardAvailable && !hourlyAvailable) || mutatingRuleId !== null}
        >
          <RiAddLine className="size-4" aria-hidden />
          <span>{t("Add Lifecycle Rule")}</span>
        </Button>
      ) : null}
      <Button
        variant="outline"
        onClick={() => loadData()}
        disabled={loading || hourlyLoading || mutatingRuleId !== null}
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
          {hideTitle ? null : <h2 className="text-lg font-medium">{t("Lifecycle")}</h2>}
          <div className="grid w-full gap-2 sm:ms-auto sm:flex sm:w-auto">{actions}</div>
        </div>
      )}

      {loadError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Lifecycle rules unavailable")}</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : null}
      {hourlyLoadError ? (
        <Alert variant="destructive">
          <AlertTitle>{t("Hourly lifecycle rules unavailable")}</AlertTitle>
          <AlertDescription>{hourlyLoadError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="hidden md:block">
        <DataTable
          table={table}
          isLoading={loading || hourlyLoading}
          keepPreviousData
          errorTitle={
            data.length === 0 && (loadError || hourlyLoadError) ? t("Lifecycle rules unavailable") : undefined
          }
          emptyTitle={t("No lifecycle rules")}
          emptyDescription={t("Create lifecycle rules to automate object transitions and expiration.")}
        />
      </div>

      <div className="space-y-3 md:hidden" aria-live="polite">
        {(loading || hourlyLoading) && data.length === 0 ? (
          <div className="border p-4 text-sm text-muted-foreground">{t("Loading")}</div>
        ) : data.length === 0 && !loadError && !hourlyLoadError ? (
          <div className="border p-4">
            <p className="text-sm font-medium">{t("No lifecycle rules")}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {t("Create lifecycle rules to automate object transitions and expiration.")}
            </p>
          </div>
        ) : (
          data.map((rule) => {
            const identity = lifecycleRowKey(rule)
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
                  <div>
                    <dt className="text-xs text-muted-foreground">{t("Prefix")}</dt>
                    <dd className="break-all">{rule.Filter?.Prefix || rule.Filter?.And?.Prefix || "-"}</dd>
                  </div>
                </dl>
                {getLifecycleActions(rule).map((action, index) => (
                  <dl key={index} className="grid grid-cols-2 gap-3 text-sm">
                    {(["type", "version", "deleteMarker", "tier", "timeCycle"] as const).map((field) => (
                      <div key={field}>
                        <dt className="text-xs text-muted-foreground">
                          {t(
                            {
                              type: "Type",
                              version: "Version",
                              deleteMarker: "Expiration Delete Mark",
                              tier: "Tier",
                              timeCycle: "Time Cycle",
                            }[field],
                          )}
                        </dt>
                        <dd className="break-all">{actionValue(action, field)}</dd>
                      </div>
                    ))}
                  </dl>
                ))}
                {canEditLifecycle ? (
                  <Button
                    variant="outline"
                    className="min-h-11 w-full whitespace-normal break-all"
                    onClick={() => confirmDelete(rule)}
                    disabled={!canDeleteRule(rule)}
                  >
                    <RiDeleteBin5Line className="size-4" aria-hidden />
                    {`${t("Delete Rule")}: ${rule.ID ?? t("Unnamed rule")}`}
                  </Button>
                ) : null}
              </article>
            )
          })
        )}
      </div>

      <LifecycleNewForm
        open={newFormOpen}
        onOpenChange={setNewFormOpen}
        bucketName={bucketName}
        standardAvailable={standardAvailable}
        hourlyConfig={hourlyAvailable ? hourlyConfig : null}
        adminLifecycle={adminLifecycle}
        loadMoreTiers={adminLifecycle?.nextTiers && adminLifecycle.nextTierPageToken ? loadMoreTiers : undefined}
        saveRule={adminLifecycle?.canSaveRule ? saveRule : undefined}
        onSuccess={() => loadData(adminLifecycle?.canSaveRule)}
      />
    </div>
  )
}
