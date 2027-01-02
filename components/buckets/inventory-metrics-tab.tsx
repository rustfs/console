"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiDeleteBin5Line, RiRefreshLine } from "@remixicon/react"
import type {
  InventoryConfiguration,
  InventoryFormat,
  InventoryFrequency,
  MetricsConfiguration,
} from "@aws-sdk/client-s3"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { useMessage } from "@/lib/feedback/message"
import { useS3ExpressActions } from "@/hooks/use-s3-express"

interface BucketInventoryMetricsTabProps {
  bucketName: string
  isDirectoryBucket?: boolean
}

export function BucketInventoryMetricsTab({ bucketName, isDirectoryBucket = true }: BucketInventoryMetricsTabProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const expressActions = useS3ExpressActions()

  const [inventories, setInventories] = React.useState<InventoryConfiguration[]>([])
  const [metrics, setMetrics] = React.useState<MetricsConfiguration[]>([])
  const [loading, setLoading] = React.useState(true)
  const [inventoryError, setInventoryError] = React.useState("")
  const [metricsError, setMetricsError] = React.useState("")
  const [mutating, setMutating] = React.useState(false)

  // Add Inventory Dialog state
  const [invOpen, setInvOpen] = React.useState(false)
  const [invId, setInvId] = React.useState("")
  const [invDestBucket, setInvDestBucket] = React.useState("")
  const [invDestPrefix, setInvDestPrefix] = React.useState("")
  const [invFilterPrefix, setInvFilterPrefix] = React.useState("")
  const [invFrequency, setInvFrequency] = React.useState<InventoryFrequency>("Daily")
  const [invFormat, setInvFormat] = React.useState<InventoryFormat>("CSV")
  const [invFormError, setInvFormError] = React.useState("")

  // Add Metrics Dialog state
  const [metOpen, setMetOpen] = React.useState(false)
  const [metId, setMetId] = React.useState("")
  const [metFilterType, setMetFilterType] = React.useState<"all" | "prefix" | "accessPointArn">("all")
  const [metFilterValue, setMetFilterValue] = React.useState("")
  const [metFormError, setMetFormError] = React.useState("")

  const requestIdRef = React.useRef(0)

  const loadData = React.useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setInventoryError("")
    setMetricsError("")
    const [invRes, metRes] = await Promise.allSettled([
      expressActions.listInventoryConfigurations(bucketName),
      expressActions.listMetricsConfigurations(bucketName),
    ])
    if (requestId !== requestIdRef.current) return

    if (invRes.status === "fulfilled") {
      setInventories(invRes.value)
    } else {
      setInventories([])
      setInventoryError(
        invRes.reason instanceof Error && invRes.reason.message
          ? invRes.reason.message
          : t("Unable to load inventory configurations."),
      )
    }

    if (metRes.status === "fulfilled") {
      setMetrics(metRes.value)
    } else {
      setMetrics([])
      setMetricsError(
        metRes.reason instanceof Error && metRes.reason.message
          ? metRes.reason.message
          : t("Unable to load metrics configurations."),
      )
    }
    setLoading(false)
  }, [bucketName, expressActions, t])

  React.useEffect(() => {
    void loadData()
    return () => {
      requestIdRef.current += 1
    }
  }, [loadData])

  const handleSaveInventory = async () => {
    if (mutating) return
    const id = invId.trim()
    const destBucket = invDestBucket.trim()
    if (!id) {
      setInvFormError(t("Configuration ID is required"))
      return
    }
    if (!destBucket) {
      setInvFormError(t("Destination bucket ARN is required"))
      return
    }
    setInvFormError("")
    setMutating(true)
    try {
      const normalizedBucketArn = destBucket.startsWith("arn:") ? destBucket : `arn:aws:s3:::${destBucket}`
      await expressActions.putInventoryConfiguration(bucketName, {
        Id: id,
        IsEnabled: true,
        IncludedObjectVersions: isDirectoryBucket ? "Current" : "All",
        Schedule: { Frequency: invFrequency },
        Destination: {
          S3BucketDestination: {
            Bucket: normalizedBucketArn,
            Format: invFormat,
            ...(invDestPrefix.trim() ? { Prefix: invDestPrefix.trim() } : {}),
          },
        },
        ...(invFilterPrefix.trim() ? { Filter: { Prefix: invFilterPrefix.trim() } } : {}),
      })
      message.success(t("Create Success"))
      setInvOpen(false)
      setInvId("")
      setInvDestBucket("")
      setInvDestPrefix("")
      setInvFilterPrefix("")
      await loadData()
    } catch (error) {
      const msg = error instanceof Error ? error.message : t("Create Failed")
      setInvFormError(msg)
      message.error(msg)
    } finally {
      setMutating(false)
    }
  }

  const handleDeleteInventory = async (id: string) => {
    if (mutating) return
    setMutating(true)
    try {
      await expressActions.deleteInventoryConfiguration(bucketName, id)
      message.success(t("Delete Success"))
      await loadData()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("Delete Failed"))
    } finally {
      setMutating(false)
    }
  }

  const handleSaveMetrics = async () => {
    if (mutating) return
    const id = metId.trim()
    if (!id) {
      setMetFormError(t("Configuration ID is required"))
      return
    }
    if (metFilterType !== "all" && !metFilterValue.trim()) {
      setMetFormError(t("Please enter a filter value"))
      return
    }
    setMetFormError("")
    setMutating(true)
    try {
      const config: MetricsConfiguration = {
        Id: id,
        ...(metFilterType === "prefix"
          ? { Filter: { Prefix: metFilterValue.trim() } }
          : metFilterType === "accessPointArn"
            ? { Filter: { AccessPointArn: metFilterValue.trim() } }
            : {}),
      }
      await expressActions.putMetricsConfiguration(bucketName, config)
      message.success(t("Create Success"))
      setMetOpen(false)
      setMetId("")
      setMetFilterType("all")
      setMetFilterValue("")
      await loadData()
    } catch (error) {
      const msg = error instanceof Error ? error.message : t("Create Failed")
      setMetFormError(msg)
      message.error(msg)
    } finally {
      setMutating(false)
    }
  }

  const handleDeleteMetrics = async (id: string) => {
    if (mutating) return
    setMutating(true)
    try {
      await expressActions.deleteMetricsConfiguration(bucketName, id)
      message.success(t("Delete Success"))
      await loadData()
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("Delete Failed"))
    } finally {
      setMutating(false)
    }
  }

  return (
    <div className="space-y-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {t("Configure periodic inventory reports and request metrics filters for this bucket.")}
        </p>
        <Button variant="outline" size="sm" onClick={() => void loadData()} disabled={loading || mutating}>
          <RiRefreshLine className="size-4" aria-hidden />
          {t("Refresh")}
        </Button>
      </div>

      {/* Inventory Configurations */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{t("Bucket Inventory")}</h3>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setInvFormError("")
              setInvOpen(true)
            }}
            disabled={mutating}
          >
            <RiAddLine className="size-4" aria-hidden />
            {t("Add Inventory Configuration")}
          </Button>
        </div>

        {inventoryError ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>{t("Configuration unavailable")}</AlertTitle>
            <AlertDescription>{inventoryError}</AlertDescription>
          </Alert>
        ) : loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            <span>{t("Loading")}</span>
          </div>
        ) : inventories.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("No inventory configurations")}</p>
        ) : (
          <ul className="divide-y border-t">
            {inventories.map((cfg) => (
              <li key={cfg.Id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono font-medium">
                      <bdi dir="ltr">{cfg.Id}</bdi>
                    </span>
                    <Badge variant={cfg.IsEnabled ? "secondary" : "outline"}>
                      {cfg.IsEnabled ? t("Enabled") : t("Disabled")}
                    </Badge>
                    {cfg.Schedule?.Frequency ? <Badge variant="outline">{t(cfg.Schedule.Frequency)}</Badge> : null}
                    {cfg.Destination?.S3BucketDestination?.Format ? (
                      <Badge variant="outline">{cfg.Destination.S3BucketDestination.Format}</Badge>
                    ) : null}
                  </div>
                  <p className="break-all text-xs text-muted-foreground">
                    {t("Destination")}:{" "}
                    <code className="font-mono">
                      <bdi dir="ltr">{cfg.Destination?.S3BucketDestination?.Bucket ?? "-"}</bdi>
                    </code>
                    {cfg.Filter?.Prefix ? ` · ${t("Prefix")}: ${cfg.Filter.Prefix}` : ""}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="text-destructive"
                  disabled={mutating || !cfg.Id}
                  onClick={() => cfg.Id && void handleDeleteInventory(cfg.Id)}
                >
                  <RiDeleteBin5Line className="size-4" aria-hidden />
                  {t("Delete")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Metrics Configurations */}
      <div className="space-y-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{t("Bucket Metrics")}</h3>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setMetFormError("")
              setMetOpen(true)
            }}
            disabled={mutating}
          >
            <RiAddLine className="size-4" aria-hidden />
            {t("Add Metrics Configuration")}
          </Button>
        </div>

        {metricsError ? (
          <Alert variant="destructive" role="alert">
            <AlertTitle>{t("Configuration unavailable")}</AlertTitle>
            <AlertDescription>{metricsError}</AlertDescription>
          </Alert>
        ) : loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="size-4" />
            <span>{t("Loading")}</span>
          </div>
        ) : metrics.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("No metrics configurations")}</p>
        ) : (
          <ul className="divide-y border-t">
            {metrics.map((cfg) => {
              const filter = cfg.Filter as { Prefix?: string; AccessPointArn?: string } | undefined
              const filterSummary = filter?.Prefix
                ? `${t("Prefix")}: ${filter.Prefix}`
                : filter?.AccessPointArn
                  ? `${t("Access Point ARN")}: ${filter.AccessPointArn}`
                  : t("All Objects")
              return (
                <li key={cfg.Id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1 text-sm">
                    <span className="font-mono font-medium">
                      <bdi dir="ltr">{cfg.Id}</bdi>
                    </span>
                    <p className="break-all text-xs text-muted-foreground">{filterSummary}</p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive"
                    disabled={mutating || !cfg.Id}
                    onClick={() => cfg.Id && void handleDeleteMetrics(cfg.Id)}
                  >
                    <RiDeleteBin5Line className="size-4" aria-hidden />
                    {t("Delete")}
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {/* Add Inventory Dialog */}
      <Dialog open={invOpen} onOpenChange={(open) => !mutating && setInvOpen(open)} disablePointerDismissal>
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("Add Inventory Configuration")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{bucketName}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {invFormError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{invFormError}</AlertDescription>
              </Alert>
            ) : null}
            <Field>
              <FieldLabel htmlFor="inventory-id">{t("Configuration ID")}</FieldLabel>
              <FieldContent>
                <Input
                  id="inventory-id"
                  value={invId}
                  onChange={(e) => setInvId(e.target.value)}
                  placeholder="daily-inventory"
                  dir="ltr"
                  spellCheck={false}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="inventory-dest-bucket">{t("Destination Bucket ARN")}</FieldLabel>
              <FieldContent>
                <Input
                  id="inventory-dest-bucket"
                  value={invDestBucket}
                  onChange={(e) => setInvDestBucket(e.target.value)}
                  placeholder="arn:aws:s3:::inventory-reports"
                  dir="ltr"
                  spellCheck={false}
                />
              </FieldContent>
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="inventory-frequency">{t("Schedule")}</FieldLabel>
                <FieldContent>
                  <Select
                    value={invFrequency}
                    onValueChange={(v) => setInvFrequency((v as InventoryFrequency) || "Daily")}
                  >
                    <SelectTrigger id="inventory-frequency" className="w-full">
                      <SelectValue>{t(invFrequency)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="Daily">{t("Daily")}</SelectItem>
                      <SelectItem value="Weekly">{t("Weekly")}</SelectItem>
                    </SelectContent>
                  </Select>
                </FieldContent>
              </Field>
              <Field>
                <FieldLabel htmlFor="inventory-format">{t("Format")}</FieldLabel>
                <FieldContent>
                  <Select value={invFormat} onValueChange={(v) => setInvFormat((v as InventoryFormat) || "CSV")}>
                    <SelectTrigger id="inventory-format" className="w-full">
                      <SelectValue>{invFormat}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="CSV">CSV</SelectItem>
                      <SelectItem value="ORC">ORC</SelectItem>
                      <SelectItem value="Parquet">Parquet</SelectItem>
                    </SelectContent>
                  </Select>
                </FieldContent>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor="inventory-filter-prefix">{t("Prefix")}</FieldLabel>
              <FieldContent>
                <Input
                  id="inventory-filter-prefix"
                  value={invFilterPrefix}
                  onChange={(e) => setInvFilterPrefix(e.target.value)}
                  placeholder="logs/"
                  dir="ltr"
                  spellCheck={false}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="inventory-dest-prefix">{t("Destination Prefix")}</FieldLabel>
              <FieldContent>
                <Input
                  id="inventory-dest-prefix"
                  value={invDestPrefix}
                  onChange={(e) => setInvDestPrefix(e.target.value)}
                  placeholder="reports/"
                  dir="ltr"
                  spellCheck={false}
                />
              </FieldContent>
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInvOpen(false)} disabled={mutating}>
              {t("Cancel")}
            </Button>
            <Button onClick={() => void handleSaveInventory()} disabled={mutating}>
              {mutating ? <Spinner className="size-4" /> : null}
              {t("Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Add Metrics Dialog */}
      <Dialog open={metOpen} onOpenChange={(open) => !mutating && setMetOpen(open)} disablePointerDismissal>
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("Add Metrics Configuration")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{bucketName}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {metFormError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{metFormError}</AlertDescription>
              </Alert>
            ) : null}
            <Field>
              <FieldLabel htmlFor="metrics-id">{t("Configuration ID")}</FieldLabel>
              <FieldContent>
                <Input
                  id="metrics-id"
                  value={metId}
                  onChange={(e) => setMetId(e.target.value)}
                  placeholder="express-metrics"
                  dir="ltr"
                  spellCheck={false}
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="metrics-filter-type">{t("Filter Scope")}</FieldLabel>
              <FieldContent>
                <Select
                  value={metFilterType}
                  onValueChange={(v) => setMetFilterType((v as "all" | "prefix" | "accessPointArn") || "all")}
                >
                  <SelectTrigger id="metrics-filter-type" className="w-full">
                    <SelectValue>
                      {metFilterType === "all"
                        ? t("All Objects")
                        : metFilterType === "prefix"
                          ? t("Prefix")
                          : t("Access Point ARN")}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("All Objects")}</SelectItem>
                    <SelectItem value="prefix">{t("Prefix")}</SelectItem>
                    <SelectItem value="accessPointArn">{t("Access Point ARN")}</SelectItem>
                  </SelectContent>
                </Select>
              </FieldContent>
              {isDirectoryBucket ? (
                <FieldDescription>
                  {t("Tag filters are not supported for Directory Bucket metrics configurations.")}
                </FieldDescription>
              ) : null}
            </Field>
            {metFilterType !== "all" ? (
              <Field>
                <FieldLabel htmlFor="metrics-filter-value">
                  {metFilterType === "prefix" ? t("Prefix") : t("Access Point ARN")}
                </FieldLabel>
                <FieldContent>
                  <Input
                    id="metrics-filter-value"
                    value={metFilterValue}
                    onChange={(e) => setMetFilterValue(e.target.value)}
                    placeholder={
                      metFilterType === "prefix"
                        ? "data/"
                        : "arn:aws:s3express:us-east-1:000000000000:accesspoint/ap--use1-az4--xa-s3"
                    }
                    dir="ltr"
                    spellCheck={false}
                  />
                </FieldContent>
                <FieldError>{metFormError || undefined}</FieldError>
              </Field>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMetOpen(false)} disabled={mutating}>
              {t("Cancel")}
            </Button>
            <Button onClick={() => void handleSaveMetrics()} disabled={mutating}>
              {mutating ? <Spinner className="size-4" /> : null}
              {t("Save")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
