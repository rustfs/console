"use client"

import * as React from "react"
import { ChecksumAlgorithm, PutObjectCommand } from "@aws-sdk/client-s3"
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
import { useS3Optional } from "@/contexts/s3-context"
import { useTasks } from "@/contexts/task-context"
import { useObject } from "@/hooks/use-object"
import { usePermissions } from "@/hooks/use-permissions"
import { useS3ExpressActions, useS3ExpressSession } from "@/hooks/use-s3-express"
import { getAttachmentContentDisposition } from "@/lib/content-disposition"
import { downloadUrl } from "@/lib/export-file"
import { useMessage } from "@/lib/feedback/message"
import { createObjectPreviewInfo } from "@/lib/object-preview"
import type { S3ControlAccessPointSummary } from "@/lib/s3-control"

const EXPRESS_CHECKSUM_ALGORITHMS = [
  { label: "CRC32C", value: ChecksumAlgorithm.CRC32C },
  { label: "CRC32", value: ChecksumAlgorithm.CRC32 },
  { label: "CRC64NVME", value: ChecksumAlgorithm.CRC64NVME },
  { label: "SHA256", value: ChecksumAlgorithm.SHA256 },
  { label: "SHA1", value: ChecksumAlgorithm.SHA1 },
] as const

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
  const s3Client = useS3Optional()
  const tasks = useTasks()
  const { mayCapability } = usePermissions()
  const expressActions = useS3ExpressActions()
  const targetEndpoint = activeTarget || bucketName
  const objectApi = useObject(targetEndpoint)
  const { session, loading: sessionLoading, error: sessionError, inspectSession } = useS3ExpressSession(targetEndpoint)

  const [accessPoints, setAccessPoints] = React.useState<S3ControlAccessPointSummary[]>([])
  const [refreshTrigger, setRefreshTrigger] = React.useState(0)
  const [uploadPickerOpen, setUploadPickerOpen] = React.useState(false)
  const [infoOpen, setInfoOpen] = React.useState(false)
  const [infoKey, setInfoKey] = React.useState<string | null>(null)
  const [showPreview, setShowPreview] = React.useState(false)
  const [previewObject, setPreviewObject] = React.useState<Record<string, unknown> | null>(null)

  // Create Folder Dialog
  const [folderDialogOpen, setFolderDialogOpen] = React.useState(false)
  const [folderName, setFolderName] = React.useState("")
  const [folderSaving, setFolderSaving] = React.useState(false)

  // Direct Checksummed / Conditional PutObject Dialog
  const [checksumPutOpen, setChecksumPutOpen] = React.useState(false)
  const [putObjectKey, setPutObjectKey] = React.useState("")
  const [putChecksumAlg, setPutChecksumAlg] = React.useState<ChecksumAlgorithm>(ChecksumAlgorithm.CRC32C)
  const [putCondition, setPutCondition] = React.useState<ExpressWriteCondition>("none")
  const [putIfMatchEtag, setPutIfMatchEtag] = React.useState("")
  const [putFile, setPutFile] = React.useState<File | null>(null)
  const [putTextBody, setPutTextBody] = React.useState("")
  const [putSaving, setPutSaving] = React.useState(false)
  const [putError, setPutError] = React.useState("")

  const normalizedPrefix = prefix ? (prefix.endsWith("/") ? prefix : `${prefix}/`) : ""
  const canUpload = mayCapability("objects.upload", { bucket: bucketName, prefix: normalizedPrefix })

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

  const handleBreadcrumbClick = (segmentPath: string) => {
    const clean = segmentPath.replace(/^\/+/, "")
    onPrefixChange(clean ? `${clean}/` : "")
  }

  const handleRefresh = () => {
    setRefreshTrigger((n) => n + 1)
  }

  const handleOpenPreview = React.useCallback(
    async ({ key, data }: { key?: string; data?: Record<string, unknown> }) => {
      if (!key) return
      const info = data ?? (await objectApi.getObjectInfo(key))
      setPreviewObject(createObjectPreviewInfo(key, info))
      setShowPreview(true)
    },
    [objectApi],
  )

  const handleDownloadPreview = async () => {
    const key = previewObject?.Key as string | undefined
    if (!key) return
    try {
      const fileName = key.split("/").pop() || "download"
      const url = await objectApi.getSignedUrl(key, 300, getAttachmentContentDisposition(fileName))
      downloadUrl(url, fileName)
    } catch (err) {
      message.error((err as Error)?.message || t("Download Failed"))
    }
  }

  const handleCreateFolder = async () => {
    if (!s3Client || folderSaving) return
    const clean = folderName.trim().replace(/^\/+|\/+$/g, "")
    if (!clean) return
    setFolderSaving(true)
    try {
      const folderKey = `${normalizedPrefix}${clean}/`
      await s3Client.send(
        new PutObjectCommand({
          Bucket: targetEndpoint,
          Key: folderKey,
          Body: new Uint8Array(0),
          ContentType: "application/x-directory",
        }),
      )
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
    if (!s3Client || putSaving) return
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
      await s3Client.send(
        new PutObjectCommand({
          Bucket: targetEndpoint,
          Key: fullKey,
          Body: payloadBytes,
          ContentType: putFile?.type || "application/octet-stream",
          ChecksumAlgorithm: putChecksumAlg,
          ...(putCondition === "if-none-match" ? { IfNoneMatch: "*" } : {}),
          ...(putCondition === "if-match" ? { IfMatch: putIfMatchEtag.trim() } : {}),
        }),
      )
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

      {/* Zonal Object Table (with inline Append, Atomic Rename, Conditional Delete & 300s Presign) */}
      <ObjectList
        bucket={targetEndpoint}
        isDirectoryBucket
        buildPath={buildExpressObjectPath}
        path={normalizedPrefix}
        onOpenInfo={(_b, key) => {
          setInfoKey(key)
          setInfoOpen(true)
        }}
        onUploadClick={() => setUploadPickerOpen(true)}
        canUpload={canUpload}
        onRefresh={handleRefresh}
        refreshTrigger={refreshTrigger}
        onPreview={(params) => void handleOpenPreview(params)}
      />

      <ObjectUploadPicker
        show={uploadPickerOpen}
        onShowChange={setUploadPickerOpen}
        bucketName={targetEndpoint}
        prefix={normalizedPrefix}
        canUpload={canUpload}
        onSuccess={handleRefresh}
      />

      <ObjectInfo
        bucketName={targetEndpoint}
        objectKey={infoKey}
        open={infoOpen}
        onOpenChange={setInfoOpen}
        onRefresh={handleRefresh}
        onPreview={(params) => void handleOpenPreview(params)}
      />

      <ObjectPreviewModal
        show={showPreview}
        onShowChange={setShowPreview}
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
                    onValueChange={(val) => val && setPutChecksumAlg(val as ChecksumAlgorithm)}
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
