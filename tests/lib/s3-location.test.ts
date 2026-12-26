import test from "node:test"
import assert from "node:assert/strict"
import { buildS3Location, encodeS3KeyPath, resolveS3UrlBase } from "../../lib/s3-location"

const PREFIX_ENV = "NEXT_PUBLIC_API_PREFIX"

function withApiPrefix<T>(value: string | undefined, fn: () => T): T {
  const previous = process.env[PREFIX_ENV]
  if (value === undefined) delete process.env[PREFIX_ENV]
  else process.env[PREFIX_ENV] = value
  try {
    return fn()
  } finally {
    if (previous === undefined) delete process.env[PREFIX_ENV]
    else process.env[PREFIX_ENV] = previous
  }
}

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

test("buildS3Location applies the console API prefix before the endpoint path", () => {
  withApiPrefix("/rustfs/api/", () => {
    assert.equal(
      buildS3Location("https://s3.example.test", "team", "a/b.txt")?.url,
      "https://s3.example.test/rustfs/api/team/a/b.txt",
    )
    assert.equal(
      buildS3Location("https://s3.example.test/s3", "team", "a/b.txt")?.url,
      "https://s3.example.test/rustfs/api/s3/team/a/b.txt",
    )
    assert.equal(
      buildS3Location("https://s3.example.test/rustfs/api/s3", "team")?.url,
      "https://s3.example.test/rustfs/api/s3/team",
    )
    assert.equal(resolveS3UrlBase("https://s3.example.test/"), "https://s3.example.test/rustfs/api")
  })
})

test("buildS3Location omits direct URLs for dot-segment keys while keeping S3 identifiers", () => {
  for (const key of ["../public/secret.txt", "a/../b", "./a", "folder/..", ".", ".."]) {
    assert.deepEqual(buildS3Location("https://s3.example.test", "team", key), {
      s3Uri: `s3://team/${key}`,
      arn: `arn:aws:s3:::team/${key}`,
      url: "",
    })
  }
  assert.equal(buildS3Location("https://s3.example.test", ".."), null)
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
