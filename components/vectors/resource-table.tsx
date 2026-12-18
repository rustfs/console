"use client"

import { flexRender, type Table } from "@tanstack/react-table"
import { DataTable } from "@/components/data-table/data-table"
import { useIsMobile } from "@/hooks/use-mobile"

export function ResourceTable<T>({ table, caption }: { table: Table<T>; caption: string }) {
  const mobile = useIsMobile()
  if (!mobile) return <DataTable table={table} caption={caption} tableClass="[&_td]:px-2 [&_th]:px-2" />
  return (
    <ul aria-label={caption} className="divide-y border bg-card text-sm">
      {table.getRowModel().rows.map((row) => (
        <li key={row.id} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3 p-4">
          {row.getVisibleCells().map((cell) => {
            const { id, columnDef } = cell.column
            const label = typeof columnDef.header === "string" ? columnDef.header : undefined
            const content = flexRender(columnDef.cell, cell.getContext())
            if (id === "select") return <div key={id}>{content}</div>
            if (id === "key" || id === "indexName")
              return (
                <div key={id} className="min-w-0 flex-1 break-all font-medium">
                  {content}
                </div>
              )
            if (id === "metadata" || id === "actions")
              return (
                <div key={id} className="w-full min-w-0">
                  {content}
                </div>
              )
            return (
              <div key={id} className="text-xs">
                <span className="me-1 text-muted-foreground">{label}</span>
                {content}
              </div>
            )
          })}
        </li>
      ))}
    </ul>
  )
}
