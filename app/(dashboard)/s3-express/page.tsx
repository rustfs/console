"use client"

import * as React from "react"
import { Suspense } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiFlashlightLine, RiFolderOpenLine, RiShieldKeyholeLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Tabs, TabsContent } from "@/components/ui/tabs"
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
import { BucketAccessPointsTab } from "@/components/buckets/access-points-tab"
import { BucketInventoryMetricsTab } from "@/components/buckets/inventory-metrics-tab"
import { BucketLifecycleTab } from "@/components/buckets/lifecycle-tab"
import { BucketNewForm } from "@/components/buckets/new-form"
import { BucketTagsTab } from "@/components/buckets/tags-tab"
import { EmptyState } from "@/components/empty-state"
import { Page } from "@/components/page"
import { PageHeader } from "@/components/page-header"
import {
  DirectoryBucketEncryptionPanel,
  DirectoryBucketPolicyPanel,
  DirectoryBucketPropertiesPanel,
} from "@/components/s3-express/bucket-settings-panels"
import { ZonalObjectsPanel } from "@/components/s3-express/zonal-objects-panel"
import { CatalogBucketPane, CatalogLayout } from "@/components/table-catalog/bucket-pane"
import { Identifier, Refresh, SectionTabs } from "@/components/vectors/shared"
import { useS3Ready } from "@/contexts/s3-context"
import { usePermissions } from "@/hooks/use-permissions"
import { useS3ExpressActions, useS3ExpressCapabilities } from "@/hooks/use-s3-express"
import { hasConsoleActionPotential } from "@/lib/console-policy-parser"
import {
  buildDirectoryBucketArn,
  DEFAULT_RUSTFS_ACCOUNT_ID,
  isValidAccessPointAlias,
  isValidDirectoryBucketName,
  parseAccessPointAlias,
  parseDirectoryBucketName,
  type MergedBucketRecord,
} from "@/lib/s3-express"
import { cn } from "@/lib/utils"

type ExpressViewMode = "buckets" | "access-points"
type ExpressBucketTab =
  | "objects"
  | "access-points"
  | "policy"
  | "encryption"
  | "lifecycle"
  | "inventory-metrics"
  | "tags"
  | "properties"

const VALID_TABS: readonly ExpressBucketTab[] = [
  "objects",
  "access-points",
  "policy",
  "encryption",
  "lifecycle",
  "inventory-metrics",
  "tags",
  "properties",
]

export default function S3ExpressPage() {
  return (
    <Page>
      <Suspense fallback={<Spinner />}>
        <S3ExpressWorkspace />
      </Suspense>
    </Page>
  )
}

function S3ExpressWorkspace() {
  const { t } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()
  const { endpoint: s3Endpoint, isReady: s3Ready } = useS3Ready()
  const { isAdmin, userPolicy, vectorPolicy } = usePermissions()
  const effectiveExpressPolicy = vectorPolicy ?? userPolicy
  const { capabilities, isLoading: capsLoading, reload: reloadCapabilities } = useS3ExpressCapabilities()
  const expressActions = useS3ExpressActions()

  const viewMode: ExpressViewMode = searchParams.get("view") === "access-points" ? "access-points" : "buckets"
  const requestedBucket = searchParams.get("bucket")?.trim() ?? ""
  const requestedTarget = searchParams.get("target")?.trim() ?? ""
  const requestedPrefix = searchParams.get("prefix") ?? ""
  const rawTab = searchParams.get("tab") ?? "objects"
  const activeTab: ExpressBucketTab = (VALID_TABS as readonly string[]).includes(rawTab)
    ? (rawTab as ExpressBucketTab)
    : "objects"

  const [buckets, setBuckets] = React.useState<MergedBucketRecord[]>([])
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState("")
  const [searchPrefix, setSearchPrefix] = React.useState("")
  const [zoneFilter, setZoneFilter] = React.useState("all")
  const [createOpen, setCreateOpen] = React.useState(false)
  const [openByNameVisible, setOpenByNameVisible] = React.useState(false)
  const [openNameInput, setOpenNameInput] = React.useState("")
  const [openNameError, setOpenNameError] = React.useState("")

  const canExpress = React.useCallback(
    (action: string, resource?: string) =>
      isAdmin || hasConsoleActionPotential(effectiveExpressPolicy, action, resource),
    [effectiveExpressPolicy, isAdmin],
  )
  const canListDirectoryBuckets = canExpress("s3express:ListAllMyDirectoryBuckets")
  const canCreateDirectoryBucket = capabilities.canCreateDirectoryBuckets && canExpress("s3express:CreateBucket")

  const navigateWorkspace = React.useCallback(
    (next: { view?: ExpressViewMode; bucket?: string; target?: string; prefix?: string; tab?: ExpressBucketTab }) => {
      const params = new URLSearchParams()
      const nextView = next.view ?? viewMode
      if (nextView === "access-points") {
        params.set("view", "access-points")
        router.push(`/s3-express?${params.toString()}`)
        return
      }
      const b = next.bucket ?? requestedBucket
      if (b) params.set("bucket", b)
      if (next.target && next.target !== b) params.set("target", next.target)
      if (next.prefix) params.set("prefix", next.prefix)
      const tab = next.tab ?? activeTab
      if (tab && tab !== "objects") params.set("tab", tab)
      const qs = params.toString()
      router.push(qs ? `/s3-express?${qs}` : "/s3-express")
    },
    [activeTab, requestedBucket, router, viewMode],
  )

  const loadDirectoryBuckets = React.useCallback(async () => {
    if (!s3Ready || !s3Endpoint) return
    if (!canListDirectoryBuckets) {
      setBuckets([])
      setLoading(false)
      setLoadError("")
      return
    }
    setLoading(true)
    setLoadError("")
    try {
      const list = await expressActions.listDirectoryBuckets({ accountId: capabilities.accountId })
      setBuckets(list)
    } catch (err) {
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
      const code = `${(err as { Code?: string; name?: string })?.Code ?? (err as { name?: string })?.name ?? ""}`
      if (status === 403 || code === "AccessDenied") {
        setBuckets([])
      } else {
        setLoadError((err as Error)?.message || t("Failed to load directory buckets"))
      }
    } finally {
      setLoading(false)
    }
  }, [canListDirectoryBuckets, capabilities.accountId, expressActions, s3Endpoint, s3Ready, t])

  React.useEffect(() => {
    void loadDirectoryBuckets()
  }, [loadDirectoryBuckets])

  const filteredBuckets = React.useMemo(() => {
    const q = searchPrefix.trim().toLowerCase()
    return buckets.filter((b) => {
      if (zoneFilter !== "all" && b.zoneId !== zoneFilter) return false
      if (q && !b.Name.toLowerCase().includes(q)) return false
      return true
    })
  }, [buckets, searchPrefix, zoneFilter])

  // Support opening either a directory bucket (--x-s3) or an access point alias (--xa-s3) directly
  const isRequestedAlias = Boolean(requestedBucket && isValidAccessPointAlias(requestedBucket))
  const selectedBucket = requestedBucket || filteredBuckets[0]?.Name || buckets[0]?.Name || ""
  const selectedRecord = buckets.find((b) => b.Name === selectedBucket)
  const selectedZoneId =
    selectedRecord?.zoneId ||
    parseDirectoryBucketName(selectedBucket)?.zoneId ||
    parseAccessPointAlias(selectedBucket)?.zoneId
  const accountId = capabilities.accountId || DEFAULT_RUSTFS_ACCOUNT_ID
  const selectedArn =
    selectedRecord?.bucketArn ||
    (selectedBucket
      ? isRequestedAlias
        ? `arn:aws:s3express:us-east-1:${accountId}:accesspoint/${selectedBucket}`
        : buildDirectoryBucketArn(selectedBucket, selectedRecord?.BucketRegion || "us-east-1", accountId)
      : "")
  const effectiveTarget = requestedTarget || selectedBucket

  const allKnownZones = React.useMemo(() => {
    const set = new Set<string>()
    for (const z of capabilities.zones) set.add(z.zoneId)
    for (const b of buckets) {
      if (b.zoneId) set.add(b.zoneId)
    }
    return Array.from(set).sort()
  }, [buckets, capabilities.zones])

  const handleRefreshAll = () => {
    void reloadCapabilities()
    void loadDirectoryBuckets()
  }

  const handleOpenByName = () => {
    const candidate = openNameInput.trim()
    if (!isValidDirectoryBucketName(candidate) && !isValidAccessPointAlias(candidate)) {
      setOpenNameError(
        t("Enter a valid directory bucket (<base>--<az-id>--x-s3) or access point alias (<name>--<az-id>--xa-s3)."),
      )
      return
    }
    setOpenNameError("")
    setOpenByNameVisible(false)
    setOpenNameInput("")
    navigateWorkspace({ view: "buckets", bucket: candidate, target: candidate, prefix: "", tab: "objects" })
  }

  const tabs: Record<string, string> = isRequestedAlias
    ? { objects: t("Objects") }
    : {
        objects: t("Objects"),
        "access-points": t("Access Points"),
        policy: t("Bucket Policy"),
        encryption: t("Encryption"),
        lifecycle: t("Lifecycle"),
        "inventory-metrics": t("Inventory & Metrics"),
        tags: t("Tags"),
        properties: t("Properties"),
      }

  const showEmptyBucketsState =
    viewMode === "buckets" &&
    canListDirectoryBuckets &&
    !loading &&
    !loadError &&
    buckets.length === 0 &&
    !requestedBucket

  return (
    <div className="space-y-5">
      <PageHeader
        description={t(
          "Single-Availability-Zone directory buckets, zonal sessions, atomic rename/append operations, and directory access points.",
        )}
        actions={
          <>
            <Refresh disabled={loading || capsLoading} onClick={handleRefreshAll} />
            <Button
              variant="outline"
              onClick={() => {
                setOpenNameError("")
                setOpenNameInput(selectedBucket)
                setOpenByNameVisible(true)
              }}
            >
              <RiFolderOpenLine className="size-4" aria-hidden />
              {t("Open by name")}
            </Button>
            {canCreateDirectoryBucket ? (
              <Button onClick={() => setCreateOpen(true)}>
                <RiAddLine className="size-4" aria-hidden />
                {t("Create Directory Bucket")}
              </Button>
            ) : null}
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold">{t("S3 Express")}</h1>
          <Badge variant={capabilities.supported ? "secondary" : "outline"} className="font-mono text-xs">
            EXPRESS_ONEZONE
          </Badge>
          {capabilities.zones.map((z) => (
            <Badge key={z.zoneId} variant={z.available ? "outline" : "destructive"} className="font-mono text-xs">
              <bdi dir="ltr">{z.zoneId}</bdi>
            </Badge>
          ))}
        </div>
      </PageHeader>

      {!capsLoading && !capabilities.supported ? (
        <Alert>
          <AlertTitle>{t("S3 Express One Zone Availability Zone Configuration Required")}</AlertTitle>
          <AlertDescription>
            {capabilities.reason ||
              t("Configure RUSTFS_ZONES or RUSTFS_ZONE_ID on the cluster to enable directory buckets.")}
          </AlertDescription>
        </Alert>
      ) : null}

      {/* AWS-Aligned Top Surface Switcher: Directory Buckets vs Access Points for Directory Buckets */}
      <div
        className="flex flex-wrap items-center gap-2 border-b pb-3"
        role="tablist"
        aria-label={t("S3 Express Views")}
      >
        <Button
          type="button"
          role="tab"
          aria-selected={viewMode === "buckets"}
          variant={viewMode === "buckets" ? "default" : "outline"}
          size="sm"
          className={cn("min-h-11 sm:min-h-9")}
          onClick={() => navigateWorkspace({ view: "buckets" })}
        >
          <RiFlashlightLine className="size-4" aria-hidden />
          {t("Directory Buckets")}
          {canListDirectoryBuckets && !loading ? (
            <span className="ms-1 font-mono text-xs opacity-80">({buckets.length})</span>
          ) : null}
        </Button>
        <Button
          type="button"
          role="tab"
          aria-selected={viewMode === "access-points"}
          variant={viewMode === "access-points" ? "default" : "outline"}
          size="sm"
          className={cn("min-h-11 sm:min-h-9")}
          onClick={() => navigateWorkspace({ view: "access-points" })}
        >
          <RiShieldKeyholeLine className="size-4" aria-hidden />
          {t("Access Points for Directory Buckets")}
        </Button>
      </div>

      {viewMode === "access-points" ? (
        <section className="border bg-card p-4 sm:p-5">
          <h2 className="text-base font-semibold">{t("Access Points for Directory Buckets")}</h2>
          <BucketAccessPointsTab
            directoryBuckets={buckets}
            onSelectBucket={(b) => navigateWorkspace({ view: "buckets", bucket: b, tab: "objects", prefix: "" })}
            onBrowseAlias={(alias, b) =>
              navigateWorkspace({ view: "buckets", bucket: b, target: alias, tab: "objects", prefix: "" })
            }
          />
        </section>
      ) : loadError ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle>{t("Failed to load directory buckets")}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{loadError}</span>
            <Button variant="outline" size="sm" onClick={() => void loadDirectoryBuckets()}>
              {t("Retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : showEmptyBucketsState ? (
        <EmptyState
          title={t("No directory buckets")}
          description={t(
            "Create an S3 Express One Zone directory bucket pinned to a single Availability Zone for low-latency workloads.",
          )}
          icon={<RiFlashlightLine />}
        >
          {canCreateDirectoryBucket ? (
            <Button onClick={() => setCreateOpen(true)}>
              <RiAddLine className="size-4" aria-hidden />
              {t("Create Directory Bucket")}
            </Button>
          ) : null}
        </EmptyState>
      ) : (
        <CatalogLayout>
          <CatalogBucketPane
            title={t("Directory Buckets")}
            description={t("Single-AZ --x-s3 buckets")}
            icon={RiFlashlightLine}
            action={
              allKnownZones.length > 0 ? (
                <Select value={zoneFilter} onValueChange={(v) => setZoneFilter(v ?? "all")}>
                  <SelectTrigger
                    aria-label={t("Filter by Availability Zone")}
                    className="min-h-11 w-full font-mono text-xs sm:min-h-8"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t("All Availability Zones")}</SelectItem>
                    {allKnownZones.map((z) => (
                      <SelectItem key={z} value={z}>
                        <span className="font-mono text-xs">{z}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : undefined
            }
            search={searchPrefix}
            placeholder={t("Search directory buckets")}
            searchLabel={canListDirectoryBuckets ? t("Search directory buckets") : undefined}
            onSearch={setSearchPrefix}
            selected={selectedBucket}
            names={filteredBuckets.map((b) => b.Name)}
            badge={(name) => {
              const z = buckets.find((b) => b.Name === name)?.zoneId || parseDirectoryBucketName(name)?.zoneId
              return z ? (
                <span className="border bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  <bdi dir="ltr">{z}</bdi>
                </span>
              ) : null
            }}
            onSelect={(name) => navigateWorkspace({ view: "buckets", bucket: name, target: name, prefix: "" })}
            emptyContent={
              loading
                ? null
                : !canListDirectoryBuckets
                  ? t("Use Open by name to access a specific directory bucket or access point alias.")
                  : t("No matching directory buckets.")
            }
          >
            {loading ? <Spinner className="mx-auto my-4" /> : null}
          </CatalogBucketPane>

          <section className="min-w-0 space-y-4 p-4 sm:p-5">
            {selectedBucket ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="break-all font-mono text-base font-semibold">
                        <bdi dir="ltr">{selectedBucket}</bdi>
                      </h2>
                      <Badge variant="secondary" className="text-[11px]">
                        {isRequestedAlias ? t("Access Point Alias") : t("Directory")}
                      </Badge>
                      {selectedZoneId ? (
                        <Badge variant="outline" className="font-mono text-[11px]">
                          <bdi dir="ltr">{selectedZoneId}</bdi>
                        </Badge>
                      ) : null}
                    </div>
                    {selectedArn ? <Identifier value={selectedArn} /> : null}
                  </div>
                </div>

                <Tabs
                  value={isRequestedAlias ? "objects" : activeTab}
                  onValueChange={(next) =>
                    navigateWorkspace({
                      view: "buckets",
                      bucket: selectedBucket,
                      target: effectiveTarget,
                      prefix: requestedPrefix,
                      tab: next as ExpressBucketTab,
                    })
                  }
                >
                  <SectionTabs tabs={tabs} />

                  <TabsContent value="objects">
                    <ZonalObjectsPanel
                      key={selectedBucket}
                      bucketName={selectedBucket}
                      bucketArn={selectedArn}
                      prefix={requestedPrefix}
                      activeTarget={effectiveTarget}
                      onTargetChange={(target) =>
                        navigateWorkspace({
                          view: "buckets",
                          bucket: selectedBucket,
                          target,
                          prefix: "",
                          tab: "objects",
                        })
                      }
                      onPrefixChange={(nextPrefix) =>
                        navigateWorkspace({
                          view: "buckets",
                          bucket: selectedBucket,
                          target: effectiveTarget,
                          prefix: nextPrefix,
                          tab: "objects",
                        })
                      }
                    />
                  </TabsContent>

                  {!isRequestedAlias ? (
                    <>
                      <TabsContent value="access-points">
                        <BucketAccessPointsTab
                          key={selectedBucket}
                          bucketName={selectedBucket}
                          zoneId={selectedZoneId}
                          bucketArn={selectedArn}
                          directoryBuckets={buckets}
                          onBrowseAlias={(alias) =>
                            navigateWorkspace({
                              view: "buckets",
                              bucket: selectedBucket,
                              target: alias,
                              prefix: "",
                              tab: "objects",
                            })
                          }
                        />
                      </TabsContent>

                      <TabsContent value="policy">
                        <DirectoryBucketPolicyPanel
                          key={selectedBucket}
                          bucketName={selectedBucket}
                          bucketArn={selectedArn}
                        />
                      </TabsContent>

                      <TabsContent value="encryption">
                        <DirectoryBucketEncryptionPanel key={selectedBucket} bucketName={selectedBucket} />
                      </TabsContent>

                      <TabsContent value="lifecycle">
                        <BucketLifecycleTab
                          key={selectedBucket}
                          bucketName={selectedBucket}
                          isDirectoryBucket
                          hideTitle
                        />
                      </TabsContent>

                      <TabsContent value="inventory-metrics">
                        <BucketInventoryMetricsTab key={selectedBucket} bucketName={selectedBucket} isDirectoryBucket />
                      </TabsContent>

                      <TabsContent value="tags">
                        <BucketTagsTab key={selectedBucket} bucketName={selectedBucket} bucketArn={selectedArn} />
                      </TabsContent>

                      <TabsContent value="properties">
                        <DirectoryBucketPropertiesPanel
                          key={selectedBucket}
                          bucketName={selectedBucket}
                          bucketArn={selectedArn}
                          zoneId={selectedZoneId}
                          region={selectedRecord?.BucketRegion}
                          onDeleted={() => {
                            void loadDirectoryBuckets()
                            router.push("/s3-express")
                          }}
                        />
                      </TabsContent>
                    </>
                  ) : null}
                </Tabs>
              </>
            ) : (
              <p className="py-8 text-sm text-muted-foreground">
                {t("Select a directory bucket on the left or open one by name.")}
              </p>
            )}
          </section>
        </CatalogLayout>
      )}

      <BucketNewForm
        show={createOpen}
        onShowChange={setCreateOpen}
        defaultBucketKind="directory"
        onCreated={({ bucketName, bucketKind }) => {
          if (bucketKind === "directory") {
            void loadDirectoryBuckets()
            navigateWorkspace({ view: "buckets", bucket: bucketName, target: bucketName, prefix: "", tab: "objects" })
          } else {
            router.push(`/browser?bucket=${encodeURIComponent(bucketName)}`)
          }
        }}
      />

      <Dialog open={openByNameVisible} onOpenChange={setOpenByNameVisible}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Open Directory Bucket or Access Point Alias")}</DialogTitle>
            <DialogDescription>
              {t("Access a directory bucket or --xa-s3 alias directly without listing all buckets.")}
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <Field>
              <FieldLabel htmlFor="express-open-by-name">{t("Bucket Name or Access Point Alias")}</FieldLabel>
              <FieldContent>
                <Input
                  id="express-open-by-name"
                  value={openNameInput}
                  onChange={(e) => {
                    setOpenNameInput(e.target.value)
                    setOpenNameError("")
                  }}
                  placeholder="ml-train--use1-az1--x-s3"
                  className="font-mono text-xs"
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                />
              </FieldContent>
              <FieldDescription>
                {t("Supports <base>--<az-id>--x-s3 directory buckets and <name>--<az-id>--xa-s3 aliases.")}
              </FieldDescription>
              <FieldError>{openNameError || undefined}</FieldError>
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpenByNameVisible(false)}>
              {t("Cancel")}
            </Button>
            <Button onClick={handleOpenByName} disabled={!openNameInput.trim()}>
              {t("Open")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
