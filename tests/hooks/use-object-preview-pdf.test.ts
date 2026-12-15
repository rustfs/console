import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import { MAX_PDF_PREVIEW_BYTES } from "../../lib/object-preview"
import { useObjectPreviewPdf } from "../../hooks/use-object-preview-pdf"

type Options = Parameters<typeof useObjectPreviewPdf>[0]

const VALID_PDF = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"
const RACED_HTML =
  "<!DOCTYPE html><html><body><script>window.parent.localStorage.getItem('auth.credentials')</script></body></html>"

function pdfResponse(body: BodyInit = VALID_PDF, contentType = "application/pdf") {
  return new Response(body, { status: 200, headers: { "Content-Type": contentType } })
}

async function mountPdfPreview(t: TestContext, fetcher: typeof fetch, initial: Partial<Options> = {}) {
  const browser = new Window()
  const createdBlobs = new Map<string, Blob>()
  const revokedUrls: string[] = []
  let nextBlobId = 0

  const createObjectURL = (object: Blob | MediaSource) => {
    assert.ok(object instanceof Blob)
    const blobUrl = `blob:https://console.example/${++nextBlobId}`
    createdBlobs.set(blobUrl, object)
    return blobUrl
  }
  const revokeObjectURL = (blobUrl: string) => {
    revokedUrls.push(blobUrl)
  }

  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL
  URL.createObjectURL = createObjectURL
  URL.revokeObjectURL = revokeObjectURL

  const globals = {
    window: browser,
    document: browser.document,
    fetch: fetcher,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }

  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let props: Options = { show: true, url: "https://s3.example/bucket/report.pdf?X-Amz-Signature=1", ...initial }
  let result: ReturnType<typeof useObjectPreviewPdf>

  function Preview(options: Options) {
    result = useObjectPreviewPdf(options)
    return null
  }

  let mounted = true
  const unmount = async () => {
    if (!mounted) return
    mounted = false
    await act(async () => root.unmount())
  }

  t.after(async () => {
    await unmount()
    await browser.happyDOM.close()
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  const render = async (changes: Partial<Options> = {}) => {
    props = { ...props, ...changes }
    await act(async () => root.render(createElement(Preview, props)))
  }
  await render()
  return {
    render,
    unmount,
    result: () => result,
    createdBlobs,
    revokedUrls,
  }
}

test("GHSA-qfcc-546r-4946: valid PDF payload is fetched once without credentials, bound to an application/pdf Blob URL, and revoked on unmount", async (t) => {
  let observedCredentials: RequestCredentials | undefined
  const fetcher = t.mock.fn<typeof fetch>(async (_input, init) => {
    observedCredentials = init?.credentials
    return pdfResponse(VALID_PDF, "Application/PDF; charset=binary")
  })

  const preview = await mountPdfPreview(t, fetcher)
  assert.equal(fetcher.mock.callCount(), 1)
  assert.equal(observedCredentials, "omit")
  assert.equal(preview.result().status, "ready")
  assert.match(preview.result().blobUrl, /^blob:/)

  const createdBlob = preview.createdBlobs.get(preview.result().blobUrl)
  assert.ok(createdBlob)
  assert.equal(createdBlob.type, "application/pdf")
  assert.equal(await createdBlob.text(), VALID_PDF)
  assert.deepEqual(preview.revokedUrls, [])

  const activeBlobUrl = preview.result().blobUrl
  await preview.unmount()
  assert.deepEqual(preview.revokedUrls, [activeBlobUrl])
})

test("GHSA-qfcc-546r-4946: TOCTOU raced text/html response after application/pdf HeadObject is rejected and never creates a Blob URL", async (t) => {
  const preview = await mountPdfPreview(t, async () => pdfResponse(RACED_HTML, "text/html; charset=utf-8"))
  assert.deepEqual(preview.result(), { status: "invalid", blobUrl: "" })
  assert.equal(preview.createdBlobs.size, 0)
})

test("GHSA-qfcc-546r-4946: HTML payload served with application/pdf Content-Type is rejected when %PDF- header is absent", async (t) => {
  const preview = await mountPdfPreview(t, async () => pdfResponse(RACED_HTML, "application/pdf"))
  assert.deepEqual(preview.result(), { status: "invalid", blobUrl: "" })
  assert.equal(preview.createdBlobs.size, 0)
})

test("HTTP error responses report error state without creating a Blob URL", async (t) => {
  const forbidden = await mountPdfPreview(t, async () => new Response("AccessDenied", { status: 403 }))
  assert.deepEqual(forbidden.result(), { status: "error", blobUrl: "" })
  assert.equal(forbidden.createdBlobs.size, 0)
})

test("rejected fetches report error state without creating a Blob URL", async (t) => {
  const networkError = await mountPdfPreview(t, async () => {
    throw new TypeError("Failed to fetch")
  })
  assert.deepEqual(networkError.result(), { status: "error", blobUrl: "" })
  assert.equal(networkError.createdBlobs.size, 0)
})

test("oversized PDF metadata short-circuits to too-large without fetching", async (t) => {
  const fetcher = t.mock.fn<typeof fetch>(async () => pdfResponse())
  const preview = await mountPdfPreview(t, fetcher, { sizeBytes: MAX_PDF_PREVIEW_BYTES + 1 })
  assert.deepEqual(preview.result(), { status: "too-large", blobUrl: "" })
  assert.equal(fetcher.mock.callCount(), 0)
})

test("switching preview URLs revokes the previous Blob URL", async (t) => {
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const preview = await mountPdfPreview(
    t,
    (url) => (String(url).includes("first.pdf") ? first.promise : second.promise),
    { url: "https://s3.example/bucket/first.pdf" },
  )

  assert.equal(preview.result().status, "loading")
  await act(async () => first.resolve(pdfResponse(VALID_PDF)))
  const firstBlobUrl = preview.result().blobUrl
  assert.match(firstBlobUrl, /^blob:/)

  await preview.render({ url: "https://s3.example/bucket/second.pdf" })
  assert.deepEqual(preview.revokedUrls, [firstBlobUrl])
  assert.deepEqual(preview.result(), { status: "loading", blobUrl: "" })

  await act(async () => second.resolve(pdfResponse(VALID_PDF)))
  assert.equal(preview.result().status, "ready")
  assert.notEqual(preview.result().blobUrl, firstBlobUrl)
})

test("switching preview URLs while in-flight ignores out-of-order stale responses without leaking a Blob URL", async (t) => {
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const firstPdf = "%PDF-1.4\n%first\n%%EOF\n"
  const secondPdf = "%PDF-1.4\n%second\n%%EOF\n"
  const preview = await mountPdfPreview(
    t,
    (url) => (String(url).includes("first.pdf") ? first.promise : second.promise),
    { url: "https://s3.example/bucket/first.pdf" },
  )

  assert.equal(preview.result().status, "loading")

  // Switch while first.pdf is still pending.
  await preview.render({ url: "https://s3.example/bucket/second.pdf" })
  assert.deepEqual(preview.result(), { status: "loading", blobUrl: "" })
  assert.equal(preview.createdBlobs.size, 0)

  await act(async () => second.resolve(pdfResponse(secondPdf)))
  assert.equal(preview.result().status, "ready")
  const secondBlobUrl = preview.result().blobUrl
  assert.match(secondBlobUrl, /^blob:/)
  assert.equal(preview.createdBlobs.size, 1)
  assert.equal(await preview.createdBlobs.get(secondBlobUrl)?.text(), secondPdf)

  // Resolve the stale first.pdf response out of order after second.pdf is active.
  await act(async () => first.resolve(pdfResponse(firstPdf)))
  assert.deepEqual(preview.result(), { status: "ready", blobUrl: secondBlobUrl })
  assert.equal(preview.createdBlobs.size, 1)
  assert.deepEqual(preview.revokedUrls, [])
  assert.equal(await preview.createdBlobs.get(secondBlobUrl)?.text(), secondPdf)
})

test("aborting or unmounting mid-stream stops reading chunks cleanly without creating a Blob URL", async (t) => {
  const secondPullStarted = Promise.withResolvers<void>()
  const pendingChunk = Promise.withResolvers<Uint8Array | null>()
  let streamAborted = false
  let signal: AbortSignal | null | undefined

  const preview = await mountPdfPreview(t, async (_url, init) => {
    signal = init?.signal
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("%PDF-1.4\n"))
        signal?.addEventListener(
          "abort",
          () => {
            streamAborted = true
            controller.error(new DOMException("The operation was aborted.", "AbortError"))
            pendingChunk.resolve(null)
          },
          { once: true },
        )
      },
      async pull(controller) {
        secondPullStarted.resolve()
        const chunk = await pendingChunk.promise
        if (chunk) controller.enqueue(chunk)
      },
    })
    return new Response(body, { status: 200, headers: { "Content-Type": "application/pdf" } })
  })

  await secondPullStarted.promise
  assert.equal(preview.result().status, "loading")
  assert.equal(preview.createdBlobs.size, 0)

  await preview.unmount()
  assert.equal(signal?.aborted, true)
  assert.equal(streamAborted, true)
  assert.equal(preview.createdBlobs.size, 0)
  assert.deepEqual(preview.revokedUrls, [])
})

test("closing the preview aborts an in-flight PDF fetch and never leaks a late Blob URL", async (t) => {
  const pending = Promise.withResolvers<Response>()
  let signal: AbortSignal | null | undefined
  const preview = await mountPdfPreview(t, (_url, init) => {
    signal = init?.signal
    return pending.promise
  })

  await preview.render({ show: false })
  assert.equal(signal?.aborted, true)
  await act(async () => pending.resolve(pdfResponse(VALID_PDF)))
  assert.deepEqual(preview.result(), { status: "idle", blobUrl: "" })
  assert.equal(preview.createdBlobs.size, 0)
})

test("reopening the same PDF URL after closing revokes the old Blob URL and creates a fresh one", async (t) => {
  const preview = await mountPdfPreview(t, async () => pdfResponse(VALID_PDF))
  const firstBlobUrl = preview.result().blobUrl
  assert.match(firstBlobUrl, /^blob:/)

  await preview.render({ show: false })
  assert.deepEqual(preview.result(), { status: "idle", blobUrl: "" })
  assert.deepEqual(preview.revokedUrls, [firstBlobUrl])

  await preview.render({ show: true })
  assert.equal(preview.result().status, "ready")
  assert.match(preview.result().blobUrl, /^blob:/)
  assert.notEqual(preview.result().blobUrl, firstBlobUrl)
})
