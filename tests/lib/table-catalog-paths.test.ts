import assert from "node:assert/strict"
import test from "node:test"
import {
  buildTableCatalogPath,
  displayNamespace,
  encodeNamespaceSegments,
  isCatalogIdentifierValid,
  normalizeTableCatalogPrefix,
  resolveTableCatalogPrefix,
  tableBucketCatalogPath,
  tableBucketName,
  tableCatalogBasePath,
  tableCatalogPath,
  tableCatalogUrl,
  tablesCatalogPath,
  viewCatalogPath,
  viewsCatalogPath,
} from "../../lib/table-catalog-paths"

test("table catalog paths use the Iceberg namespace separator", () => {
  assert.equal(encodeNamespaceSegments(["analytics", "reporting"]), "analytics%1Freporting")
  assert.equal(displayNamespace(["analytics", "reporting"]), "analytics.reporting")
  assert.equal(
    tableCatalogPath("warehouse", ["analytics", "reporting"], "events"),
    "/iceberg/v1/warehouse/namespaces/analytics%1Freporting/tables/events",
  )
})

test("view catalog paths share the encoded namespace route", () => {
  assert.equal(
    viewsCatalogPath("warehouse", ["analytics", "reporting"]),
    "/iceberg/v1/warehouse/namespaces/analytics%1Freporting/views",
  )
  assert.equal(
    viewCatalogPath("warehouse", ["analytics", "reporting"], "recent.events"),
    "/iceberg/v1/warehouse/namespaces/analytics%1Freporting/views/recent.events",
  )
})

test("table catalog paths preserve a configured reverse-proxy prefix", () => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/console/"

  try {
    assert.equal(buildTableCatalogPath("config"), "/console/iceberg/v1/config")
    assert.equal(tableBucketCatalogPath("warehouse"), "/console/iceberg/v1/buckets/warehouse")
  } finally {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  }
})

test("table catalog paths follow the server-advertised catalog prefix", () => {
  assert.equal(normalizeTableCatalogPrefix("custom/catalog/v1"), "/custom/catalog/v1")
  assert.equal(normalizeTableCatalogPrefix("https://catalog.example/iceberg/v1"), "/iceberg/v1")
  assert.equal(
    resolveTableCatalogPrefix({
      defaults: { "rustfs.catalog-endpoint-prefix": "/iceberg/v1" },
      overrides: { "rustfs.catalog-endpoint-prefix": "/_iceberg/v1" },
    }),
    "/_iceberg/v1",
  )
  assert.equal(buildTableCatalogPath("config", "/custom/catalog/v1"), "/custom/catalog/v1/config")
  assert.equal(
    tableCatalogPath("warehouse", ["analytics"], "events", "/custom/catalog/v1"),
    "/custom/catalog/v1/warehouse/namespaces/analytics/tables/events",
  )
})

test("table catalog base path removes only the REST version suffix", () => {
  assert.equal(tableCatalogBasePath("/iceberg/v1"), "/iceberg")
  assert.equal(tableCatalogBasePath("/custom/catalog"), "/custom/catalog")
})

test("catalog identifiers follow the server's lowercase boundary rules", () => {
  assert.equal(isCatalogIdentifierValid("events"), true)
  assert.equal(isCatalogIdentifierValid("events_v2"), true)
  assert.equal(isCatalogIdentifierValid("events-"), false)
  assert.equal(isCatalogIdentifierValid("-events"), false)
  assert.equal(isCatalogIdentifierValid("Events"), false)
})

test("direct links accept a single concrete table bucket, never paths or wildcards", () => {
  assert.equal(tableBucketName(" analytics-lake "), "analytics-lake")
  assert.equal(tableBucketName("warehouse.eu"), "warehouse.eu")
  for (const invalid of [
    "",
    "  ",
    "*",
    ".",
    "..",
    "foo/bar",
    "foo%2Fbar",
    "foo?x=1",
    "s3://warehouse",
    "../config",
    "warehouse#x",
  ]) {
    assert.equal(tableBucketName(invalid), "")
  }
})

test("catalog URLs keep the S3 mount and carry one outer proxy prefix at segment boundaries", () => {
  const saved = process.env.NEXT_PUBLIC_API_PREFIX
  try {
    for (const [proxy, mount, expected] of [
      ["", "", ""],
      ["", "/data/", "/data"],
      ["/edge/", "", "/edge"],
      ["/edge/", "/edge", "/edge"],
      ["/edge/", "/data/", "/edge/data"],
      ["/edge/", "/edge/data/", "/edge/data"],
      ["/edge/", "/edge-other/data/", "/edge/edge-other/data"],
      ["/front/v2", "/front/v2/ice%20store", "/front/v2/ice%20store"],
    ]) {
      process.env.NEXT_PUBLIC_API_PREFIX = proxy
      const path = tablesCatalogPath("warehouse", ["a", "b"], "/_iceberg/v1") + "?pageToken=a%2Bb%2F%25"
      assert.equal(
        tableCatalogUrl("https://store.test:9000" + mount, path),
        "https://store.test:9000" + expected + "/_iceberg/v1/warehouse/namespaces/a%1Fb/tables?pageToken=a%2Bb%2F%25",
      )
    }
  } finally {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = saved
  }
})

test("untrusted catalog prefixes cannot replace the authority or escape the data mount", () => {
  for (const prefix of [
    "//other.test",
    "/\\other.test/catalog",
    "\\\\other.test",
    "https://other.test/iceberg",
    "/../other",
    "/dir/%2e%2E/other",
    "/%2f%2fother.test",
    "/%5cother.test",
    "/v1?redirect=1",
    "/v1#fragment",
    "/v1\nnext",
    "/a//b",
    "/./catalog",
  ]) {
    const safe = resolveTableCatalogPrefix({ overrides: { "rustfs.catalog-endpoint-prefix": prefix } })
    assert.equal(safe, "/iceberg/v1")
    assert.equal(
      tableCatalogUrl("https://store.test/mount", tableBucketCatalogPath("photos", prefix)),
      "https://store.test/mount/iceberg/v1/buckets/photos",
    )
  }
  for (const path of ["//other.test", "/\\other.test", "/../outside", "/dir/%2e%2e/outside", "https://other.test"]) {
    assert.throws(() => tableCatalogUrl("https://store.test/mount", path))
  }
  for (const endpoint of [
    "",
    "ftp://bad.test",
    "https://bad.test/?q=1",
    "https://user@bad.test",
    "https://bad.test/#fragment",
  ]) {
    assert.throws(() => tableCatalogUrl(endpoint, "/iceberg/v1/config"))
  }
})
