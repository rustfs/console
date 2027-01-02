import test from "node:test"
import assert from "node:assert/strict"
import * as browserZip from "../../lib/object-zip-download.js"
import { managementRoute } from "./management-route.ts"
import { getObjectZipDownloadFilename } from "../../lib/object-zip-download.ts"

const selection = { bucket: "photos", basePrefix: "raw/", rows: [{ type: "object", Key: "raw/a +%.txt" }] }

test(`Private ZIP tickets are requested once on the selected management origin`, async (t) => {
  const id = "23bc7dad-7dda-42e9-a037-8c25aeef053e"
  t.mock.method(crypto, "randomUUID", () => id)
  for (const [index, failure] of [403, 401, "timeout"].entries()) {
    const root = `https://admin-${index}.example.test/proxy/rustfs/admin`
    const { admin, requests } = managementRoute(root, "CreateObjectZipDownload", async () => {
      if (failure === "timeout") throw new DOMException("timeout", "TimeoutError")
      return new Response(null, { status: failure })
    })
    const create = await admin.getObjectZipDownload()
    assert.ok(create)
    const ticket = create(selection)
    await assert.rejects(ticket, failure === "timeout" ? { name: "TimeoutError" } : { status: failure })
    assert.deepEqual(requests, [`GET ${root}/v5/apiCapabilities`, `POST ${root}/objectZipDownloads?requestId=${id}`])
  }
})

test("a ZIP action retained from an old endpoint cannot send after switching sessions", async () => {
  const root = "https://previous.example.test/rustfs/admin"
  const { admin, requests, session } = managementRoute(root, "CreateObjectZipDownload", async () =>
    assert.fail("unexpected POST"),
  )
  const create = await admin.getObjectZipDownload()
  assert.ok(create)
  session.abort()
  await assert.rejects(create(selection), { name: "AbortError" })
  assert.deepEqual(requests, [`GET ${root}/v5/apiCapabilities`])
})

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
})

test("management ZIP selection separates object keys and prefixes", () => {
  const payload = browserZip.objectZipSelection({
    bucket: "photos",
    basePrefix: "2026/events/",
    rows: [
      { Key: "2026/events/a.txt", type: "object" },
      { Key: "2026/events/raw/", type: "prefix" },
    ],
  })

  assert.deepEqual(payload, {
    bucket: "photos",
    basePrefix: "2026/events/",
    objects: [{ object: "2026/events/a.txt" }],
    prefixes: ["2026/events/raw/"],
    fileName: "events.zip",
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

const artifact = "/rustfs/admin/media/objectDownloads/zip-abc"
const expired = "1999-01-01T00:00:00Z"
const valid = { name: "objectZipDownloads/abc", artifact, expireTime: "2099-01-01T00:00:00Z" }

test("ZIP permits only a live management artifact on this ticket", () => {
  assert.equal(browserZip.objectZipArtifact("abc", valid).uri, artifact)
  assert.throws(() => browserZip.objectZipArtifact("other", valid), /Invalid or expired/)
  assert.throws(() => browserZip.objectZipArtifact("abc", { ...valid, expireTime: expired }), /Invalid or expired/)
})
test("ZIP rejects external, signed-query and legacy routes", () => {
  for (const url of [
    "https://example.com" + artifact,
    artifact + "?token=old",
    "/rustfs/admin/v3/object-zip-downloads/abc.zip?token=abc",
  ]) {
    assert.throws(() => browserZip.objectZipArtifact("abc", { ...valid, artifact: url }), /Invalid or expired/)
  }
})
test("ZIP rejects active and local URL protocols", () => {
  for (const url of ["javascript:alert(1)", "data:text/html,unsafe", "file:///tmp/unsafe.zip"]) {
    assert.throws(() => browserZip.objectZipArtifact("abc", { ...valid, artifact: url }), /Invalid or expired/)
  }
})
test("a ZIP keeps the selected version alongside a folder", () => {
  for (const VersionId of ["null", "23bc7dad-7dda-42e9-a037-8c25aeef053e"]) {
    const result = browserZip.objectZipSelection({
      ...selection,
      rows: [
        { ...selection.rows[0], VersionId },
        { Key: "raw/dir/", type: "prefix" },
      ],
    })
    assert.deepEqual(result.objects, [{ object: selection.rows[0].Key, versionId: VersionId }])
    assert.deepEqual(result.prefixes, ["raw/dir/"])
  }
})
