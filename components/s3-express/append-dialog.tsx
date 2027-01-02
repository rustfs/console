"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine, RiUpload2Line } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Field, FieldContent, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useS3ExpressSession } from "@/hooks/use-s3-express"
import { useMessage } from "@/lib/feedback/message"
import {
  classifyExpressObjectError,
  getAppendPayloadByteLength,
  MAX_APPEND_CHUNK_BYTES,
  MAX_APPEND_PARTS,
  type S3ExpressZonalClient,
} from "@/lib/s3-express"

interface ObjectAppendDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bucketName: string
  objectKey: string | null
  initialSize?: number
  zonalClient?: S3ExpressZonalClient | null
  onSuccess?: () => void
  finalFocus?: () => HTMLElement | null
}

export function ObjectAppendDialog({
  open,
  onOpenChange,
  bucketName,
  objectKey,
  initialSize,
  zonalClient: zonalClientProp,
  onSuccess,
  finalFocus,
}: ObjectAppendDialogProps) {
  const { t } = useTranslation()
  const formatBytes = useFormatBytes()
  const message = useMessage()
  const { zonalClient: sessionZonalClient } = useS3ExpressSession(zonalClientProp ? "" : bucketName)
  const zonalClient = zonalClientProp ?? sessionZonalClient

  const [mode, setMode] = React.useState<"text" | "file">("text")
  const [textPayload, setTextPayload] = React.useState("")
  const [selectedFile, setSelectedFile] = React.useState<File | null>(null)
  const [offsetInput, setOffsetInput] = React.useState(initialSize !== undefined ? String(initialSize) : "0")
  const [currentSize, setCurrentSize] = React.useState<number | null>(initialSize ?? null)
  const [loadingOffset, setLoadingOffset] = React.useState(false)
  const [offsetError, setOffsetError] = React.useState("")
  const [submitError, setSubmitError] = React.useState("")
  const [errorKind, setErrorKind] = React.useState<ReturnType<typeof classifyExpressObjectError> | null>(null)
  const [submitting, setSubmitting] = React.useState(false)
  const submittingRef = React.useRef(false)
  const requestIdRef = React.useRef(0)

  const loadCurrentOffset = React.useCallback(async () => {
    if (!objectKey || !zonalClient) return
    const requestId = ++requestIdRef.current
    setLoadingOffset(true)
    setOffsetError("")
    try {
      const head = await zonalClient.headObject(objectKey)
      if (requestId !== requestIdRef.current) return
      const len = typeof head?.ContentLength === "number" && head.ContentLength >= 0 ? head.ContentLength : 0
      setCurrentSize(len)
      setOffsetInput(String(len))
      setErrorKind((prev) => (prev === "invalidWriteOffset" ? null : prev))
    } catch (error) {
      if (requestId !== requestIdRef.current) return
      const status =
        (error as { status?: number; $metadata?: { httpStatusCode?: number } })?.status ??
        (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
      if (status === 404) {
        setCurrentSize(0)
        setOffsetInput("0")
      } else {
        setOffsetError(error instanceof Error ? error.message : t("Unable to read current object offset"))
      }
    } finally {
      if (requestId === requestIdRef.current) setLoadingOffset(false)
    }
  }, [objectKey, t, zonalClient])

  React.useEffect(() => {
    if (open && objectKey) {
      setSubmitError("")
      setErrorKind(null)
      void loadCurrentOffset()
    }
    return () => {
      requestIdRef.current += 1
    }
  }, [open, objectKey, loadCurrentOffset])

  const parsedOffset = Number(offsetInput)
  const isOffsetValid = offsetInput.trim() !== "" && Number.isSafeInteger(parsedOffset) && parsedOffset >= 0
  const payload = mode === "file" ? selectedFile : textPayload
  const payloadBytes = payload ? getAppendPayloadByteLength(payload) : 0
  const payloadTooLarge = payloadBytes > MAX_APPEND_CHUNK_BYTES
  const hasPayload = mode === "file" ? Boolean(selectedFile && selectedFile.size > 0) : textPayload.length > 0

  const handleClose = (nextOpen: boolean) => {
    if (submittingRef.current) return
    onOpenChange(nextOpen)
    if (!nextOpen) {
      setTextPayload("")
      setSelectedFile(null)
      setSubmitError("")
      setOffsetError("")
      setErrorKind(null)
    }
  }

  const handleSubmit = async () => {
    if (!objectKey || submittingRef.current) return
    if (!isOffsetValid) {
      setSubmitError(t("Write offset must be a non-negative integer"))
      return
    }
    if (!hasPayload || !payload) {
      setSubmitError(t("Please enter text or select a file to append"))
      return
    }
    if (payloadTooLarge) {
      setSubmitError(t("Append payload exceeds the 5 GiB single-request limit"))
      return
    }

    submittingRef.current = true
    setSubmitting(true)
    setSubmitError("")
    setErrorKind(null)

    try {
      if (!zonalClient) {
        throw new Error(t("Unavailable"))
      }
      await zonalClient.appendObject({
        key: objectKey,
        body: payload,
        writeOffsetBytes: parsedOffset,
        contentType: mode === "file" ? selectedFile?.type || undefined : undefined,
      })
      message.success(t("Append Success"))
      onSuccess?.()
      submittingRef.current = false
      setSubmitting(false)
      handleClose(false)
    } catch (error) {
      // Preserve user input (textPayload, selectedFile, offsetInput) on failure!
      const kind = classifyExpressObjectError(error)
      setErrorKind(kind)
      const rawMessage = error instanceof Error ? error.message : ""
      let friendly = rawMessage ? t(rawMessage) : t("Append Failed")
      if (kind === "invalidWriteOffset") {
        friendly = t(
          "Write offset mismatch (InvalidWriteOffset). The object size may have changed concurrently. Refresh the current offset and retry.",
        )
      } else if (kind === "tooManyParts") {
        friendly = t(
          "Object reached the maximum append part limit ({maxParts}). Copy the object to consolidate parts before appending more data.",
          { maxParts: MAX_APPEND_PARTS },
        )
      } else if (kind === "accessDenied") {
        friendly = t("Access Denied. A ReadWrite S3 Express session is required to append data.")
      } else if (kind === "encryptionMismatch") {
        friendly = t("Encryption type mismatch with the existing object or directory bucket policy.")
      }
      setSubmitError(friendly)
      message.error(friendly)
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleClose} disablePointerDismissal>
      <DialogContent
        className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-xl"
        finalFocus={finalFocus}
        aria-busy={submitting}
      >
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <span>{t("Append Data")}</span>
            <Badge variant="secondary" className="text-[11px]">
              S3 Express
            </Badge>
          </DialogTitle>
          <DialogDescription className="break-all font-mono">
            <bdi dir="ltr">{objectKey ?? ""}</bdi>
          </DialogDescription>
        </DialogHeader>

        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault()
            void handleSubmit()
          }}
        >
          <DialogBody className="min-h-0 space-y-5 overflow-y-auto">
            {submitError ? (
              <Alert variant="destructive" role="alert">
                <AlertTitle>{t("Append Failed")}</AlertTitle>
                <AlertDescription className="space-y-2">
                  <p>{submitError}</p>
                  {errorKind === "invalidWriteOffset" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void loadCurrentOffset()}
                      disabled={loadingOffset || submitting}
                    >
                      <RiRefreshLine className="size-4" aria-hidden />
                      {t("Refresh Offset")}
                    </Button>
                  ) : null}
                </AlertDescription>
              </Alert>
            ) : null}

            <Field>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <FieldLabel htmlFor="append-write-offset">{t("Write Offset (Bytes)")}</FieldLabel>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void loadCurrentOffset()}
                  disabled={loadingOffset || submitting}
                >
                  <RiRefreshLine className="size-4" aria-hidden />
                  {t("Refresh Offset")}
                </Button>
              </div>
              <FieldContent>
                <Input
                  id="append-write-offset"
                  name="append-write-offset"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1}
                  dir="ltr"
                  value={offsetInput}
                  onChange={(e) => {
                    setOffsetInput(e.target.value)
                    setSubmitError("")
                  }}
                  disabled={submitting}
                  aria-invalid={!isOffsetValid}
                />
              </FieldContent>
              <FieldDescription>
                {loadingOffset ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Spinner className="size-3" />
                    {t("Loading")}
                  </span>
                ) : currentSize !== null ? (
                  <span>
                    {t("Current object size")}: <strong className="font-mono tabular-nums">{currentSize}</strong>{" "}
                    {t("bytes")} ({formatBytes(currentSize)})
                  </span>
                ) : null}
              </FieldDescription>
              <FieldError>
                {offsetError || (!isOffsetValid ? t("Write offset must be a non-negative integer") : undefined)}
              </FieldError>
            </Field>

            <Tabs value={mode} onValueChange={(v) => setMode(v as "text" | "file")} className="space-y-4">
              <TabsList>
                <TabsTrigger value="text" disabled={submitting}>
                  {t("Text Payload")}
                </TabsTrigger>
                <TabsTrigger value="file" disabled={submitting}>
                  {t("Upload File")}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="text" className="mt-0 space-y-2">
                <Field>
                  <FieldLabel htmlFor="append-text-payload">{t("Data to Append")}</FieldLabel>
                  <FieldContent>
                    <Textarea
                      id="append-text-payload"
                      value={textPayload}
                      onChange={(e) => {
                        setTextPayload(e.target.value)
                        setSubmitError("")
                      }}
                      placeholder={t("Enter text or log lines to append at the exact byte offset...")}
                      className="min-h-36 font-mono text-xs"
                      spellCheck={false}
                      disabled={submitting}
                    />
                  </FieldContent>
                </Field>
              </TabsContent>

              <TabsContent value="file" className="mt-0 space-y-2">
                <Field>
                  <FieldLabel htmlFor="append-file-input">{t("Select File to Append")}</FieldLabel>
                  <FieldContent>
                    <label
                      htmlFor="append-file-input"
                      className="flex cursor-pointer flex-col items-center justify-center gap-2 border border-dashed p-5 text-center text-sm text-muted-foreground hover:bg-muted/30"
                    >
                      <RiUpload2Line className="size-5" aria-hidden />
                      <span>
                        {selectedFile
                          ? `${selectedFile.name} (${formatBytes(selectedFile.size)})`
                          : t("Choose a file to append at the current byte offset")}
                      </span>
                      <input
                        id="append-file-input"
                        type="file"
                        className="sr-only"
                        disabled={submitting}
                        onChange={(e) => {
                          const file = e.target.files?.[0] ?? null
                          setSelectedFile(file)
                          setSubmitError("")
                        }}
                      />
                    </label>
                  </FieldContent>
                </Field>
              </TabsContent>
            </Tabs>

            <dl className="grid grid-cols-2 gap-4 border-t pt-4 text-xs text-muted-foreground">
              <div>
                <dt>{t("Append Payload Size")}</dt>
                <dd className="font-mono text-sm font-medium text-foreground tabular-nums">
                  {payloadBytes} {t("bytes")} ({formatBytes(payloadBytes)})
                </dd>
              </div>
              <div>
                <dt>{t("Resulting Object Size")}</dt>
                <dd className="font-mono text-sm font-medium text-foreground tabular-nums">
                  {isOffsetValid ? parsedOffset + payloadBytes : "-"} {t("bytes")}
                </dd>
              </div>
            </dl>
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => handleClose(false)} disabled={submitting}>
              {t("Cancel")}
            </Button>
            <Button
              type="submit"
              disabled={submitting || loadingOffset || !isOffsetValid || !hasPayload || payloadTooLarge}
            >
              {submitting ? <Spinner className="size-4" aria-label={t("Loading")} /> : null}
              {t("Append Data")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
