"use client"

import { useFormatBytes } from "@/contexts/storage-unit-context"
import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiDownloadLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Item, ItemContent, ItemHeader, ItemTitle } from "@/components/ui/item"
import { ObjectIdentifiers } from "@/components/object/identifiers"
import { useObject } from "@/hooks/use-object"
import { useAdmin } from "@/contexts/api-context"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { useMessage } from "@/lib/feedback/message"
import { downloadUrl } from "@/lib/export-file"
import { getAttachmentContentDisposition } from "@/lib/content-disposition"
import { normalizeDateToIso } from "@/lib/safe-date"
import { formatDateTimeWithOffset } from "@/lib/functions"

interface ObjectViewProps {
  bucketName: string
  objectKey: string
}

export function ObjectView({ bucketName, objectKey }: ObjectViewProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const { headObject, getSignedUrl } = useObject(bucketName)
  const { inspectObject } = useAdmin()
  const { canCapability, checkCapability } = usePermissions()
  const context = { bucket: bucketName, objectKey }
  const canRead = canCapability("objects.view", context)
  const canDownload = canCapability("objects.download", context)
  useCapabilityChecks(
    objectKey
      ? [
          { capability: "objects.view", context },
          { capability: "objects.download", context },
        ]
      : [],
  )
  const [result, setResult] = React.useState<{
    scope: object
    data: Record<string, unknown> | null
    denied?: boolean
  }>()
  const [attempt, setAttempt] = React.useState(0)
  const scope = React.useMemo(
    () => ({ bucketName, objectKey, inspectObject, canRead, attempt }),
    [bucketName, objectKey, inspectObject, canRead, attempt],
  )
  const object = canRead && result?.scope === scope ? result.data : undefined

  React.useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    if (objectKey && canRead) {
      const read = async () => {
        const projection = await inspectObject(bucketName, { object: objectKey }, signal)
        if (signal.aborted) return
        const meta = projection ? projection.metadata : await headObject(objectKey)
        if (!signal.aborted) setResult({ scope, data: { ...meta, Key: objectKey } })
      }
      void read().catch((error) => {
        if (!signal.aborted) setResult({ scope, data: null, denied: error?.status === 403 })
      })
    }
    return () => controller.abort()
  }, [bucketName, objectKey, canRead, headObject, inspectObject, scope])

  const download = async () => {
    if (!canDownload || !objectKey) return
    try {
      if (!(await checkCapability("objects.download", context))) {
        message.error(t("Access Denied"))
        return
      }
      const filename = objectKey.split("/").pop() ?? ""
      const url = await getSignedUrl(objectKey, 3600, getAttachmentContentDisposition(filename))
      downloadUrl(url, filename)
      message.success(t("Download ready"))
    } catch (err) {
      message.error((err as Error)?.message ?? t("Download Failed"))
    }
  }

  const objectSize =
    typeof object?.ContentLength === "number" || typeof object?.ContentLength === "bigint"
      ? object.ContentLength
      : undefined
  const lastModified = normalizeDateToIso((object?.LastModified as string | Date | undefined) ?? undefined)
  const identifiers = objectKey ? <ObjectIdentifiers bucketName={bucketName} objectKey={objectKey} /> : null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {canDownload ? (
          <Button variant="outline" size="sm" onClick={download}>
            <RiDownloadLine className="size-4" aria-hidden />
            {t("Download")}
          </Button>
        ) : null}
      </div>

      {!canRead ? (
        <div className="space-y-3">
          {identifiers}
          <p role="status">{t("Object details unavailable")}</p>
        </div>
      ) : object === undefined ? (
        <div className="space-y-3">
          {identifiers}
          <p role="status">{t("Loading…")}</p>
        </div>
      ) : object === null ? (
        <div className="space-y-3">
          {identifiers}
          <div className="flex items-center gap-3" role="alert">
            {result?.denied ? t("Access Denied") : t("Object details unavailable")}
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setResult(undefined)
                setAttempt((n) => n + 1)
              }}
            >
              {t("Retry")}
            </Button>
          </div>
        </div>
      ) : (
        <Item variant="outline" className="flex-col items-stretch gap-4">
          <ItemHeader className="items-center">
            <ItemTitle>{t("Info")}</ItemTitle>
          </ItemHeader>
          <ItemContent className="space-y-3 text-sm">
            <div className="flex items-center justify-between">
              <span className="font-medium text-muted-foreground">{t("Object Name")}</span>
              <span className="max-w-[60%] truncate" title={String(object?.Key ?? "")}>
                {String(object?.Key ?? "")}
              </span>
            </div>
            {identifiers}
            <div className="flex items-center justify-between">
              <span className="font-medium text-muted-foreground">{t("Object Size")}</span>
              <span title={objectSize?.toString()}>{formatBytes(objectSize, "-")}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-muted-foreground">{t("Object Type")}</span>
              <span className="max-w-[60%] truncate">{String(object?.ContentType ?? "-")}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="font-medium text-muted-foreground">ETag</span>
              <span>{String(object?.ETag ?? "-")}</span>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-3">
              <span className="font-medium text-muted-foreground">{t("Last Modified Time")}</span>
              <time
                className="max-w-[60%] min-w-0 text-end"
                dateTime={lastModified || undefined}
                title={lastModified || undefined}
                dir="ltr"
              >
                {formatDateTimeWithOffset(lastModified, "-")}
              </time>
            </div>
          </ItemContent>
        </Item>
      )}
    </div>
  )
}
