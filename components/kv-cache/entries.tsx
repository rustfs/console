"use client"

import { useCallback, useId, useState } from "react"
import { useTranslation } from "react-i18next"
import {
  RiArrowLeftSLine,
  RiArrowRightSLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiInformationLine,
  RiSearchEyeLine,
  RiSearchLine,
  RiShieldCheckLine,
} from "@remixicon/react"
import type { ColumnDef } from "@tanstack/react-table"
import { CopyButton } from "@/components/copy-button"
import { DataTable } from "@/components/data-table/data-table"
import { EmptyState } from "@/components/empty-state"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { useFormatBytes } from "@/contexts/storage-unit-context"
import { useDataTable } from "@/hooks/use-data-table"
import { useActionChecks, usePermissions } from "@/hooks/use-permissions"
import { useResource } from "@/hooks/use-resource"
import { formatDateTime } from "@/lib/functions"
import type { KvClient, KvEntry } from "@/lib/kv-cache/client"
import { entryActionChecks, selectEntryKeys, validEntryKey, validEntryPrefix } from "@/lib/kv-cache/entries"
import { EntryDelete, EntryDetails, EntryReadStatus } from "./entry-dialogs"
import type { VerificationControls } from "./verification"

type EntriesProps = {
  bucket: string
  client: KvClient
  bindingEtag?: string
  initialKey: string | null
  onDiagnose: (keys: string[]) => void
  canDiagnose?: boolean
  onConnect?: () => void
  onDeleted: (keys: string[]) => void
  verify: VerificationControls
}

type TableProps = Pick<EntriesProps, "bucket" | "onDiagnose" | "canDiagnose" | "verify"> & {
  items: KvEntry[]
  onDetails: (key: string) => void
  onDelete: (keys: string[]) => void
}

function EntryTable({ bucket, items, onDiagnose, canDiagnose, verify, onDetails, onDelete }: TableProps) {
  const { t } = useTranslation()
  const { canAction } = usePermissions()
  const formatBytes = useFormatBytes()
  const [selected, setSelected] = useState<string[]>([])
  const keys = items.map((entry) => entry.key)
  useActionChecks(entryActionChecks(bucket, keys))
  const canDelete = (objectKey: string) =>
    validEntryKey(objectKey) && canAction("s3:DeleteObject", { bucket, objectKey })
  const select = (keys: string[], checked: boolean) => setSelected((current) => selectEntryKeys(current, keys, checked))
  const actions = (key: string) => (
    <div className="flex justify-end @max-3xl:justify-start">
      <CopyButton value={key} iconOnly />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t("kvCache.entries.verifyKey", { key })}
        title={t("kvCache.entries.verify")}
        disabled={!verify.canRead(key) || verify.results.get(key)?.state === "reading"}
        onClick={() => verify.request(key)}
      >
        <RiShieldCheckLine aria-hidden />
      </Button>
      {canDelete(key) && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("kvCache.entries.deleteKey", { key })}
          title={t("Delete")}
          className="hover:text-destructive"
          onClick={() => onDelete([key])}
        >
          <RiDeleteBinLine aria-hidden />
        </Button>
      )}
    </div>
  )
  const size = (entry: KvEntry) => (entry.size === undefined ? "—" : formatBytes(entry.size))
  const columns: ColumnDef<KvEntry>[] = [
    {
      id: "select",
      meta: { width: 42 },
      header: () => (
        <Checkbox
          aria-label={t("kvCache.entries.selectPage")}
          checked={selected.length === items.length}
          indeterminate={selected.length > 0 && selected.length < items.length}
          onCheckedChange={(checked) => select(keys, checked)}
        />
      ),
      cell: ({
        row: {
          original: { key },
        },
      }) => (
        <Checkbox
          checked={selected.includes(key)}
          aria-label={t("kvCache.entries.selectKey", { key })}
          onCheckedChange={(checked) => select([key], checked)}
        />
      ),
    },
    {
      id: "key",
      header: t("kvCache.entries.key"),
      cell: ({ row: { original: entry } }) => {
        const { key, etag, lastModified } = entry
        const index = selected.indexOf(key)
        return (
          <div className="min-w-0 space-y-1">
            <div className="flex min-w-0 items-center gap-2">
              {index >= 0 && (
                <span className="bg-primary px-1.5 py-0.5 text-xs text-primary-foreground">{index + 1}</span>
              )}
              <button
                type="button"
                dir="ltr"
                className="min-w-0 truncate text-start font-mono text-xs whitespace-pre text-link hover:underline focus-visible:ring-1 focus-visible:ring-ring max-sm:min-h-11 disabled:text-foreground"
                title={key}
                disabled={!verify.canRead(key)}
                onClick={() => onDetails(key)}
              >
                {key}
              </button>
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 whitespace-normal text-muted-foreground @3xl:hidden">
              <span>{size(entry)}</span>
              {etag && <span className="font-mono break-all">ETag {etag}</span>}
              <span dir="ltr">{formatDateTime(lastModified)}</span>
            </div>
            <EntryReadStatus entryKey={key} verify={verify} />
            <div className="@3xl:hidden">{actions(key)}</div>
          </div>
        )
      },
    },
    { id: "size", header: t("Size"), meta: { width: 100 }, cell: ({ row }) => size(row.original) },
    {
      id: "etag",
      header: "ETag",
      meta: { width: 104 },
      cell: ({ row: { original } }) => (
        <div className="truncate font-mono text-muted-foreground" title={original.etag}>
          {original.etag || "—"}
        </div>
      ),
    },
    {
      id: "date",
      header: t("kvCache.entries.written"),
      meta: { width: 174 },
      cell: ({ row }) => <bdi dir="ltr">{formatDateTime(row.original.lastModified)}</bdi>,
    },
    {
      id: "actions",
      header: t("Actions"),
      meta: { width: 124, align: "end" },
      cell: ({ row }) => actions(row.original.key),
    },
  ]
  const { table } = useDataTable({ columns, data: items, disablePagination: true })
  return (
    <div className="@container min-w-0">
      {selected.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-x-2 bg-primary/10 px-3 py-1 text-xs">
          <span role="status">{t("kvCache.entries.selected", { total: selected.length })}</span>
          <div className="flex flex-wrap items-center">
            {canDiagnose && (
              <Button type="button" variant="ghost" className="text-primary" onClick={() => onDiagnose(selected)}>
                <RiSearchEyeLine aria-hidden />
                {t("kvCache.entries.diagnose")}
              </Button>
            )}
            {selected.every(canDelete) && (
              <Button type="button" variant="ghost" className="text-destructive" onClick={() => onDelete(selected)}>
                <RiDeleteBinLine aria-hidden />
                {t("Delete")}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("kvCache.entries.deselect")}
              onClick={() => setSelected([])}
            >
              <RiCloseLine aria-hidden />
            </Button>
          </div>
        </div>
      )}
      <DataTable
        table={table}
        caption={t("kvCache.entries.caption")}
        tableClass="table-fixed @max-3xl:[&_tr>:nth-child(n+3)]:hidden"
      />
    </div>
  )
}

export function Entries({
  bucket,
  bindingEtag,
  client,
  initialKey,
  onDiagnose,
  canDiagnose = true,
  onConnect,
  onDeleted,
  verify,
}: EntriesProps) {
  const { t } = useTranslation()
  const { canAction, hasPendingChecks, checkAction } = usePermissions()
  const [input, setInput] = useState("")
  const prefixError = useId()
  const invalid = !validEntryPrefix(input)
  const [prefix, setPrefix] = useState("")
  const [tokens, setTokens] = useState<string[]>([])
  const [limit, setLimit] = useState(10)
  const [detail, setDetail] = useState<string | null | undefined>(initialKey ?? undefined)
  const [deleting, setDeleting] = useState<string[]>([])
  const token = tokens.at(-1)
  const allowed = canAction("s3:ListBucket", { bucket, prefix })
  useActionChecks([{ action: "s3:ListBucket", context: { bucket, prefix } }])
  const load = useCallback(
    (signal: AbortSignal) => client.list(bucket, { prefix, token, limit }, signal),
    [bucket, client, prefix, token, limit],
  )
  const { data, loading, error, reload } = useResource(allowed ? load : null)
  const { items = [], nextToken } = data ?? {}
  const pending = loading || (!allowed && hasPendingChecks())
  const [lastKey, lastRead] = Array.from(verify.results).sort((a, b) => b[1].time - a[1].time)[0] ?? []
  const canAdvance = nextToken && !tokens.includes(nextToken)
  function filter(value: string) {
    setInput(value)
    setPrefix(value)
    setTokens([])
    if (value === prefix && !token) reload()
  }
  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <form
          role="search"
          className="flex min-w-0 flex-1 basis-64 items-center gap-1 sm:max-w-sm"
          onSubmit={(event) => {
            event.preventDefault()
            if (!invalid) filter(input)
          }}
        >
          <Input
            name="prefix"
            type="search"
            dir="ltr"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            className="max-sm:h-11"
            placeholder={t("kvCache.entries.prefix")}
            aria-label={t("kvCache.entries.prefix")}
            aria-invalid={invalid}
            aria-describedby={invalid ? prefixError : undefined}
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />
          <Button
            type="submit"
            variant="outline"
            size="icon"
            aria-label={t("Search")}
            title={t("Search")}
            disabled={invalid}
          >
            <RiSearchLine aria-hidden />
          </Button>
          {prefix && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("kvCache.entries.clear")}
              title={t("kvCache.entries.clear")}
              onClick={() => filter("")}
            >
              <RiCloseLine aria-hidden />
            </Button>
          )}
        </form>
        <Button type="button" variant="outline" onClick={() => setDetail(null)}>
          <RiSearchEyeLine aria-hidden />
          {t("kvCache.entries.find")}
        </Button>
      </div>
      {invalid && (
        <p id={prefixError} role="alert" className="text-xs text-destructive">
          {t("kvCache.entries.invalidKey")}
        </p>
      )}
      {input !== prefix && <p className="text-xs text-muted-foreground">{t("kvCache.entries.unapplied")}</p>}
      {lastKey && verify.canRead(lastKey) && !items.some((item) => item.key === lastKey) && (
        <div className="flex flex-wrap items-center justify-between gap-2 bg-muted p-3">
          <div className="min-w-0 space-y-1">
            <bdi dir="ltr" className="font-mono text-xs break-all whitespace-pre-wrap">
              {lastKey}
            </bdi>
            <EntryReadStatus entryKey={lastKey} verify={verify} />
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => verify.request(lastKey)}
            disabled={lastRead.state === "reading"}
          >
            {t(lastRead.state === "failed" ? "Retry" : "kvCache.entries.verify")}
          </Button>
        </div>
      )}
      {pending ? (
        <div className="flex justify-center py-10">
          <Spinner aria-label={t("Loading…")} />
        </div>
      ) : !allowed || error ? (
        <EmptyState
          title={t(allowed ? "kvCache.entries.listError" : "kvCache.entries.unavailable")}
          description={t(allowed ? "kvCache.entries.listHint" : "kvCache.entries.listAccess")}
        >
          <Button
            type="button"
            variant="outline"
            onClick={() => (allowed ? reload() : void checkAction("s3:ListBucket", { bucket, prefix }))}
          >
            {t("Retry")}
          </Button>
        </EmptyState>
      ) : items.length === 0 ? (
        <EmptyState
          title={t(prefix ? "kvCache.entries.noMatches" : "kvCache.entries.none")}
          description={t(prefix ? "kvCache.entries.filterHint" : "kvCache.entries.noneHint")}
        >
          {prefix ? (
            <Button type="button" variant="outline" onClick={() => filter("")}>
              {t("kvCache.entries.clear")}
            </Button>
          ) : (
            onConnect && (
              <Button type="button" variant="outline" onClick={onConnect}>
                {t("kvCache.entries.connect")}
              </Button>
            )
          )}
        </EmptyState>
      ) : (
        <EntryTable
          bucket={bucket}
          items={items}
          onDetails={setDetail}
          onDelete={setDeleting}
          onDiagnose={onDiagnose}
          canDiagnose={canDiagnose}
          verify={verify}
        />
      )}
      {allowed && (items.length > 0 || tokens.length > 0 || nextToken) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
          {data && (
            <span role="status" className="text-muted-foreground">
              {t("kvCache.entries.count", { total: items.length })}
            </span>
          )}
          <div className="ms-auto flex flex-wrap items-center gap-3">
            <span>{t("Rows per page")}</span>
            <Select
              value={String(limit)}
              onValueChange={(value) => {
                if (value) {
                  setLimit(Number(value))
                  setTokens([])
                }
              }}
            >
              <SelectTrigger aria-label={t("Rows per page")} className="max-sm:h-11">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[5, 10, 20, 50, 100].map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("Previous Page")}
                disabled={!token || loading}
                onClick={() => setTokens(tokens.slice(0, -1))}
              >
                <RiArrowLeftSLine aria-hidden className="rtl:rotate-180" />
              </Button>
              <span>{t("kvCache.entries.page", { page: tokens.length + 1 })}</span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t("Next Page")}
                disabled={!canAdvance}
                onClick={() => nextToken && setTokens([...tokens, nextToken])}
              >
                <RiArrowRightSLine aria-hidden className="rtl:rotate-180" />
              </Button>
            </div>
          </div>
        </div>
      )}
      {allowed && data && (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <RiInformationLine aria-hidden className="size-4 shrink-0" />
          {t("kvCache.entries.hint")}
        </p>
      )}
      {detail !== undefined && (
        <EntryDetails
          bucket={bucket}
          client={client}
          initialKey={detail}
          prefix={input}
          verify={verify}
          onDelete={(keys) => {
            setDetail(undefined)
            setDeleting(keys)
          }}
          close={() => setDetail(undefined)}
        />
      )}
      {deleting.length > 0 && (
        <EntryDelete
          bucket={bucket}
          bindingEtag={bindingEtag}
          client={client}
          keys={deleting}
          onDeleted={(keys) => {
            reload()
            onDeleted(keys)
          }}
          close={() => setDeleting([])}
        />
      )}
    </div>
  )
}
