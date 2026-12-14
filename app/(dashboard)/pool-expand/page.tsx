"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import Link from "next/link"
import { useCallback, useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiAlertLine, RiArrowRightLine, RiRefreshLine } from "@remixicon/react"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import { PoolMaintenancePanel } from "@/components/pools/maintenance-panel"
import { PoolsOverviewCard } from "@/components/pools/overview"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Progress } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { usePermissions } from "@/hooks/use-permissions"
import { usePoolOperations } from "@/hooks/use-pool-operations"
import {
  findPoolGeometry,
  formatPoolStripeGeometry,
  type PoolGeometrySummary,
  type PoolSummary,
  type PoolsOverview,
} from "@/lib/pool-operations"

function formatPoolLifecycleStatus(status: string, t: (key: string) => string) {
  switch (status.trim().toLowerCase()) {
    case "active":
      return t("Active")
    case "decommissioning":
      return t("Decommissioning")
    case "decommissioned":
      return t("Decommissioned")
    case "blocked":
      return t("Blocked")
    default:
      return status || t("Unknown")
  }
}

export default function PoolExpandPage() {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const { canAccessPath } = usePermissions()
  const { getPoolsOverview, getMaintenanceStatus } = usePoolOperations()

  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [dataReady, setDataReady] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activePoolGeometries, setActivePoolGeometries] = useState<PoolGeometrySummary[]>([])
  const [overview, setOverview] = useState<PoolsOverview>({
    pools: [] as PoolSummary[],
    totalCapacity: 0,
    totalUsedCapacity: 0,
    totalAvailableCapacity: 0,
    poolCount: 0,
    supportState: "unsupported",
  })

  const requestVersionRef = useRef(0)
  const mountedRef = useRef(true)
  const tRef = useRef(t)

  useEffect(() => {
    tRef.current = t
  }, [t])

  const loadData = useCallback(
    async (showSpinner = true) => {
      const requestId = ++requestVersionRef.current
      if (showSpinner) setLoading(true)
      else setRefreshing(true)
      setError(null)
      try {
        const [overviewResult, maintenanceResult] = await Promise.allSettled([
          getPoolsOverview(),
          getMaintenanceStatus(),
        ])
        if (!mountedRef.current || requestId !== requestVersionRef.current) return
        if (overviewResult.status === "rejected") {
          throw overviewResult.reason
        }
        setOverview(overviewResult.value)
        if (maintenanceResult.status === "fulfilled") {
          setActivePoolGeometries(maintenanceResult.value.activePools)
        }
        setDataReady(true)
      } catch (loadError) {
        if (!mountedRef.current || requestId !== requestVersionRef.current) return
        setError(loadError instanceof Error ? loadError.message : tRef.current("Load Failed"))
        setDataReady(false)
      } finally {
        if (mountedRef.current && requestId === requestVersionRef.current) {
          if (showSpinner) setLoading(false)
          else setRefreshing(false)
        }
      }
    },
    [getMaintenanceStatus, getPoolsOverview],
  )

  useEffect(() => {
    mountedRef.current = true
    void loadData()
    return () => {
      mountedRef.current = false
      requestVersionRef.current += 1
    }
  }, [loadData])

  return (
    <Page>
      <PageHeader
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {canAccessPath("/rebalance") ? (
              <Link href="/rebalance" className={buttonVariants({ variant: "outline" })}>
                <span>{t("Rebalance")}</span>
                <RiArrowRightLine className="size-4" aria-hidden="true" />
              </Link>
            ) : null}
            <Button variant="outline" onClick={() => void loadData(false)} disabled={loading || refreshing}>
              <RiRefreshLine className={refreshing ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />
              <span>{t("Refresh")}</span>
            </Button>
          </div>
        }
      >
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold">{t("Pool Expansion")}</h1>
            <Badge variant="outline">{t("Beta")}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {t(
              "Expand cluster storage capacity with zero-downtime maintenance lock, preflight verification, and live configuration hot-reload.",
            )}
          </p>
        </div>
      </PageHeader>

      <div className="space-y-6">
        {error ? (
          <Alert variant="destructive">
            <RiAlertLine className="size-4" aria-hidden="true" />
            <AlertTitle>{t("Load Failed")}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {loading && !dataReady ? (
          <div className="flex items-center justify-center py-12">
            <Spinner className="size-6 text-muted-foreground" />
          </div>
        ) : (
          <>
            {dataReady ? (
              <PoolsOverviewCard overview={overview} operationLabel={t("Pool Expansion")} allowSinglePool />
            ) : null}

            <PoolMaintenancePanel mode="expand" onReloadCompleted={() => void loadData(false)} />

            {dataReady ? (
              <Card>
                <CardHeader>
                  <CardTitle>{t("Active Storage Pools")}</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="space-y-3 md:hidden">
                    {overview.pools.length === 0 ? (
                      <p className="py-6 text-center text-sm text-muted-foreground">{t("No Data")}</p>
                    ) : (
                      overview.pools.map((pool) => {
                        const geometry = findPoolGeometry(pool, activePoolGeometries)
                        return (
                          <div key={pool.id} className="space-y-2 rounded-lg border p-3">
                            <div className="flex items-start justify-between gap-2">
                              <span className="break-all text-sm font-medium">{pool.name}</span>
                              <Badge variant="secondary">{formatPoolLifecycleStatus(pool.status, t)}</Badge>
                            </div>
                            <div className="text-xs tabular-nums text-muted-foreground">
                              {t("Erasure Stripe Geometry")}: {formatPoolStripeGeometry(geometry)}
                            </div>
                            <div className="flex items-center justify-between text-xs text-muted-foreground">
                              <span>
                                {t("Total Capacity")}: {formatBytes(pool.total)}
                              </span>
                              <span>
                                {t("Available")}: {formatBytes(pool.available)}
                              </span>
                            </div>
                            <Progress value={pool.usagePercent} aria-label={`${pool.name} ${t("Usage")}`} />
                          </div>
                        )
                      })
                    )}
                  </div>

                  <div className="hidden md:block">
                    <Table>
                      <TableCaption className="sr-only">{t("Active cluster storage pools")}</TableCaption>
                      <TableHeader>
                        <TableRow>
                          <TableHead scope="col">{t("Pool")}</TableHead>
                          <TableHead scope="col">{t("Status")}</TableHead>
                          <TableHead scope="col">{t("Erasure Stripe Geometry")}</TableHead>
                          <TableHead scope="col">{t("Total Capacity")}</TableHead>
                          <TableHead scope="col">{t("Usage")}</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {overview.pools.length === 0 ? (
                          <TableRow>
                            <TableCell colSpan={5} className="text-center text-muted-foreground">
                              {t("No Data")}
                            </TableCell>
                          </TableRow>
                        ) : (
                          overview.pools.map((pool) => {
                            const geometry = findPoolGeometry(pool, activePoolGeometries)
                            return (
                              <TableRow key={pool.id}>
                                <TableHead scope="row" className="max-w-[30rem] whitespace-normal">
                                  <span className="break-all font-medium">{pool.name}</span>
                                </TableHead>
                                <TableCell>
                                  <Badge variant="secondary">{formatPoolLifecycleStatus(pool.status, t)}</Badge>
                                </TableCell>
                                <TableCell className="tabular-nums text-xs">
                                  {formatPoolStripeGeometry(geometry)}
                                </TableCell>
                                <TableCell>
                                  <p className="tabular-nums">{formatBytes(pool.total)}</p>
                                  <p className="text-xs text-muted-foreground">
                                    {t("Available")}: {formatBytes(pool.available)}
                                  </p>
                                </TableCell>
                                <TableCell>
                                  <div className="flex min-w-32 items-center gap-3">
                                    <Progress
                                      value={pool.usagePercent}
                                      className="w-28"
                                      aria-label={`${pool.name} ${t("Usage")}`}
                                    />
                                    <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                                      {Math.round(pool.usagePercent)}%
                                    </span>
                                  </div>
                                </TableCell>
                              </TableRow>
                            )
                          })
                        )}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            ) : null}
          </>
        )}
      </div>
    </Page>
  )
}
