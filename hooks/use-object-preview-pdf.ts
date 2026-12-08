"use client"

import { useEffect, useState } from "react"
import { MAX_PDF_PREVIEW_BYTES, readObjectPreviewPdf } from "@/lib/object-preview"

interface PreviewPdfOptions {
  show?: boolean
  url: string
  sizeBytes?: number
}

interface PreviewPdfResult {
  url: string
  status: "ready" | "too-large" | "invalid" | "error"
  blobUrl: string
}

export function useObjectPreviewPdf({ show = true, url, sizeBytes }: PreviewPdfOptions) {
  const [result, setResult] = useState<PreviewPdfResult | null>(null)
  const shouldLoad = show && Boolean(url)
  const isOversized = typeof sizeBytes === "number" && Number.isFinite(sizeBytes) && sizeBytes > MAX_PDF_PREVIEW_BYTES

  useEffect(() => {
    setResult(null)
    if (!shouldLoad || isOversized) return

    let cancelled = false
    let objectUrl: string | null = null
    const controller = new AbortController()

    fetch(url, { signal: controller.signal, credentials: "omit" })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return readObjectPreviewPdf(response)
      })
      .then((parsed) => {
        if (cancelled || controller.signal.aborted) return
        if (parsed.status !== "ready") {
          setResult({ url, status: parsed.status, blobUrl: "" })
          return
        }
        objectUrl = URL.createObjectURL(parsed.blob)
        setResult({ url, status: "ready", blobUrl: objectUrl })
      })
      .catch(() => {
        if (!cancelled && !controller.signal.aborted) {
          setResult({ url, status: "error", blobUrl: "" })
        }
      })

    return () => {
      cancelled = true
      controller.abort()
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl)
        objectUrl = null
      }
    }
  }, [shouldLoad, isOversized, url])

  if (!shouldLoad) return { status: "idle" as const, blobUrl: "" }
  if (isOversized) return { status: "too-large" as const, blobUrl: "" }
  if (result?.url !== url) return { status: "loading" as const, blobUrl: "" }
  return { status: result.status, blobUrl: result.blobUrl }
}
