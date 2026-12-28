"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiFileCopyLine, RiEyeLine, RiDownloadCloud2Line, RiDeleteBin5Line, RiLoopLeftLine } from "@remixicon/react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogBody, DialogDescription, DialogContent, DialogHeader, DialogTitle } from "@/components/dialog"
import { Spinner } from "@/components/ui/spinner"
import { DataTable } from "@/components/data-table/data-table"
import { useDataTable } from "@/hooks/use-data-table"
import { useObject } from "@/hooks/use-object"
import { useAdmin } from "@/contexts/api-context"
import { useKvDirectory } from "@/components/kv-cache/directory"
import { ObjectJobDialog } from "@/components/object/job-dialog"
import type { ObjectJob } from "@/lib/admin-object-jobs"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import { copyToClipboard } from "@/lib/clipboard"
import { downloadUrl } from "@/lib/export-file"
import { getAttachmentContentDisposition } from "@/lib/content-disposition"
import { formatDateTime } from "@/lib/functions"
import { GetObjectCommand } from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { prefixPresignedUrl } from "@/lib/api-prefix-middleware"
import { useS3 } from "@/contexts/s3-context"
import type { ColumnDef } from "@tanstack/react-table"

interface VersionRow {
  VersionId?: string
  LastModified?: Date
  Size?: number | bigint
  DeleteMarker?: boolean
  Key?: string
  IsLatest?: boolean
}

interface ObjectVersionsProps {
  bucketName: string
  objectKey: string
  visible: boolean
  onClose: () => void
  onPreview: (versionId: string) => void
  onRefreshParent: () => void
}

export function ObjectVersions({
  bucketName,
  objectKey,
  visible,
  onClose,
  onPreview,
  onRefreshParent,
}: ObjectVersionsProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const dialog = useDialog()
  const { listObjectVersions, deleteObject, restoreObjectVersion } = useObject(bucketName)
  const { searchObjectVersions, getObjectDeletion } = useAdmin()
  const { names: kvBuckets } = useKvDirectory()
  const [deletion, setDeletion] = React.useState<{ bucket: string; object: string; job: ObjectJob }>()
  const { canCapability, checkCapability, hasPendingChecks } = usePermissions()
  const client = useS3()

  const request = React.useRef<AbortController | null>(null)
  const cursors = React.useRef(new Set<string>())
  const loadedVersions = React.useRef(new Set<string>())
  const [projected, setProjected] = React.useState(false)
  const [next, setNext] = React.useState<string>()
  const [expanded, setExpanded] = React.useState<string>()
  const [error, setError] = React.useState("")
  const [versions, setVersions] = React.useState<VersionRow[]>([])
  const [loading, setLoading] = React.useState(false)
  const [deletingVersionId, setDeletingVersionId] = React.useState<string | null>(null)
  useCapabilityChecks(
    visible && objectKey
      ? [
          { capability: "objects.version.list", context: { bucket: bucketName, prefix: objectKey } },
          ...(projected ? [] : versions).flatMap((version) => {
            const context = { bucket: bucketName, objectKey, versionId: version.VersionId }
            return [
              { capability: "objects.version.preview" as const, context },
              { capability: "objects.version.download" as const, context },
              { capability: "objects.version.delete" as const, context },
              { capability: "objects.version.restore" as const, context },
            ]
          }),
        ]
      : [],
  )

  const allowed =
    visible && !!objectKey && canCapability("objects.version.list", { bucket: bucketName, prefix: objectKey })
  const fetchVersions = React.useCallback(
    async (pageToken?: string) => {
      if (!allowed) return
      request.current?.abort()
      const controller = new AbortController()
      request.current = controller
      const { signal } = controller
      if (!pageToken) {
        cursors.current.clear()
        loadedVersions.current.clear()
        setVersions([])
      }
      setLoading(true)
      setExpanded(undefined)
      setNext(undefined)
      setError("")
      try {
        const page = await searchObjectVersions(bucketName, { object: objectKey, pageSize: 50, pageToken }, signal)
        if (signal.aborted) return
        if (page) {
          if (page.nextPageToken && cursors.current.has(page.nextPageToken)) throw new Error("Repeated version cursor")
          if (page.rows.some((row) => loadedVersions.current.has(row.VersionId)))
            throw new Error("Repeated object version")
          for (const row of page.rows) loadedVersions.current.add(row.VersionId)
          if (page.nextPageToken) cursors.current.add(page.nextPageToken)
          setProjected(true)
          setVersions((previous) => (pageToken ? [...previous, ...page.rows] : page.rows))
          setNext(page.nextPageToken)
          return
        }
        if (pageToken) throw new Error("Invalid legacy version cursor")
        if (!(await checkCapability("objects.version.list", { bucket: bucketName, prefix: objectKey }))) {
          if (!signal.aborted) setError(t("Access Denied"))
          return
        }
        if (signal.aborted) return
        const response = await listObjectVersions(objectKey)
        if (!signal.aborted) {
          setProjected(false)
          setVersions((response as { Versions?: VersionRow[] }).Versions ?? [])
        }
      } catch (error) {
        if (signal.aborted) return
        const status = (error as { status?: number })?.status
        if (status === 401 || status === 403) setVersions([])
        setError(status === 403 ? t("Access Denied") : t("Failed to fetch versions"))
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    },
    [allowed, objectKey, bucketName, checkCapability, listObjectVersions, searchObjectVersions, t],
  )

  React.useEffect(() => {
    if (allowed) void fetchVersions()
    else {
      setVersions([])
      setNext(undefined)
      setError("")
      setLoading(false)
    }
    return () => request.current?.abort()
  }, [allowed, fetchVersions])

  const copyVersionId = React.useCallback(
    async (versionId: string) => {
      if (!versionId) return
      try {
        await copyToClipboard(versionId)
        message.success(t("Copy Success"))
      } catch {
        message.error(t("Copy Failed"))
      }
    },
    [message, t],
  )

  const getSignedUrlWithVersion = React.useCallback(
    async (key: string, versionId: string, expiresIn = 3600, responseContentDisposition?: string) => {
      const command = new GetObjectCommand({
        Bucket: bucketName,
        Key: key,
        VersionId: versionId === "00000000-0000-0000-0000-000000000000" ? undefined : versionId,
        ResponseContentDisposition: responseContentDisposition,
      })
      return prefixPresignedUrl(client, await getSignedUrl(client, command, { expiresIn }), bucketName)
    },
    [bucketName, client],
  )

  const downloadVersion = React.useCallback(
    async (row: VersionRow) => {
      const versionId = row.VersionId ?? ""
      try {
        if (
          !(await checkCapability("objects.version.download", {
            bucket: bucketName,
            objectKey,
            versionId,
          }))
        ) {
          message.error(t("Access Denied"))
          return
        }
        const filename = objectKey.split("/").pop() ?? ""
        const url = await getSignedUrlWithVersion(objectKey, versionId, 3600, getAttachmentContentDisposition(filename))
        downloadUrl(url, filename)
        message.success(t("Download ready"))
      } catch (err) {
        message.error((err as Error)?.message ?? t("Download Failed"))
      }
    },
    [bucketName, checkCapability, getSignedUrlWithVersion, objectKey, message, t],
  )

  const deleteVersion = React.useCallback(
    async (row: VersionRow) => {
      const versionId = row.VersionId
      if (!versionId) return
      setDeletingVersionId(versionId)
      try {
        if (!(await checkCapability("objects.version.delete", { bucket: bucketName, objectKey, versionId }))) {
          message.error(t("Access Denied"))
          return
        }
        if (kvBuckets.has(bucketName)) {
          message.error(t("Access Denied"))
          return
        }
        const submit = await getObjectDeletion()
        if (submit) {
          const job = await submit(bucketName, {
            scope: "EXACT",
            object: objectKey,
            versionId,
            confirm: true,
            allVersions: false,
          })
          setDeletion({ bucket: bucketName, object: objectKey, job })
          return
        }
        await deleteObject(objectKey, versionId)
        message.success(t("Delete Success"))
        await fetchVersions()
        onRefreshParent()
      } catch (err) {
        message.error((err as { status?: number })?.status === 403 ? t("Access Denied") : t("Delete Failed"))
      } finally {
        setDeletingVersionId(null)
      }
    },
    [
      bucketName,
      checkCapability,
      deleteObject,
      getObjectDeletion,
      kvBuckets,
      objectKey,
      message,
      t,
      fetchVersions,
      onRefreshParent,
    ],
  )
  function finishDeletion(success: boolean) {
    setDeletion(undefined)
    if (success) message.success(t("Delete Success"))
    void fetchVersions()
    onRefreshParent()
  }

  const restoreVersion = React.useCallback(
    (row: VersionRow) => {
      const versionId = row.VersionId
      if (!versionId || row.IsLatest) return

      dialog.warning({
        title: t("Restore Version"),
        content: t("This will copy the selected historical version and make it the current object version."),
        positiveText: t("Restore"),
        negativeText: t("Cancel"),
        onPositiveClick: async () => {
          try {
            if (!(await checkCapability("objects.version.restore", { bucket: bucketName, objectKey, versionId }))) {
              message.error(t("Access Denied"))
              return false
            }
            await restoreObjectVersion(objectKey, versionId)
            message.success(t("Restore Success"))
            await fetchVersions()
            onRefreshParent()
          } catch (err) {
            message.error((err as Error)?.message ?? t("Restore Failed"))
            return false
          }
        },
      })
    },
    [bucketName, checkCapability, dialog, fetchVersions, message, objectKey, onRefreshParent, restoreObjectVersion, t],
  )

  const versionStats = React.useMemo(
    () => ({
      count: versions.length,
      totalSize: versions.reduce<bigint | undefined>((total, row) => {
        if (row.DeleteMarker || total === undefined) return total
        return row.Size === undefined ? undefined : total + BigInt(row.Size)
      }, 0n),
    }),
    [versions],
  )

  const columns: ColumnDef<VersionRow>[] = React.useMemo(
    () => [
      {
        id: "versionId",
        accessorKey: "VersionId",
        enableSorting: false,
        header: () => t("VersionId"),
        cell: ({ row }) => {
          const versionId = row.original.VersionId ?? ""
          return (
            <div className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 truncate font-mono text-sm" title={versionId}>
                {versionId}
              </span>
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0"
                onClick={() => copyVersionId(versionId)}
                title={t("Copy")}
                aria-label={t("Copy")}
              >
                <RiFileCopyLine className="size-3" aria-hidden />
              </Button>
              {row.original.DeleteMarker && <Badge variant="outline">{t("Delete Marker")}</Badge>}
              {row.original.IsLatest ? (
                <Badge variant="secondary" className="shrink-0">
                  {t("Current")}
                </Badge>
              ) : null}
            </div>
          )
        },
        meta: { minWidth: 300 },
      },
      {
        id: "lastModified",
        accessorFn: (row) => (row.LastModified ? new Date(row.LastModified).getTime() : 0),
        header: () => t("LastModified"),
        cell: ({ row }) => (row.original.LastModified ? formatDateTime(row.original.LastModified) : ""),
        meta: { width: 200 },
      },
      {
        id: "size",
        accessorFn: (row) => row.Size ?? 0,
        header: () => t("Size"),
        cell: ({ row }) => (row.original.DeleteMarker ? "-" : formatBytes(row.original.Size, "-")),
        meta: { width: 140 },
      },
      {
        id: "actions",
        enableSorting: false,
        header: () => t("Action"),
        cell: ({ row }) => {
          const objectContext = {
            bucket: bucketName,
            objectKey,
            versionId: row.original.VersionId,
          }

          const versionId = row.original.VersionId
          if (!versionId) return null
          if (projected && versionId !== expanded) {
            return (
              <Button variant="outline" size="sm" onClick={() => setExpanded(versionId)}>
                {t("Actions")}
              </Button>
            )
          }
          const canRead = !row.original.DeleteMarker
          const canMutate = versionId !== "00000000-0000-0000-0000-000000000000"
          const preview = canRead && canCapability("objects.version.preview", objectContext)
          const restore =
            canRead && canMutate && !row.original.IsLatest && canCapability("objects.version.restore", objectContext)
          const download = canRead && canCapability("objects.version.download", objectContext)
          const remove = canMutate && canCapability("objects.version.delete", objectContext)
          if (projected && !preview && !restore && !download && !remove)
            return (
              <span className="text-muted-foreground">{hasPendingChecks() ? t("Loading") : t("Access Denied")}</span>
            )
          return (
            <div className="flex flex-wrap gap-2">
              {preview ? (
                <Button variant="outline" size="sm" onClick={() => onPreview(row.original.VersionId ?? "")}>
                  <RiEyeLine className="size-4" aria-hidden />
                  {t("Preview")}
                </Button>
              ) : null}
              {restore ? (
                <Button variant="outline" size="sm" onClick={() => restoreVersion(row.original)}>
                  <RiLoopLeftLine className="size-4" aria-hidden />
                  {t("Restore")}
                </Button>
              ) : null}
              {download ? (
                <Button variant="outline" size="sm" onClick={() => downloadVersion(row.original)}>
                  <RiDownloadCloud2Line className="size-4" aria-hidden />
                  {t("Download")}
                </Button>
              ) : null}
              {remove ? (
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={deletingVersionId === row.original.VersionId}
                  onClick={() => deleteVersion(row.original)}
                >
                  {deletingVersionId === row.original.VersionId ? (
                    <Spinner className="size-4" aria-hidden />
                  ) : (
                    <RiDeleteBin5Line className="size-4" aria-hidden />
                  )}
                  {t("Delete")}
                </Button>
              ) : null}
            </div>
          )
        },
        meta: { minWidth: 360 },
      },
    ],
    [
      formatBytes,
      t,
      projected,
      expanded,
      onPreview,
      copyVersionId,
      restoreVersion,
      downloadVersion,
      deleteVersion,
      canCapability,
      hasPendingChecks,
      bucketName,
      objectKey,
      deletingVersionId,
    ],
  )

  const { table } = useDataTable<VersionRow>({
    data: versions,
    columns,
    disablePagination: true,
  })

  return (
    <Dialog open={visible} onOpenChange={(open) => !open && onClose()} disablePointerDismissal>
      {visible && deletion?.bucket === bucketName && deletion.object === objectKey && (
        <ObjectJobDialog
          key={deletion.job.name}
          initial={deletion.job}
          title={t("Delete")}
          onSuccess={() => finishDeletion(true)}
          onClose={() => finishDeletion(false)}
        />
      )}
      <DialogContent className="max-h-[85dvh] sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>{t("Object Versions")}</DialogTitle>
          <DialogDescription className="break-all font-mono">{objectKey}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-5">
          {" "}
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
            {next && <span>{t("Loaded objects only")}</span>}
            <span>
              {t("Versions")}: <span className="font-medium text-foreground">{versionStats.count}</span>
            </span>
            <span>
              {t("Total")} {t("Size")}:{" "}
              <span className="font-medium text-foreground">{formatBytes(versionStats.totalSize, "-")}</span>
            </span>
          </div>
          <DataTable table={table} isLoading={loading && !versions.length} emptyTitle={t("No Versions")} />
          {next && (
            <Button variant="outline" disabled={loading} onClick={() => void fetchVersions(next)}>
              {t("Load more")}
            </Button>
          )}
          {error && (
            <div role="alert" className="flex items-center gap-3 text-sm text-destructive">
              {error}
              <Button variant="outline" size="sm" onClick={() => void fetchVersions()}>
                {t("Refresh")}
              </Button>
            </div>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  )
}
