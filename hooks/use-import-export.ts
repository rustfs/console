"use client"

import { useState, useCallback, useEffect } from "react"
import { useTranslation } from "react-i18next"
import { useAdmin } from "@/contexts/api-context"
import type { IamImportPreview } from "@/lib/admin-iam-archive"
import { useMessage } from "@/lib/feedback/message"
import { exportFile } from "@/lib/export-file"

export function useImportExport(canImport: boolean) {
  const admin = useAdmin()
  const message = useMessage()
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [offer, setOffer] = useState<{
    admin: typeof admin
    preview?: (file: File) => Promise<IamImportPreview>
  }>()

  useEffect(() => {
    if (!canImport) return
    let current = true
    admin.getIamImporter().then(
      (preview) => current && setOffer({ admin, preview }),
      () => current && setOffer({ admin }),
    )
    return () => {
      current = false
    }
  }, [admin, canImport])

  const exportIamConfig = useCallback(async () => {
    try {
      setIsLoading(true)

      const blob = await admin.exportIamArchive()
      if (!blob) throw new Error("IAM export unavailable")

      const timestamp = new Date().toISOString().slice(0, 19).replace(/[:-]/g, "")
      const fileName = `iam-config-export-${timestamp}.zip`

      const exportResponse = {
        data: blob,
        headers: {
          "content-type": "application/zip",
          filename: encodeURIComponent(fileName),
        },
      }

      exportFile(exportResponse, fileName)
      message.success(t("IAM configuration exported successfully"))
    } catch {
      message.error(t("Failed to export IAM configuration"))
    } finally {
      setIsLoading(false)
    }
  }, [admin, message, t])

  return {
    isLoading,
    exportIamConfig,
    previewIamConfig: offer?.admin === admin ? offer.preview : undefined,
    importPending: canImport && offer?.admin !== admin,
    importUnavailable: offer?.admin === admin && !offer.preview,
  }
}
