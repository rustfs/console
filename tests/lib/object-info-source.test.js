import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

test("object protection displays the current projection and submits a conditional change", () => {
  const hook = fs.readFileSync("hooks/use-object.ts", "utf8")
  const info = fs.readFileSync("components/object/info.tsx", "utf8")
  assert.match(hook, /UpdateObjectProtection/)
  assert.match(hook, /bindCurrent:\s*true/)
  assert.match(info, /projection\.legalHold\.data/)
  assert.match(info, /legalHoldEnabled:\s*enabled/)
  assert.doesNotMatch(info, /GetObjectLegalHoldCommand|useS3\(/)
})

test("object info retention confirm uses an explicit click handler", () => {
  const source = fs.readFileSync("components/object/info.tsx", "utf8")

  assert.equal(source.includes('type="datetime-local"'), false)
  assert.match(source, /shouldShowObjectRetentionAction\(\{\s*canEditRetention,?\s*\}\)/)
  assert.equal(source.includes("<DateTimePicker"), true)
  assert.equal(source.includes("portalContainer={retentionDialogContentRef}"), true)
  assert.match(source, /onClick=\{\(\) => void submitRetention\(\)\}/)
  assert.match(source, /objectApi\.updateProtection\(\s*resolvedObjectKey/)
})

test("object info tag add uses the resolved object key and an explicit click handler", () => {
  const source = fs.readFileSync("components/object/info.tsx", "utf8")

  assert.match(source, /await modifyTags\(/)
  assert.match(source, /inspectObject\(\s*bucketName,\s*\{ object: key,\s*sections:/)
  assert.match(source, /onSubmit=\{\(e\) => \{\s*e\.preventDefault\(\)\s*void submitTagForm\(\)\s*\}\}/)
  assert.match(source, /onClick=\{\(\) => void submitTagForm\(\)\}/)
})

test("object info drawer stays open while the tag dialog is open", () => {
  const source = fs.readFileSync("components/object/info.tsx", "utf8")

  assert.equal(source.includes("modal={false}"), false)
  assert.equal(source.includes("modal={!showTagView && !showRetentionView}"), false)
  assert.match(source, /if \(!nextOpen && \(showTagView \|\| showRetentionView \|\| showVersions\)\) return/)
  assert.match(
    source,
    /<Dialog\s+open=\{showTagView\}\s+onOpenChange=\{\(nextOpen\) => \{\s*if \(!updatingTagsRef\.current\) setShowTagView\(nextOpen\)\s*\}\}\s+disablePointerDismissal/,
  )
  assert.match(
    source,
    /<Dialog\s+open=\{showRetentionView\}\s+onOpenChange=\{\(nextOpen\) => \{\s*if \(!updatingRetentionRef\.current\) setShowRetentionView\(nextOpen\)\s*\}\}\s+disablePointerDismissal/,
  )
})

test("object info closes the versions dialog before opening a version preview", () => {
  const source = fs.readFileSync("components/object/info.tsx", "utf8")

  assert.match(source, /setShowVersions\(false\)\s+onPreview\(\{ key, data \}\)/)
})

test("object details and direct object view render identifiers for the resolved key", () => {
  const info = fs.readFileSync("components/object/info.tsx", "utf8")
  const view = fs.readFileSync("components/object/view.tsx", "utf8")

  assert.match(
    info,
    /<ObjectIdentifiers\s+bucketName=\{bucketName\}\s+objectKey=\{resolvedObjectKey\}\s+etag=\{object\?\.ETag\}/,
  )
  assert.match(
    view,
    /<ObjectIdentifiers\s+bucketName=\{bucketName\}\s+objectKey=\{objectKey\}\s+etag=\{object\?\.ETag\}/,
  )
  assert.equal(view.match(/\{identifiers\}/g)?.length, 4)
})
