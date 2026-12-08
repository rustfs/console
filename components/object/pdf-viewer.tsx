"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useObjectPreviewPdf } from "@/hooks/use-object-preview-pdf"

interface PdfViewerProps {
  url: string
  sizeBytes?: number
  onDownload?: () => Promise<void>
}

export function PdfViewer({ url, sizeBytes, onDownload }: PdfViewerProps) {
  const { t } = useTranslation()
  const { status, blobUrl } = useObjectPreviewPdf({ url, sizeBytes })
  const [frameLoading, setFrameLoading] = React.useState(true)
  const [frameError, setFrameError] = React.useState<string | null>(null)

  React.useEffect(() => {
    setFrameLoading(true)
    setFrameError(null)
  }, [blobUrl])

  if (!url) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground">
        {t("Preview unavailable")}
      </div>
    )
  }

  const errorMessage =
    status === "too-large"
      ? t("File is too large to preview, please download to view")
      : status === "invalid" || status === "error"
        ? t("Preview unavailable")
        : frameError
  const isLoading = status === "loading" || (status === "ready" && frameLoading && !errorMessage)

  return (
    <div className="relative flex min-h-0 w-full flex-1 overflow-hidden bg-muted/20 p-3">
      {isLoading ? (
        <div className="absolute inset-0 z-10 flex items-center justify-center">
          <Spinner className="size-8 text-muted-foreground" />
        </div>
      ) : null}
      {errorMessage ? (
        <div
          className={`flex h-full w-full flex-col items-center justify-center gap-4 p-4 text-center text-sm ${
            status === "too-large" ? "text-muted-foreground" : "text-destructive"
          }`}
        >
          <p role={status === "too-large" ? undefined : "alert"}>{errorMessage}</p>
          {onDownload ? (
            <Button variant="outline" onClick={onDownload}>
              {t("Download")}
            </Button>
          ) : null}
        </div>
      ) : status === "ready" && blobUrl ? (
        <iframe
          key={blobUrl}
          src={blobUrl}
          title={t("Preview")}
          className="h-full w-full border-0 bg-background"
          onLoad={() => {
            setFrameLoading(false)
            setFrameError(null)
          }}
          onError={() => {
            setFrameLoading(false)
            setFrameError(t("Preview unavailable"))
          }}
        >
          <div className="flex h-full items-center justify-center p-4 text-sm text-muted-foreground">
            {t("Preview unavailable")}
          </div>
        </iframe>
      ) : null}
      {isLoading ? (
        <div className="sr-only" aria-live="polite">
          {t("Loading…")}
        </div>
      ) : null}
      <noscript>
        <div className="flex h-full items-center justify-center p-4 text-sm text-muted-foreground">
          {t("Preview unavailable")}
        </div>
      </noscript>
    </div>
  )
}
