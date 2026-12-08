import test from "node:test"
import assert from "node:assert/strict"
import {
  getObjectPreviewMode,
  createObjectPreviewInfo,
  hasPdfSignature,
  isSafeTextPreview,
  MAX_PDF_PREVIEW_BYTES,
  MAX_TEXT_PREVIEW_BYTES,
  readObjectPreviewPdf,
  readObjectPreviewText,
} from "../../lib/object-preview"

const previewOptions = {
  hasPreviewUrl: true,
  contentType: "application/octet-stream",
  objectKey: "object",
  objectSize: 20,
  canRenderText: false,
  canRenderImage: false,
  canRenderPdf: false,
  canRenderParquet: false,
  canRenderTiff: false,
}

for (const contentType of ["audio/x-mpegurl", "audio/mpegurl", " Application/Vnd.Apple.MpegURL; charset=utf-8 "]) {
  test(`HLS MIME ${contentType} selects the HLS player without a manifest extension`, () => {
    assert.equal(getObjectPreviewMode({ ...previewOptions, contentType }), "hls")
  })
}

test("an uppercase .m3u8 key selects the HLS player with generic metadata", () => {
  assert.equal(getObjectPreviewMode({ ...previewOptions, objectKey: "folder/index.M3U8" }), "hls")
})

test("an HLS manifest still requires a preview URL", () => {
  assert.equal(getObjectPreviewMode({ ...previewOptions, objectKey: "index.m3u8", hasPreviewUrl: false }), "download")
})

test("preview metadata keeps the selected key when a HEAD response has no object key", () => {
  assert.equal(createObjectPreviewInfo("folder/fred", { ContentLength: 20 }).Key, "folder/fred")
})

test("version preview keeps the selected version when response headers do not expose it", () => {
  assert.equal(createObjectPreviewInfo("fred", { SignedUrl: "/fred?versionId=old" }, "old").SelectedVersionId, "old")
})

test("ordinary previews do not select the version returned by HEAD for download", () => {
  assert.equal(createObjectPreviewInfo("fred", { VersionId: "current" }).SelectedVersionId, undefined)
})

test("an explicitly selected version stays separate from HEAD metadata", () => {
  assert.deepEqual(createObjectPreviewInfo("fred", { VersionId: "head-version" }, "selected-version"), {
    Key: "fred",
    VersionId: "head-version",
    SelectedVersionId: "selected-version",
  })
})

test("passing version preview metadata to the browser preserves the explicit selection", () => {
  const data = createObjectPreviewInfo("fred", { SignedUrl: "/fred?versionId=old" }, "old")
  assert.equal(createObjectPreviewInfo("fred", data).SelectedVersionId, "old")
})

test("a normalized zero version does not inherit the version returned by HEAD", () => {
  assert.equal(createObjectPreviewInfo("fred", { VersionId: "head-version" }, undefined).SelectedVersionId, undefined)
})

for (const contentType of [
  "",
  "application/octet-stream",
  "binary/octet-stream",
  " Application/Octet-Stream; foo=bar ",
]) {
  test(`small objects with ${contentType || "missing MIME metadata"} are checked for text`, () => {
    assert.equal(getObjectPreviewMode({ ...previewOptions, contentType }), "detect-text")
  })
}

test("generic objects above the preview limit offer download without probing", () => {
  assert.equal(getObjectPreviewMode({ ...previewOptions, objectSize: MAX_TEXT_PREVIEW_BYTES + 1 }), "download")
})

test("generic objects with invalid sizes are not probed", () => {
  for (const objectSize of [NaN, Infinity, -1]) {
    assert.equal(getObjectPreviewMode({ ...previewOptions, objectSize }), "download")
  }
})

test("recognized renderers take priority over generic MIME detection", () => {
  assert.equal(getObjectPreviewMode({ ...previewOptions, canRenderImage: true }), "image")
  assert.equal(getObjectPreviewMode({ ...previewOptions, canRenderParquet: true }), "parquet")
  assert.equal(getObjectPreviewMode({ ...previewOptions, canRenderTiff: true }), "tiff")
})

test("explicit content types retain the sandbox renderer", () => {
  assert.equal(getObjectPreviewMode({ ...previewOptions, contentType: "text/html" }), "sandbox")
})

test("existing text MIME and extension previews retain their size limit", () => {
  assert.equal(isSafeTextPreview("text/plain", "fred", 20), true)
  assert.equal(isSafeTextPreview("application/octet-stream", "fred.TXT", 20), true)
  assert.equal(isSafeTextPreview("application/octet-stream", "fred", 20), false)
  assert.equal(isSafeTextPreview("text/plain", "fred", MAX_TEXT_PREVIEW_BYTES + 1), false)
})

test("SQL MIME types and extensions use the bounded text preview", () => {
  assert.equal(isSafeTextPreview("application/sql", "schema.sql", 20), true)
  assert.equal(isSafeTextPreview("text/x-sql", "schema.sql", 20), true)
  assert.equal(isSafeTextPreview("application/octet-stream", "schema.sql", 20), true)
  assert.equal(getObjectPreviewMode({ ...previewOptions, contentType: "application/sql", canRenderText: true }), "text")
})

test("extensionless UTF-8 text is decoded completely, including non-ASCII content", async () => {
  const text = "this is a text file\n中文日志\t🙂\r\n"
  assert.equal(await readObjectPreviewText(new Response(text)), text)
})

test("UTF-8 sequences split across network chunks are preserved", async () => {
  const bytes = new TextEncoder().encode("日志🙂")
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  })
  assert.equal(await readObjectPreviewText(new Response(body)), "日志🙂")
})

test("HTML-looking content stays literal text", async () => {
  const text = '<script>alert("preview")</script>'
  assert.equal(await readObjectPreviewText(new Response(text)), text)
})

test("binary control characters anywhere in the file reject text preview", async () => {
  assert.equal(await readObjectPreviewText(new Response("a".repeat(10000) + "\u0000binary")), null)
})

test("invalid and incomplete UTF-8 reject text preview", async () => {
  for (const bytes of [Uint8Array.of(0xff, 0xfe), Uint8Array.of(0xe4, 0xb8)]) {
    assert.equal(await readObjectPreviewText(new Response(bytes)), null)
  }
})

test("an empty object offers download instead of a blank text area", async () => {
  assert.equal(await readObjectPreviewText(new Response("")), null)
})

test("a BOM-only object is empty, while BOM-prefixed text is previewed", async () => {
  assert.equal(await readObjectPreviewText(new Response(Uint8Array.of(0xef, 0xbb, 0xbf))), null)
  assert.equal(await readObjectPreviewText(new Response("\uFEFF日志")), "日志")
})

test("text exactly at the limit can be previewed", async () => {
  const text = "a".repeat(MAX_TEXT_PREVIEW_BYTES)
  assert.equal(await readObjectPreviewText(new Response(text)), text)
})

test("oversized response headers cancel the body before reading", async () => {
  let cancelled = false
  const body = new ReadableStream({
    cancel: () => {
      cancelled = true
    },
  })
  const response = new Response(body, { headers: { "Content-Length": String(MAX_TEXT_PREVIEW_BYTES + 1) } })
  assert.equal(await readObjectPreviewText(response), null)
  assert.equal(cancelled, true)
})

test("actual response bytes enforce the limit when length metadata is wrong", async () => {
  let cancelled = false
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_TEXT_PREVIEW_BYTES + 1))
    },
    cancel: () => {
      cancelled = true
    },
  })
  assert.equal(await readObjectPreviewText(new Response(body, { headers: { "Content-Length": "20" } })), null)
  assert.equal(cancelled, true)
})

test("network stream failures remain errors rather than unsupported content", async () => {
  const failure = new Error("Connection lost")
  const body = new ReadableStream({
    start(controller) {
      controller.error(failure)
    },
  })
  await assert.rejects(readObjectPreviewText(new Response(body)), failure)
})

test("hasPdfSignature accepts %PDF- headers and rejects HTML or polyglot prefixes", () => {
  const encode = (value: string) => new TextEncoder().encode(value)
  assert.equal(hasPdfSignature(encode("%PDF-1.7\n%%EOF")), true)
  assert.equal(hasPdfSignature(encode("\uFEFF\n  %PDF-1.4\n%%EOF")), true)
  assert.equal(hasPdfSignature(encode("%PDF")), false)
  assert.equal(hasPdfSignature(encode("<!DOCTYPE html><script>alert(1)</script>")), false)
  assert.equal(hasPdfSignature(encode("<html><script>alert(1)</script></html>%PDF-1.4")), false)
  assert.equal(hasPdfSignature(encode(" ".repeat(1024) + "%PDF-1.4")), false)
})

test("GHSA-qfcc-546r-4946: readObjectPreviewPdf returns an application/pdf Blob for verified PDF responses", async () => {
  const pdf = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
  const response = new Response(pdf, { headers: { "Content-Type": "Application/PDF; charset=binary" } })
  const result = await readObjectPreviewPdf(response)
  assert.equal(result.status, "ready")
  assert.equal(result.blob.type, "application/pdf")
  assert.equal(await result.blob.text(), pdf)
})

test("GHSA-qfcc-546r-4946: readObjectPreviewPdf cancels and rejects non-PDF Content-Type responses even with %PDF- bytes", async () => {
  for (const contentType of ["text/html", "image/svg+xml", "application/xhtml+xml", "application/octet-stream", ""]) {
    let cancelled = false
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("%PDF-1.4\n<script>alert(1)</script>"))
      },
      cancel() {
        cancelled = true
      },
    })
    const headers: Record<string, string> = contentType ? { "Content-Type": contentType } : {}
    const result = await readObjectPreviewPdf(new Response(body, { headers }))
    assert.deepEqual(result, { status: "invalid" })
    assert.equal(cancelled, true)
  }
})

test("GHSA-qfcc-546r-4946: readObjectPreviewPdf cancels large non-PDF streams served as application/pdf after scanning the header", async () => {
  let cancelled = false
  let pulls = 0
  const chunk = new TextEncoder().encode("<html><script>alert(1)</script>" + "a".repeat(2048))
  const body = new ReadableStream({
    pull(controller) {
      pulls += 1
      controller.enqueue(chunk)
    },
    cancel() {
      cancelled = true
    },
  })
  const result = await readObjectPreviewPdf(new Response(body, { headers: { "Content-Type": "application/pdf" } }))
  assert.deepEqual(result, { status: "invalid" })
  assert.equal(cancelled, true)
  assert.equal(pulls, 1)
})

test("readObjectPreviewPdf enforces Content-Length and streaming size bounds", async () => {
  let headerCancelled = false
  const headerBody = new ReadableStream({
    cancel() {
      headerCancelled = true
    },
  })
  const headerResult = await readObjectPreviewPdf(
    new Response(headerBody, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(MAX_PDF_PREVIEW_BYTES + 1),
      },
    }),
  )
  assert.deepEqual(headerResult, { status: "too-large" })
  assert.equal(headerCancelled, true)

  let streamCancelled = false
  const limit = 4096
  const streamBody = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("%PDF-1.4\n"))
      controller.enqueue(new Uint8Array(limit))
    },
    cancel() {
      streamCancelled = true
    },
  })
  const streamResult = await readObjectPreviewPdf(
    new Response(streamBody, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": "16",
      },
    }),
    limit,
  )
  assert.deepEqual(streamResult, { status: "too-large" })
  assert.equal(streamCancelled, true)
})
