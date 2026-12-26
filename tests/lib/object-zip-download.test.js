import test from "node:test"
import assert from "node:assert/strict"
import * as browserZip from "../../lib/object-zip-download.js"
import {
  buildObjectZipDownloadPayload,
  getObjectZipDownloadFilename,
  normalizeObjectZipDownloadUrl,
} from "../../lib/object-zip-download.ts"

test("the browser entry supports scoped ZIP requests and rejects active protocols", () => {
  assert.deepEqual(
    browserZip.objectZipSelection({ bucket: "photos", basePrefix: "", rows: [{ Key: "raw/", type: "prefix" }] }),
    {
      bucket: "photos",
      basePrefix: "",
      prefixes: ["raw/"],
      fileName: "photos.zip",
    },
  )
  assert.throws(() => browserZip.objectZipArtifact("test", {}), /Invalid or expired/)
  assert.throws(
    () => browserZip.normalizeObjectZipDownloadUrl("javascript:alert(1)", "https://admin.example.test"),
    /Unsupported download/,
  )
})

test("buildObjectZipDownloadPayload separates object keys and prefixes", () => {
  const payload = buildObjectZipDownloadPayload({
    bucket: "photos",
    basePrefix: "2026/events/",
    rows: [
      { Key: "2026/events/a.txt", type: "object" },
      { Key: "2026/events/raw/", type: "prefix" },
    ],
  })

  assert.deepEqual(payload, {
    bucket: "photos",
    prefix: "2026/events/",
    objects: ["2026/events/a.txt"],
    prefixes: ["2026/events/raw/"],
    filename: "events.zip",
  })
})

test("getObjectZipDownloadFilename falls back to bucket name at root", () => {
  assert.equal(getObjectZipDownloadFilename("photos", ""), "photos.zip")
})

test("getObjectZipDownloadFilename uses the last prefix segment", () => {
  assert.equal(getObjectZipDownloadFilename("photos", "2026/events/"), "events.zip")
})

test("getObjectZipDownloadFilename sanitizes unsafe filename characters", () => {
  assert.equal(getObjectZipDownloadFilename("photos", '2026/bad:name*?"<>|/'), "bad-name.zip")
})

test("getObjectZipDownloadFilename falls back when sanitized names are empty", () => {
  assert.equal(getObjectZipDownloadFilename("...", ""), "download.zip")
})

test("normalizeObjectZipDownloadUrl keeps absolute URLs", () => {
  assert.equal(
    normalizeObjectZipDownloadUrl("https://example.com/download.zip", "https://console.example.com"),
    "https://example.com/download.zip",
  )
})

test("normalizeObjectZipDownloadUrl resolves relative URLs against the API base URL origin", () => {
  assert.equal(
    normalizeObjectZipDownloadUrl(
      "/rustfs/admin/v3/object-zip-downloads/abc.zip?token=abc",
      "https://api.example.com/rustfs/admin/v3",
    ),
    "https://api.example.com/rustfs/admin/v3/object-zip-downloads/abc.zip?token=abc",
  )
})

test("normalizeObjectZipDownloadUrl rejects active and local URL protocols", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,unsafe", "file:///tmp/unsafe.zip"]) {
    assert.throws(() => normalizeObjectZipDownloadUrl(url, "https://console.example.com"), /Unsupported download/)
  }
})
