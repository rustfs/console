import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { capabilityCheckGroups } from "../../lib/permission-capabilities.ts"

test("object versions restore copies a source version back to the current object key", () => {
  const hookSource = fs.readFileSync("hooks/use-object.ts", "utf8")
  const componentSource = fs.readFileSync("components/object/versions.tsx", "utf8")
  const permissionSource = fs.readFileSync("lib/permission-capabilities.ts", "utf8")

  assert.match(hookSource, /"RestoreObjectVersion"/)
  assert.match(hookSource, /object,\s*versionId,\s*revision,\s*headRevision/)
  assert.doesNotMatch(hookSource, /CopyObjectCommand|useS3\(/)
  assert.match(componentSource, /restoreObjectVersion\(objectKey,\s*versionId,\s*row.Revision,\s*row.HeadRevision\)/)
  assert.match(componentSource, /canCapability\("objects\.version\.restore", objectContext\)/)
  assert.match(componentSource, /!row\.original\.IsLatest/)
  assert.match(permissionSource, /"objects\.version\.restore": \[\{ actions: \["s3:GetObjectVersion", "s3:PutObject"\]/)
  const checks = capabilityCheckGroups("objects.version.restore", {
    bucket: "bucket",
    objectKey: "file.txt",
    versionId: "old-version",
  }).flatMap((group) => group.checks)
  assert.equal(checks[0].action, "s3:GetObjectVersion")
  assert.equal(checks[0].context.versionId, "old-version")
  assert.deepEqual(checks[1].context.copySource, { bucket: "bucket", objectKey: "file.txt", versionId: "old-version" })
})

test("object versions dialog is wide, sortable by date and size, and shows summary statistics", () => {
  const source = fs.readFileSync("components/object/versions.tsx", "utf8")

  assert.match(source, /sm:max-w-5xl/)
  assert.match(source, /count: versions\.length/)
  assert.match(source, /totalSize: versions\.reduce/)
  assert.match(source, /accessorFn: \(row\) => \(row\.LastModified \? new Date\(row\.LastModified\)\.getTime\(\) : 0\)/)
  assert.match(source, /accessorFn: \(row\) => row\.Size \?\? 0/)
})

test("object versions dialog does not hide versions behind unreachable default pagination", () => {
  const source = fs.readFileSync("components/object/versions.tsx", "utf8")

  assert.match(source, /disablePagination: true/)
})

test("object versions delete button reflects the active delete request", () => {
  const source = fs.readFileSync("components/object/versions.tsx", "utf8")

  assert.match(source, /const \[deletingVersionId, setDeletingVersionId\] = React\.useState<string \| null>\(null\)/)
  assert.match(source, /disabled=\{deletingVersionId === row\.original\.VersionId\}/)
  assert.doesNotMatch(source, /variant="destructive"\s+size="sm"\s+className="text-white"/)
})

test("version pagination follows one scoped management cursor and rejects repeated pages", () => {
  const source = fs.readFileSync("components/object/versions.tsx", "utf8")
  assert.match(source, /searchObjectVersions\(bucketName, \{ object: objectKey, pageSize: 50, pageToken \}, signal\)/)
  assert.match(source, /cursors.current.has\(page.nextPageToken\)/)
  assert.match(source, /loadedVersions.current.has\(row.VersionId\)/)
  assert.doesNotMatch(source, /ListObjectVersionsCommand|NextKeyMarker|NextVersionIdMarker/)
})

test("version preview accepts PREVIEW or DOWNLOAD action without exposing preview when neither is allowed", () => {
  const source = fs.readFileSync("components/object/versions.tsx", "utf8")
  assert.match(
    source,
    /const preview =\s*\(allowedAction\("PREVIEW"\) \|\| allowedAction\("DOWNLOAD"\)\) &&\s*canRead &&\s*canCapability\("objects\.version\.preview", objectContext\)/,
  )
})
