import test from "node:test"
import assert from "node:assert/strict"
import { buildS3Location, encodeS3KeyPath, resolveS3UrlBase } from "../../lib/s3-location"

const PREFIX_ENV = "NEXT_PUBLIC_API_PREFIX"
const CONSOLE_HOST = "https://console.example.test"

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
  assert.deepEqual(buildS3Location(CONSOLE_HOST, "https://s3.example.test", "my.bucket", "admin/README.md"), {
    s3Uri: "s3://my.bucket/admin/README.md",
    arn: "arn:aws:s3:::my.bucket/admin/README.md",
    url: "https://s3.example.test/my.bucket/admin/README.md",
  })
})

test("buildS3Location builds bucket identifiers without an object key", () => {
  assert.deepEqual(buildS3Location(CONSOLE_HOST, "https://s3.example.test/", "archive"), {
    s3Uri: "s3://archive",
    arn: "arn:aws:s3:::archive",
    url: "https://s3.example.test/archive",
  })
})

test("buildS3Location preserves the endpoint path and encodes object key path segments", () => {
  assert.deepEqual(buildS3Location(CONSOLE_HOST, "https://objects.example.test:9443/s3/", "team", "a b/c+中文 %.txt"), {
    s3Uri: "s3://team/a b/c+中文 %.txt",
    arn: "arn:aws:s3:::team/a b/c+中文 %.txt",
    url: "https://objects.example.test:9443/s3/team/a%20b/c%2B%E4%B8%AD%E6%96%87%20%25.txt",
  })
  assert.equal(
    buildS3Location(CONSOLE_HOST, "https://[::1]:9443", "team", "folder/")?.url,
    "https://[::1]:9443/team/folder/",
  )
})

test("buildS3Location reuses the Console API prefix only for Console-origin endpoints", () => {
  withApiPrefix("/rustfs/api/", () => {
    assert.equal(
      buildS3Location(CONSOLE_HOST, CONSOLE_HOST, "team", "a/b.txt")?.url,
      "https://console.example.test/rustfs/api/team/a/b.txt",
    )
    assert.equal(
      buildS3Location(CONSOLE_HOST, `${CONSOLE_HOST}/`, "team", "a/b.txt")?.url,
      "https://console.example.test/rustfs/api/team/a/b.txt",
    )
    assert.equal(
      buildS3Location(CONSOLE_HOST, `${CONSOLE_HOST}/rustfs/api`, "team")?.url,
      "https://console.example.test/rustfs/api/team",
    )
    assert.equal(
      buildS3Location(CONSOLE_HOST, "https://s3.example.test/s3/", "team", "a/b.txt")?.url,
      "https://s3.example.test/s3/team/a/b.txt",
    )
    assert.equal(
      buildS3Location(CONSOLE_HOST, "https://console.example.test:9000", "team", "a/b.txt")?.url,
      "https://console.example.test:9000/team/a/b.txt",
    )
    assert.equal(
      buildS3Location(CONSOLE_HOST, `${CONSOLE_HOST}/s3`, "team", "a/b.txt")?.url,
      "https://console.example.test/s3/team/a/b.txt",
    )
    assert.equal(resolveS3UrlBase(CONSOLE_HOST, `${CONSOLE_HOST}/`), "https://console.example.test/rustfs/api")
    assert.equal(resolveS3UrlBase(CONSOLE_HOST, "https://s3.example.test/s3/"), "https://s3.example.test/s3")
  })
})

test("buildS3Location keeps subpath Console mounts aligned with resolveAwsEndpoint", () => {
  const serverHost = `${CONSOLE_HOST}/tenant`
  withApiPrefix("/proxy", () => {
    assert.equal(
      buildS3Location(serverHost, `${CONSOLE_HOST}/tenant`, "team", "a/b.txt")?.url,
      "https://console.example.test/tenant/proxy/team/a/b.txt",
    )
    assert.equal(
      buildS3Location(serverHost, `${CONSOLE_HOST}/tenant/proxy`, "team", "a/b.txt")?.url,
      "https://console.example.test/tenant/proxy/team/a/b.txt",
    )
    assert.equal(
      buildS3Location(serverHost, `${CONSOLE_HOST}/tenant/s3`, "team", "a/b.txt")?.url,
      "https://console.example.test/tenant/s3/team/a/b.txt",
    )
    assert.equal(
      buildS3Location(serverHost, "https://data.example.test/tenant", "team", "a/b.txt")?.url,
      "https://data.example.test/tenant/team/a/b.txt",
    )
  })
})

test("buildS3Location omits direct URLs for malformed or non-HTTP(S) endpoints and prefixes", () => {
  const invalidEndpoints = [
    "s3.example.test:9000",
    "null9000",
    "javascript:alert(1)",
    "ftp://s3.example.test",
    "file:///tmp",
    "//s3.example.test",
    "https://",
    "https://user:pass@s3.example.test",
    "https://s3.example.test/?query=1",
    "https://s3.example.test/#fragment",
  ]
  for (const endpoint of invalidEndpoints) {
    assert.equal(resolveS3UrlBase(CONSOLE_HOST, endpoint), "", endpoint)
    assert.deepEqual(buildS3Location(CONSOLE_HOST, endpoint, "archive", "object.txt"), {
      s3Uri: "s3://archive/object.txt",
      arn: "arn:aws:s3:::archive/object.txt",
      url: "",
    })
  }

  for (const prefix of ["rustfs/api/", "//evil.test/proxy", "https://evil.test/proxy", "/proxy/../evil"]) {
    withApiPrefix(prefix, () => {
      assert.equal(resolveS3UrlBase(CONSOLE_HOST, CONSOLE_HOST), "", prefix)
      assert.equal(resolveS3UrlBase(CONSOLE_HOST, "https://s3.example.test"), "", prefix)
      assert.equal(buildS3Location(CONSOLE_HOST, CONSOLE_HOST, "archive")?.url, "", prefix)
    })
  }
})

test("buildS3Location omits direct URLs for dot-segment keys while keeping S3 identifiers", () => {
  for (const key of ["../public/secret.txt", "a/../b", "./a", "folder/..", ".", ".."]) {
    assert.deepEqual(buildS3Location(CONSOLE_HOST, "https://s3.example.test", "team", key), {
      s3Uri: `s3://team/${key}`,
      arn: `arn:aws:s3:::team/${key}`,
      url: "",
    })
  }
  assert.equal(buildS3Location(CONSOLE_HOST, "https://s3.example.test", ".."), null)
})

test("buildS3Location omits the URL when the endpoint is unavailable and keeps raw identifiers", () => {
  assert.deepEqual(buildS3Location(CONSOLE_HOST, null, "archive", "object.txt"), {
    s3Uri: "s3://archive/object.txt",
    arn: "arn:aws:s3:::archive/object.txt",
    url: "",
  })
  assert.deepEqual(buildS3Location(CONSOLE_HOST, "  ", "archive"), {
    s3Uri: "s3://archive",
    arn: "arn:aws:s3:::archive",
    url: "",
  })
})

test("buildS3Location rejects an empty bucket and encodeS3KeyPath preserves slashes and literal percent", () => {
  assert.equal(buildS3Location(CONSOLE_HOST, "https://s3.example.test", "", "object.txt"), null)
  assert.equal(encodeS3KeyPath("a/b%20c//d"), "a/b%2520c//d")
})
