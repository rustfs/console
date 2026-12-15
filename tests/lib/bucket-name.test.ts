import test from "node:test"
import assert from "node:assert/strict"
import { getBucketNameError, getOptionalBucketNameError, isBucketNameValid } from "../../lib/bucket-name"

test("isBucketNameValid accepts lowercase bucket names", () => {
  assert.equal(isBucketNameValid(" bucket-demo.01 "), true)
})

test("getBucketNameError rejects uppercase letters", () => {
  assert.equal(getBucketNameError("Bucket-Demo"), "Bucket names must not contain uppercase letters")
})

test("getBucketNameError rejects characters outside the bucket name alphabet", () => {
  for (const name of ["s\u200B\u200Bupport-service-files", "bucket name", "bucket_name", "bücket", "bucket/name"]) {
    assert.equal(
      getBucketNameError(name),
      "Bucket names can only contain lowercase letters (a-z), digits, periods, and hyphens",
      JSON.stringify(name),
    )
  }
})

test("getBucketNameError rejects names shorter than 3 characters", () => {
  assert.equal(getBucketNameError("ab"), "Bucket names must be 3-63 characters long")
})

test("getOptionalBucketNameError ignores empty input", () => {
  assert.equal(getOptionalBucketNameError("   "), null)
})
