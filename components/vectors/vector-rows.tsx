"use client"

import { useCallback, useState } from "react"
import { useTranslation } from "react-i18next"
import { RiSearchLine, RiDeleteBin5Line } from "@remixicon/react"
import type { ColumnDef } from "@tanstack/react-table"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { ResourceTable } from "./resource-table"
import { useDataTable } from "@/hooks/use-data-table"
import type { VectorClient, Vector } from "@/lib/vectors/client"
import { indexScope, score, type Mode, type QueryTarget, VectorInputError } from "@/lib/vectors/model"
import { Failure, FormDialog, Identifier, JsonView, useAccess, useDelete, useResource } from "./shared"

export type RowActions = {
  client: VectorClient
  index: QueryTarget
  similar: (key: string) => void
  edit?: (row: Vector) => void
}

function metric(value?: number | "Infinity") {
  return typeof value === "number" ? String(Number(value.toPrecision(7))) : (value ?? "—")
}

function Details({ client, index, row, close, edit, similar }: RowActions & { row: Vector; close: () => void }) {
  const { t } = useTranslation()
  const can = useAccess()
  const details = useResource(
    useCallback(
      async (signal: AbortSignal) => {
        const r = await client.call(
          "GetVectors",
          { ...indexScope(index), keys: [row.key], returnData: true, returnMetadata: true },
          signal,
        )
        if (!r.vectors.length) throw new VectorInputError("Vector key not found.")
        return r.vectors[0]
      },
      [client, index, row.key],
    ),
  )
  return (
    <FormDialog title={t("Vector details")} description={index.indexName} close={close}>
      <Identifier value={row.key} />
      {details.loading && <Spinner />}
      <Failure error={details.error} retry={details.reload} />
      {details.data && (
        <>
          <JsonView label={t("Metadata")} data={details.data.metadata ?? {}} />
          <JsonView label={t("Vector values") + " · float32"} data={details.data.data?.float32} />
          {row.scores && <JsonView label={t("Scores")} data={row.scores} />}
          <div className="flex flex-wrap gap-2">
            {can("QueryVectors", index.indexArn) && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  close()
                  similar(row.key)
                }}
              >
                {t("Find similar")}
              </Button>
            )}
            {edit && (
              <Button
                type="button"
                onClick={() => {
                  close()
                  edit(details.data!)
                }}
              >
                {t("Edit vector")}
              </Button>
            )}
          </div>
        </>
      )}
    </FormDialog>
  )
}

export function VectorRows({
  items,
  mode,
  source,
  deleted,
  ...actions
}: RowActions & { items: Vector[]; mode?: Mode; source?: string; deleted?: () => void }) {
  const { index, client, similar } = actions
  const { t } = useTranslation()
  const can = useAccess()
  const remove = useDelete()
  const [selected, setSelected] = useState<Vector>()
  const readable = can("GetVectors", index.indexArn)
  const selectable = !!deleted && can("DeleteVectors", index.indexArn)
  const columns: ColumnDef<Vector>[] = []
  if (mode) columns.push({ id: "rank", header: t("Rank"), cell: ({ row }) => row.index + 1 })
  columns.push({
    accessorKey: "key",
    enableSorting: false,
    header: t("Vector key"),
    cell: ({ row: { original: r } }) => (
      <div className="flex min-w-0 items-center gap-2 md:flex-col md:items-start md:gap-1">
        {readable ? (
          <button
            className="max-w-52 truncate text-start font-mono text-xs text-link hover:underline"
            title={r.key}
            onClick={() => setSelected(r)}
          >
            {r.key}
          </button>
        ) : (
          <span className="max-w-52 truncate font-mono" title={r.key}>
            {r.key}
          </span>
        )}
        {source === r.key && <span className="text-xs text-muted-foreground">{t("Query source")}</span>}
      </div>
    ),
  })
  if (items.some((i) => i.metadata))
    columns.push({
      id: "metadata",
      header: t("Metadata"),
      cell: ({ row }) => {
        const value = row.original.metadata
        const text = typeof value?.title === "string" ? value.title : JSON.stringify(value)
        return (
          <div className="max-w-full truncate md:max-w-40" title={JSON.stringify(value)}>
            {text || "—"}
          </div>
        )
      },
    })
  if (mode) {
    const measures: Mode[] = mode === "hybrid" ? ["hybrid", "vector", "text"] : [mode]
    for (const m of measures)
      columns.push({
        id: m,
        header: m === "vector" ? t("Distance") : m === "text" ? "BM25" : t("Fused score"),
        meta: { align: "end" },
        cell: ({ row }) => <span className="font-mono text-xs tabular-nums">{metric(score(row.original, m))}</span>,
      })
  } else if (index.dimension) columns.push({ id: "dimension", header: t("Dimension"), cell: () => index.dimension })
  if (readable && can("QueryVectors", index.indexArn))
    columns.push({
      id: "actions",
      header: t("Actions"),
      meta: { align: "end" },
      cell: ({ row }) => (
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("Find similar")}
          title={t("Find similar")}
          onClick={() => similar(row.original.key)}
        >
          <RiSearchLine aria-hidden />
          <span className={mode ? "md:sr-only" : undefined}>{t("Find similar")}</span>
        </Button>
      ),
    })
  const { table, selectedRows } = useDataTable({
    columns,
    data: items,
    manualSorting: true,
    disablePagination: true,
    enableRowSelection: selectable,
    getRowId: (r) => "key:" + r.key,
  })
  const keys = selectedRows.map((r) => r.key)
  return (
    <>
      {selectable && keys.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {t("{count} selected", { count: keys.length })}
          <Button
            variant="destructive"
            disabled={keys.length > 500}
            onClick={() =>
              remove(
                t("Delete vectors"),
                keys.length === 1 ? keys[0] : t("{count} vectors", { count: keys.length }),
                async () => {
                  await client.call("DeleteVectors", { ...indexScope(index), keys })
                  table.resetRowSelection()
                  deleted()
                },
              )
            }
          >
            <RiDeleteBin5Line aria-hidden />
            {t("Delete selected")}
          </Button>
          <Button variant="ghost" onClick={() => table.resetRowSelection()}>
            {t("Clear selection")}
          </Button>
          {keys.length > 500 && t("Select at most 500 records.")}
        </div>
      )}
      <ResourceTable table={table} caption={mode ? t("Query results") : t("Vector data")} />
      {selected && <Details {...actions} row={selected} close={() => setSelected(undefined)} />}
    </>
  )
}
