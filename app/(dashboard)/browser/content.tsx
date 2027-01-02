"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useTranslation } from "react-i18next"
import { Page } from "@/components/page"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/components/page-header"
import { BucketAddressActions } from "@/components/buckets/address-actions"
import { BucketNavigation } from "@/components/buckets/navigation"
import { ObjectPathLinks } from "@/components/object/path-links"
import { ObjectList } from "@/components/object/list"
import { ObjectView } from "@/components/object/view"
import { ObjectInfo } from "@/components/object/info"
import { ObjectUploadPicker } from "@/components/object/upload-picker"
import type { ObjectReader } from "@/lib/admin-listings"
import { useMessage } from "@/lib/feedback/message"
import { buildBucketPath } from "@/lib/bucket-path"
import { useTasks } from "@/contexts/task-context"
import { ObjectPreviewModal } from "@/components/object/preview-modal"
import { useObject } from "@/hooks/use-object"
import { useAdmin } from "@/contexts/api-context"
import { usePermissions } from "@/hooks/use-permissions"
import { useBucketKind } from "@/hooks/use-s3-express"
import { isValidAccessPointAlias } from "@/lib/s3-express"
import { Badge } from "@/components/ui/badge"
import { createObjectPreviewInfo } from "@/lib/object-preview"

interface BrowserContentProps {
  bucketName: string
  keyPath?: string
  exact?: boolean
  preview?: boolean
  previewKey?: string
}

export function BrowserContent({
  bucketName,
  keyPath = "",
  exact = false,
  preview = false,
  previewKey = "",
}: BrowserContentProps) {
  const { t } = useTranslation()
  const router = useRouter()
  const searchParams = useSearchParams()
  const message = useMessage()
  const {
    canAction,
    canCapability,
    mayCapability,
    checkCapability,
    retryPermissions,
    permissionServiceStatus,
    accountUnavailable,
    isAdmin,
    isOwner,
    hasResolvedOwner,
  } = usePermissions()
  const bucketKindInfo = useBucketKind(bucketName) as
    | { isDirectoryBucket?: boolean; zoneId?: string; loading?: boolean; reload?: () => Promise<void> }
    | null
    | undefined
  const isDirectoryBucket = Boolean(bucketKindInfo?.isDirectoryBucket)
  const isAccessPointAlias = Boolean(bucketName && isValidAccessPointAlias(bucketName))
  const directoryZoneId = bucketKindInfo?.zoneId

  React.useEffect(() => {
    if (!bucketName) return
    if (!isDirectoryBucket && !isAccessPointAlias) return
    const nextParams = new URLSearchParams()
    nextParams.set("bucket", bucketName)
    if (keyPath) {
      nextParams.set("prefix", keyPath.endsWith("/") ? keyPath : `${keyPath}/`)
    }
    router.replace(`/s3-express?${nextParams.toString()}`)
  }, [bucketName, isDirectoryBucket, isAccessPointAlias, keyPath, router])

  const isObjectList = (!exact && keyPath.endsWith("/")) || keyPath === ""
  const prefix = keyPath.endsWith("/") ? keyPath : keyPath ? `${keyPath}/` : ""

  const [infoOpen, setInfoOpen] = React.useState(false)
  const [infoKey, setInfoKey] = React.useState<string | null>(null)
  const [uploadState, setUploadState] = React.useState<"closed" | "checking" | "open" | "denied">("closed")
  const uploadRequest = React.useRef<{ bucket: string; prefix: string } | null>(null)
  React.useLayoutEffect(() => {
    setUploadState("closed")
    return () => {
      uploadRequest.current = null
    }
  }, [bucketName, prefix, checkCapability])
  const [refreshTrigger, setRefreshTrigger] = React.useState(0)
  const [showPreview, setShowPreview] = React.useState(false)
  const [previewObject, setPreviewObject] = React.useState<Record<string, unknown> | null>(null)
  const [previewBucketName, setPreviewBucketName] = React.useState("")
  const previewRequestIdRef = React.useRef(0)
  const { downloadObject } = useObject(bucketName)
  const { inspectObject, objects, selectObjectEntries } = useAdmin()

  const [plan, setPlan] = React.useState<{ source: typeof selectObjectEntries; reader: ObjectReader | "failed" }>()
  const [retryPlan, setRetryPlan] = React.useState(0)
  React.useEffect(() => {
    if (!isObjectList) return
    let active = true
    void selectObjectEntries().then(
      (reader) => {
        if (active) setPlan({ source: selectObjectEntries, reader: reader ?? "failed" })
      },
      () => {
        if (active) setPlan({ source: selectObjectEntries, reader: "failed" })
      },
    )
    return () => {
      active = false
    }
  }, [selectObjectEntries, retryPlan, isObjectList])
  const reader = plan?.source === selectObjectEntries ? plan.reader : null
  const ownerDirectory = typeof reader === "function" && isOwner
  const canUploadObjects =
    isObjectList &&
    typeof reader === "function" &&
    (!isAdmin || hasResolvedOwner) &&
    uploadState !== "checking" &&
    (!ownerDirectory || uploadState !== "closed") &&
    mayCapability("objects.upload", { bucket: bucketName, prefix })
  const bucketPath = React.useCallback((path?: string | string[]) => buildBucketPath(bucketName, path), [bucketName])

  const handlePathClick = (path: string) => {
    router.push(bucketPath(path))
  }

  const handleOpenInfo = React.useCallback((_bucket: string, key: string) => {
    setInfoKey(key)
    setInfoOpen(true)
  }, [])

  const handleInfoOpenChange = (open: boolean) => {
    setInfoOpen(open)
  }

  const [uploadEtag, setUploadEtag] = React.useState<string>()
  const openUploadPicker = async (bucketEtag?: string) => {
    setUploadEtag(bucketEtag)
    if (ownerDirectory) {
      // Before a file is selected PutObject returns only a bucket-scoped potential grant.
      const context = { bucket: bucketName, prefix }
      uploadRequest.current = context
      setUploadState("checking")
      await checkCapability("objects.upload", context)
      if (uploadRequest.current !== context) return
      if (!mayCapability("objects.upload", context)) {
        setUploadState("denied")
        message.error(t("Access Denied"))
        return
      }
    }
    setUploadState("open")
  }

  const handleRefresh = () => {
    void bucketKindInfo?.reload?.()
    if (reader === "failed") {
      setPlan(undefined)
      setRetryPlan((value) => value + 1)
      return
    }
    // Refresh the owner’s authorized V5 listing without invalidating unrelated navigation checks.
    if (!ownerDirectory || accountUnavailable || permissionServiceStatus !== "supported" || uploadState === "denied")
      retryPermissions()
    setRefreshTrigger((n) => n + 1)
  }

  const handleOpenPreview = React.useCallback(
    async ({ key, data }: { key?: string; data?: Record<string, unknown> }) => {
      if (!key) return
      const requestId = ++previewRequestIdRef.current
      const versionId = typeof data?.SelectedVersionId === "string" ? data.SelectedVersionId : undefined
      if (
        !(await checkCapability(versionId ? "objects.version.preview" : "objects.preview", {
          bucket: bucketName,
          objectKey: key,
          versionId,
        }))
      ) {
        if (requestId !== previewRequestIdRef.current) return
        message.error(t("Access Denied"))
        return
      }
      if (requestId !== previewRequestIdRef.current) return
      try {
        const projection = data ? undefined : await inspectObject(bucketName, { object: key, versionId })
        if (!projection && !data) throw new Error(t("Preview unavailable"))
        if (requestId !== previewRequestIdRef.current) return
        const media = await objects.download(
          bucketName,
          { object: key, versionId, revision: projection?.revision ?? (data?.Revision as string | undefined) },
          "PREVIEW",
        )
        if (requestId !== previewRequestIdRef.current) return
        setPreviewObject(createObjectPreviewInfo(key, { ...(data ?? projection?.metadata), Media: media }, versionId))
        setPreviewBucketName(bucketName)
        setShowPreview(true)
      } catch {
        if (requestId === previewRequestIdRef.current) message.error(t("Preview unavailable"))
      }
    },
    [inspectObject, objects, bucketName, checkCapability, message, t],
  )

  const previewObjectKey = typeof previewObject?.Key === "string" ? previewObject.Key : ""
  const previewVersionId =
    typeof previewObject?.SelectedVersionId === "string" ? previewObject.SelectedVersionId : undefined
  const canDownloadPreview =
    previewBucketName === bucketName &&
    canCapability(previewVersionId ? "objects.version.download" : "objects.download", {
      bucket: bucketName,
      objectKey: previewObjectKey,
      versionId: previewVersionId,
    })
  const downloadPreview = async () => {
    if (!canDownloadPreview || !previewObjectKey) return
    try {
      if (
        !(await checkCapability(previewVersionId ? "objects.version.download" : "objects.download", {
          bucket: bucketName,
          objectKey: previewObjectKey,
          versionId: previewVersionId,
        }))
      ) {
        message.error(t("Access Denied"))
        return
      }
      const filename = previewObjectKey.split("/").pop() ?? ""
      await downloadObject(
        previewObjectKey,
        filename,
        previewVersionId,
        (previewObject?.Media as { revision?: string } | undefined)?.revision,
      )
      message.success(t("Download ready"))
    } catch (error) {
      message.error((error as Error)?.message ?? t("Download Failed"))
    }
  }

  const clearPreviewQueryParams = React.useCallback(() => {
    if (!searchParams.has("preview") && !searchParams.has("previewKey")) return

    const params = new URLSearchParams(searchParams.toString())
    params.delete("preview")
    params.delete("previewKey")
    // Closing a deep-linked preview must not force a key-only reader into
    // a prefix listing they cannot access.
    if (previewKey && !canAction("s3:ListBucket", { bucket: bucketName, prefix: keyPath })) {
      params.set("key", previewKey)
      if (previewKey.endsWith("/")) params.set("exact", "true")
    }
    const query = params.toString()
    router.replace(query ? `/browser?${query}` : "/browser")
  }, [router, searchParams, bucketName, keyPath, previewKey, canAction])

  React.useEffect(() => {
    if (!preview || !previewKey) return
    let cancelled = false

    handleOpenPreview({ key: previewKey }).catch((error) => {
      if (cancelled) return
      message.error((error as Error)?.message ?? t("Failed to fetch object info"))
      clearPreviewQueryParams()
    })

    return () => {
      cancelled = true
      previewRequestIdRef.current += 1
    }
  }, [preview, previewKey, handleOpenPreview, message, t, clearPreviewQueryParams])

  React.useEffect(() => {
    return () => {
      previewRequestIdRef.current += 1
    }
  }, [bucketName])

  const tasks = useTasks()
  const debounceTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevCompletedIdsRef = React.useRef(new Set<string>())

  React.useEffect(() => {
    const currentIds = new Set(tasks.map((t) => t.id))
    for (const id of prevCompletedIdsRef.current) {
      if (!currentIds.has(id)) prevCompletedIdsRef.current.delete(id)
    }
    const completedForBucket = tasks.filter(
      (t) => t.kind === "upload" && t.bucketName === bucketName && t.status === "completed",
    )
    const newCompletions = completedForBucket.filter((t) => !prevCompletedIdsRef.current.has(t.id))
    if (newCompletions.length > 0) {
      newCompletions.forEach((t) => prevCompletedIdsRef.current.add(t.id))
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = setTimeout(() => {
        setRefreshTrigger((n) => n + 1)
      }, 1500)
    }
  }, [tasks, bucketName, setRefreshTrigger])

  React.useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
    }
  }, [])

  const handlePreviewModalChange = React.useCallback(
    (show: boolean) => {
      if (!show) {
        previewRequestIdRef.current += 1
      }
      setShowPreview(show)

      if (!show) {
        setPreviewObject(null)
        clearPreviewQueryParams()
      }
    },
    [clearPreviewQueryParams],
  )

  const heading = (
    <div className="min-w-0 space-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <h1 className="min-w-0 text-2xl font-bold">
          <Link
            href={bucketPath()}
            className="block truncate hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <bdi dir="ltr">{bucketName}</bdi>
          </Link>
        </h1>
        {isDirectoryBucket ? (
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary">{t("Directory")}</Badge>
            {directoryZoneId ? (
              <Badge variant="outline" className="font-mono">
                <bdi dir="ltr">{directoryZoneId}</bdi>
              </Badge>
            ) : null}
          </span>
        ) : null}
        <BucketAddressActions bucketName={bucketName} managementOnly />
        {!isObjectList && (
          <Button size="sm" variant="outline" onClick={() => handleOpenInfo(bucketName, keyPath)}>
            {t("Object Details")}
          </Button>
        )}
      </div>
      {keyPath ? <ObjectPathLinks objectKey={keyPath} bucketName={bucketName} onClick={handlePathClick} /> : null}
    </div>
  )

  return (
    <Page>
      {!isObjectList ? (
        <div className="flex min-w-0 flex-col gap-5">
          <PageHeader>{heading}</PageHeader>
          <BucketNavigation bucketName={bucketName} isDirectoryBucket={isDirectoryBucket} />
        </div>
      ) : null}

      <div className="flex flex-col gap-4">
        {isObjectList ? (
          <ObjectList
            reader={reader}
            heading={heading}
            navigation={<BucketNavigation bucketName={bucketName} isDirectoryBucket={isDirectoryBucket} />}
            bucket={bucketName}
            isDirectoryBucket={isDirectoryBucket}
            path={prefix}
            onOpenInfo={handleOpenInfo}
            onUploadClick={openUploadPicker}
            canUpload={(ownerDirectory && uploadState === "closed") || canUploadObjects}
            onRefresh={handleRefresh}
            refreshTrigger={refreshTrigger}
            onPreview={handleOpenPreview}
          />
        ) : (
          <ObjectView bucketName={bucketName} objectKey={keyPath} />
        )}
      </div>

      <ObjectInfo
        bucketName={bucketName}
        isDirectoryBucket={isDirectoryBucket}
        objectKey={infoKey}
        open={infoOpen}
        onOpenChange={handleInfoOpenChange}
        onRefresh={handleRefresh}
        onPreview={handleOpenPreview}
      />

      <ObjectUploadPicker
        show={uploadState === "open"}
        bucketEtag={uploadEtag}
        onShowChange={(open) => setUploadState(open ? "open" : "closed")}
        bucketName={bucketName}
        prefix={prefix}
        canUpload={canUploadObjects}
      />

      <ObjectPreviewModal
        show={showPreview}
        onShowChange={handlePreviewModalChange}
        onDownload={canDownloadPreview ? downloadPreview : undefined}
        object={previewObject}
        bucketName={previewBucketName}
      />
    </Page>
  )
}
