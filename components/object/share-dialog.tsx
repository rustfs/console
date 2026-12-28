"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiShareLine } from "@remixicon/react"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/dialog"
import { DialogOverlay, DialogPortal } from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { useObject } from "@/hooks/use-object"
import { usePermissions } from "@/hooks/use-permissions"
import { copyToClipboard } from "@/lib/clipboard"
import { useMessage } from "@/lib/feedback/message"

const hour = 3600
const day = 24 * hour
const presets = [hour, 2 * hour, day, 7 * day, 0]
const units = ["Days", "Hours", "Minutes"] as const
const initialDuration = { Days: "0", Hours: "2", Minutes: "0" }

interface ShareProps {
  bucketName: string
  objectKey: string
  inDrawer?: boolean
}

export function ObjectShareDialog(props: ShareProps) {
  return <ShareSession key={`${props.bucketName}/${props.objectKey}`} {...props} />
}

function ShareSession({ bucketName, objectKey, inDrawer }: ShareProps) {
  const { t, i18n } = useTranslation()
  const message = useMessage()
  const { checkCapability } = usePermissions()
  const { getSignedUrl } = useObject(bucketName)
  const [open, setOpen] = React.useState(false)
  const [preset, setPreset] = React.useState(2 * hour)
  const [custom, setCustom] = React.useState(initialDuration)
  const [error, setError] = React.useState("")
  const [manualLink, setManualLink] = React.useState("")
  const [busy, setBusy] = React.useState(false)
  const pending = React.useRef<AbortController | null>(null)
  const errorId = React.useId()

  React.useLayoutEffect(() => () => pending.current?.abort(), [])

  function onOpenChange(next: boolean) {
    pending.current?.abort()
    pending.current = null
    setBusy(false)
    setError("")
    setManualLink("")
    setCustom(initialDuration)
    setPreset(2 * hour)
    setOpen(next)
  }

  function durationLabel(seconds: number) {
    if (!seconds) return t("Custom")
    const inDays = seconds >= day
    return new Intl.NumberFormat(i18n.resolvedLanguage, {
      style: "unit",
      unit: inDays ? "day" : "hour",
    }).format(seconds / (inDays ? day : hour))
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || !objectKey) return
    const seconds = preset || Number(custom.Days) * day + Number(custom.Hours) * hour + Number(custom.Minutes) * 60
    if (!Number.isInteger(seconds) || seconds < 60 || seconds > 7 * day) {
      setError(seconds > 7 * day ? t("Total duration cannot exceed 7 days") : t("Please enter a valid expiration time"))
      event.currentTarget.querySelector<HTMLInputElement>('input[type="number"]')?.focus()
      return
    }

    const request = new AbortController()
    pending.current = request
    setBusy(true)
    setError("")
    setManualLink("")
    try {
      const allowed = await checkCapability("objects.share", { bucket: bucketName, objectKey })
      if (request.signal.aborted) return
      if (!allowed) {
        message.error(t("Access Denied"))
        setError(t("Access Denied"))
        return
      }
      const url = await getSignedUrl(objectKey, seconds)
      if (request.signal.aborted) return
      try {
        await copyToClipboard(url)
      } catch {
        if (!request.signal.aborted) setManualLink(url)
        return
      }
      if (request.signal.aborted) return
      message.success(t("Link copied"))
      setOpen(false)
    } catch {
      if (!request.signal.aborted) setError(t("Failed to generate URL"))
    } finally {
      if (!request.signal.aborted) {
        pending.current = null
        setBusy(false)
      }
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} disablePointerDismissal={busy}>
      <DialogTrigger render={<Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" />}>
        <RiShareLine aria-hidden />
        {t("Share")}
      </DialogTrigger>
      {inDrawer && (
        <DialogPortal>
          <DialogOverlay forceRender />
        </DialogPortal>
      )}
      <DialogContent className="grid-cols-[minmax(0,1fr)]">
        <DialogHeader>
          <DialogTitle>{t("Share file")}</DialogTitle>
          {/* Anchor long paths at the filename while keeping the whole path scrollable. */}
          <DialogDescription
            className="min-w-0 overflow-x-auto text-end font-mono whitespace-nowrap"
            dir="rtl"
            title={`${bucketName}/${objectKey}`}
          >
            <bdi dir="ltr">
              {bucketName}/{objectKey}
            </bdi>
          </DialogDescription>
        </DialogHeader>
        <form
          className="contents"
          onSubmit={submit}
          onChange={() => {
            setManualLink("")
            setError("")
          }}
        >
          <DialogBody className="space-y-4">
            <fieldset className="min-w-0 space-y-3" disabled={busy} aria-describedby={error ? errorId : undefined}>
              <legend className="text-sm font-medium">{t("Temporary URL Expiration")}</legend>
              <div className="flex flex-wrap gap-2">
                {presets.map((seconds) => (
                  <label key={seconds} className="grow cursor-pointer">
                    <input
                      type="radio"
                      name="share-duration"
                      value={seconds}
                      checked={seconds === preset}
                      onChange={() => setPreset(seconds)}
                      className="peer sr-only"
                    />
                    <span className="flex min-h-8 items-center justify-center border border-input px-2 font-medium peer-checked:border-b-2 peer-checked:border-primary peer-checked:bg-primary/10 peer-checked:text-link peer-focus-visible:ring-2 peer-focus-visible:ring-ring max-sm:min-h-11">
                      {durationLabel(seconds)}
                    </span>
                  </label>
                ))}
              </div>
              {!preset && (
                <div className="grid grid-cols-3 gap-3">
                  {units.map((unit) => (
                    <label className="grid min-w-0 gap-1" key={unit}>
                      {t(unit)}
                      <Input
                        name={`temporary-url-expiration-${unit.toLowerCase()}`}
                        type="number"
                        inputMode="numeric"
                        required
                        min={0}
                        max={unit === "Days" ? 7 : unit === "Hours" ? (Number(custom.Days) > 0 ? 23 : 24) : 59}
                        value={custom[unit]}
                        onChange={(event) => setCustom({ ...custom, [unit]: event.target.value })}
                        className="max-sm:min-h-11"
                      />
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t("Anyone with the link can download this file. The link may expire sooner if your credentials expire.")}
            </p>
            {error && (
              <p id={errorId} role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
            {manualLink && (
              <label className="grid gap-2 text-sm">
                <span role="alert">{t("Copy failed. Select the link and copy it manually.")}</span>
                <Input
                  name="share-link"
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                  readOnly
                  value={manualLink}
                  onFocus={(event) => event.target.select()}
                />
              </label>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" type="button" className="max-sm:min-h-11" onClick={() => onOpenChange(false)}>
              {manualLink ? t("Close") : t("Cancel")}
            </Button>
            <Button type="submit" disabled={busy} className="max-sm:min-h-11">
              {busy && <Spinner aria-hidden />}
              {t("Generate and copy link")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
