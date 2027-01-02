import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

const dashboardLayoutUrl = new URL("../../app/(dashboard)/layout.tsx", import.meta.url)
const browserContentUrl = new URL("../../app/(dashboard)/browser/content.tsx", import.meta.url)
const objectListUrl = new URL("../../components/object/list.tsx", import.meta.url)
const pageHeaderUrl = new URL("../../components/page-header.tsx", import.meta.url)

test("object browser source guards responsive and accessible row actions", async () => {
  const [layout, browserContent, objectList, pageHeader] = await Promise.all([
    readFile(dashboardLayoutUrl, "utf8"),
    readFile(browserContentUrl, "utf8"),
    readFile(objectListUrl, "utf8"),
    readFile(pageHeaderUrl, "utf8"),
  ])

  const rowActionsSource = objectList.match(
    /id: "actions",[\s\S]*?<DropdownMenuContent[\s\S]*?<\/DropdownMenuContent>/,
  )?.[0]

  assert.match(layout, /<SidebarInset className="min-w-0 bg-background">/)
  assert.doesNotMatch(browserContent + objectList, /min-w-\[40vw\]/)
  // Header actions wrap at narrow widths; the object browser must use that container.
  assert.match(pageHeader, /page-actions flex min-w-0 flex-wrap items-center gap-2/)
  assert.match(pageHeader, /lg:justify-end/)
  assert.doesNotMatch(objectList, /lg:flex-wrap lg:justify-end/)
  assert.ok(rowActionsSource)
  assert.match(rowActionsSource, /size="icon-sm"/)
  assert.match(rowActionsSource, /className="w-max min-w-40 max-w-\[calc\(100vw-2rem\)\]"/)
  assert.match(rowActionsSource, /!canPreview[\s\S]*!canDelete[\s\S]*noActions &&[\s\S]*t\("Access Denied"\)/)
  assert.match(rowActionsSource, /aria-label=\{`\$\{t\("Actions"\)\}: \$\{displayKey\(key\)\}`\}/)
  assert.match(rowActionsSource, /openRenameDialog\(key, getRowActionTrigger\(row\.id\)\)/)
  assert.match(rowActionsSource, /openDeleteDialog\(\[key\], getRowActionTrigger\(row\.id\)\)/)
  assert.equal(objectList.includes("returnFocus={returnFocusToAction}"), true)
  assert.match(
    objectList,
    /confirmKeys\.length > 0[\s\S]*confirmKeys\.map\(\(key\) => \(\s*<bdi key=\{key\} className="block">\s*\{key\}\s*<\/bdi>/,
  )
  assert.match(objectList, /openDeleteDialog\(\[\.\.\.checkedKeys\], trigger\)/)
})
