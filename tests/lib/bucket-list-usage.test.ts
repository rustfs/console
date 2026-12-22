import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Window } from "happy-dom"
import ts from "typescript"

const enUS = JSON.parse(readFileSync(new URL("../../i18n/locales/en-US.json", import.meta.url), "utf8")) as Record<
  string,
  string
>
const zhCN = JSON.parse(readFileSync(new URL("../../i18n/locales/zh-CN.json", import.meta.url), "utf8")) as Record<
  string,
  string
>

const state = {
  locale: enUS,
  buckets: [] as Array<{ Name: string; CreationDate: string }>,
  userInfo: null as Record<string, unknown> | null,
}

;(globalThis as Record<string, unknown>).__bucketListUsageTestState = state

const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`
const imports: Record<string, string> = {
  react: import.meta.resolve("react"),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "react-i18next": moduleUrl(`export const useTranslation = () => ({
    t: (key, opts) => {
      const dict = globalThis.__bucketListUsageTestState.locale;
      let text = dict[key] ?? key;
      if (opts && typeof opts === "object") {
        for (const [k, v] of Object.entries(opts)) text = text.replaceAll("{" + k + "}", String(v));
      }
      return text;
    },
  });`),
  "@remixicon/react": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export const RiRefreshLine = (props) => React.createElement("span", props);`),
  "@/contexts/storage-unit-context":
    moduleUrl(`import { createByteFormatter } from "${new URL("../../lib/storage-units.ts", import.meta.url).href}";
    export const useFormatBytes = () => createByteFormatter(undefined, "en-US");`),
  "@/components/ui/button": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export const Button = ({ children, ...props }) => React.createElement("button", props, children);`),
  "@/components/search-input": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export const SearchInput = () => React.createElement("input");`),
  "@/components/page-header": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export const PageHeader = ({ children, actions }) => React.createElement("header", null, children, actions);`),
  "@/components/data-table/data-table": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export const DataTable = ({ table }) => React.createElement(
      "table",
      null,
      React.createElement(
        "tbody",
        null,
        table.getRowModel().rows.map((row) =>
          React.createElement(
            "tr",
            { key: row.id },
            row.getVisibleCells().map((cell) =>
              React.createElement("td", { key: cell.id }, cell.column.columnDef.cell(cell.getContext()))
            )
          )
        )
      )
    );`),
  "@/hooks/use-data-table": moduleUrl(`export const useDataTable = ({ data, columns, getRowId }) => ({
    table: {
      getRowModel: () => ({
        rows: data.map((original, index) => ({
          id: getRowId ? getRowId(original) : String(index),
          original,
          getVisibleCells: () => columns.map((col, ci) => ({
            id: String(ci),
            column: { columnDef: col },
            getContext: () => ({ row: { original } }),
          })),
        })),
      }),
    },
  });`),
  "@/hooks/use-bucket": moduleUrl(`export const useBucket = () => ({
    listBuckets: async () => ({ Buckets: globalThis.__bucketListUsageTestState.buckets }),
    getBucketPolicyStatus: async () => ({ PolicyStatus: { IsPublic: false } }),
  });`),
  "@/hooks/use-permissions": moduleUrl(`export const usePermissions = () => ({
    userInfo: globalThis.__bucketListUsageTestState.userInfo,
    isLoading: false,
    hasFetchedPolicy: true,
    fetchUserPolicy: async () => {},
    checkAction: async () => true,
    permissionServiceStatus: "ready",
  });`),
  "@/components/buckets/open-location": moduleUrl(`export const OpenLocation = () => null;`),
  "@/components/ui/spinner": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export const Spinner = () => React.createElement("span", null, "loading");`),
  "@/lib/functions": new URL("../../lib/functions.ts", import.meta.url).href,
  "@/lib/safe-date": new URL("../../lib/safe-date.ts", import.meta.url).href,
  "@/lib/account-bucket-usage": new URL("../../lib/account-bucket-usage.js", import.meta.url).href,
  "@/components/buckets/name-cell": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export const BucketNameCell = ({ row }) => React.createElement("span", null, row.original.Name);`),
  "@/lib/bucket-policy-status": moduleUrl(`export const loadBucketPolicyStatuses = async () => ({});`),
}

const rawSource = readFileSync(new URL("../../components/buckets/list.tsx", import.meta.url), "utf8").replace(
  /const \[data, setData\] = React\.useState<BucketListRow\[\]>\(\[\]\)/,
  "const [data, setData] = React.useState<BucketListRow[]>(() => (globalThis as Record<string, unknown>).__bucketListUsageTestState ? ((globalThis as unknown as { __bucketListUsageTestState: { buckets: BucketListRow[] } }).__bucketListUsageTestState.buckets) : [])",
)

const transpiled = ts
  .transpileModule(rawSource, {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  })
  .outputText.replace(/from "([^"]+)"/g, (_, specifier: string) => {
    assert.ok(imports[specifier], `Unexpected import: ${specifier}`)
    return `from "${imports[specifier]}"`
  })

const { BucketList } = await import(moduleUrl(transpiled))

async function renderRows(
  buckets: string[],
  userInfo: Record<string, unknown> | null,
  locale: Record<string, string> = enUS,
) {
  state.locale = locale
  state.buckets = buckets.map((Name) => ({ Name, CreationDate: "2026-12-20T00:00:00Z" }))
  state.userInfo = userInfo
  const browser = new Window()
  try {
    browser.document.body.innerHTML = renderToStaticMarkup(
      React.createElement(BucketList, {
        title: "Buckets",
        emptyDescription: "Empty",
        getBucketHref: (name: string) => `/buckets?bucket=${name}`,
      }),
    )
    const rows = new Map<string, { cells: string[]; titles: (string | null)[] }>()
    for (const tr of browser.document.querySelectorAll("tbody tr")) {
      const tds = [...tr.querySelectorAll("td")]
      const name = tds[0]?.textContent ?? ""
      rows.set(name, {
        cells: tds.map((td) => td.textContent ?? ""),
        titles: tds.map((td) => td.querySelector("[title]")?.getAttribute("title") ?? null),
      })
    }
    return rows
  } finally {
    await browser.happyDOM.close()
  }
}

test("BucketList keeps observed estimate stable across 1100 -> 7 partial progress, updates on newer observation, and clears label on certification", async () => {
  const completedAt1 = 1800000000000
  const completedAt2 = 1800000060000

  // 1. Initial progress only (before first complete observation)
  const initialRows = await renderRows(["hot", "cold"], {
    buckets: [
      {
        name: "hot",
        initial_scan: true,
        scan_progress: {
          stage: "scanning",
          updated_at: completedAt1 - 1000,
          objects: 900,
          size: 9000,
          sources_observed: 1,
          sources_total: 1,
        },
      },
      { name: "cold", initial_scan: false, objects: 41, size: 410, usage_value_state: "certified" },
    ],
  })
  assert.equal(initialRows.get("hot")?.cells[2], "900Initial statistics · Partial")
  assert.equal(initialRows.get("cold")?.cells[2], "41")

  // 2. Complete observation 1,000 wins over both larger (1,100) and reset (7) partial progress
  for (const liveObjects of [1100, 7]) {
    const estRows = await renderRows(["hot", "cold"], {
      buckets: [
        {
          name: "hot",
          initial_scan: true,
          observed_usage: { objects: 1000, size: 10000, completed_at: completedAt1 },
          scan_progress: {
            stage: "scanning",
            updated_at: completedAt1 + 2000,
            objects: liveObjects,
            size: liveObjects * 10,
            sources_observed: 1,
            sources_total: 1,
          },
        },
        { name: "cold", initial_scan: false, objects: 42, size: 420, usage_value_state: "certified" },
      ],
    })
    assert.equal(estRows.get("hot")?.cells[2], "1,000Estimated")
    assert.equal(estRows.get("hot")?.cells[3], "9.8 KiB")
    assert.match(
      estRows.get("hot")?.titles[2] ?? "",
      /Estimated from last complete scan at .*writes are still in progress/,
    )
    assert.equal(estRows.get("hot")?.cells[2].includes("Initial statistics"), false)
  }

  // 3. Newer completed observation replaces prior estimate
  const newerRows = await renderRows(["hot"], {
    buckets: [
      {
        name: "hot",
        initial_scan: true,
        observed_usage: { objects: 1055, size: 10550, completed_at: completedAt2 },
        scan_progress: {
          stage: "scanning",
          updated_at: completedAt2 + 1000,
          objects: 3,
          size: 30,
          sources_observed: 1,
          sources_total: 1,
        },
      },
    ],
  })
  assert.equal(newerRows.get("hot")?.cells[2], "1,055Estimated")

  // 4. Certification or carried value removes the Estimated badge
  const certifiedRows = await renderRows(["hot"], {
    buckets: [
      {
        name: "hot",
        initial_scan: false,
        objects: 51,
        size: 510,
        usage_value_state: "carried",
        usage_updated_at: 1799999999000,
        observed_usage: { objects: 1055, size: 10550, completed_at: completedAt2 },
      },
    ],
  })
  assert.equal(certifiedRows.get("hot")?.cells[2], "51")
  assert.equal(certifiedRows.get("hot")?.cells[3], "510 B")
  assert.equal(certifiedRows.get("hot")?.titles[2], null)
})

test("BucketList renders Chinese estimated label, distinguishes confirmed zero from unknown, and handles legacy responses and recreated buckets", async () => {
  const zhRows = await renderRows(
    ["hot", "empty-certified", "unknown"],
    {
      buckets: [
        {
          name: "hot",
          initial_scan: false,
          observed_usage: { objects: 1000, size: 10000, completed_at: 1800000000000 },
        },
        { name: "empty-certified", initial_scan: false, objects: 0, size: 0, usage_value_state: "certified" },
        { name: "unknown", initial_scan: false },
      ],
    },
    zhCN,
  )
  assert.equal(zhRows.get("hot")?.cells[2], "1,000估算值")
  assert.match(zhRows.get("hot")?.titles[2] ?? "", /基于 .* 完成的扫描估算；写入仍在进行中/)
  assert.equal(zhRows.get("empty-certified")?.cells[2], "0")
  assert.equal(zhRows.get("empty-certified")?.cells[3], "0 B")
  assert.equal(zhRows.get("unknown")?.cells[2], "--")
  assert.equal(zhRows.get("unknown")?.cells[3], "--")

  // Recreated bucket (server drops old observation) or legacy server without observed_usage returns to unknown
  const recreated = await renderRows(["hot"], { buckets: [{ name: "hot" }] })
  assert.equal(recreated.get("hot")?.cells[2], "--")
})
