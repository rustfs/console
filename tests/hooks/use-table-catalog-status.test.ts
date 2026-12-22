import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import ts from "typescript"

const source = ts.transpileModule(readFileSync(new URL("../../hooks/use-table-catalog.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const code = source.replace(/from "([^"]+)"/g, (_, specifier: string) => {
  const url =
    specifier === "@/contexts/api-context"
      ? "data:text/javascript,export const useApi = () => null"
      : specifier.startsWith("@/")
        ? new URL("../../" + specifier.slice(2) + ".ts", import.meta.url).href
        : import.meta.resolve(specifier)
  return 'from "' + url + '"'
})
const { normalizeTableBucket, normalizeTableRefs } = (await import(
  "data:text/javascript," + encodeURIComponent(code)
)) as typeof import("../../hooks/use-table-catalog")

test("a missing state or wrong warehouse cannot enable setup or mutation controls", () => {
  for (const malformed of [{}, { enabled: "false" }, { enabled: true, "table-bucket": "other" }])
    assert.throws(() => normalizeTableBucket(malformed, "warehouse"))
  assert.equal(normalizeTableBucket({ enabled: false }, "warehouse").enabled, false)
  assert.equal(normalizeTableBucket({ enabled: true }, "warehouse").disableSupported, false)
})

test("snapshot reference counts differentiate unavailable and explicitly empty responses", () => {
  const missing = normalizeTableRefs({ "protected-ref-count": -1, "user-defined-ref-count": 1.5, refs: [] })
  assert.equal(missing.protectedRefCount, undefined)
  assert.equal(missing.userDefinedRefCount, undefined)
  assert.equal(missing.refs, undefined)
  const empty = normalizeTableRefs({ "protected-ref-count": 0, "user-defined-ref-count": 0, refs: {} })
  assert.equal(empty.protectedRefCount, 0)
  assert.equal(empty.userDefinedRefCount, 0)
  assert.deepEqual(empty.refs, {})
})
