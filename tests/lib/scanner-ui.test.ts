import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ts from "typescript"
import { normalizeScannerProgress, type ScannerCheckpoint, type ScannerProgressSnapshot } from "../../lib/scanner"

const enUS = JSON.parse(readFileSync(new URL("../../i18n/locales/en-US.json", import.meta.url), "utf8")) as Record<
  string,
  string
>

const state = { locale: enUS }
;(globalThis as Record<string, unknown>).__scannerUiTestState = state

const moduleUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`

const imports: Record<string, string> = {
  react: import.meta.resolve("react"),
  "react/jsx-runtime": import.meta.resolve("react/jsx-runtime"),
  "react-i18next": moduleUrl(`export const useTranslation = () => ({
    i18n: { resolvedLanguage: "en-US" },
    t: (key, opts) => {
      const dict = globalThis.__scannerUiTestState.locale;
      let text = dict[key] ?? key;
      if (opts && typeof opts === "object") {
        for (const [k, v] of Object.entries(opts)) text = text.replaceAll("{" + k + "}", String(v));
      }
      return text;
    },
  });`),
  "@remixicon/react": moduleUrl(`import React from "${import.meta.resolve("react")}";
    export const RiBarChartBoxLine = (props) => React.createElement("span", props);
    export const RiTimeLine = (props) => React.createElement("span", props);
    export const RiFileList3Line = (props) => React.createElement("span", props);`),
  "@/lib/functions": moduleUrl(`export const formatDateTimeWithOffset = (value) => value;
    export const formatInteger = (value) => String(value);`),
  "@/lib/performance-data": moduleUrl(`export const formatStatusDuration = (seconds) =>
    seconds === undefined ? undefined : seconds + "s";`),
  "@/lib/scanner": new URL("../../lib/scanner.ts", import.meta.url).href,
  "@/lib/utils": moduleUrl(`export const cn = (...values) => values.filter(Boolean).join(" ");`),
}

async function loadComponent(path: string, names: string[]) {
  const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
  const transpiled = ts
    .transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    })
    .outputText.replace(/from "([^"]+)"/g, (_, specifier: string) => {
      assert.ok(imports[specifier], `Unexpected import: ${specifier}`)
      return `from "${imports[specifier]}"`
    })
  const loaded = await import(moduleUrl(transpiled))
  return Object.fromEntries(names.map((name) => [name, loaded[name]])) as Record<
    string,
    (props: Record<string, unknown>) => React.ReactElement
  >
}

const { ScannerProgressOverview } = await loadComponent("components/scanner/progress-overview.tsx", [
  "ScannerProgressOverview",
])
const { ScannerCheckpointStatus } = await loadComponent("components/scanner/checkpoint-status.tsx", [
  "ScannerCheckpointStatus",
])

function progress(overrides: Record<string, unknown> = {}): ScannerProgressSnapshot {
  const normalized = normalizeScannerProgress({
    enabled: true,
    disabled_reason: null,
    state: "scanning",
    cycle: 7,
    started_at: "2026-12-25T10:00:00Z",
    sampled_at: "2026-12-25T10:01:00Z",
    nodes_total: 4,
    nodes_responded: 3,
    leader: "node-a",
    last_attempt: { cycle: 6, result: "partial", partial_reason: "runtime", duration_seconds: 42.5 },
    last_success_at: "2026-12-25T09:00:00Z",
    buckets: { total: 10, completed: 4, active: 1, remaining: 5 },
    objects: {
      scanned: 200,
      estimated_total: 1000,
      estimated_remaining: 800,
      observed_rate_per_second: 20.5,
    },
    eta: { state: "available", seconds: 40, reason: null },
    checkpoint: null,
    ...overrides,
  })
  assert.ok(normalized)
  return normalized
}

function renderProgress(snapshot: ScannerProgressSnapshot) {
  return renderToStaticMarkup(React.createElement(ScannerProgressOverview, { progress: snapshot }))
}

test("scanner progress overview renders overall buckets, objects, ETA and checkpoint-ready details", () => {
  const html = renderProgress(progress())
  assert.match(html, /Scanner progress/)
  assert.match(html, /Scanning/)
  assert.match(html, /40%/)
  assert.match(
    html,
    /role="progressbar" aria-label="Bucket scan progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="40"/,
  )
  assert.match(html, /Completed buckets[\s\S]*4 \/ 10/)
  assert.match(html, /Active buckets[\s\S]*1/)
  assert.match(html, /Remaining buckets[\s\S]*5/)
  assert.match(html, /Objects scanned[\s\S]*200/)
  assert.match(html, /Estimated remaining[\s\S]*800/)
  assert.match(html, /Observed throughput[\s\S]*20\.5 objects\/s/)
  assert.match(html, /Estimated completion[\s\S]*40s/)
  assert.match(html, /Responding nodes[\s\S]*3 \/ 4/)
  assert.match(html, /Scanner leader[\s\S]*node-a/)
  assert.match(html, /Last scan attempt[\s\S]*#6 · Partial scan · Time limit reached · 42\.5s/)
})

test("scanner progress overview explains insufficient ETA information and unavailable buckets", () => {
  const html = renderProgress(
    progress({
      state: "idle",
      buckets: null,
      objects: { scanned: null, estimated_total: null, estimated_remaining: null, observed_rate_per_second: null },
      eta: { state: "insufficient_information", seconds: null, reason: "no_object_baseline" },
    }),
  )
  assert.match(html, /Idle/)
  assert.match(html, /Insufficient information/)
  assert.match(html, /A complete object count is required before an estimate can be calculated\./)
  assert.match(html, /Bucket progress is unavailable\./)
  assert.doesNotMatch(html, /role="progressbar"/)
})

test("scanner progress overview reports disabled scanner and empty storage", () => {
  const disabled = renderProgress(
    progress({
      enabled: false,
      disabled_reason: "disabled by RUSTFS_SCANNER_ENABLED",
      state: "unknown",
      buckets: { total: 0, completed: 0, active: 0, remaining: 0 },
      eta: { state: "insufficient_information", seconds: null, reason: "scanner_disabled" },
    }),
  )
  assert.match(disabled, /Disabled/)
  assert.match(disabled, /No buckets to scan\./)
  assert.match(disabled, /The scanner is disabled\./)
})

test("scanner checkpoint status renders cursor, reuse event and leader counters", () => {
  const checkpoint: ScannerCheckpoint = {
    resumeAfter: "bucket-a/prefix/",
    reason: "objects",
    lastEvent: "used",
    persistedSets: 3,
    used: 2,
    ignored: 1,
    stale: 1,
    cleared: 2,
    saveFailures: 1,
  }
  const html = renderToStaticMarkup(React.createElement(ScannerCheckpointStatus, { checkpoint }))
  assert.match(html, /Checkpoint progress/)
  assert.match(html, /Active/)
  assert.match(html, /bucket-a\/prefix\//)
  assert.match(html, /Object limit reached/)
  assert.match(html, /Reused/)
  assert.match(html, /Persisted checkpoints[\s\S]*3/)
  assert.match(html, /Save failures[\s\S]*1/)
  assert.match(html, /Checkpoint counters are reported by the current scanner leader and reset when it restarts\./)
})

test("scanner checkpoint status distinguishes cleared counters from unavailable data", () => {
  const empty = renderToStaticMarkup(
    React.createElement(ScannerCheckpointStatus, {
      checkpoint: {
        resumeAfter: "",
        reason: "",
        lastEvent: "",
        persistedSets: 0,
        used: 0,
        ignored: 0,
        stale: 0,
        cleared: 1,
        saveFailures: 0,
      },
    }),
  )
  assert.match(empty, /No active checkpoint is reported\./)
  assert.match(empty, /Cleared[\s\S]*1/)
  assert.doesNotMatch(empty, /Active/)

  const unavailable = renderToStaticMarkup(React.createElement(ScannerCheckpointStatus, { checkpoint: undefined }))
  assert.match(unavailable, /Checkpoint status is unavailable\./)
})
