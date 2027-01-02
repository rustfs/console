"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiFolderAddLine, RiKey2Line, RiRefreshLine, RiShieldCheckLine, RiUploadCloudLine } from "@remixicon/react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { ObjectInfo } from "@/components/object/info"
import { ObjectList } from "@/components/object/list"
import { ObjectPathLinks } from "@/components/object/path-links"
import { ObjectPreviewModal } from "@/components/object/preview-modal"
import { ObjectUploadPicker } from "@/components/object/upload-picker"
import { useTasks } from "@/contexts/task-context"
import { useS3ExpressActions, useS3ExpressSession } from "@/hooks/use-s3-express"
import { useMessage } from "@/lib/feedback/message"
import { createObjectPreviewInfo } from "@/lib/object-preview"
import type { S3ControlAccessPointSummary } from "@/lib/s3-control"
import { EXPRESS_CHECKSUM_ALGORITHMS, type ExpressChecksumAlgorithm } from "@/lib/s3-express"

type ExpressWriteCondition = "none" | "if-none-match" | "if-match"

interface ZonalObjectsPanelProps {
  bucketName: string
  bucketArn?: string
  prefix: string
  activeTarget: string
  onTargetChange: (target: string) => void
  onPrefixChange: (prefix: string) => void
}

export function ZonalObjectsPanel({
  bucketName,
  bucketArn,
  prefix,
  activeTarget,
  onTargetChange,
  onPrefixChange,
}: ZonalObjectsPanelProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const tasks = useTasks()
  const expressActions = useS3ExpressActions()
  const targetEndpoint = activeTarget || bucketName
  const {
    session,
    loading: sessionLoading,
    error: sessionError,
    inspectSession,
    zonalClient,
  } = useS3ExpressSession(targetEndpoint)

  const [accessPoints, setAccessPoints] = React.useState<S3ControlAccessPointSummary[]>([])
  const [refreshTrigger, setRefreshTrigger] = React.useState(0)
  const [uploadPickerOpen, setUploadPickerOpen] = React.useState(false)
  const [infoOpen, setInfoOpen] = React.useState(false)
  const [infoKey, setInfoKey] = React.useState<string | null>(null)
  const [showPreview, setShowPreview] = React.useState(false)
  const [previewObject, setPreviewObject] = React.useState<Record<string, unknown> | null>(null)
  const previewBlobUrlRef = React.useRef<string | null>(null)
  const previewRequestIdRef = React.useRef(0)

  // Create Folder Dialog
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false)
  const [folderName, setFolderName] = React.useState("")
  const [folderSaving, setFolderSaving] = React.useState(false)

  // Direct Checksummed / Conditional PutObject Dialog
  const [checksumPutOpen, setChecksumPutOpen] = React.useState(false)
  const [putObjectKey, setPutObjectKey] = React.useState("")
  const [putChecksumAlg, setPutChecksumAlg] = React.useState<ExpressChecksumAlgorithm>("CRC32C")
  const [putCondition, setPutCondition] = React.useState<ExpressWriteCondition>("none")
  const [putIfMatchEtag, setPutIfMatchEtag] = React.useState("")
  const [putFile, setPutFile] = React.useState<File | null>(null)
  const [putTextBody, setPutTextBody] = React.useState("")
  const [putSaving, setPutSaving] = React.useState(false)
  const [putError, setPutError] = React.useState("")

  const normalizedPrefix = prefix ? (prefix.endsWith("/") ? prefix : `${prefix}/`) : ""
  const canUpload = Boolean(zonalClient)

  React.useEffect(() => {
    let cancelled = false
    if (!bucketName) {
      setAccessPoints([])
      return
    }
    expressActions
      .listAccessPoints(bucketName, undefined, bucketArn)
      .then((res) => {
        if (!cancelled) setAccessPoints(res.accessPoints)
      })
      .catch(() => {
        if (!cancelled) setAccessPoints([])
      })
    return () => {
      cancelled = true
    }
  }, [bucketArn, bucketName, expressActions])

  React.useEffect(() => {
    if (!targetEndpoint) return
    void inspectSession("ReadWrite")
  }, [inspectSession, targetEndpoint])

  const buildExpressObjectPath = React.useCallback(
    (pathArg?: string | string[]) => {
      const joined = Array.isArray(pathArg) ? pathArg.filter(Boolean).join("/") : (pathArg ?? "")
      const clean = joined.replace(/^\/+/, "")
      const nextPrefix = clean ? (clean.endsWith("/") ? clean : `${clean}/`) : ""
      const params = new URLSearchParams()
      params.set("bucket", bucketName)
      if (activeTarget && activeTarget !== bucketName) {
        params.set("target", activeTarget)
      }
      if (nextPrefix) {
        params.set("prefix", nextPrefix)
      }
      return `/s3-express?${params.toString()}`
    },
    [activeTarget, bucketName],
  )

  const handleBreadcrumbClick = React.useCallback(
    (segmentPath: string) => {
      const clean = segmentPath.replace(/^\/+/, "")
      onPrefixChange(clean ? `${clean}/` : "")
    },
    [onPrefixChange],
  )

  const handleRefresh = React.useCallback(() => {
    setRefreshTrigger((n) => n + 1)
  }, [])

  const handleOpenInfo = React.useCallback((_b: string, key: string) => {
    setInfoKey(key)
    setInfoOpen(true)
  }, [])

  const handleUploadClick = React.useCallback(() => {
    setUploadPickerOpen(true)
  }, [])

  const revokePreviewBlobUrl = React.useCallback(() => {
    if (previewBlobUrlRef.current && typeof URL.revokeObjectURL === "function") {
      URL.revokeObjectURL(previewBlobUrlRef.current)
      previewBlobUrlRef.current = null
    }
  }, [])

  React.useEffect(() => {
    return () => {
      previewRequestIdRef.current += 1
      revokePreviewBlobUrl()
    }
  }, [revokePreviewBlobUrl])

  const handleOpenPreview = React.useCallback(
    async ({ key, data }: { key?: string; data?: Record<string, unknown> }) => {
      if (!key || !zonalClient) return
      const requestId = ++previewRequestIdRef.current
      try {
        const [info, blobRes] = await Promise.all([
          data ? Promise.resolve(data) : zonalClient.headObject(key),
          zonalClient.getObjectBlob(key),
        ])
        if (requestId !== previewRequestIdRef.current) return
        revokePreviewBlobUrl()
        const objectUrl = typeof URL.createObjectURL === "function" ? URL.createObjectURL(blobRes.blob) : ""
        previewBlobUrlRef.current = objectUrl || null
        setPreviewObject(
          createObjectPreviewInfo(key, {
            ...info,
            ContentType: blobRes.contentType ?? (info as { ContentType?: string }).ContentType,
            ContentLength: blobRes.contentLength ?? (info as { ContentLength?: number }).ContentLength,
            ...(objectUrl ? { PreviewUrl: objectUrl } : {}),
          }),
        )
        setShowPreview(true)
      } catch (err) {
        if (requestId === previewRequestIdRef.current) {
          message.error((err as Error)?.message || t("Preview unavailable"))
        }
      }
    },
    [message, revokePreviewBlobUrl, t, zonalClient],
  )

  const handlePreviewCallback = React.useCallback(
    (params: { key?: string; data?: Record<string, unknown> }) => {
      void handleOpenPreview(params)
    },
    [handleOpenPreview],
  )

  const handleDownloadPreview = async () => {
    const key = previewObject?.Key as string | undefined
    if (!key || !zonalClient) return
    try {
      const fileName = key.split("/").pop() || "download"
      await zonalClient.downloadObject(key, fileName)
    } catch (err) {
      message.error((err as Error)?.message || t("Download Failed"))
    }
  }

  const handleCreateFolder = async () => {
    if (!zonalClient || folderSaving) return
    const clean = folderName.trim().replace(/^\/+|\/+$/g, "")
    if (!clean) return
    setFolderSaving(true)
    try {
      const folderKey = `${normalizedPrefix}${clean}/`
      await zonalClient.createFolder(folderKey)
      message.success(t("Create Success"))
      setFolderDialogOpen(false)
      setFolderName("")
      handleRefresh()
    } catch (err) {
      message.error((err as Error)?.message || t("Create Failed"))
    } finally {
      setFolderSaving(false)
    }
  }

  const handleChecksumPut = async () => {
    if (!zonalClient || putSaving) return
    const relKey = putObjectKey.trim().replace(/^\/+/, "")
    if (!relKey) {
      setPutError(t("Object key is required"))
      return
    }
    if (putCondition === "if-match" && !putIfMatchEtag.trim()) {
      setPutError(t("If-Match ETag is required"))
      return
    }
    setPutError("")
    setPutSaving(true)
    try {
      const fullKey = `${normalizedPrefix}${relKey}`
      const payloadBytes = putFile ? new Uint8Array(await putFile.arrayBuffer()) : new TextEncoder().encode(putTextBody)
      await zonalClient.putObject({
        key: fullKey,
        body: payloadBytes,
        contentType: putFile?.type || "application/octet-stream",
        checksumAlgorithm: putChecksumAlg,
        ...(putCondition === "if-none-match" ? { ifNoneMatch: "*" } : {}),
        ...(putCondition === "if-match" ? { ifMatch: putIfMatchEtag.trim() } : {}),
      })
      message.success(t("Upload Completed"))
      setChecksumPutOpen(false)
      setPutObjectKey("")
      setPutFile(null)
      setPutTextBody("")
      setPutIfMatchEtag("")
      handleRefresh()
    } catch (err) {
      const msg = (err as Error)?.message || t("Upload Failed")
      setPutError(msg)
      message.error(msg)
    } finally {
      setPutSaving(false)
    }
  }

  React.useEffect(() => {
    const completedUploads = tasks.filter(
      (task) => task.kind === "upload" && task.bucketName === targetEndpoint && task.status === "completed",
    )
    if (completedUploads.length > 0) {
      setRefreshTrigger((n) => n + 1)
    }
  }, [targetEndpoint, tasks])

  const targetOptions = React.useMemo(() => {
    const list = [{ value: bucketName, label: `${bucketName} (${t("Direct Bucket")})` }]
    for (const ap of accessPoints) {
      const alias = ap.alias || ap.name
      if (alias && alias !== bucketName) {
        list.push({ value: alias, label: `${alias} (${t("Access Point Alias")})` })
      }
    }
    if (activeTarget && !list.some((item) => item.value === activeTarget)) {
      list.push({ value: activeTarget, label: `${activeTarget} (${t("Access Point Alias")})` })
    }
    return list
  }, [accessPoints, activeTarget, bucketName, t])

  return (
    <div className="space-y-4 py-2">
      {/* Zonal Session & Target Toolbar */}
      <div className="flex flex-col gap-3 border bg-muted/20 p-3.5 xl:flex-row xl:items-center xl:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[11px] uppercase tracking-wider text-muted-foreground">
              {t("Data-Plane Target")}
            </span>
            <Select value={targetEndpoint} onValueChange={(val) => val && onTargetChange(val)}>
              <SelectTrigger
                aria-label={t("Data-Plane Target")}
                className="min-h-11 max-w-full font-mono text-xs sm:min-h-9 sm:w-80"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {targetOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    <span className="font-mono text-xs">{opt.label}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant={session && !session.isExpired ? "secondary" : "outline"} className="gap-1 font-mono">
              <RiKey2Line className="size-3.5" aria-hidden />
              {sessionLoading
                ? t("Creating session…")
                : session
                  ? `${session.mode} · ${session.remainingSeconds}s`
                  : t("Session idle")}
            </Badge>
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 sm:min-h-8"
              disabled={sessionLoading}
              onClick={() => void inspectSession("ReadWrite")}
            >
              <RiShieldCheckLine className="size-3.5" aria-hidden />
              ReadWrite
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="min-h-11 sm:min-h-8"
              disabled={sessionLoading}
              onClick={() => void inspectSession("ReadOnly")}
            >
              ReadOnly
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-8"
            onClick={() => {
              setFolderName("")
              setFolderDialogOpen(true)
            }}
          >
            <RiFolderAddLine className="size-4" aria-hidden />
            {t("Create Folder")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-11 sm:min-h-8"
            onClick={() => {
              setPutError("")
              setChecksumPutOpen(true)
            }}
          >
            <RiUploadCloudLine className="size-4" aria-hidden />
            {t("Put with Checksum")}
          </Button>
          <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={handleRefresh}>
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Refresh")}
          </Button>
        </div>
      </div>

      {sessionError ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{sessionError}</AlertDescription>
        </Alert>
      ) : null}

      {/* Hierarchical Directory Path Bar */}
      <div className="flex flex-wrap items-center gap-2 border px-3 py-2 text-sm">
        <button
          type="button"
          onClick={() => onPrefixChange("")}
          className="font-mono text-xs font-semibold text-primary hover:underline"
        >
          <bdi dir="ltr">{targetEndpoint}</bdi>
        </button>
        <ObjectPathLinks objectKey={normalizedPrefix} bucketName={targetEndpoint} onClick={handleBreadcrumbClick} />
      </div>

      {/* Zonal Object Table (with inline Append, Atomic Rename, Conditional Delete & Zonal Session) */}
      <ObjectList
        reader={zonalClient?.objectReader ?? null}
        bucket={targetEndpoint}
        isDirectoryBucket
        zonalClient={zonalClient}
        buildPath={buildExpressObjectPath}
        path={normalizedPrefix}
        onOpenInfo={handleOpenInfo}
        onUploadClick={handleUploadClick}
        canUpload={canUpload}
        onRefresh={handleRefresh}
        refreshTrigger={refreshTrigger}
        onPreview={handlePreviewCallback}
      />

      <ObjectUploadPicker
        show={uploadPickerOpen}
        onShowChange={setUploadPickerOpen}
        bucketName={targetEndpoint}
        prefix={normalizedPrefix}
        canUpload={canUpload}
        onUploadFiles={
          zonalClient
            ? async (items) => {
                for (const item of items) {
                  await zonalClient.putObject({
                    key: item.key,
                    body: item.file,
                    contentType: item.file.type || "application/octet-stream",
                  })
                }
              }
            : undefined
        }
        onSuccess={handleRefresh}
      />

      <ObjectInfo
        bucketName={targetEndpoint}
        isDirectoryBucket
        zonalClient={zonalClient}
        objectKey={infoKey}
        open={infoOpen}
        onOpenChange={setInfoOpen}
        onRefresh={handleRefresh}
        onPreview={(params) => void handleOpenPreview(params)}
      />

      <ObjectPreviewModal
        show={showPreview}
        onShowChange={(nextShow) => {
          if (!nextShow) {
            previewRequestIdRef.current += 1
            setPreviewObject(null)
            revokePreviewBlobUrl()
          }
          setShowPreview(nextShow)
        }}
        object={previewObject}
        bucketName={targetEndpoint}
        onDownload={handleDownloadPreview}
      />

      {/* Create Folder Dialog */}
      <Dialog
        open={folderDialogOpen}
        onOpenChange={(open) => !folderSaving && setFolderDialogOpen(open)}
        disablePointerDismissal
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Create Folder")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{`${targetEndpoint}/${normalizedPrefix}`}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <Field>
              <FieldLabel htmlFor="express-folder-name">{t("Folder Name")}</FieldLabel>
              <FieldContent>
                <Input
                  id="express-folder-name"
                  value={folderName}
                  onChange={(e) => setFolderName(e.target.value)}
                  placeholder="checkpoints"
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                />
              </FieldContent>
              <FieldDescription>{t("Creates an explicit slash-delimited directory prefix.")}</FieldDescription>
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setFolderDialogOpen(false)} disabled={folderSaving}>
              {t("Cancel")}
            </Button>
            <Button onClick={() => void handleCreateFolder()} disabled={folderSaving || !folderName.trim()}>
              {folderSaving ? <Spinner className="size-4" /> : null}
              {t("Create")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Checksummed & Conditional PutObject Dialog */}
      <Dialog
        open={checksumPutOpen}
        onOpenChange={(open) => !putSaving && setChecksumPutOpen(open)}
        disablePointerDismissal
      >
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("Put Object with Checksum & Preconditions")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{`${targetEndpoint}/${normalizedPrefix}`}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            {putError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{putError}</AlertDescription>
              </Alert>
            ) : null}
            <Field>
              <FieldLabel htmlFor="express-put-key">{t("Object Key")}</FieldLabel>
              <FieldContent>
                <Input
                  id="express-put-key"
                  value={putObjectKey}
                  onChange={(e) => setPutObjectKey(e.target.value)}
                  placeholder="epoch-01/shard-000.bin"
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                />
              </FieldContent>
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="express-put-checksum">{t("Checksum Algorithm")}</FieldLabel>
                <FieldContent>
                  <Select
                    value={putChecksumAlg}
                    onValueChange={(val) => val && setPutChecksumAlg(val as ExpressChecksumAlgorithm)}
                  >
                    <SelectTrigger id="express-put-checksum" aria-label={t("Checksum Algorithm")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EXPRESS_CHECKSUM_ALGORITHMS.map((alg) => (
                        <SelectItem key={alg.value} value={alg.value}>
                          <span className="font-mono text-xs">{alg.label}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </FieldContent>
              </Field>

              <Field>
                <FieldLabel htmlFor="express-put-condition">{t("Write Precondition")}</FieldLabel>
                <FieldContent>
                  <Select
                    value={putCondition}
                    onValueChange={(val) => val && setPutCondition(val as ExpressWriteCondition)}
                  >
                    <SelectTrigger id="express-put-condition" aria-label={t("Write Precondition")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t("Overwrite (Unconditional)")}</SelectItem>
                      <SelectItem value="if-none-match">If-None-Match: *</SelectItem>
                      <SelectItem value="if-match">If-Match (ETag)</SelectItem>
                    </SelectContent>
                  </Select>
                </FieldContent>
              </Field>
            </div>

            {putCondition === "if-match" ? (
              <Field>
                <FieldLabel htmlFor="express-put-etag">If-Match ETag</FieldLabel>
                <FieldContent>
                  <Input
                    id="express-put-etag"
                    value={putIfMatchEtag}
                    onChange={(e) => setPutIfMatchEtag(e.target.value)}
                    placeholder={'"d41d8cd98f00b204e9800998ecf8427e"'}
                    className="font-mono text-xs"
                    dir="ltr"
                  />
                </FieldContent>
              </Field>
            ) : null}

            <Field>
              <FieldLabel htmlFor="express-put-file">{t("Select File (optional)")}</FieldLabel>
              <FieldContent>
                <Input id="express-put-file" type="file" onChange={(e) => setPutFile(e.target.files?.[0] ?? null)} />
              </FieldContent>
            </Field>

            {!putFile ? (
              <Field>
                <FieldLabel htmlFor="express-put-text">{t("Inline Payload")}</FieldLabel>
                <FieldContent>
                  <Textarea
                    id="express-put-text"
                    value={putTextBody}
                    onChange={(e) => setPutTextBody(e.target.value)}
                    placeholder="S3 Express One Zone payload"
                    className="min-h-24 font-mono text-xs"
                    dir="ltr"
                  />
                </FieldContent>
              </Field>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChecksumPutOpen(false)} disabled={putSaving}>
              {t("Cancel")}
            </Button>
            <Button onClick={() => void handleChecksumPut()} disabled={putSaving || !putObjectKey.trim()}>
              {putSaving ? <Spinner className="size-4" /> : null}
              {t("Upload")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
