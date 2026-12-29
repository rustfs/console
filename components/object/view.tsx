"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiDownloadLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { isMissingObject } from "@/lib/s3-location"
import { ObjectSummary } from "@/components/object/summary"
import { ObjectIdentifiers } from "@/components/object/identifiers"
import { useObject } from "@/hooks/use-object"
import { useAdmin } from "@/contexts/api-context"
import { useCapabilityChecks, usePermissions } from "@/hooks/use-permissions"
import { useMessage } from "@/lib/feedback/message"

interface ObjectViewProps {
  bucketName: string
  objectKey: string
}

export function ObjectView({ bucketName, objectKey }: ObjectViewProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const { downloadObject } = useObject(bucketName)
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
    revision?: string
    data: Record<string, unknown> | null
    denied?: boolean
    missing?: boolean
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
        if (!projection) throw new Error("Object details unavailable")
        const meta = projection.metadata
        if (!signal.aborted) setResult({ scope, revision: projection.revision, data: { ...meta, Key: objectKey } })
      }
      void read().catch((error) => {
        if (!signal.aborted)
          setResult({ scope, data: null, denied: error?.status === 403, missing: isMissingObject(error) })
      })
    }
    return () => controller.abort()
  }, [bucketName, objectKey, canRead, inspectObject, scope])

  const download = async () => {
    if (!canDownload || !objectKey) return
    try {
      if (!(await checkCapability("objects.download", context))) {
        message.error(t("Access Denied"))
        return
      }
      const filename = objectKey.split("/").pop() ?? ""
      await downloadObject(objectKey, filename, undefined, result?.scope === scope ? result.revision : undefined)
      message.success(t("Download ready"))
    } catch (err) {
      message.error((err as Error)?.message ?? t("Download Failed"))
    }
  }

  const identifiers = objectKey ? (
    <ObjectIdentifiers bucketName={bucketName} objectKey={objectKey} etag={object?.ETag} />
  ) : null

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {canDownload ? (
          <Button variant="outline" size="sm" className="max-sm:min-h-11" onClick={download}>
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
        <div className="grid min-w-0 gap-6 border p-5 lg:grid-cols-2 lg:gap-8">
          <ObjectSummary objectKey={objectKey} object={object} />
          <div className="min-w-0 border-t pt-5 lg:border-s lg:border-t-0 lg:ps-8 lg:pt-0">{identifiers}</div>
        </div>
      )}
    </div>
  )
}
