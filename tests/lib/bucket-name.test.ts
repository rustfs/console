import test from "node:test"
import assert from "node:assert/strict"
import { getBucketNameError, getOptionalBucketNameError, isBucketNameValid } from "../../lib/bucket-name"

test("isBucketNameValid accepts lowercase bucket names", () => {
  assert.equal(isBucketNameValid("bucket-demo"), true)
})

test("getBucketNameError rejects uppercase letters", () => {
  assert.equal(getBucketNameError("Bucket-Demo"), "Bucket names must not contain uppercase letters")
})

test("getBucketNameError rejects names shorter than 3 characters", () => {
  assert.equal(getBucketNameError("ab"), "Bucket names must be 3-63 characters long")
})

test("getOptionalBucketNameError ignores empty input", () => {
  assert.equal(getOptionalBucketNameError("   "), null)
})

test("getBucketNameError rejects names with spaces", () => {
  assert.equal(getBucketNameError("my bucket"), "Bucket names cannot contain spaces or invisible characters")
})

test("getBucketNameError rejects names with pasted zero-width characters", () => {
  assert.equal(
    getBucketNameError("s\u200bu\u200bport-service-files"),
    "Bucket names cannot contain spaces or invisible characters",
  )
})

test("getBucketNameError rejects names with pasted bidi and format characters", () => {
  const message = "Bucket names cannot contain spaces or invisible characters"
  assert.equal(getBucketNameError("bucket\u200ename"), message)
  assert.equal(getBucketNameError("bucket\u202ebucket"), message)
  assert.equal(getBucketNameError("buck\u00adet"), message)
})

test("getBucketNameError rejects names with characters outside the allowed set", () => {
  assert.equal(
    getBucketNameError("my_bucket"),
    "Bucket names can only contain lowercase letters, numbers, periods, and hyphens",
  )
})

test("getBucketNameError ignores surrounding whitespace", () => {
  assert.equal(getBucketNameError("  bucket-demo  "), null)
})

test("getBucketNameError rejects names that do not start and end with a letter or number", () => {
  assert.equal(getBucketNameError("-bucket"), "Bucket names must start and end with a lowercase letter or number")
  assert.equal(getBucketNameError("bucket-"), "Bucket names must start and end with a lowercase letter or number")
  assert.equal(getBucketNameError(".bucket"), "Bucket names must start and end with a lowercase letter or number")
  assert.equal(getBucketNameError("bucket."), "Bucket names must start and end with a lowercase letter or number")
})

test("getBucketNameError rejects periods next to each other or to a hyphen", () => {
  const message = "Bucket names must not contain consecutive periods or a period next to a hyphen"
  assert.equal(getBucketNameError("my..bucket"), message)
  assert.equal(getBucketNameError("my.-bucket"), message)
  assert.equal(getBucketNameError("my-.bucket"), message)
})

test("getBucketNameError rejects names formatted as an IP address", () => {
  assert.equal(getBucketNameError("192.168.1.1"), "Bucket names must not look like an IP address")
})

test("getBucketNameError rejects the reserved server bucket name", () => {
  assert.equal(getBucketNameError("rustfs"), "Bucket name is reserved")
})

test("isBucketNameValid accepts dotted and numeric names the server allows", () => {
  assert.equal(isBucketNameValid("bucket.demo"), true)
  assert.equal(isBucketNameValid("1-bucket.2026"), true)
  assert.equal(isBucketNameValid("a1.b2-c3"), true)
})
