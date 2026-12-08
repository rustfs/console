export type ObjectPreviewMode =
  | "text"
  | "detect-text"
  | "image"
  | "audio"
  | "video"
  | "hls"
  | "pdf"
  | "parquet"
  | "sandbox"
  | "download"
  | "tiff"

export const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024 * 2
export const MAX_PDF_PREVIEW_BYTES = 1024 * 1024 * 50

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const // "%PDF-"
const PDF_HEADER_SCAN_BYTES = 1024

export type ReadObjectPreviewPdfResult =
  | { status: "ready"; blob: Blob }
  | { status: "too-large" }
  | { status: "invalid" }

const SAFE_TEXT_MIMES = [
  "application/json",
  "application/jsonl",
  "application/ndjson",
  "application/x-ndjson",
  "application/sql",
  "application/xml",
  "text/plain",
  "text/x-sql",
  "text/xml",
  "text/csv",
  "text/markdown",
]
const SAFE_TEXT_EXTENSIONS = [".txt", ".json", ".jsonl", ".ndjson", ".sql", ".xml", ".csv", ".md", ".yml", ".yaml"]
const GENERIC_CONTENT_TYPES = ["", "application/octet-stream", "binary/octet-stream"]
const HLS_CONTENT_TYPES = ["audio/x-mpegurl", "audio/mpegurl", "application/vnd.apple.mpegurl"]

interface ObjectPreviewOptions {
  hasPreviewUrl: boolean
  contentType: string
  objectKey: string
  objectSize: number
  canRenderText: boolean
  canRenderImage: boolean
  canRenderPdf: boolean
  canRenderParquet: boolean
  canRenderTiff: boolean
}

export function normalizePreviewContentType(contentType: string) {
  return contentType.split(";")[0]?.trim().toLowerCase() ?? ""
}

export function createObjectPreviewInfo<T extends object>(key: string, info: T, versionId?: string) {
  return { ...info, Key: key, ...(versionId === undefined ? {} : { SelectedVersionId: versionId }) }
}

export function isSafeTextPreview(contentType: string, objectKey: string, objectSize: number) {
  if (objectSize > MAX_TEXT_PREVIEW_BYTES) return false
  if (SAFE_TEXT_MIMES.includes(contentType)) return true
  const keyLower = objectKey.toLowerCase()
  return SAFE_TEXT_EXTENSIONS.some((ext) => keyLower.endsWith(ext))
}

/** Read bounded content before deciding whether a generic object is UTF-8 text. */
export async function readObjectPreviewText(response: Response): Promise<string | null> {
  if (Number(response.headers.get("Content-Length")) > MAX_TEXT_PREVIEW_BYTES) {
    await response.body?.cancel()
    return null
  }
  const reader = response.body?.getReader()
  if (!reader) return null

  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_TEXT_PREVIEW_BYTES) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  if (!size) return null

  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  let text: string
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
  // Allow ordinary text whitespace while rejecting binary control characters.
  return !text.length || /[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/u.test(text) ? null : text
}

function copyLeadingBytes(chunks: Uint8Array[], length: number): Uint8Array<ArrayBuffer> {
  const probe = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    const remaining = length - offset
    if (remaining <= 0) break
    const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk
    probe.set(slice, offset)
    offset += slice.byteLength
  }
  return probe
}

/** Check that payload bytes start with `%PDF-` (allowing only optional UTF-8 BOM or ASCII whitespace before it). */
export function hasPdfSignature(bytes: Uint8Array): boolean {
  let offset = 0
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3
  }
  const maxStart = Math.min(bytes.byteLength - PDF_MAGIC.length, PDF_HEADER_SCAN_BYTES - PDF_MAGIC.length)
  while (offset <= maxStart) {
    const byte = bytes[offset]
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d) {
      offset += 1
      continue
    }
    return PDF_MAGIC.every((expected, index) => bytes[offset + index] === expected)
  }
  return false
}

/** Verify Content-Type, byte budget, and `%PDF-` header on a single GET response before constructing a PDF Blob. */
export async function readObjectPreviewPdf(
  response: Response,
  maxBytes = MAX_PDF_PREVIEW_BYTES,
): Promise<ReadObjectPreviewPdfResult> {
  if (normalizePreviewContentType(response.headers.get("Content-Type") ?? "") !== "application/pdf") {
    await response.body?.cancel()
    return { status: "invalid" }
  }
  if (Number(response.headers.get("Content-Length")) > maxBytes) {
    await response.body?.cancel()
    return { status: "too-large" }
  }
  const reader = response.body?.getReader()
  if (!reader) return { status: "invalid" }

  const chunks: Uint8Array[] = []
  let size = 0
  let headerVerified = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        return { status: "too-large" }
      }
      chunks.push(value)
      if (!headerVerified && size >= PDF_HEADER_SCAN_BYTES) {
        if (!hasPdfSignature(copyLeadingBytes(chunks, PDF_HEADER_SCAN_BYTES))) {
          await reader.cancel()
          return { status: "invalid" }
        }
        headerVerified = true
      }
    }
  } finally {
    reader.releaseLock()
  }
  if (!size) return { status: "invalid" }

  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  if (!headerVerified && !hasPdfSignature(bytes)) {
    return { status: "invalid" }
  }
  return { status: "ready", blob: new Blob([bytes], { type: "application/pdf" }) }
}

export function getObjectPreviewMode({
  hasPreviewUrl,
  contentType,
  objectKey,
  objectSize,
  canRenderText,
  canRenderImage,
  canRenderPdf,
  canRenderParquet,
  canRenderTiff,
}: ObjectPreviewOptions): ObjectPreviewMode {
  if (!hasPreviewUrl) return "download"
  const normalizedContentType = normalizePreviewContentType(contentType)
  if (objectKey.toLowerCase().endsWith(".m3u8") || HLS_CONTENT_TYPES.includes(normalizedContentType)) return "hls"
  if (normalizedContentType.startsWith("audio/")) return "audio"
  if (normalizedContentType.startsWith("video/")) return "video"
  if (canRenderParquet) return "parquet"
  if (canRenderPdf) return "pdf"
  if (canRenderTiff) return "tiff"
  if (canRenderImage) return "image"
  if (canRenderText) return "text"
  if (GENERIC_CONTENT_TYPES.includes(normalizedContentType)) {
    return Number.isFinite(objectSize) && objectSize >= 0 && objectSize <= MAX_TEXT_PREVIEW_BYTES
      ? "detect-text"
      : "download"
  }
  return "sandbox"
}
