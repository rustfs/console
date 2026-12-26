import test from "node:test"
import assert from "node:assert/strict"
import { buildS3Location, encodeS3KeyPath } from "../../lib/s3-location"

test("buildS3Location builds object S3 URI, ARN, and path-style URL", () => {
  assert.deepEqual(buildS3Location("https://s3.example.test", "my.bucket", "admin/README.md"), {
    s3Uri: "s3://my.bucket/admin/README.md",
    arn: "arn:aws:s3:::my.bucket/admin/README.md",
    url: "https://s3.example.test/my.bucket/admin/README.md",
  })
})

test("buildS3Location builds bucket identifiers without an object key", () => {
  assert.deepEqual(buildS3Location("https://s3.example.test/", "archive"), {
    s3Uri: "s3://archive",
    arn: "arn:aws:s3:::archive",
    url: "https://s3.example.test/archive",
  })
})

test("buildS3Location preserves the endpoint path and encodes object key path segments", () => {
  assert.deepEqual(buildS3Location("https://objects.example.test:9443/s3/", "team", "a b/c+中文 %.txt"), {
    s3Uri: "s3://team/a b/c+中文 %.txt",
    arn: "arn:aws:s3:::team/a b/c+中文 %.txt",
    url: "https://objects.example.test:9443/s3/team/a%20b/c%2B%E4%B8%AD%E6%96%87%20%25.txt",
  })
  assert.equal(buildS3Location("https://[::1]:9443", "team", "folder/")?.url, "https://[::1]:9443/team/folder/")
})

test("buildS3Location omits the URL when the endpoint is unavailable and keeps raw identifiers", () => {
  assert.deepEqual(buildS3Location(null, "archive", "object.txt"), {
    s3Uri: "s3://archive/object.txt",
    arn: "arn:aws:s3:::archive/object.txt",
    url: "",
  })
  assert.deepEqual(buildS3Location("  ", "archive"), {
    s3Uri: "s3://archive",
    arn: "arn:aws:s3:::archive",
    url: "",
  })
})

test("buildS3Location rejects an empty bucket and encodeS3KeyPath preserves slashes and literal percent", () => {
  assert.equal(buildS3Location("https://s3.example.test", "", "object.txt"), null)
  assert.equal(encodeS3KeyPath("a/b%20c//d"), "a/b%2520c//d")
})
