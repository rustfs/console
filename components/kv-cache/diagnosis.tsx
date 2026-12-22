"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  RiArrowDownLine,
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiArrowUpLine,
  RiCheckLine,
  RiCloseLine,
  RiFileCopyLine,
  RiFileList3Line,
  RiFileUploadLine,
  RiInformationLine,
  RiListOrdered,
  RiSearchEyeLine,
} from "@remixicon/react"
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/dialog"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import type { VerificationControls } from "@/components/kv-cache/verification"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { copyToClipboard } from "@/lib/clipboard"
import { useMessage } from "@/lib/feedback/message"
import type { KvClient } from "@/lib/kv-cache/client"
import {
  diagnosisReport,
  diagnosisText,
  hitState,
  parseDiagnosis,
  type DiagnosisResult,
} from "@/lib/kv-cache/diagnosis"
import { cn } from "@/lib/utils"

type DiagnosisProps = {
  bucket: string
  client: KvClient
  draft: string
  onDraftChange: (value: string) => void
  result: DiagnosisResult | null
  onResult: (result: DiagnosisResult) => void
  focusIndex: number | null
  onInspect: (key: string) => void
  canQuery: boolean
  verify: VerificationControls
}

const perPage = 20
const exampleKeys = Array.from({ length: 6 }, (_, i) => `chat/7f3a91c2/block-000${i + 1}`)

function Paging({ count, page, onPage }: { count: number; page: number; onPage: (page: number) => void }) {
  const { t } = useTranslation()
  const pages = Math.ceil(count / perPage)
  if (pages < 2) return null
  return (
    <div className="flex items-center justify-end gap-3 text-sm tabular-nums">
      <Button
        variant="outline"
        size="icon"
        className="max-sm:size-11"
        aria-label={t("Previous Page")}
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        <RiArrowLeftSLine aria-hidden className="rtl:rotate-180" />
      </Button>
      {page + 1} / {pages}
      <Button
        variant="outline"
        size="icon"
        className="max-sm:size-11"
        aria-label={t("Next Page")}
        disabled={page + 1 >= pages}
        onClick={() => onPage(page + 1)}
      >
        <RiArrowRightSLine aria-hidden className="rtl:rotate-180" />
      </Button>
    </div>
  )
}

function OrderDialog({
  keys,
  onClose,
  onApply,
}: {
  keys: string[]
  onClose: () => void
  onApply: (keys: string[]) => void
}) {
  const { t } = useTranslation()
  const [order, setOrder] = useState(keys)
  const [page, setPage] = useState(0)
  const start = page * perPage
  const list = useRef<HTMLOListElement>(null)

  function moveTo(position: number, direction?: "up" | "down") {
    setPage(Math.floor(position / perPage))
    requestAnimationFrame(() => {
      const row = list.current?.children[position % perPage]
      const button =
        row?.querySelector<HTMLButtonElement>(`[data-move="${direction}"]:enabled`) ??
        row?.querySelector<HTMLButtonElement>("button:enabled")
      button?.focus()
    })
  }

  function move(from: number, to: number) {
    const next = order.slice()
    ;[next[from], next[to]] = [next[to], next[from]]
    setOrder(next)
    moveTo(to, to < from ? "up" : "down")
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t("kvCache.diagnosis.orderTitle")}</DialogTitle>
          <DialogDescription>{t("kvCache.diagnosis.orderHint")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="py-1 sm:py-1">
          <ol ref={list} className="divide-y" start={start + 1}>
            {order.slice(start, start + perPage).map((key, n) => {
              const i = n + start
              return (
                <li key={i} className="flex min-w-0 items-center gap-2 py-1.5">
                  <span className="font-mono text-xs text-muted-foreground">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] whitespace-pre" title={key} dir="ltr">
                    {key}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="max-sm:size-11"
                    data-move="up"
                    disabled={!i}
                    aria-label={t("kvCache.diagnosis.up", { position: i + 1 })}
                    onClick={() => move(i, i - 1)}
                  >
                    <RiArrowUpLine aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="max-sm:size-11"
                    data-move="down"
                    disabled={i + 1 === order.length}
                    aria-label={t("kvCache.diagnosis.down", { position: i + 1 })}
                    onClick={() => move(i, i + 1)}
                  >
                    <RiArrowDownLine aria-hidden />
                  </Button>
                </li>
              )
            })}
          </ol>
          <Paging count={order.length} page={page} onPage={(p) => moveTo(p * perPage)} />
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button onClick={() => onApply(order)}>{t("kvCache.diagnosis.apply")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const cellColors = {
  prefixHit: "bg-primary text-primary-foreground",
  firstMiss: "bg-warning text-background",
  miss: "bg-warning text-background",
  laterHit: "bg-selection text-link",
}

type StripProps = { result: Pick<DiagnosisResult, "hits" | "present">; onJump: (index: number) => void }

export function HitStrip({ result, onJump }: StripProps) {
  const { t } = useTranslation()
  const { hits, present } = result
  const count = present.length
  const start = Math.max(0, Math.min(count - 12, hits - 5))
  const visible = present.slice(start, start + 12)
  return (
    <div className="space-y-2">
      {count > 12 && (
        <p className="text-xs text-muted-foreground">
          {t("kvCache.diagnosis.range", { from: start + 1, to: start + visible.length, total: count })}
        </p>
      )}
      <div
        className="grid gap-1"
        style={{ gridTemplateColumns: `repeat(${Math.min(6, visible.length)}, minmax(0,1fr))` }}
      >
        {visible.map((hit, j) => {
          const i = start + j
          const state = hitState(result, i)
          const label = t("kvCache.diagnosis.position", { position: i + 1, status: t(`kvCache.diagnosis.${state}`) })
          return (
            <button
              type="button"
              key={i}
              aria-label={label}
              title={label}
              onClick={() => onJump(i)}
              className={cn(
                "flex min-h-11 flex-col items-center justify-center gap-0.5 font-mono text-xs font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring sm:flex-row sm:gap-1 sm:text-sm",
                cellColors[state],
              )}
            >
              {String(i + 1).padStart(2, "0")}
              {hit ? <RiCheckLine aria-hidden className="size-4" /> : <RiCloseLine aria-hidden className="size-4" />}
            </button>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs leading-5">
        <p aria-live="polite" className="tabular-nums">
          {t("kvCache.diagnosis.summary", { total: count, matched: present.filter(Boolean).length, hits })}{" "}
          {hits < count ? (
            <button
              type="button"
              onClick={() => onJump(hits)}
              className="font-medium underline decoration-dotted underline-offset-4 hover:text-link"
            >
              {t("kvCache.diagnosis.firstAt", { position: hits + 1 })}
            </button>
          ) : (
            t("kvCache.diagnosis.all")
          )}
        </p>
        <div className="flex flex-wrap gap-x-3 text-muted-foreground" aria-hidden>
          {(["prefixHit", "miss", "laterHit"] as const).map((state) => (
            <span key={state} className="inline-flex items-center gap-1.5">
              <span className={cn("size-2", cellColors[state])} />
              {t(`kvCache.diagnosis.${state}`)}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

type ResultsProps = Pick<DiagnosisProps, "bucket" | "onInspect" | "focusIndex" | "verify"> & {
  result: DiagnosisResult
  modified: boolean
  heading: React.Ref<HTMLHeadingElement>
  onRestore?: () => void
}

function Results({ heading, bucket, result, verify, focusIndex, onInspect, modified, onRestore }: ResultsProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const list = useRef<HTMLOListElement>(null)
  const [page, setPage] = useState(Math.floor((focusIndex ?? 0) / perPage))
  const start = page * perPage

  function jumpTo(index: number) {
    setPage(Math.floor(index / perPage))
    requestAnimationFrame(() => {
      const row = list.current?.children[index % perPage] as HTMLElement | undefined
      row?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: "nearest" })
    })
  }

  useEffect(() => {
    if (focusIndex !== null && focusIndex >= 0 && focusIndex < result.keys.length) jumpTo(focusIndex)
  }, [focusIndex, result.keys.length])

  async function copy() {
    try {
      await copyToClipboard(JSON.stringify(diagnosisReport(bucket, result, verify.results), null, 2))
      message.success(t("Copy Success"))
    } catch {
      message.error(t("Copy Failed"))
    }
  }

  return (
    <section className="space-y-3 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <div className="flex items-center gap-2">
          <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">
            {t("kvCache.diagnosis.latest")}
          </h3>
          <time className="text-xs text-muted-foreground tabular-nums" dateTime={new Date(result.time).toISOString()}>
            {new Date(result.time).toLocaleTimeString()}
          </time>
        </div>
        <Button variant="link" size="sm" className="px-0 max-sm:min-h-11" onClick={copy}>
          <RiFileCopyLine aria-hidden />
          {t("kvCache.diagnosis.copy")}
        </Button>
      </div>
      {modified && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-x-3 bg-warning/10 px-3 py-1 text-sm text-warning"
        >
          {t("kvCache.diagnosis.modified")}
          <Button variant="link" size="sm" className="px-0 max-sm:min-h-11" disabled={!onRestore} onClick={onRestore}>
            {t("kvCache.diagnosis.restore")}
          </Button>
        </div>
      )}
      <HitStrip result={result} onJump={jumpTo} />
      <p className="flex gap-2 text-xs leading-5 text-muted-foreground">
        <RiInformationLine aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t("kvCache.diagnosis.caveat")}
      </p>
      <ol ref={list} start={start + 1} className="divide-y">
        {result.keys.slice(start, start + perPage).map((key, n) => {
          const i = start + n
          const state = hitState(result, i)
          const hit = result.present[i]
          const check = verify.results.get(key)
          const reading = check?.state === "reading"
          const canRead = verify.canRead(key)
          const status = check && (reading || check.time >= result.time) ? check : undefined
          return (
            <li
              key={i}
              tabIndex={-1}
              className={cn(
                "flex scroll-mt-20 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-2 text-xs focus:bg-selection focus:outline-2 focus:-outline-offset-2 focus:outline-ring",
                state === "firstMiss" && "border-s-2 border-s-warning bg-warning/10",
              )}
            >
              <span className="w-7 text-center font-mono text-muted-foreground">{i + 1}</span>
              <button
                type="button"
                dir="ltr"
                className="min-w-0 flex-[1_1_8rem] truncate text-start font-mono text-[13px] whitespace-pre hover:text-link hover:underline disabled:no-underline"
                title={key}
                disabled={!canRead}
                onClick={() => onInspect(key)}
              >
                {key}
              </button>
              <div className="flex w-full flex-wrap items-center justify-between gap-x-4 ps-10 sm:w-auto sm:justify-end sm:ps-0">
                <span
                  className={cn(
                    "inline-flex items-center gap-1",
                    !hit ? "text-warning" : state === "prefixHit" ? "text-success" : "text-link",
                  )}
                >
                  {hit ? (
                    <RiCheckLine aria-hidden className="size-4" />
                  ) : (
                    <RiCloseLine aria-hidden className="size-4" />
                  )}
                  {t(`kvCache.diagnosis.${state}`)}
                </span>
                {status && (
                  <span role="status" className="text-muted-foreground tabular-nums">
                    {t(`kvCache.diagnosis.${status.state}`)} {!reading && new Date(status.time).toLocaleTimeString()}
                  </span>
                )}
                <Button
                  variant="link"
                  size="sm"
                  className="px-0 max-sm:min-h-11"
                  disabled={!canRead || reading}
                  onClick={() => verify.request(key)}
                >
                  {t(status && !reading ? "kvCache.diagnosis.checkAgain" : "kvCache.diagnosis.check")}
                </Button>
              </div>
            </li>
          )
        })}
      </ol>
      <Paging count={result.keys.length} page={page} onPage={(p) => jumpTo(p * perPage)} />
    </section>
  )
}

export function Diagnosis({
  bucket,
  client,
  draft,
  onDraftChange,
  result,
  onResult,
  focusIndex,
  onInspect,
  canQuery,
  verify,
}: DiagnosisProps) {
  const { t } = useTranslation()
  const message = useMessage()
  const formatBytes = useFormatBytes()
  const id = useId()
  const editor = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const operation = useRef<AbortController | null>(null)
  const [ordering, setOrdering] = useState(false)
  const [pending, setPending] = useState<"import" | "query" | null>(null)
  const [error, setError] = useState<{ kind: "input" | "import" | "query"; text: string } | null>(null)
  const parsed = useMemo(() => parseDiagnosis(draft), [draft])
  const keys = "keys" in parsed ? parsed.keys : null
  const modified =
    !!result && (!keys || keys.length !== result.keys.length || keys.some((key, i) => key !== result.keys[i]))

  useEffect(() => {
    setPending(null)
    setError(null)
    return () => {
      operation.current?.abort()
      operation.current = null
    }
  }, [bucket, client, canQuery])

  function edit(value: string) {
    setError(null)
    onDraftChange(value)
  }

  function fill(values: string[]) {
    edit(diagnosisText(values))
    editor.current?.focus()
    if (editor.current) editor.current.scrollTop = 0
  }

  async function perform(kind: "query" | "import", task: (signal: AbortSignal) => Promise<void>) {
    if (!canQuery || operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setPending(kind)
    setError(null)
    try {
      await task(controller.signal)
    } catch {
      if (!controller.signal.aborted)
        setError({
          kind,
          text: t(kind === "import" ? "kvCache.diagnosis.readFileError" : "kvCache.diagnosis.queryFailed"),
        })
    } finally {
      if (!controller.signal.aborted) {
        operation.current = null
        setPending(null)
      }
    }
  }

  function importKeys(file: File) {
    return perform("import", async (signal) => {
      const bytes = await file.arrayBuffer()
      if (signal.aborted) return
      const loaded = parseDiagnosis(new TextDecoder("utf-8", { fatal: true }).decode(bytes), true)
      if ("error" in loaded) {
        setError({ kind: "import", text: t(`kvCache.diagnosis.${loaded.error}`, { position: loaded.position }) })
        return
      }
      fill(loaded.keys)
      message.success(t("kvCache.diagnosis.imported", { total: loaded.keys.length }))
    })
  }

  function run() {
    if ("error" in parsed) {
      setError({ kind: "input", text: t(`kvCache.diagnosis.${parsed.error}`, { position: parsed.position }) })
      editor.current?.focus()
      return
    }
    return perform("query", async (signal) => {
      const { hits, present } = await client.query(bucket, parsed.keys, signal)
      if (signal.aborted) return
      onResult({ keys: parsed.keys, hits, present, time: Date.now() })
      requestAnimationFrame(() => {
        heading.current?.focus({ preventScroll: true })
        heading.current?.scrollIntoView({ block: "nearest" })
      })
    })
  }

  if (!canQuery) return <p className="text-sm text-muted-foreground">{t("kvCache.diagnosis.denied")}</p>
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <label htmlFor={id} className="text-sm font-semibold">
          {t("kvCache.diagnosis.keys")}
        </label>
        <div className="flex flex-wrap items-center gap-x-3">
          <input
            ref={fileInput}
            type="file"
            hidden
            name="ordered-keys"
            accept=".json,application/json"
            aria-label={t("kvCache.diagnosis.import")}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ""
              if (file) void importKeys(file)
            }}
          />
          <Button
            variant="link"
            size="sm"
            className="px-0 max-sm:min-h-11"
            disabled={!!pending}
            onClick={() => fileInput.current?.click()}
          >
            <RiFileUploadLine aria-hidden />
            {t("kvCache.diagnosis.import")}
          </Button>
          <Button
            variant="link"
            size="sm"
            className="px-0 max-sm:min-h-11"
            disabled={!!pending}
            onClick={() => fill(exampleKeys)}
          >
            <RiFileList3Line aria-hidden />
            {t("kvCache.diagnosis.example")}
          </Button>
          <Button
            variant="link"
            size="sm"
            className="px-0 max-sm:min-h-11"
            disabled={!!pending || !draft}
            onClick={() => fill([])}
          >
            {t("kvCache.diagnosis.clear")}
          </Button>
        </div>
      </div>
      <Textarea
        ref={editor}
        id={id}
        name="query-keys"
        dir="ltr"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-invalid={error?.kind === "input"}
        aria-describedby={`${id}-hint`}
        aria-errormessage={error?.kind === "input" ? `${id}-error` : undefined}
        className="h-36 max-h-[50dvh] field-sizing-fixed resize-y font-mono text-[13px] leading-5 md:text-[13px]"
        rows={6}
        readOnly={!!pending}
        placeholder={t("kvCache.diagnosis.placeholder")}
        value={draft}
        onChange={(event) => edit(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void run()
          }
        }}
      />
      <p id={`${id}-hint`} className="text-xs leading-5 text-muted-foreground">
        {t("kvCache.diagnosis.hint")}
      </p>
      {error && (
        <div role="alert" id={`${id}-error`} className="flex flex-wrap items-center gap-x-3 text-sm text-destructive">
          {error.kind === "import" ? t("kvCache.diagnosis.importFailure", { reason: error.text }) : error.text}
          {error.kind === "query" && (
            <Button variant="link" size="sm" onClick={run}>
              {t("Retry")}
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground tabular-nums">
          {"keys" in parsed
            ? t("kvCache.diagnosis.size", { total: parsed.keys.length, bytes: formatBytes(parsed.bytes) })
            : draft
              ? t("kvCache.diagnosis.invalid")
              : t("kvCache.diagnosis.emptyCount")}
        </span>
        <div className="flex flex-wrap gap-2 max-sm:w-full">
          <Button
            variant="outline"
            className="max-sm:min-h-11 max-sm:flex-1"
            disabled={!!pending || !keys || keys.length < 2}
            onClick={() => setOrdering(true)}
          >
            <RiListOrdered aria-hidden />
            {t("kvCache.diagnosis.reorder")}
          </Button>
          <Button className="max-sm:min-h-11 max-sm:flex-1" onClick={run} disabled={!!pending}>
            <RiSearchEyeLine aria-hidden />
            {t(
              pending === "query"
                ? "kvCache.diagnosis.running"
                : result && !modified
                  ? "kvCache.diagnosis.repeat"
                  : "kvCache.diagnosis.run",
            )}
          </Button>
        </div>
      </div>
      {ordering && keys && (
        <OrderDialog
          keys={keys}
          onClose={() => setOrdering(false)}
          onApply={(order) => {
            setOrdering(false)
            fill(order)
          }}
        />
      )}
      {result && (
        <Results
          heading={heading}
          key={result.time}
          result={result}
          bucket={bucket}
          focusIndex={focusIndex}
          modified={modified}
          verify={verify}
          onInspect={onInspect}
          onRestore={pending ? undefined : () => fill(result.keys)}
        />
      )}
    </div>
  )
}
