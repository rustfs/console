"use client"

import { useCallback, useEffect, useId, useMemo, useState, useRef, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { RiRefreshLine } from "@remixicon/react"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { CopyButton } from "@/components/copy-button"
import { usePermissions } from "@/hooks/use-permissions"
import { hasConsoleActionPotential } from "@/lib/console-policy-parser"
import { useDialog } from "@/lib/feedback/dialog"
import { useMessage } from "@/lib/feedback/message"
import type { PageResult, VectorAction } from "@/lib/vectors/client"
import { VectorInputError } from "@/lib/vectors/model"

export function useAccess() {
  const { isAdmin, userPolicy } = usePermissions()
  return (action: VectorAction, arn?: string) =>
    isAdmin || hasConsoleActionPotential(userPolicy, "s3vectors:" + action, arn)
}

type Loader<T> = (signal: AbortSignal) => Promise<T>
export function useResource<T>(load: Loader<T> | null) {
  const [revision, setRevision] = useState(0)
  const request = useMemo(() => ({ load, revision }), [load, revision])
  const [result, setResult] = useState<{ request: typeof request; data?: T; error?: unknown }>()
  useEffect(() => {
    if (!request.load) return
    const controller = new AbortController()
    const { signal } = controller
    request.load(signal).then(
      (data) => {
        if (!signal.aborted) setResult({ request, data })
      },
      (error) => {
        if (!signal.aborted) setResult({ request, error })
      },
    )
    return () => controller.abort()
  }, [request])
  const current = result?.request === request ? result : undefined
  const reload = useCallback(() => setRevision((v) => v + 1), [])
  return { data: current?.data, error: current?.error, loading: !!load && !current, reload }
}

export function usePages<T>(
  load: (token: string | undefined, signal: AbortSignal) => Promise<PageResult<T>>,
  enabled = true,
) {
  const [cursor, setCursor] = useState<{ load: typeof load; items: T[]; token: string }>()
  const page = enabled && cursor?.load === load ? cursor : undefined
  const fetch = useCallback((signal: AbortSignal) => load(page?.token, signal), [load, page])
  const result = useResource(enabled ? fetch : null)
  const items = useMemo(() => [...(page?.items ?? []), ...(result.data?.items ?? [])], [page, result.data])
  const next = result.data?.nextToken
  return {
    ...result,
    items,
    more: next ? () => setCursor({ load, items, token: next }) : undefined,
    reset: () => {
      setCursor(undefined)
      result.reload()
    },
  }
}

export function useErrorText() {
  const { t } = useTranslation()
  return (e: unknown) => {
    if (e instanceof VectorInputError) return t(e.message)
    if (e instanceof Error && "status" in e && e.status === 503)
      return t("S3 Vectors is unavailable. Check RUSTFS_S3VECTORS_ENABLE and the storage service.")
    return e instanceof Error ? e.message : t("Request failed")
  }
}

export function Failure({ error, retry }: { error: unknown; retry?: () => void }) {
  const { t } = useTranslation()
  const format = useErrorText()
  if (!error) return null
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 border border-destructive/40 p-3 text-sm text-destructive"
    >
      <span className="min-w-0 flex-1 break-words">{format(error)}</span>
      {retry && (
        <Button size="sm" variant="outline" onClick={retry}>
          {t("Retry")}
        </Button>
      )}
    </div>
  )
}
export function More({ page }: { page: { loading: boolean; error?: unknown; reload: () => void; more?: () => void } }) {
  const { t } = useTranslation()
  if (page.error) return <Failure error={page.error} retry={page.reload} />
  if (page.loading) return <Spinner className="mx-auto my-4" />
  return page.more ? (
    <Button variant="outline" className="mx-auto flex" onClick={page.more}>
      {t("Load more")}
    </Button>
  ) : null
}
export function Refresh({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useTranslation()
  return (
    <Button
      variant="outline"
      size="icon"
      type="button"
      aria-label={t("Refresh")}
      title={t("Refresh")}
      onClick={onClick}
      disabled={disabled}
    >
      <RiRefreshLine aria-hidden />
    </Button>
  )
}

export function SectionTabs({ tabs }: { tabs: Record<string, string> }) {
  return (
    <TabsList
      variant="line"
      className="h-10 max-w-full justify-start gap-1 overflow-x-auto p-0 [&>button]:flex-none [&>button]:px-3"
    >
      {Object.entries(tabs).map(([id, label]) => (
        <TabsTrigger key={id} value={id}>
          {label}
        </TabsTrigger>
      ))}
    </TabsList>
  )
}
export function Identifier({ value }: { value: string }) {
  return (
    <div className="flex min-w-0 items-center gap-1 text-muted-foreground">
      <code className="truncate text-xs" title={value} dir="ltr">
        {value}
      </code>
      <CopyButton iconOnly value={value} />
    </div>
  )
}
export function JsonView({ data, label }: { data: unknown; label: string }) {
  const json = JSON.stringify(data, null, 2)
  return (
    <div className="min-w-0">
      <div className="flex items-center justify-between gap-2 text-sm font-medium">
        {label}
        <CopyButton iconOnly value={json} />
      </div>
      <pre dir="ltr" className="max-h-60 overflow-auto border bg-muted/40 p-3 text-xs whitespace-pre-wrap break-all">
        {json}
      </pre>
    </div>
  )
}

export function FormDialog({
  title,
  description,
  children,
  submit,
  onSubmit,
  onBack,
  close,
  disabled,
}: {
  title: string
  description: string
  children: ReactNode
  submit?: string
  onSubmit?: () => Promise<void>
  onBack?: () => void
  close: () => void
  disabled?: boolean
}) {
  const { t } = useTranslation()
  const id = useId()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>()
  const alert = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) alert.current?.focus()
  }, [error])
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close()
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="line-clamp-2 [overflow-wrap:anywhere]" title={description}>
            {description}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            id={id}
            className="space-y-4"
            onSubmit={async (e) => {
              e.preventDefault()
              if (saving || disabled || !onSubmit) return
              setSaving(true)
              setError(undefined)
              try {
                await onSubmit()
              } catch (e) {
                setError(e)
              } finally {
                setSaving(false)
              }
            }}
          >
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              {children}
            </fieldset>
            {!!error && (
              <div ref={alert} tabIndex={-1}>
                <Failure error={error} />
              </div>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (!onBack) return close()
              setError(undefined)
              onBack()
            }}
            disabled={saving}
          >
            {onBack ? t("Back") : onSubmit ? t("Cancel") : t("Close")}
          </Button>
          {onSubmit && (
            <Button form={id} type="submit" disabled={saving || disabled}>
              {saving && <Spinner />}
              {submit}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function useDelete() {
  const { t } = useTranslation()
  const dialog = useDialog()
  const message = useMessage()
  const format = useErrorText()
  return (title: string, target: string, remove: () => Promise<void>) =>
    dialog.error({
      title,
      content: t("Delete {name}? This action cannot be undone.", { name: target }),
      negativeText: t("Cancel"),
      positiveText: t("Delete"),
      onPositiveClick: async () => {
        try {
          await remove()
          message.success(t("Deleted successfully"))
        } catch (e) {
          message.error(format(e))
          return false
        }
      },
    })
}
