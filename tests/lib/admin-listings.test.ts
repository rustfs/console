import test from "node:test"
import assert from "node:assert/strict"
import { bucketPage, objectPage, objectQuery } from "@/lib/admin-listings"
import { shouldResetObjectListPagination } from "@/lib/object-list-state"
import { formatInteger } from "@/lib/functions"

const full = { view: "FULL" as const, pageSize: 50 }
const summary = { name: "buckets/demo", bucket: "demo" }
const available = { state: "AVAILABLE" as const }
const denied = { state: "PERMISSION_DENIED" as const }
const directory = { bucket: "demo", prefix: "a+b%/", pageSize: 50, deletedView: "SHOW" as const }

test("the requested bucket view and section status delimit every returned value", () => {
  const row = {
    ...summary,
    catalogStatus: available,
    catalog: { enabled: true, disableSupported: false },
    policyStatus: available,
    isPublic: false,
    usage: { ...available, sampleTime: "2026-02-12T03:00:00Z", stale: true },
    usedBytes: "0",
    objectCount: "9007199254740993",
  }
  const read = (view: "BASIC" | "FULL" | "CATALOG") => bucketPage({ ...full, view }, { bucketSummaries: [row] }).rows[0]
  const measured = read("FULL")
  assert.equal(measured.Count, 9007199254740993n)
  assert.equal(formatInteger(measured.Count).replace(/\D/g, ""), row.objectCount)
  assert.equal(measured.SizeBytes, 0n)
  assert.equal(measured.ObservedAt, Date.parse(row.usage.sampleTime))
  assert.equal(measured.Stale, true)
  assert.equal(measured.IsPublic, false)
  assert.equal(measured.Catalog, undefined)
  assert.deepEqual(read("BASIC"), { Name: "demo", CreationDate: "" })
  assert.deepEqual(read("CATALOG"), { Name: "demo", CreationDate: "", CatalogState: "AVAILABLE", Catalog: row.catalog })
  for (const state of ["PERMISSION_DENIED", "UNKNOWN", "UNAVAILABLE", "UNSUPPORTED", "NOT_CONFIGURED"] as const) {
    const untrusted = { ...row, usage: { state }, catalogStatus: { state }, policyStatus: { state } }
    const hidden = bucketPage(full, { bucketSummaries: [untrusted] }).rows[0]
    assert.equal(hidden.IsPublic, undefined)
    assert.equal(hidden.Count, undefined)
    assert.equal(hidden.SizeBytes, undefined)
    assert.equal(bucketPage({ ...full, view: "CATALOG" }, { bucketSummaries: [untrusted] }).rows[0].Catalog, undefined)
  }
})

test("malformed bucket identities, page sizes, samples and binding states never masquerade as empty", () => {
  for (const invalid of [
    { ...summary, bucket: "other" },
    { ...summary, etag: "forged" },
    { ...summary, createTime: "invalid" },
    { ...summary, usage: available, objectCount: "00", usedBytes: "42" },
    { ...summary, usage: available, objectCount: "42", usedBytes: "18446744073709551616" },
    { ...summary, policyStatus: available },
    { ...summary, policyStatus: { state: "UNRECOGNIZED" as "AVAILABLE" } },
  ])
    assert.throws(() => bucketPage(full, { bucketSummaries: [invalid] }))
  assert.throws(() => bucketPage(full, { bucketSummaries: [summary, summary] }))
  assert.throws(() => bucketPage({ ...full, pageToken: "loop" }, { bucketSummaries: [], nextPageToken: "loop" }))
  assert.throws(() =>
    bucketPage({ ...full, view: "CATALOG" }, { bucketSummaries: [{ ...summary, catalogStatus: available }] }),
  )
})

test("object delete markers are explicit and a denied version section cannot enable version deletion", () => {
  const live = { object: "a+b%/live", sizeBytes: "0" }
  const marker = { object: "a+b%/gone", deleteMarker: true, versionId: "null" }
  const page = {
    objectEntries: [live, marker],
    commonPrefixes: ["a+b%/nested/"],
    versioning: denied,
    versioningMode: "ENABLED" as const,
  }
  const result = objectPage(directory, page)
  assert.equal(result.versioningEnabled, false)
  assert.equal(result.Contents[1].VersionId, "null")
  assert.deepEqual(
    result.Contents.map((entry) => [entry.Key, entry.Size, entry.Deleted]),
    [
      [live.object, 0n, false],
      [marker.object, undefined, true],
    ],
  )
  const only = objectPage(
    { ...directory, deletedView: "ONLY" },
    { ...page, objectEntries: [marker], versioning: available },
  )
  assert.equal(only.versioningEnabled, true)
  assert.deepEqual(only.CommonPrefixes, [{ Prefix: "a+b%/nested/" }])
  assert.equal(objectQuery({ ...directory, pageSize: 1000 }).get("pageSize"), "500")
  assert.throws(() => objectPage({ ...directory, deletedView: "HIDE" }, page))
  assert.throws(() => objectPage({ ...directory, deletedView: "ONLY" }, page))
  assert.throws(() => objectPage({ ...directory, pageSize: 2 }, page))
  assert.throws(() => objectPage(directory, { ...page, objectEntries: [{ object: "outside" }] }))
  assert.throws(() => objectPage(directory, { ...page, commonPrefixes: ["outside/"] }))
  assert.throws(() => objectPage(directory, { ...page, versioning: available, versioningMode: undefined }))
  assert.throws(() => objectPage({ ...directory, pageToken: "loop" }, { ...page, nextPageToken: "loop" }))
})

test("changing server search or deleted view drops the old cursor even when both views include markers", () => {
  const scope = {
    bucket: "demo",
    prefix: "a+b%/",
    pageSize: 100,
    includeDeleted: true,
    deletedView: "show" as const,
    search: "a",
  }
  assert.equal(shouldResetObjectListPagination(scope, { ...scope, deletedView: "only" }), true)
  assert.equal(shouldResetObjectListPagination(scope, { ...scope, search: "b" }), true)
})

test("SHOW keeps live objects implicit even if the server projects the current version", () => {
  const versionId = "6584cab1-63b7-46fd-bdcf-946b97451f14"
  const page = {
    commonPrefixes: [],
    versioning: available,
    versioningMode: "ENABLED" as const,
    objectEntries: [
      { object: directory.prefix + "live", versionId, revision: "current" },
      { object: directory.prefix + "live-null", versionId: "null" },
      { object: directory.prefix + "gone", versionId, deleteMarker: true },
    ],
  }
  const [live, suspended, marker] = objectPage(directory, page).Contents
  assert.equal(live.Revision, "current")
  assert.ok(!("VersionId" in live))
  assert.ok(!("VersionId" in suspended))
  assert.equal(marker.VersionId, versionId)
})
