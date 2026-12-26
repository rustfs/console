"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useAdminOptional } from "@/contexts/api-context"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import * as React from "react"
import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiRefreshLine, RiKey2Line, RiDeleteBin5Line, RiPlayCircleLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { SearchInput } from "@/components/search-input"
import { DataTable } from "@/components/data-table/data-table"
import { CursorPagination } from "@/components/data-table/cursor-pagination"
import { useDataTable } from "@/hooks/use-data-table"
import { useDirectoryPage } from "@/hooks/use-directory-page"
import { useTiers, type TierRow, type TierConfig, type ManualTransitionJobResponse } from "@/hooks/use-tiers"
import { TiersNewForm } from "@/components/tiers/new-form"
import { TiersChangeKey } from "@/components/tiers/change-key"
import { TierDeletionDialog } from "@/components/tiers/deletion-dialog"
import {
  canRetryTierDeletion,
  isTierDeletionBlocked,
  parseTierDeletionCheck,
  type TierDeletionCheck,
} from "@/lib/tier-deletion"
import { findTierStatsEntry, type TierStatsSnapshot } from "@/lib/tier-stats"
import { formatInteger } from "@/lib/functions"
import { TiersTransitionJob } from "@/components/tiers/transition-job"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { TIER_PROVIDERS } from "@/lib/tier-config"
import { tierChangeMessage, type TierEditor, type TierDeletionConfirmation } from "@/lib/admin-tier-changes"
import type { DirectoryQuery } from "@/lib/admin-directory"
import type { ColumnDef } from "@tanstack/react-table"

function getConfig(row: TierRow): TierConfig | undefined {
  if (row.summary) return row.summary
  switch (row.type) {
    case "wasabi":
      return row.wasabi
    case "rustfs":
      return row.rustfs
    case "minio":
      return row.minio
    case "s3":
      return row.s3
    case "aliyun":
      return row.aliyun
    case "tencent":
      return row.tencent
    case "huaweicloud":
      return row.huaweicloud
    case "azure":
      return row.azure
    case "gcs":
      return row.gcs
    case "r2":
      return row.r2
    default:
      return undefined
  }
}

export default function TiersPage() {
  const { canAction, hasFetchedPolicy } = usePermissions()
  useActionChecks([{ action: "admin:ListTier" }, { action: "admin:SetTier" }])
  // Initial account policy loading can invalidate earlier action decisions.
  const canRead = hasFetchedPolicy && canAction("admin:ListTier")
  const canManageAction = hasFetchedPolicy && canAction("admin:SetTier")
  return (
    <TierWorkspace
      key={JSON.stringify([canRead, canManageAction])}
      canRead={canRead}
      canManageAction={canManageAction}
    />
  )
}

function TierWorkspace({ canRead, canManageAction }: { canRead: boolean; canManageAction: boolean }) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const dialog = useDialog()
  const adminClient = useAdminOptional()
  const { listTiers, getTierStats, prepareTierUpdate, removeTiers, checkTierDeletion } = useTiers()
  const { checkAction } = usePermissions()
  const [search, setSearch] = useState("")
  const [recent, setRecent] = useState<ManualTransitionJobResponse[]>([])
  const [lookup, setLookup] = useState<string>()
  const requestRef = useRef(0)

  const readPage = useCallback(
    (query: DirectoryQuery, request: AbortSignal) =>
      adminClient?.listTiersWithStats(query, request) ?? Promise.resolve(undefined),
    [adminClient],
  )
  const page = useDirectoryPage(readPage, { enabled: canRead, search })
  const [legacyData, setData] = useState<TierRow[]>([])
  const [legacyStats, setTierStats] = useState<TierStatsSnapshot | null>(null)
  const [legacyStatsError, setStatsError] = useState(false)
  const [legacyLoading, setLoading] = useState(true)
  const [legacyLoadError, setLoadError] = useState(false)
  const data = page.legacy ? legacyData : page.rows
  const tierStats = page.legacy ? legacyStats : (page.metadata ?? null)
  const statsError = page.legacy && legacyStatsError
  const loading = page.legacy ? legacyLoading : page.pending
  const loadError = page.legacy ? legacyLoadError : page.error
  const [newFormOpen, setNewFormOpen] = useState(false)
  const [editor, setEditor] = useState<TierEditor | null>(null)
  const preparingEditor = useRef(false)
  const [transitionJobOpen, setTransitionJobOpen] = useState(false)
  const [selectedTierName, setSelectedTierName] = useState("")

  const [diagnosis, setDiagnosis] = useState<{
    name: string
    etag?: string
    confirmation?: TierDeletionConfirmation
    error: string
    initial?: TierDeletionCheck | null
  } | null>(null)
  const deletionTrigger = useRef<HTMLButtonElement | null>(null)
  const deletionTarget = useRef("")
  const deleting = useRef(false)
  const mounted = useRef(false)

  useEffect(() => {
    if (!diagnosis && deletionTarget.current) deletionTrigger.current?.focus({ preventScroll: true })
  }, [diagnosis])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const loadLegacy = useCallback(async () => {
    if (!canRead) return
    const request = ++requestRef.current
    setLoading(true)
    setLoadError(false)
    setStatsError(false)
    try {
      const [tiersResult, statsResult] = await Promise.allSettled([
        listTiers({ suppress403Redirect: true }),
        getTierStats(),
      ])
      if (!mounted.current || request !== requestRef.current) return

      if (tiersResult.status === "rejected" || !Array.isArray(tiersResult.value)) {
        setData([])
        setLoadError(true)
        setTierStats(null)
        return
      }

      // Only a negotiated ListTiers snapshot can supply a v5 write precondition.
      setData(tiersResult.value.map((row) => ({ ...row, etag: undefined })))

      const stats = statsResult.status === "fulfilled" ? statsResult.value : null
      setTierStats(stats)
      setStatsError(!stats)
    } finally {
      if (mounted.current && request === requestRef.current) setLoading(false)
    }
  }, [canRead, listTiers, getTierStats])

  const invalidateLegacyReads = useCallback(() => {
    requestRef.current++
  }, [])

  useEffect(() => {
    if (!page.legacy) return
    void loadLegacy()
    return invalidateLegacyReads
  }, [invalidateLegacyReads, loadLegacy, page.legacy])

  const loadTiers = page.legacy ? loadLegacy : page.refresh

  const changeKey = useCallback(
    async (row: TierRow) => {
      const name = getConfig(row)?.name
      if (!name || !canManageAction || preparingEditor.current) return
      preparingEditor.current = true
      try {
        const selected = await prepareTierUpdate(name, row.type, row.etag)
        if (mounted.current) setEditor(selected)
      } catch (error) {
        if (mounted.current) message.error(tierChangeMessage(error, "Update Failed", t))
      } finally {
        preparingEditor.current = false
      }
    },
    [canManageAction, prepareTierUpdate, message, t],
  )

  const deleteTier = useCallback(
    async (row: TierRow) => {
      if (deleting.current) return
      deleting.current = true
      const name = getConfig(row)?.name || ""
      try {
        if (!name || !(await checkAction("admin:ListTier"))) throw new Error(t("Access Denied"))
        const initial = parseTierDeletionCheck(await checkTierDeletion(name), name)
        if (!mounted.current) return
        if (!canRetryTierDeletion(initial)) {
          setDiagnosis({ name, etag: row.etag, error: "", initial })
          return
        }
        if (!(await checkAction("admin:SetTier"))) throw new Error(t("Access Denied"))
        if (!mounted.current) return
        const confirmation = await removeTiers(name, row.etag)
        if (!mounted.current) return
        if (confirmation) {
          setDiagnosis({ name, etag: row.etag, error: "", confirmation })
          return
        }
        message.success(t("Delete Success"))
        void loadTiers()
      } catch (error) {
        if (!mounted.current) return
        const errorText = tierChangeMessage(error, "Delete Failed", t)
        message.error(errorText)
        if (isTierDeletionBlocked(error)) setDiagnosis({ name, etag: row.etag, error: errorText })
      } finally {
        deleting.current = false
      }
    },
    [checkAction, checkTierDeletion, removeTiers, message, t, loadTiers],
  )

  const confirmDelete = useCallback(
    (row: TierRow) => {
      if (!canManageAction) return
      dialog.error({
        title: t("Warning"),
        content: `${getConfig(row)?.name}: ${t("Are you sure you want to delete this tier?")}`,
        positiveText: t("Confirm"),
        negativeText: t("Cancel"),
        onPositiveClick: async () => {
          await deleteTier(row)
        },
      })
    },
    [canManageAction, dialog, t, deleteTier],
  )

  const columns: ColumnDef<TierRow>[] = useMemo(
    () => [
      {
        id: "name",
        header: () => t("Name"),
        accessorFn: (row) => getConfig(row)?.name || "-",
        cell: ({ row }) => <span className="font-medium">{getConfig(row.original)?.name || "-"}</span>,
      },
      {
        header: () => t("Tier Type"),
        accessorKey: "type",
        cell: ({ row }) => {
          const provider = TIER_PROVIDERS.find((item) => item.value === row.original.type)
          return (
            <span className={provider ? undefined : "capitalize"}>
              {provider ? t(provider.labelKey) : row.original.type || "-"}
            </span>
          )
        },
      },
      {
        id: "endpoint",
        header: () => t("Endpoint"),
        accessorFn: (row) => getConfig(row)?.endpoint || "-",
      },
      {
        id: "bucket",
        header: () => t("Bucket"),
        accessorFn: (row) => getConfig(row)?.bucket || "-",
      },
      {
        id: "prefix",
        header: () => t("Prefix"),
        accessorFn: (row) => getConfig(row)?.prefix || "-",
      },
      {
        id: "region",
        header: () => t("Region"),
        accessorFn: (row) => getConfig(row)?.region || "-",
      },
      {
        id: "storedInventory",
        header: () => t("Stored Inventory"),
        enableSorting: false,
        cell: ({ row }) => {
          if (statsError || tierStats?.inventory.status === "unavailable") {
            return <span className="text-muted-foreground">{t("Unavailable")}</span>
          }
          if (!tierStats) {
            return <span className="text-muted-foreground">-</span>
          }
          const entry = findTierStatsEntry(tierStats, getConfig(row.original)?.name)
          if (tierStats.inventory.status === "unknown" && !entry?.inventory) {
            return <span className="text-muted-foreground">—</span>
          }
          if (tierStats.inventory.status === "not-accounted" || !entry?.inventory) {
            return <span className="text-muted-foreground">{t("Not accounted")}</span>
          }
          return (
            <div className="space-y-0.5">
              <div className="font-medium tabular-nums">
                {entry.inventory.totalSize === undefined ? "—" : formatBytes(entry.inventory.totalSize)}
              </div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {entry.inventory.numObjects === undefined ? "—" : formatInteger(entry.inventory.numObjects)}{" "}
                {t("Objects")} ·{" "}
                {entry.inventory.numVersions === undefined ? "—" : formatInteger(entry.inventory.numVersions)}{" "}
                {t("Versions")}
              </div>
            </div>
          )
        },
      },
      {
        id: "transitionsLast24h",
        header: () => t("24h Transitions"),
        enableSorting: false,
        cell: ({ row }) => {
          if (statsError) {
            return <span className="text-muted-foreground">{t("Unavailable")}</span>
          }
          const entry = findTierStatsEntry(tierStats, getConfig(row.original)?.name)
          if (!entry?.transitionsLast24h) {
            return <span className="text-muted-foreground">-</span>
          }
          const isPartial = tierStats?.activity?.status === "partial"
          return (
            <div className="space-y-0.5">
              <div className="font-medium tabular-nums">{formatBytes(entry.transitionsLast24h.totalSize)}</div>
              <div className="text-xs text-muted-foreground tabular-nums">
                {formatInteger(entry.transitionsLast24h.numObjects)} {t("Objects")}
                {isPartial ? ` · ${t("Partial")}` : ""}
              </div>
            </div>
          )
        },
      },
      {
        id: "actions",
        header: () => t("Actions"),
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!canManageAction || !getConfig(row.original)?.name}
              onClick={() => void changeKey(row.original)}
            >
              <RiKey2Line className="size-4" aria-hidden />
              <span>{t("Update Key")}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!canManageAction || !getConfig(row.original)?.name}
              onClick={() => {
                const cfg = getConfig(row.original)
                setSelectedTierName(cfg?.name || "")
                setLookup(undefined)
                setTransitionJobOpen(true)
              }}
            >
              <RiPlayCircleLine className="size-4" aria-hidden />
              <span>{t("Manual Transition")}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!getConfig(row.original)?.name}
              onClick={(event) => {
                const name = getConfig(row.original)?.name
                if (!name) return
                deletionTarget.current = name
                deletionTrigger.current = event.currentTarget
                setDiagnosis({ name, etag: row.original.etag, error: "" })
              }}
            >
              {t("Tier deletion check")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={!canManageAction || !getConfig(row.original)?.name}
              ref={(element) => {
                if (getConfig(row.original)?.name === deletionTarget.current) deletionTrigger.current = element
              }}
              onClick={(event) => {
                deletionTarget.current = getConfig(row.original)?.name || ""
                deletionTrigger.current = event.currentTarget
                confirmDelete(row.original)
              }}
            >
              <RiDeleteBin5Line className="size-4" aria-hidden />
              <span>{t("Delete")}</span>
            </Button>
          </div>
        ),
      },
    ],
    [formatBytes, canManageAction, t, changeKey, confirmDelete, statsError, tierStats],
  )

  const statsNotices = useMemo(() => {
    if (loading || loadError || data.length === 0) return []
    const notices: string[] = []
    if (statsError) {
      notices.push(t("Failed to load tier usage statistics. Tier configurations remain available."))
      return notices
    }
    if (tierStats && tierStats.inventory.status !== "accounted" && tierStats.inventory.status !== "unknown") {
      notices.push(t("Tier inventory is not yet accounted in the usage snapshot."))
    }
    if (tierStats?.activity?.status === "partial") {
      notices.push(
        t("Last 24h transitions are partial ({reporting}/{expected} nodes reporting).", {
          reporting: tierStats.activity.nodesReporting,
          expected: tierStats.activity.nodesExpected,
        }),
      )
    }
    return notices
  }, [loading, loadError, data.length, statsError, tierStats, t])

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term || !page.legacy) return data
    return data.filter((row) => {
      const cfg = getConfig(row)
      return [cfg?.name, cfg?.bucket, row.type].some((value) => value?.toLowerCase().includes(term))
    })
  }, [data, page.legacy, search])
  const { table } = useDataTable<TierRow>({
    data: visible,
    columns: page.server ? columns.map((column) => ({ ...column, enableSorting: false })) : columns,
    manualPagination: page.server,
    manualSorting: page.server,
    getRowId: (row) => `${row.type}-${getConfig(row)?.name}`,
  })

  const openJob = (jobId?: string) => {
    setSelectedTierName("")
    setLookup(jobId)
    setTransitionJobOpen(true)
  }

  return (
    <Page>
      <PageHeader
        count={canRead && !page.previous && !page.next && !loading && !loadError ? data.length : undefined}
        actions={
          <>
            {canManageAction && (
              <>
                <Button variant="outline" onClick={() => openJob("")}>
                  {t("Find transition job")}
                </Button>
                <Button variant="outline" onClick={() => openJob()}>
                  <RiPlayCircleLine aria-hidden />
                  {t("Manual Transition")}
                </Button>
              </>
            )}
            <Button onClick={() => setNewFormOpen(true)} disabled={!canManageAction}>
              <RiAddLine className="size-4" aria-hidden />
              <span>{t("Add Tier")}</span>
            </Button>
            {canRead && (
              <Button variant="outline" onClick={loadTiers} disabled={loading}>
                <RiRefreshLine className="size-4" aria-hidden />
                <span>{t("Refresh")}</span>
              </Button>
            )}
          </>
        }
      >
        <h1 className="text-2xl font-bold">{t("Tiers")}</h1>
      </PageHeader>

      {statsNotices.length > 0 ? (
        <Alert role="status" className="mb-4">
          <AlertTitle>{statsError ? t("Tier statistics unavailable") : t("Stored Inventory")}</AlertTitle>
          <AlertDescription>
            <div className="space-y-1">
              {statsNotices.map((notice) => (
                <p key={notice}>{notice}</p>
              ))}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {canRead ? (
        <DataTable
          toolbar={
            <SearchInput
              className="w-full sm:w-80"
              value={search}
              onChange={setSearch}
              clearable
              placeholder={t("Search tiers or destination buckets")}
              aria-label={t("Search tiers or destination buckets")}
            />
          }
          keepPreviousData
          caption={t("Tiers")}
          errorTitle={loadError ? t("Failed to get data") : undefined}
          onRetry={() => void loadTiers()}
          table={table}
          isLoading={loading}
          emptyTitle={search.trim() ? t("No results found") : t("No Tiers")}
          emptyDescription={
            search.trim() || !canManageAction ? undefined : t("Add tiers to configure remote storage destinations.")
          }
        />
      ) : (
        <p className="border p-4 text-sm text-muted-foreground" role="status">
          {t("You do not have permission to list tiers.")}
        </p>
      )}
      {page.server && <CursorPagination {...page} />}
      {canManageAction && recent.length > 0 && (
        <section className="space-y-2 border p-4">
          <h2 className="text-base font-semibold">{t("Recent transition jobs")}</h2>
          {recent.map((job) => (
            <Button
              key={job.job_id}
              variant="ghost"
              className="flex h-auto min-h-8 w-full justify-start py-1 text-left font-mono whitespace-normal wrap-anywhere"
              onClick={() => openJob(job.job_id)}
            >
              {job.job_id} · {job.status || job.state || t("Unknown")}
            </Button>
          ))}
        </section>
      )}

      {diagnosis ? (
        <TierDeletionDialog
          key={diagnosis.name}
          tierName={diagnosis.name}
          etag={diagnosis.etag}
          initialConfirmation={diagnosis.confirmation}
          originalError={diagnosis.error}
          initialCheck={diagnosis.initial}
          onClose={() => setDiagnosis(null)}
          onDeleted={loadTiers}
        />
      ) : null}
      <TiersNewForm open={newFormOpen} onOpenChange={setNewFormOpen} onSuccess={loadTiers} />
      {editor && <TiersChangeKey editor={editor} onClose={() => setEditor(null)} onSuccess={loadTiers} />}
      {canManageAction && (
        <TiersTransitionJob
          open={transitionJobOpen}
          onOpenChange={setTransitionJobOpen}
          tierName={selectedTierName}
          tiers={data.flatMap((row) => {
            const name = getConfig(row)?.name
            return name ? [name] : []
          })}
          lookupOnly={lookup !== undefined}
          initialJobId={lookup}
          onReport={(job) => setRecent((previous) => [job, ...previous.filter((item) => item.job_id !== job.job_id)])}
        />
      )}
    </Page>
  )
}
