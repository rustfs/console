import assert from "node:assert/strict"
import test from "node:test"
import { capabilityCheckGroups } from "../../lib/permission-capabilities"
import { transferBody } from "../../lib/admin-object-jobs"

const bucket = "photos"
const objectKey = "/folder//湖 +%2F"
const targetObjectKey = "new/file"
for (const mode of ["rename", "restore"] as const) {
  test(mode + " retains the source, destination and exact condition in permission checks", () => {
    const versionId = mode === "restore" ? "null" : undefined
    const groups = capabilityCheckGroups(mode === "rename" ? "objects.rename" : "objects.version.restore", {
      bucket,
      objectKey,
      targetObjectKey,
      versionId,
    })
    const checks = groups.flatMap((group) => group.checks)
    const target = checks.find((check) => check.action === "s3:PutObject")!.context
    assert.ok(target)
    const object = mode === "rename" ? targetObjectKey : objectKey
    assert.equal(target.authType, "REST-HEADER")
    assert.equal(target.bucket, bucket)
    assert.equal(target.objectKey, object)
    assert.equal(target.operation, "CopyObject")
    assert.equal(target.ifMatch, null)
    assert.equal(target.ifNoneMatch, mode === "rename" ? "*" : null)
    assert.deepEqual(target.copySource, { bucket, objectKey, ...(versionId && { versionId }) })
    assert.ok(!Object.hasOwn(target, "requestTags"))
    if (mode === "rename") {
      const payload = JSON.parse(
        transferBody({ source: { bucket, object: objectKey }, destination: { bucket, object }, mode: "MOVE" }),
      )
      assert.equal(payload.source.object, target.copySource?.objectKey)
      assert.equal(payload.destination.object, target.objectKey)
      assert.ok(!Object.hasOwn(payload, "overwrite"))
    }
  })
}
for (const action of [
  "objects.preview",
  "objects.download",
  "objects.version.preview",
  "objects.version.download",
] as const) {
  test(action + " never requires presigning rights for a header-authenticated read", () => {
    const [group] = capabilityCheckGroups(action, { bucket, objectKey, versionId: "null" })
    assert.equal(group.checks.length, 1)
    assert.equal(group.checks[0].context?.authType, "REST-HEADER")
  })
}
