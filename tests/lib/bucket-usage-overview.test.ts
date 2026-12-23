import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Window } from "happy-dom"
import ts from "typescript"
import type { BucketRow } from "../../lib/admin-listings"

const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`
const imports: Record<string, string> = {
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "next/link": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export default props => React.createElement("a", props);`),
  "react-i18next": moduleUrl('export const useTranslation = () => ({t: key => key, i18n: {language: "en-US"}});'),
  "@/lib/account-bucket-usage": new URL("../../lib/account-bucket-usage.js", import.meta.url).href,
  "@/contexts/storage-unit-context":
    moduleUrl(`import { createByteFormatter } from "${new URL("../../lib/storage-units.ts", import.meta.url).href}";
    export const useFormatBytes = () => createByteFormatter(undefined, "en-US");`),
  "@/lib/functions": new URL("../../lib/functions.ts", import.meta.url).href,
}
const source = ts
  .transpileModule(readFileSync(new URL("../../components/buckets/usage-overview.tsx", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  })
  .outputText.replace(/from "([^"]+)"/g, (_, specifier: string) => {
    assert.ok(imports[specifier], `Unexpected import: ${specifier}`)
    return `from "${imports[specifier]}"`
  })
const { BucketUsageOverview } = await import(moduleUrl(source))

async function render(
  entries: [string, number][],
  check: (document: Window["document"]) => void,
  options: {
    names?: string[]
    page?: { rows: BucketRow[]; number: number }
    unavailable?: boolean
    usageAvailable?: boolean
    usageLoading?: boolean
    unmeasured?: string[]
    initialUsage?: ReadonlyMap<string, { objectsCount: number; sizeBytes: number }>
    observedUsage?: ReadonlyMap<string, { objectsCount: number; sizeBytes: number; completedAt: number }>
  } = {},
) {
  const browser = new Window()
  try {
    browser.document.body.innerHTML = renderToStaticMarkup(
      React.createElement(BucketUsageOverview, {
        page: options.page,
        names: options.names ?? entries.map(([name]) => name),
        usage: new Map<string, { sizeBytes: number; objectsCount: number } | null>([
          ...entries.map(([name, sizeBytes]) => [name, { sizeBytes, objectsCount: 1 }] as const),
          ...(options.unmeasured ?? []).map((name) => [name, null] as const),
        ]),
        unavailable: options.unavailable ?? false,
        usageAvailable: options.usageAvailable ?? true,
        usageLoading: options.usageLoading ?? false,
        initialUsage: options.initialUsage,
        observedUsage: options.observedUsage,
      }),
    )
    check(browser.document)
  } finally {
    await browser.happyDOM.close()
  }
}

test("bucket distribution gives every segment a matching legend, size and percentage", async () => {
  await render(
    [
      ["small", 1024],
      ["large", 3072],
    ],
    (document) => {
      const rows = [...document.querySelectorAll("li")]
      assert.deepEqual(
        rows.map((row) => row.textContent),
        ["large3.0 KiB75%", "small1.0 KiB25%"],
      )
      const segments = [...document.querySelectorAll("div[aria-hidden] > span")]
      assert.notEqual(segments[0].className, segments[1].className)
      assert.deepEqual(
        segments.map((segment) => segment.className),
        rows.map((row) => row.querySelector("span")!.className.split(" ").at(-1)),
      )
      assert.deepEqual(
        rows.map((row) => row.querySelector("a")!.getAttribute("href")),
        ["/browser?bucket=large", "/browser?bucket=small"],
      )
    },
  )
})

test("buckets beyond the first four have an explicit combined legend", async () => {
  await render(
    [
      ["a", 40],
      ["b", 20],
      ["c", 15],
      ["d", 10],
      ["e", 8],
      ["f", 7],
      ["empty", 0],
    ],
    (document) => {
      const rows = [...document.querySelectorAll("li")]
      assert.equal(rows.length, 5)
      assert.equal(rows[4].textContent, "Other buckets15 B15%")
      assert.equal(rows[4].querySelector("a"), null)
      assert.equal(document.querySelectorAll("div[aria-hidden] > span").length, 5)
    },
  )
})

test("tiny nonzero buckets are not rounded to zero or hidden behind a 100 percent label", async () => {
  await render(
    [
      ["datasets", 5000000],
      ["tiny", 46],
    ],
    (document) => {
      assert.deepEqual(
        [...document.querySelectorAll("li")].map((row) => row.textContent),
        ["datasets4.8 MiB>99.9%", "tiny46 B<0.1%"],
      )
    },
  )
})

test("a single nonempty bucket has an explicit 100 percent legend", async () => {
  await render(
    [
      ["only", 1024],
      ["empty", 0],
    ],
    (document) => {
      assert.deepEqual(
        [...document.querySelectorAll("li")].map((row) => row.textContent),
        ["only1.0 KiB100%"],
      )
    },
  )
})

test("distribution excludes buckets outside the visible account scope", async () => {
  await render(
    [
      ["visible", 20],
      ["hidden", 80],
    ],
    (document) => {
      assert.equal(document.querySelector("li")?.textContent, "visible20 B100%")
      assert.equal(document.body.textContent.includes("hidden"), false)
    },
    { names: ["visible"] },
  )
})

test("empty, missing and loading statistics do not fabricate a distribution", async () => {
  for (const options of [{ names: [] }, { names: ["empty"] }, { names: ["missing"] }, { unavailable: true }]) {
    await render(
      [["empty", 0]],
      (document) => {
        assert.equal(document.querySelector("ul"), null)
      },
      options,
    )
  }
})

test("partial account usage shows the measured subtotal and separate visible count", async () => {
  await render(
    [["known", 307200000]],
    (document) => {
      assert.deepEqual(
        [...document.querySelectorAll("dt")].map((label) => label.textContent),
        ["Measured size", "Measured objects", "Visible buckets"],
      )
      assert.deepEqual(
        [...document.querySelectorAll("dd")].map((value) => value.textContent),
        ["293.0 MiB", "1", "2"],
      )
      assert.equal(document.querySelector('[role="status"]')?.textContent, "Measured buckets · 1 / 2")
      assert.equal(document.querySelector("ul"), null)
    },
    { names: ["known", "new"], unmeasured: ["new"] },
  )
})

test("an unavailable account response still shows the visible namespace", async () => {
  await render(
    [],
    (document) => {
      assert.deepEqual(
        [...document.querySelectorAll("dd")].map((item) => item.textContent),
        ["2"],
      )
      assert.equal(document.querySelector('[role="status"]')?.textContent, "Statistics unavailable")
    },
    { names: ["known", "restricted"], usageAvailable: false },
  )
})

test("unmeasured usage is replaced by one short status without placeholders or explanatory text", async () => {
  await render(
    [],
    (document) => {
      assert.deepEqual(
        [...document.querySelectorAll("dd")].map((item) => item.textContent),
        ["1"],
      )
      assert.equal(document.querySelector('[role="status"]')?.textContent, "Statistics pending")
      assert.equal(document.body.textContent.includes("Unknown"), false)
      assert.equal(document.body.textContent.includes("—"), false)
      assert.equal(document.querySelectorAll("p").length, 1)
    },
    { names: ["new"], unmeasured: ["new"] },
  )
})

test("request loading and failure cannot be mistaken for an active background scan", async () => {
  for (const [usageLoading, expected] of [
    [true, "Loading…"],
    [false, "Statistics unavailable"],
  ] as const) {
    await render(
      [],
      (document) => {
        assert.equal(document.querySelector('[role="status"]')?.textContent, expected)
        assert.equal(document.body.textContent.includes("Statistics pending"), false)
        assert.equal(document.body.textContent.includes("—"), false)
      },
      {
        names: ["new"],
        usageAvailable: false,
        usageLoading,
        unmeasured: ["new"],
      },
    )
  }
})

test("a known empty namespace keeps measured zero values instead of a pending state", async () => {
  await render(
    [],
    (document) => {
      assert.deepEqual(
        [...document.querySelectorAll("dd")].map((item) => item.textContent),
        ["0 B", "0", "0"],
      )
      assert.equal(document.querySelector('[role="status"]')?.textContent, "Measured buckets · 0 / 0")
    },
    { names: [] },
  )
})

test("buckets with only observed estimates stay pending in overview and never leak into measured totals or initial scan totals", async () => {
  await render(
    [],
    (document) => {
      assert.deepEqual(
        [...document.querySelectorAll("dd")].map((item) => item.textContent),
        ["2"],
      )
      assert.equal(document.querySelector('[role="status"]')?.textContent, "Statistics pending")
      assert.equal(document.querySelector("ul"), null)
      assert.equal(document.body.textContent.includes("Initial statistics"), false)
      assert.equal(document.body.textContent.includes("1,000"), false)
    },
    {
      names: ["hot-a", "hot-b"],
      unmeasured: ["hot-a", "hot-b"],
      observedUsage: new Map([
        ["hot-a", { objectsCount: 1000, sizeBytes: 10000, completedAt: 1800000000000 }],
        ["hot-b", { objectsCount: 500, sizeBytes: 5000, completedAt: 1800000000000 }],
      ]),
    },
  )
})

test("refreshing the bucket list keeps a loading state while the namespace is temporarily unavailable", async () => {
  await render(
    [],
    (document) => {
      assert.equal(document.querySelector('[role="status"]')?.textContent, "Loading…")
      assert.equal(document.querySelector("dd"), null)
    },
    { names: ["existing"], unavailable: true, usageLoading: true, usageAvailable: true },
  )
})

test("page aggregates preserve large usage, stale markers and omit unmeasured rows even with conflicting account data", async () => {
  await render(
    [
      ["a", 1024],
      ["b", 1024],
    ],
    (document) => {
      assert.match(document.body.textContent, /9,007,199,254,740,993/)
      assert.match(document.body.textContent, /Measured buckets · 1 \/ 2/)
      assert.match(document.body.textContent, /Stale/)
      assert.doesNotMatch(document.body.textContent, /KiB/)
      assert.equal(document.querySelector("li"), null)
    },
    {
      page: {
        number: 2,
        rows: [
          {
            Name: "a",
            CreationDate: "",
            Count: 9007199254740993n,
            SizeBytes: 0n,
            Stale: true,
            UsageState: "AVAILABLE",
          },
          { Name: "b", CreationDate: "", UsageState: "PERMISSION_DENIED" },
        ],
      },
    },
  )
})
