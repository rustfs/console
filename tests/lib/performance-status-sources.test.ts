import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ts from "typescript"
import type { PerformanceBackendCard as BackendComponent } from "../../app/(dashboard)/_components/performance-backend-card"
import type { PerformanceStatusSources as SourcesComponent } from "../../app/(dashboard)/_components/performance-status-sources"
import type { ClusterDiagnostics } from "../../lib/performance-data"

// Render both the trigger and sheet body while leaving portal behavior to browser coverage.
function moduleUrl(name: string): string {
  const source = ts.transpileModule(
    readFileSync(new URL(`../../app/(dashboard)/_components/${name}.tsx`, import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText
  const code = source.replace(
    /import\s+([\s\S]*?)\s+from\s+"([^"]+)";/g,
    (statement, bindings: string, specifier: string) => {
      if (specifier.startsWith("@/components/ui/") || specifier === "@remixicon/react") {
        const stub = bindings
          .replace(/[{}\s]/g, "")
          .split(",")
          .filter(Boolean)
          .map((binding) => {
            if (binding === "SheetTrigger") return "export const SheetTrigger = ({ render }) => render;"
            if (binding === "Button") return 'export const Button = "button";'
            if (binding === "SheetContent") return 'export const SheetContent = "aside";'
            return `export const ${binding} = ({ children }) => children ?? null;`
          })
          .join("\n")
        return statement.replace(specifier, `data:text/javascript,${encodeURIComponent(stub)}`)
      }
      const url =
        specifier === "./performance-detail-sheet"
          ? moduleUrl("performance-detail-sheet")
          : specifier.startsWith("@/")
            ? new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href
            : import.meta.resolve(specifier)
      return statement.replace(specifier, url)
    },
  )
  return `data:text/javascript,${encodeURIComponent(code)}`
}

const { PerformanceStatusSources } = (await import(moduleUrl("performance-status-sources"))) as {
  PerformanceStatusSources: typeof SourcesComponent
}
const { PerformanceBackendCard } = (await import(moduleUrl("performance-backend-card"))) as {
  PerformanceBackendCard: typeof BackendComponent
}

const healthy: ClusterDiagnostics = {
  peerHealth: { state: "healthy" },
  storageReadiness: { state: "healthy" },
  usageFreshness: { state: "healthy" },
  listingHealth: { state: "healthy" },
  workloadAdmission: { state: "healthy" },
  peers: [],
  membership: [],
  topologyDrives: [],
  pools: [],
}

function renderDiagnostics(props: Partial<ComponentProps<typeof SourcesComponent>> = {}) {
  return renderToStaticMarkup(
    createElement(PerformanceStatusSources, {
      diagnostics: healthy,
      t: (key) => (key === "Unknown" ? "未知" : key),
      ...props,
    }),
  )
}

function renderUpdate(lastSuccessfulUpdate?: string) {
  return renderDiagnostics({ usageFreshness: { state: "stale", lastSuccessfulUpdate } })
}

test("diagnostic updates use the console's local 24-hour date format", () => {
  const localAfternoon = new Date(2026, 8, 24, 14, 24, 24)

  assert.match(renderUpdate(localAfternoon.toISOString()), /Last successful update: 2026-09-24 14:24:24/)
})

test("missing and invalid diagnostic update times use the translated unknown label", () => {
  for (const value of [undefined, "", " ", "invalid"]) {
    assert.match(renderUpdate(value), /Last successful update: 未知/)
  }
})

test("healthy checks are collapsed and incomplete or stale diagnostics never advertise health", () => {
  const [trigger, sheet] = renderDiagnostics().split("<aside")
  assert.match(trigger, /Healthy/)
  assert.doesNotMatch(sheet, /<details[^>]* open/)
  for (const [expected, props] of [
    ["Partial", { diagnostics: { ...healthy, peerHealth: { state: "not_reported" } } }],
    ["Not reported", { diagnostics: undefined }],
    ["Unavailable", { diagnostics: undefined, stale: true }],
    ["Stale", { stale: true }],
  ] as const) {
    const [summary, body] = renderDiagnostics(props).split("<aside")
    assert.match(summary, new RegExp(expected))
    assert.doesNotMatch(summary, /Healthy/)
    assert.doesNotMatch(body, /All reported diagnostics are healthy/)
  }
})

test("a missing usage save result stays unknown with plain guidance and collapsed source evidence", () => {
  const [trigger, sheet] = renderDiagnostics({
    usageFreshness: {
      state: "unknown",
      reason: "no usage cache save result has been reported",
      source: "scanner_metrics",
    },
    onRefresh: () => {},
    refreshing: true,
  }).split("<aside")
  assert.match(trigger, /Usage Freshness · 未知/)
  assert.doesNotMatch(trigger, /Degraded|scanner_metrics/)
  assert.equal(sheet.match(/<details[^>]* open/g)?.length, 1)
  assert.match(sheet, /The server has not reported whether usage data was saved/)
  assert.match(sheet, /<details[^>]*><summary[^>]*>Details<\/summary>.*no usage cache save result.*scanner_metrics/)
  assert.match(sheet, /<button[^>]*disabled[^>]*>Refreshing…/)
})

test("a degraded check leads the summary and every affected check opens with troubleshooting preserved", () => {
  const [trigger, sheet] = renderDiagnostics({
    diagnostics: {
      ...healthy,
      peerHealth: { state: "unknown" },
      listingHealth: { state: "degraded", historicalStallTimeouts: 0, scope: { prefix: "<unsafe>" } },
    },
  }).split("<aside")
  assert.match(trigger, /Listing and Metacache · Degraded \+1/)
  assert.ok(sheet.indexOf("Listing and Metacache") < sheet.indexOf("Peer Health"))
  assert.equal(sheet.match(/<details[^>]* open/g)?.length, 2)
  assert.match(sheet, /Historical internode stall timeouts: 0/)
  assert.match(sheet, /Prefix: &lt;unsafe&gt;/)
  assert.match(sheet, /issuecomment-5040442761/)
})

test("storage configuration keeps zero parity distinct from missing or stale values", () => {
  function renderConfig(value?: number) {
    return renderToStaticMarkup(
      createElement(PerformanceBackendCard, {
        items: [{ icon: () => null, title: "Parity", value }],
        stale: true,
        t: (key) => key,
      }),
    )
  }
  const [trigger, sheet] = renderConfig(0).split("<aside")
  assert.match(trigger, /Stale/)
  assert.match(sheet, /<dd[^>]*>0<\/dd>/)
  assert.match(renderConfig(), /Unavailable.*<dd[^>]*>Unknown<\/dd>/)
})
