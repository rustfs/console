import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { Profiler, act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import { MAX_PDF_PREVIEW_BYTES } from "../../lib/object-preview"
import type { PdfViewer as PdfViewerComponent } from "../../components/object/pdf-viewer"

type PdfViewerProps = Parameters<typeof PdfViewerComponent>[0]

const source = ts.transpileModule(
  readFileSync(new URL("../../components/object/pdf-viewer.tsx", import.meta.url), "utf8"),
  {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  },
).outputText
const reactUrl = import.meta.resolve("react")
const stubs: Record<string, string> = {
  "react-i18next": "export function useTranslation() { return { t: (key) => key } }",
  "@/components/ui/button": `import { createElement } from ${JSON.stringify(reactUrl)};
    export function Button({ variant, size, children, ...props }) { return createElement("button", { type: "button", ...props }, children) }`,
  "@/components/ui/spinner": `import { createElement } from ${JSON.stringify(reactUrl)};
    export function Spinner(props) { return createElement("span", { "data-testid": "spinner", ...props }) }`,
}
const testSource = source.replace(/from "([^"]+)"/g, (_statement, specifier: string) => {
  const stub = stubs[specifier]
  const url = stub
    ? `data:text/javascript,${encodeURIComponent(stub)}`
    : specifier.startsWith("@/")
      ? new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href
      : import.meta.resolve(specifier)
  return `from "${url}"`
})
const { PdfViewer } = (await import(`data:text/javascript,${encodeURIComponent(testSource)}`)) as {
  PdfViewer: typeof PdfViewerComponent
}

const VALID_PDF = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n"

function pdfResponse(body: BodyInit = VALID_PDF, contentType = "application/pdf", status = 200) {
  return new Response(body, { status, headers: { "Content-Type": contentType } })
}

interface CommitSnapshot {
  hasSpinner: boolean
  alertText: string | null
  hasIframe: boolean
  hasDownloadButton: boolean
}

async function mountPdfViewer(t: TestContext, fetcher: typeof fetch, initial: Partial<PdfViewerProps> = {}) {
  const browser = new Window()
  let nextBlobId = 0
  const createdBlobs = new Map<string, Blob>()
  const revokedUrls: string[] = []

  const originalCreateObjectURL = URL.createObjectURL
  const originalRevokeObjectURL = URL.revokeObjectURL
  URL.createObjectURL = (object: Blob | MediaSource) => {
    assert.ok(object instanceof Blob)
    const blobUrl = `blob:https://console.example/${++nextBlobId}`
    createdBlobs.set(blobUrl, object)
    return blobUrl
  }
  URL.revokeObjectURL = (blobUrl: string) => {
    revokedUrls.push(blobUrl)
  }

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
  const commits: CommitSnapshot[] = []
  let props: PdfViewerProps = { url: "https://s3.example/bucket/report.pdf", ...initial }

  const captureCommit = () => {
    commits.push({
      hasSpinner: Boolean(container.querySelector('[data-testid="spinner"]')),
      alertText: container.querySelector('[role="alert"]')?.textContent ?? null,
      hasIframe: Boolean(container.querySelector("iframe")),
      hasDownloadButton: Array.from(container.querySelectorAll("button")).some(
        (button) => button.textContent === "Download",
      ),
    })
  }

  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    URL.createObjectURL = originalCreateObjectURL
    URL.revokeObjectURL = originalRevokeObjectURL
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  const render = async (changes: Partial<PdfViewerProps> = {}) => {
    props = { ...props, ...changes }
    await act(async () =>
      root.render(
        createElement(Profiler, { id: "pdf-viewer", onRender: captureCommit }, createElement(PdfViewer, props)),
      ),
    )
  }
  await render()

  return {
    browser,
    container,
    commits,
    createdBlobs,
    revokedUrls,
    render,
  }
}

test("PdfViewer renders unavailable fallback without fetching when url is empty", async (t) => {
  const fetcher = t.mock.fn<typeof fetch>(async () => pdfResponse())
  const ui = await mountPdfViewer(t, fetcher, { url: "" })
  assert.equal(fetcher.mock.callCount(), 0)
  assert.equal(ui.container.querySelector("iframe"), null)
  assert.equal(ui.container.querySelector('[data-testid="spinner"]'), null)
  assert.match(ui.container.textContent ?? "", /Preview unavailable/)
})

test("PdfViewer renders loading spinner while fetching, mounts the Blob iframe, and clears loading on iframe load", async (t) => {
  const pending = Promise.withResolvers<Response>()
  const ui = await mountPdfViewer(t, () => pending.promise)

  assert.ok(ui.container.querySelector('[data-testid="spinner"]'))
  assert.equal(ui.container.querySelector("iframe"), null)
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
  assert.match(ui.container.textContent ?? "", /Loading…/)

  await act(async () => pending.resolve(pdfResponse(VALID_PDF)))
  const iframe = ui.container.querySelector("iframe")
  assert.ok(iframe)
  assert.match(iframe.getAttribute("src") ?? "", /^blob:/)
  assert.ok(ui.container.querySelector('[data-testid="spinner"]'), "spinner stays visible until iframe loads")

  await act(async () => {
    iframe.dispatchEvent(new ui.browser.Event("load"))
  })
  assert.equal(ui.container.querySelector('[data-testid="spinner"]'), null)
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
  assert.ok(ui.container.querySelector("iframe"))
})

test("PdfViewer renders too-large fallback without role=alert and triggers onDownload", async (t) => {
  let downloads = 0
  const fetcher = t.mock.fn<typeof fetch>(async () => pdfResponse())
  const ui = await mountPdfViewer(t, fetcher, {
    sizeBytes: MAX_PDF_PREVIEW_BYTES + 1,
    onDownload: async () => {
      downloads += 1
    },
  })

  assert.equal(fetcher.mock.callCount(), 0)
  assert.equal(ui.container.querySelector('[data-testid="spinner"]'), null)
  assert.equal(ui.container.querySelector("iframe"), null)
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
  assert.match(ui.container.textContent ?? "", /File is too large to preview, please download to view/)

  const button = ui.container.querySelector("button")
  assert.ok(button)
  assert.equal(button.textContent, "Download")
  await act(async () => button.click())
  assert.equal(downloads, 1)
})

test("PdfViewer renders unavailable alert for invalid payloads", async (t) => {
  const invalidUi = await mountPdfViewer(t, async () => pdfResponse("<html>bad</html>", "text/html"))
  assert.equal(invalidUi.container.querySelector('[role="alert"]')?.textContent, "Preview unavailable")
  assert.equal(invalidUi.container.querySelector("iframe"), null)
  assert.equal(invalidUi.container.querySelector('[data-testid="spinner"]'), null)
})

test("PdfViewer renders unavailable alert for HTTP errors", async (t) => {
  const errorUi = await mountPdfViewer(t, async () => new Response("error", { status: 500 }))
  assert.equal(errorUi.container.querySelector('[role="alert"]')?.textContent, "Preview unavailable")
  assert.equal(errorUi.container.querySelector("iframe"), null)
  assert.equal(errorUi.container.querySelector('[data-testid="spinner"]'), null)
})

test("PdfViewer clears iframe error immediately when switching URLs without flashing stale error alongside spinner", async (t) => {
  const first = Promise.withResolvers<Response>()
  const second = Promise.withResolvers<Response>()
  const ui = await mountPdfViewer(t, (url) => (String(url).includes("a.pdf") ? first.promise : second.promise), {
    url: "https://s3.example/bucket/a.pdf",
    onDownload: async () => {},
  })

  await act(async () => first.resolve(pdfResponse(VALID_PDF)))
  const firstIframe = ui.container.querySelector("iframe")
  assert.ok(firstIframe)

  await act(async () => {
    firstIframe.dispatchEvent(new ui.browser.Event("error"))
  })
  assert.equal(ui.container.querySelector('[role="alert"]')?.textContent, "Preview unavailable")
  assert.equal(ui.container.querySelector("iframe"), null)
  assert.equal(ui.container.querySelector('[data-testid="spinner"]'), null)

  ui.commits.length = 0
  await ui.render({ url: "https://s3.example/bucket/b.pdf" })

  assert.ok(ui.commits.length >= 1)
  for (const commit of ui.commits) {
    assert.equal(commit.alertText, null, "stale iframe error must not flash during URL switch")
    assert.equal(commit.hasDownloadButton, false, "stale Download button must not flash during URL switch")
    assert.equal(commit.hasSpinner, true)
  }

  await act(async () => second.resolve(pdfResponse(VALID_PDF)))
  const secondIframe = ui.container.querySelector("iframe")
  assert.ok(secondIframe)
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
  assert.ok(ui.container.querySelector('[data-testid="spinner"]'))

  await act(async () => {
    secondIframe.dispatchEvent(new ui.browser.Event("load"))
  })
  assert.equal(ui.container.querySelector('[data-testid="spinner"]'), null)
  assert.equal(ui.container.querySelector('[role="alert"]'), null)
})
