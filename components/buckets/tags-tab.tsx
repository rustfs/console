"use client"

import * as React from "react"
import { useTranslation } from "react-i18next"
import { RiAddLine, RiCloseLine, RiRefreshLine } from "@remixicon/react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Field, FieldContent, FieldError, FieldLabel } from "@/components/ui/field"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { DANGER_BUTTON_CLASS } from "@/components/danger-button"
import { useMessage } from "@/lib/feedback/message"
import { useS3ExpressActions } from "@/hooks/use-s3-express"
import { buildDirectoryBucketArn } from "@/lib/s3-express"
import type { S3ControlTag } from "@/lib/s3-control"
import { cn } from "@/lib/utils"

interface BucketTagsTabProps {
  bucketName: string
  bucketArn?: string
}

export function BucketTagsTab({ bucketName, bucketArn }: BucketTagsTabProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const expressActions = useS3ExpressActions()

  const resolvedArn = bucketArn || buildDirectoryBucketArn(bucketName)

  const [tags, setTags] = React.useState<S3ControlTag[]>([])
  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState("")
  const [mutating, setMutating] = React.useState(false)

  const [addOpen, setAddOpen] = React.useState(false)
  const [tagKey, setTagKey] = React.useState("")
  const [tagValue, setTagValue] = React.useState("")
  const [formError, setFormError] = React.useState("")
  const [deleteKey, setDeleteKey] = React.useState<string | null>(null)

  const requestIdRef = React.useRef(0)

  const loadTags = React.useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setLoadError("")
    try {
      const items = await expressActions.listResourceTags(resolvedArn)
      if (requestId !== requestIdRef.current) return
      setTags(items.sort((a, b) => a.key.localeCompare(b.key)))
    } catch (error) {
      if (requestId !== requestIdRef.current) return
      setLoadError(
        error instanceof Error && error.message
          ? error.message
          : t("Unable to load resource tags. Refresh to try again."),
      )
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [expressActions, resolvedArn, t])

  React.useEffect(() => {
    void loadTags()
    return () => {
      requestIdRef.current += 1
    }
  }, [loadTags])

  const handleAddTag = async () => {
    if (mutating) return
    const key = tagKey.trim()
    const value = tagValue.trim()
    if (!key || !value) {
      setFormError(t("Please fill in complete tag information"))
      return
    }
    setFormError("")
    setMutating(true)
    try {
      await expressActions.tagResource(resolvedArn, [{ key, value }])
      message.success(t("Tag Update Success"))
      setAddOpen(false)
      setTagKey("")
      setTagValue("")
      await loadTags()
    } catch (error) {
      const msg = error instanceof Error ? error.message : t("Tag Update Failed")
      setFormError(msg)
      message.error(msg)
    } finally {
      setMutating(false)
    }
  }

  const handleDeleteTag = async () => {
    if (!deleteKey || mutating) return
    setMutating(true)
    try {
      await expressActions.untagResource(resolvedArn, [deleteKey])
      message.success(t("Tag Update Success"))
      setDeleteKey(null)
      await loadTags()
    } catch (error) {
      message.error(t("Tag Delete Failed", { error: error instanceof Error ? error.message : String(error) }))
    } finally {
      setMutating(false)
    }
  }

  return (
    <div className="space-y-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="break-all text-xs text-muted-foreground">
          {t("Resource ARN")}:{" "}
          <code className="font-mono text-foreground">
            <bdi dir="ltr">{resolvedArn}</bdi>
          </code>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void loadTags()} disabled={loading || mutating}>
            <RiRefreshLine className="size-4" aria-hidden />
            {t("Refresh")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setFormError("")
              setAddOpen(true)
            }}
            disabled={mutating}
          >
            <RiAddLine className="size-4" aria-hidden />
            {t("Add Tag")}
          </Button>
        </div>
      </div>

      {loadError ? (
        <Alert variant="destructive" role="alert">
          <AlertTitle>{t("Configuration unavailable")}</AlertTitle>
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      ) : loading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          <span>{t("Loading")}</span>
        </div>
      ) : tags.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("No tags")}</p>
      ) : (
        <ul className="flex flex-wrap gap-2" aria-label={t("Resource Tags")}>
          {tags.map((tag) => (
            <li key={tag.key} className="flex max-w-full items-center border bg-muted/40 text-xs">
              <span className="min-w-0 break-all px-3 py-2 text-sm">
                <bdi dir="ltr">{`${tag.key}:${tag.value}`}</bdi>
              </span>
              <Button
                variant="ghost"
                size="icon"
                disabled={mutating}
                onClick={() => setDeleteKey(tag.key)}
                aria-label={`${t("Delete Tag")}: ${tag.key}:${tag.value}`}
              >
                <RiCloseLine className="size-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={addOpen} onOpenChange={(open) => !mutating && setAddOpen(open)} disablePointerDismissal>
        <DialogContent className="grid max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0 sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("Set Tag")}</DialogTitle>
            <DialogDescription className="break-all font-mono">
              <bdi dir="ltr">{bucketName}</bdi>
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="min-h-0 space-y-4 overflow-y-auto">
            <Field>
              <FieldLabel htmlFor="express-tag-key">{t("Tag Key")}</FieldLabel>
              <FieldContent>
                <Input
                  id="express-tag-key"
                  value={tagKey}
                  onChange={(e) => {
                    setTagKey(e.target.value)
                    setFormError("")
                  }}
                  placeholder={t("Tag Key Placeholder")}
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                />
              </FieldContent>
            </Field>
            <Field>
              <FieldLabel htmlFor="express-tag-value">{t("Tag Value")}</FieldLabel>
              <FieldContent>
                <Input
                  id="express-tag-value"
                  value={tagValue}
                  onChange={(e) => {
                    setTagValue(e.target.value)
                    setFormError("")
                  }}
                  placeholder={t("Please enter tag value")}
                  autoComplete="off"
                  spellCheck={false}
                  dir="ltr"
                />
              </FieldContent>
              <FieldError>{formError || undefined}</FieldError>
            </Field>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAddOpen(false)} disabled={mutating}>
              {t("Cancel")}
            </Button>
            <Button onClick={() => void handleAddTag()} disabled={mutating || !tagKey.trim() || !tagValue.trim()}>
              {mutating ? <Spinner className="size-4" /> : null}
              {t("Add Tag")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteKey !== null} onOpenChange={(open) => !mutating && !open && setDeleteKey(null)}>
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Delete Tag")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Are you sure you want to delete this tag?")}{" "}
              <span className="font-mono">
                <bdi dir="ltr">{deleteKey}</bdi>
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel variant="outline" disabled={mutating}>
              {t("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              className={cn(DANGER_BUTTON_CLASS)}
              disabled={mutating}
              onClick={(event) => {
                event.preventDefault()
                void handleDeleteTag()
              }}
            >
              {t("Delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
