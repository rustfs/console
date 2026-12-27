import assert from "node:assert/strict"
import fs from "node:fs"
import test from "node:test"

const hookSource = fs.readFileSync(new URL("../../hooks/use-table-catalog.ts", import.meta.url), "utf8")
const viewDialogSource = fs.readFileSync(
  new URL("../../components/table-catalog/view-dialog.tsx", import.meta.url),
  "utf8",
)
const namespaceDialogSource = fs.readFileSync(
  new URL("../../components/table-catalog/namespace-dialog.tsx", import.meta.url),
  "utf8",
)
const tableDetailSource = fs.readFileSync(
  new URL("../../components/table-catalog/table-detail-dialog.tsx", import.meta.url),
  "utf8",
)
const tableDialogSource = fs.readFileSync(
  new URL("../../components/table-catalog/table-dialog.tsx", import.meta.url),
  "utf8",
)
const pageSource = fs.readFileSync(new URL("../../app/(dashboard)/table-catalog/page.tsx", import.meta.url), "utf8")

test("table catalog hook exposes the first-phase namespace, table, and view operations", () => {
  for (const method of [
    "getNamespace",
    "updateNamespaceProperties",
    "commitTable",
    "listViews",
    "createView",
    "loadView",
    "replaceView",
    "dropView",
  ]) {
    assert.match(hookSource, new RegExp(`const ${method} = useCallback`), method)
  }
  assert.match(hookSource, /body\["partition-spec"\]/)
  assert.match(hookSource, /"view-version": payload\.viewVersion/)
  assert.match(hookSource, /requirements: payload\.requirements \?\? \[\]/)
  assert.doesNotMatch(hookSource, /exportTableCatalog|importTableCatalog|catalog\/export|catalog\/import/)
})

test("table catalog operations use the discovered endpoint prefix", () => {
  assert.match(hookSource, /useTableCatalog\(catalogPrefix/)
  assert.match(hookSource, /catalogPrefixRef\.current/)
  assert.match(hookSource, /buildTableCatalogPath\("config"\)/)
  assert.match(pageSource, /resolveTableCatalogPrefix\(configResult\.value\)/)
  assert.match(pageSource, /catalogPrefix=\{catalogRequestPrefix\}/)
})

test("catalog configuration failures remain visible with a retry path", () => {
  assert.match(pageSource, /const \[configError, setConfigError\]/)
  assert.match(pageSource, /setConfigError\(text\)/)
  assert.match(pageSource, /The table catalog could not be loaded\./)
  assert.match(pageSource, /onClick=\{\(\) => void loadPage\(true\)\}/)
})

test("namespace create and update permissions remain distinct", () => {
  assert.match(namespaceDialogSource, /canCreate\?\: boolean/)
  assert.match(namespaceDialogSource, /const canSubmit = editing \? canUpdate : canCreate/)
  assert.match(pageSource, /canCreate=\{canCreateNamespace\}/)
})

test("table creation fails closed when the create permission is missing", () => {
  assert.match(tableDialogSource, /canCreate\?\: boolean/)
  assert.match(tableDialogSource, /if \(submittingRef\.current \|\| !canCreate\) return/)
  assert.match(pageSource, /canCreate=\{canCreateTable\}/)
})

test("table catalog sends bucket setup to the existing bucket CRUD page", () => {
  assert.match(pageSource, /render=\{<Link href="\/browser" \/>\}/)
})

test("table catalog invalidates child loads when the workspace changes", () => {
  const pages = fs.readFileSync(new URL("../../hooks/use-catalog-pages.ts", import.meta.url), "utf8")
  assert.match(pages, /state\?\.scope === scope/)
  assert.match(pages, /if \(signal\.aborted\) return/)
  assert.match(pages, /return \(\) => controller\.abort\(\)/)
  assert.match(pageSource, /useCatalogPages\(readTables, canReadTables, activeTab === "tables"\)/)
  assert.match(pageSource, /useCatalogPages\(readViews, canReadViews, activeTab === "views"\)/)
  assert.match(pageSource, /onClick=\{tablePage\.more\}/)
  assert.match(pageSource, /onClick=\{viewPage\.more\}/)
})

test("table bucket mutations fail closed when status reads fail", () => {
  assert.match(pageSource, /delete next\[name\]/)
  assert.match(pageSource, /delete next\[bucket\]/)
})

test("view editing uses standard Iceberg view commit updates", () => {
  assert.match(viewDialogSource, /action: "add-view-version"/)
  assert.match(viewDialogSource, /action: "set-current-view-version"/)
  assert.match(viewDialogSource, /action: "remove-properties"/)
  assert.match(viewDialogSource, /type: "assert-view-uuid"/)
  assert.match(viewDialogSource, /Boolean\(loadError\)/)
  assert.doesNotMatch(viewDialogSource, /Export catalog|Download JSON|import catalog/i)
  assert.doesNotMatch(tableDetailSource, /Export catalog|Download JSON|import catalog/i)
})

test("metadata commits can be retried without publishing an ambiguous duplicate", () => {
  const commitSource = fs.readFileSync(
    new URL("../../components/table-catalog/table-commit-dialog.tsx", import.meta.url),
    "utf8",
  )
  assert.match(commitSource, /commitIdRef\.current \?\? newCommitId\(\)/)
  assert.match(commitSource, /expectedMetadataLocation: table\.metadataLocation/)
  assert.match(viewDialogSource, /expectedMetadataLocation: originalMetadataLocation/)
})

test("table detail keeps metadata usable when optional references are unavailable", () => {
  const summary = tableDetailSource.slice(
    tableDetailSource.indexOf("const loadDetails"),
    tableDetailSource.indexOf("const loadRefs"),
  )
  assert.match(summary, /await loadTable\(/)
  assert.doesNotMatch(summary, /getTableRefs\(/)
  assert.match(tableDetailSource, /onClick=\{loadRefs\}/)
  assert.match(tableDetailSource, /if \(currentRequest === requestId\.current\) setRefs\(result\)/)
  assert.match(tableDetailSource, /Snapshot references are unavailable\./)
  assert.match(tableDetailSource, /You do not have permission to delete tables\./)
  assert.doesNotMatch(pageSource, /Export catalog|Import catalog|Run diagnostics/i)
})

test("table catalog page stays within the first-phase CRUD scope", () => {
  assert.doesNotMatch(pageSource, /value="connect"|PyIceberg example|connectionSnippet/)
  assert.match(pageSource, /setWorkspaceRefreshVersion/)
})

test("table bucket disablement requires server support and management permission", () => {
  assert.match(hookSource, /disableSupported: booleanValue\(value, "disable-supported", "disableSupported"\)/)
  assert.match(hookSource, /const disableTableBucket = useCallback/)
  assert.match(
    hookSource,
    /api\.delete\(\s*requestUrl\(tableBucketCatalogPath\(bucket, catalogPrefixRef\.current\)\),\s*catalogOptions/,
  )
  assert.match(pageSource, /confirmTableBucketDisable\(/)
})

test("direct table buckets bypass enumeration and use the selected resource throughout", () => {
  assert.match(pageSource, /useSearchParams\(\)\.get\("bucket"\)/)
  assert.match(pageSource, /canAction\("s3:ListAllMyBuckets"\)/)
  assert.match(pageSource, /direct \|\| !canList\s*\? Promise\.resolve\(namedBucket \? \[namedBucket\] : \[\]\)/)
  assert.match(pageSource, /checkAction\("admin:GetTableBucket", tableCatalogPermissionContext\(bucket\)\)/)
  assert.match(pageSource, /canAction\("admin:SetTableNamespace", bucketContext\)/)
  assert.match(pageSource, /canAction\("admin:CreateTable", selectedContext\)/)
  assert.match(pageSource, /canAction\("admin:GetTable", selectedContext\)/)
  assert.match(pageSource, /canAction\("admin:GetTableMetadata", selectedContext\)/)
  assert.match(
    pageSource,
    /checkAction\("admin:GetTableNamespace", tableCatalogPermissionContext\(selectedBucket, parent\)\)/,
  )
  assert.match(pageSource, /onClick=\{\(\) => openParent\(row\.original\.namespace\)\}/)
  assert.match(pageSource, /canListChildren/)
  assert.match(pageSource, /namespaceKey\(row\.namespace\) === location\?\.selected/)
  assert.doesNotMatch(hookSource, /await visit\(|while \(nextPageToken\)/)
})
