import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ts from "typescript"
import type { PerformanceBackendCard as BackendComponent } from "../../app/(dashboard)/_components/performance-backend-card"
import type { PerformanceUsageCard as UsageComponent } from "../../app/(dashboard)/_components/performance-usage-card"

// Render both the trigger and sheet body while leaving portal behavior to browser coverage.
function moduleUrl(name: string): string {
  const source = ts.transpileModule(
    readFileSync(new URL(`../../app/(dashboard)/_components/${name}.tsx`, import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText
  const code = source.replace(
    /import\s+([\s\S]*?)\s+from\s+"([^"]+)";/g,
    (statement, bindings: string, specifier: string) => {
      if (specifier === "@/contexts/storage-unit-context") {
        return statement.replace(
          specifier,
          "data:text/javascript," +
            encodeURIComponent(
              "export const useFormatBytes = () => (n, fallback) => n === undefined ? fallback : n + ' B'",
            ),
        )
      }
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

const { PerformanceBackendCard } = (await import(moduleUrl("performance-backend-card"))) as {
  PerformanceBackendCard: typeof BackendComponent
}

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

const { PerformanceUsageCard } = (await import(moduleUrl("performance-usage-card"))) as {
  PerformanceUsageCard: typeof UsageComponent
}

test("STANDARD presentation separates cached provisioning from incomplete usage and never fills the gaps", () => {
  const capacity = {
    total_capacity: 100,
    total_used_capacity: 10,
    total_free_capacity: 90,
    total_capacity_status: "cached",
    used_free_capacity_status: "partial",
  } as const
  const render = (usage: typeof capacity.used_free_capacity_status | "cached" | "live") =>
    renderToStaticMarkup(
      createElement(PerformanceUsageCard, {
        capacity: { ...capacity, used_free_capacity_status: usage },
        failed: false,
        t: (key) => key,
      }),
    )
  const partial = render("partial")
  assert.match(partial, /STANDARD/)
  assert.match(partial, /Cached data/)
  assert.match(partial, /100 B/)
  assert.match(partial, /Incomplete disk coverage/)
  assert.doesNotMatch(partial, /10 B|90 B|role="meter"/)
  assert.doesNotMatch(render("live"), /role="meter"/)
  assert.match(render("cached"), /aria-valuenow="10"/)
})
