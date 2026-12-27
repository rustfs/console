"use client"

import { useState, useCallback, useEffect } from "react"
import { useTranslation } from "react-i18next"
import { useAdmin, useApi } from "@/contexts/api-context"
import type { IamImportPreview } from "@/lib/admin-iam-archive"
import { useMessage } from "@/lib/feedback/message"
import { readImportReport } from "@/lib/iam-import"
import { exportFile } from "@/lib/export-file"

export function useImportExport(canImport: boolean) {
  const api = useApi()
  const admin = useAdmin()
  const message = useMessage()
  const { t } = useTranslation()
  const [isLoading, setIsLoading] = useState(false)
  const [offer, setOffer] = useState<{
    admin: typeof admin
    preview?: (file: File) => Promise<IamImportPreview>
    failed?: boolean
  }>()

  useEffect(() => {
    if (!canImport) return
    let current = true
    admin.getIamImporter().then(
      (preview) => current && setOffer({ admin, preview }),
      () => current && setOffer({ admin, failed: true }),
    )
    return () => {
      current = false
    }
  }, [admin, canImport])

  const exportIamConfig = useCallback(async () => {
    try {
      setIsLoading(true)

      let blob = await admin.exportIamArchive()
      if (blob === undefined) {
        const response = await api.request(
          "/export-iam",
          {
            method: "GET",
            redirect: "error",
            suppress403Redirect: true,
            headers: { Accept: "application/zip" },
          },
          false,
        )
        if (!(response instanceof Response)) throw new Error("No response")
        blob = await response.blob()
      }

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
  }, [admin, api, message, t])

  const importIamConfig = useCallback(
    async (file: File) => {
      try {
        setIsLoading(true)

        const response = await api.put("/import-iam", file, {
          redirect: "error",
          suppressBodyLogging: true,
          suppress403Redirect: true,
          headers: { "Content-Type": "application/zip" },
        })

        return readImportReport(response)
      } catch (error) {
        message.error(t("Failed to import IAM configuration"))
        throw error
      } finally {
        setIsLoading(false)
      }
    },
    [api, message, t],
  )

  return {
    isLoading,
    exportIamConfig,
    importIamConfig,
    previewIamConfig: offer?.admin === admin ? offer.preview : undefined,
    importPending: canImport && offer?.admin !== admin,
    importUnavailable: offer?.admin === admin && offer.failed,
  }
}
