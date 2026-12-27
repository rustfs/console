import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { IamImportLookup } from "@/lib/admin-iam-archive"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"

const base = "https://admin.example.test/proxy/rustfs/admin/"
const methods = [
  "CreateUpload",
  "WriteUpload",
  "GetOperation",
  "ListOperationResults",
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
    lost?: "create" | "poll"
    results?: (operation: string, query: URLSearchParams) => Response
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
      } else if (path.endsWith("/results")) {
        assert.equal(path, "v5/" + operation + "/results")
        assert.ok(options.results)
        return options.results(operation, new URLSearchParams(query))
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
              resultsAvailable: true,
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
        if (options.lost === "create") return new Response(null, { status: 503 })
        if (options.pending)
          return Response.json(
            { name: operation, done: false, metadata: { target: "iamImports", validateOnly: false, state: "RUNNING" } },
            { status: 202 },
          )
      } else {
        assert.equal(path, "v5/" + operation)
        if (options.lost === "poll" && requests.length === 5) return new Response(null, { status: 503 })
      }
      return Response.json({
        name: options.corrupt === "receipt" ? "operations/other" : operation,
        done: true,
        metadata: {
          target: "iamImports",
          validateOnly: false,
          state: options.partial ? "PARTIAL" : "SUCCEEDED",
          totalCount: 2,
          resultsAvailable: true,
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
  assert.deepEqual((await pending).counts, { applied: 2, skipped: 0, failed: 0, unconfirmed: 0 })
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
  assert.deepEqual((await preview.apply()).counts, { applied: 1, skipped: 0, failed: 0, unconfirmed: 1 })
})

function row(operation: string, index: number, state = "SKIPPED") {
  return {
    name: operation + "/results/" + index,
    sequence: String(index + 1),
    inputIndex: index,
    target: "groupPolicyBindings",
    state,
    retryable: false,
  }
}

test("IAM import details are lazy, page by stable result name and retain only safe categories and outcomes", async () => {
  const { admin, requests } = fixture({
    partial: true,
    results: (name, query) => {
      assert.equal(query.get("pageSize"), "20")
      if (!query.has("pageToken"))
        return Response.json({ results: [row(name, 0), row(name, 0)], nextPageToken: "second" })
      assert.equal(query.get("pageToken"), "second")
      return Response.json({ results: [row(name, 0), row(name, 1)] })
    },
  })
  const prepare = await admin.getIamImporter()
  assert.ok(prepare)
  const preview = await prepare(file)
  assert.match(preview.name, /^operations\/create-iam-import-/)
  assert.equal(requests.length, 3)
  assert.ok(preview.results)
  const first = await preview.results()
  assert.deepEqual(first.items, [
    { name: preview.name + "/results/0", sequence: "1", kind: "Group policies", state: "skipped" },
  ])
  assert.equal(requests.length, 4)
  assert.ok(first.next)
  const second = await first.next()
  assert.equal(second.items.length, 1)
  assert.equal(second.items[0].name, preview.name + "/results/1")
  assert.equal(second.next, undefined)
  assert.equal(requests.length, 5)
  assert.ok(preview.apply)
  const applied = await preview.apply()
  assert.notEqual(applied.name, preview.name)
  assert.equal(requests.length, 6)
  assert.equal(requests.filter((r) => r === "GET v5/" + preview.name + "/results").length, 2)
})

test("IAM result pages reject inconsistent, unrelated or retryable rows and never expose server diagnostics", async () => {
  for (const bad of ["name", "index", "target", "count", "retry", "token", "state", "valid"]) {
    const { admin, requests } = fixture({
      partial: true,
      results: (name) => {
        const last = { ...row(name, 1, "UNCONFIRMED"), error: { code: 2, message: secret, details: [] } }
        if (bad === "name") last.name = "operations/wrong/results/1"
        if (bad === "index") last.inputIndex = 3
        if (bad === "target") last.target = secret
        if (bad === "retry") last.retryable = true
        if (bad === "count") last.state = "SUCCEEDED"
        if (bad === "state") last.state = "CANCELLED"
        return Response.json({
          results: [row(name, 0, "SUCCEEDED"), last],
          nextPageToken: bad === "token" ? "extra" : undefined,
        })
      },
    })
    const prepare = await admin.getIamImporter()
    assert.ok(prepare)
    const preview = await prepare(file)
    assert.ok(preview.apply)
    const applied = await preview.apply()
    assert.ok(applied.results)
    if (bad === "valid") {
      const page = await applied.results()
      assert.deepEqual(
        page.items.map((item) => item.state),
        ["applied", "unconfirmed"],
      )
      assert.equal(JSON.stringify(page).includes(secret), false)
      assert.equal(applied.apply, undefined)
    } else await assert.rejects(applied.results())
    assert.equal(requests.length, 5)
  }
})

test("IAM summary survives unavailable details and an aborted result reader sends nothing", async () => {
  for (const disabled of [false, true]) {
    const { admin, requests } = fixture({
      advertised: methods.filter((method) => !disabled || method !== "ListOperationResults"),
    })
    const prepare = await admin.getIamImporter()
    assert.ok(prepare)
    const preview = await prepare(file)
    assert.equal(preview.counts.skipped, 2)
    if (disabled) assert.equal(preview.results, undefined)
    else {
      assert.ok(preview.results)
      await assert.rejects(preview.results(AbortSignal.abort()))
    }
    assert.equal(requests.length, 3)
  }
})

for (const lost of ["create", "poll"] as const) {
  test("lost IAM " + lost + " response can only read the original operation", async () => {
    const { admin, requests } = fixture({ lost, pending: true })
    const prepare = await admin.getIamImporter()
    assert.ok(prepare)
    const preview = await prepare(file)
    assert.ok(preview.apply)
    const lookup = await preview.apply().catch((error: unknown) => error)
    assert.ok(lookup instanceof IamImportLookup)
    assert.notEqual(lookup.operation, preview.name)
    await assert.rejects(preview.apply())
    const result = await lookup.read()
    assert.equal(result.name, lookup.operation)
    assert.equal(result.counts.applied, 2)
    assert.equal(result.apply, undefined)
    assert.deepEqual(requests.slice(4), Array(lost === "poll" ? 2 : 1).fill("GET v5/" + result.name))
  })
}
