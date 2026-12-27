import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"

const base = "https://admin.example.test/proxy/rustfs/admin/"
const methods = [
  "CreateUpload",
  "WriteUpload",
  "GetOperation",
  "CreateIamImport",
  "CreateIamExport",
  "DownloadArtifact",
]
const bytes = new Uint8Array(200_000).map((_, i) => i % 256)
const file = new File([bytes], "example.zip")
const sha256 = createHash("sha256").update(bytes).digest("hex")
const planId = "a".repeat(64)
const expireTime = "2099-01-01T00:00:00Z"
const binding = { purpose: "IAM_IMPORT", target: "iamImports", sha256, sizeBytes: String(bytes.length) }
const secret = "not-for-display"

function fixture(
  options: {
    advertised?: string[]
    fail?: string
    pending?: boolean
    invalid?: boolean
    partial?: boolean
    corrupt?: string
  } = {},
) {
  const requests: string[] = []
  const ids = new Set<string>()
  const controller = new AbortController()
  let upload = ""
  let operation = ""
  let artifact = ""
  const transport: ApiTransport = {
    async fetch(input, init) {
      const url = String(input)
      assert.ok(url.startsWith(base))
      const [path, query] = url.slice(base.length).split("?")
      if (path === "v5/apiCapabilities")
        return Response.json({
          name: "apiCapabilities",
          apiVersion: "v5",
          methods: ["GetApiCapabilities", ...(options.advertised ?? methods)],
        })
      const route = init?.method + " " + path
      requests.push(route)
      assert.equal(init?.cache, "no-store")
      assert.equal(init?.redirect, "error")
      assert.equal(init?.credentials, "omit")
      const requestId = new URLSearchParams(query).get("requestId")
      const headers = new Headers(init?.headers)
      if (init?.method === "POST") {
        assert.match(requestId ?? "", /^[a-f0-9-]{36}$/)
        assert.ok(requestId && !ids.has(requestId))
        ids.add(requestId)
        assert.equal(headers.get("X-Amz-Content-Sha256"), createHash("sha256").update(String(init.body)).digest("hex"))
      } else assert.equal(query, undefined)
      if (options.fail && route.startsWith(options.fail))
        return Response.json({ error: { message: secret } }, { status: 403 })
      if (path === "v5/iamExports") {
        assert.equal(init?.body, "{}")
        artifact = "artifacts/" + requestId
        return Response.json({
          name: "operations/create-iam-export-" + requestId,
          done: true,
          metadata: { target: "iamExports", state: "SUCCEEDED" },
          response: {
            name: options.corrupt === "name" ? "https://example.test/archive" : artifact,
            mediaType: "application/zip",
            sizeBytes: binding.sizeBytes,
            sha256: options.corrupt === "digest" ? planId : sha256,
            expireTime,
          },
        })
      }
      if (path === "media/v5/" + artifact) {
        assert.equal(headers.get("Accept"), "application/zip")
        return new Response(bytes, {
          headers: {
            "content-type": "application/zip",
            "content-length": binding.sizeBytes,
            "cache-control": options.corrupt === "cached" ? "public" : "no-store",
          },
        })
      }
      if (path === "v5/uploads") {
        assert.deepEqual(JSON.parse(String(init?.body)), binding)
        upload = "uploads/" + requestId
        return Response.json({ ...binding, name: upload, expireTime, state: "PENDING" })
      }
      if (path === "media/v5/" + upload) {
        assert.equal(init?.method, "PUT")
        assert.equal(headers.get("Content-Type"), "application/octet-stream")
        assert.equal(headers.get("X-Amz-Content-Sha256"), sha256)
        assert.ok(init.body instanceof ArrayBuffer)
        assert.deepEqual(new Uint8Array(init.body), bytes)
        return Response.json({
          ...binding,
          name: upload,
          state: "READY",
          sha256: options.corrupt === "upload" ? planId : sha256,
        })
      }
      if (path === "v5/iamImports") {
        const body = JSON.parse(String(init?.body))
        operation = "operations/create-iam-import-" + requestId
        if (body.validateOnly) {
          assert.deepEqual(body, { upload, validateOnly: true })
          return Response.json({
            name: operation,
            done: true,
            metadata: {
              target: "iamImports",
              state: options.invalid ? "PARTIAL" : "SUCCEEDED",
              validateOnly: true,
              totalCount: 2,
            },
            response: {
              applied: "0",
              skipped: options.invalid ? "1" : "2",
              failed: options.invalid ? "1" : "0",
              unconfirmed: "0",
              ...(!options.invalid && { planId }),
            },
          })
        }
        assert.deepEqual(body, { upload, validateOnly: false, planId })
        if (options.pending)
          return Response.json(
            { name: operation, done: false, metadata: { target: "iamImports", validateOnly: false, state: "RUNNING" } },
            { status: 202 },
          )
      } else assert.equal(path, "v5/" + operation)
      return Response.json({
        name: options.corrupt === "receipt" ? "operations/other" : operation,
        done: true,
        metadata: {
          target: "iamImports",
          validateOnly: false,
          state: options.partial ? "PARTIAL" : "SUCCEEDED",
          totalCount: 2,
        },
        response: {
          applied: options.partial ? "1" : "2",
          skipped: "0",
          failed: "0",
          unconfirmed: options.partial ? "1" : "0",
          planId: options.corrupt === "plan" ? "other" : planId,
        },
      })
    },
  }
  const errorHandler = new ApiErrorHandler({})
  const legacy = new ApiClient(transport, { baseUrl: base + "v3", errorHandler })
  const admin = createAdminClient(legacy, transport, {
    accessKeyId: "admin",
    mode: "auto",
    methods: methods.join(","),
    signal: controller.signal,
    errorHandler,
  })
  return { admin, requests, controller }
}

test("IAM preview binds the uploaded bytes and only polls the accepted operation after confirmation", async () => {
  const { admin, requests } = fixture({ pending: true })
  const prepare = await admin.getIamImporter()
  assert.ok(prepare)
  const preview = await prepare(file)
  assert.deepEqual(preview.counts, { applied: 0, skipped: 2, failed: 0, unconfirmed: 0 })
  assert.equal(requests.length, 3)
  assert.ok(preview.apply)
  const pending = preview.apply()
  await assert.rejects(preview.apply())
  assert.deepEqual(await pending, { applied: 2, skipped: 0, failed: 0, unconfirmed: 0 })
  assert.deepEqual(
    requests.map((path) => path.replace(/(uploads|operations)\/.+$/, "$1/:id")),
    [
      "POST v5/uploads",
      "PUT media/v5/uploads/:id",
      "POST v5/iamImports",
      "POST v5/iamImports",
      "GET v5/operations/:id",
    ],
  )
})

test("IAM exports verify the owner's artifact and its digest without following response URLs", async () => {
  const { admin, requests } = fixture()
  const blob = await admin.exportIamArchive()
  assert.ok(blob)
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes)
  assert.equal(requests.length, 2)
  for (const corrupt of ["name", "cached", "digest"]) {
    const broken = fixture({ corrupt })
    await assert.rejects(broken.admin.exportIamArchive())
    assert.equal(broken.requests.length, corrupt === "name" ? 1 : 2)
  }
})

test("IAM legacy selection happens before transfer and a rejected or mismatched upload never resubmits", async () => {
  const { admin, requests } = fixture({ advertised: ["CreateUpload", "CreateIamExport"] })
  assert.equal(await admin.getIamImporter(), undefined)
  assert.equal(await admin.exportIamArchive(), undefined)
  assert.equal(requests.length, 0)
  for (const options of [{ fail: "PUT media" }, { corrupt: "upload" }, { fail: "POST v5/iamImports" }]) {
    const failing = fixture(options)
    const prepare = await failing.admin.getIamImporter()
    assert.ok(prepare)
    await assert.rejects(prepare(file))
    assert.equal(failing.requests.length, options.fail === "POST v5/iamImports" ? 3 : 2)
  }
  const denied = fixture({ fail: "GET media" })
  await assert.rejects(denied.admin.exportIamArchive(), (e) => e instanceof Error && !e.message.includes(secret))
  assert.equal(denied.requests.length, 2)
})

test("IAM plans require a valid preview and reject expired sessions, invalid receipts and double submissions", async () => {
  const invalid = fixture({ invalid: true })
  const importer = await invalid.admin.getIamImporter()
  assert.ok(importer)
  const result = await importer(file)
  assert.equal(result.counts.failed, 1)
  assert.equal(result.apply, undefined)
  for (const corrupt of ["session", "receipt", "plan"]) {
    const { admin, controller, requests } = fixture({ corrupt })
    const prepare = await admin.getIamImporter()
    assert.ok(prepare)
    const preview = await prepare(file)
    assert.ok(preview.apply)
    if (corrupt === "session") controller.abort()
    await assert.rejects(preview.apply())
    await assert.rejects(preview.apply())
    assert.equal(requests.length, corrupt === "session" ? 3 : 4)
  }
})

test("IAM imports preserve unconfirmed counts and reject out-of-range files before upload", async () => {
  const { admin, requests } = fixture({ partial: true })
  const prepare = await admin.getIamImporter()
  assert.ok(prepare)
  await assert.rejects(prepare(new File([], "empty.zip")))
  await assert.rejects(prepare(new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.zip")))
  assert.equal(requests.length, 0)
  const preview = await prepare(file)
  assert.ok(preview.apply)
  assert.deepEqual(await preview.apply(), { applied: 1, skipped: 0, failed: 0, unconfirmed: 1 })
})
