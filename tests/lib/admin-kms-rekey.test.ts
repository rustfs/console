import assert from "node:assert/strict"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { KmsRekeyUnconfirmed } from "@/lib/admin-kms-rekey"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"

const root = "https://admin.example.test/proxy/rustfs/admin/v5/"
const methods = ["RekeyKms", "GetKmsRekeyStatus", "GetOperation", "CancelOperation"]
const status = "kms/rekeyStatus?view=FULL"
const id = "550e8400-e29b-41d4-a716-446655440000"
const operation = "operations/kms-rekey-" + id
const other = operation.slice(0, -1) + "1"
const accepted = {
  name: operation,
  done: false,
  metadata: { target: "kms/rekeyStatus", state: "RUNNING", cancelable: true, resultsAvailable: false },
}
const details = {
  buckets: ["red", "blue"],
  currentBucket: "blue",
  rewrapped: "2",
  alreadyCurrent: "1",
  notApplicable: "3",
  failed: "0",
}
const running = { name: "kms/rekeyStatus", operation, progress: { state: "RUNNING", completed: "6" }, details }
const expected = {
  job_id: id,
  operation,
  state: "running" as const,
  buckets: ["red", "blue"],
  current_bucket: "blue",
  scanned: 6n,
  rewrapped: 2n,
  already_current: 1n,
  not_applicable: 3n,
  failed: 0n,
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/

function client(results: unknown[], offer = methods, configured = methods, views: string[] | null = ["BASIC", "FULL"]) {
  const calls: { path: string; method?: string; body?: Record<string, unknown> }[] = []
  const transport: ApiTransport = {
    async fetch(input, init) {
      const path = String(input)
      if (path === root + "apiCapabilities")
        return Response.json({
          name: "apiCapabilities",
          apiVersion: "v5",
          methods: ["GetApiCapabilities", ...offer],
          ...(views && { supportedViews: [{ method: "GetKmsRekeyStatus", views }] }),
        })
      assert.ok(path.startsWith(root))
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      calls.push({ path: path.slice(root.length), method: init?.method, body })
      if (body) assert.match(new Headers(init?.headers).get("X-Amz-Content-Sha256") ?? "", /^[0-9a-f]{64}$/)
      const response = results.shift()
      assert.notEqual(response, undefined)
      if (response instanceof Error) throw response
      return response instanceof Response ? response : Response.json(response)
    },
  }
  const errorHandler = new ApiErrorHandler({})
  const legacy = new ApiClient(transport, { baseUrl: root.replace(/v5\/$/, "v3"), errorHandler })
  const api = createAdminClient(legacy, transport, {
    mode: "auto",
    methods: configured.join(","),
    signal: new AbortController().signal,
    errorHandler,
  })
  return { api, calls }
}

test("rekey requires all four local and server methods plus the explicit FULL view", async () => {
  const absent = methods.map((missing) => methods.filter((method) => method !== missing))
  for (const { api, calls } of [
    ...absent.map((offer) => client([], offer)),
    ...absent.map((configured) => client([], methods, configured)),
    client([], methods, methods, null),
    client([], methods, methods, ["BASIC"]),
  ]) {
    assert.equal(await api.getKmsRekeyStatus(), undefined)
    assert.equal(await api.rekeyKms({}), undefined)
    await assert.rejects(api.getKmsRekeyStatus(operation))
    await assert.rejects(api.cancelKmsRekey(expected))
    assert.deepEqual(calls, [])
  }
})

test("a scoped sweep and its cancellation stay on one operation with one FULL read per refresh", async () => {
  const cancelled = {
    ...running,
    details: { ...details, currentBucket: undefined },
    progress: { state: "CANCELLED", completed: "6" },
  }
  const { api, calls } = client([accepted, running, running, {}, cancelled])
  const scope = { buckets: ["red", "blue"], prefix: "logs +%2F/📦" }
  const started = await api.rekeyKms(scope)
  assert.deepEqual(started, expected)
  assert.deepEqual(await api.getKmsRekeyStatus(started.operation), expected)
  assert.deepEqual(await api.cancelKmsRekey(started), { ...expected, state: "cancelled", current_bucket: null })
  const startId = calls[0].body?.requestId
  const cancelId = calls[3].body?.requestId
  assert.match(String(startId), uuid)
  assert.match(String(cancelId), uuid)
  assert.notEqual(startId, cancelId)
  const read = { method: "GET", path: status, body: undefined }
  assert.deepEqual(calls, [
    { method: "POST", path: "kms:rekey", body: { ...scope, requestId: startId } },
    read,
    read,
    { method: "POST", path: operation + ":cancel", body: { requestId: cancelId } },
    read,
  ])
})

test("an explicit all-bucket sweep preserves partial results and full-width version counts", async () => {
  const partial = {
    ...running,
    details: { ...details, currentBucket: undefined, failed: "1" },
    progress: { state: "PARTIAL", completed: "18446744073709551615" },
  }
  const { api, calls } = client([accepted, partial])
  assert.deepEqual(await api.rekeyKms({}), {
    ...expected,
    current_bucket: null,
    state: "completed",
    scanned: 18446744073709551615n,
    failed: 1n,
  })
  const requestId = calls[0].body?.requestId
  assert.match(String(requestId), uuid)
  assert.deepEqual(calls[0].body, { buckets: [], allBuckets: true, requestId })
  assert.equal(calls.length, 2)
})

test("rekey rejects missing, contradictory, truncated or cross-generation details", async () => {
  for (const row of [
    { ...running, name: "kms" },
    { ...running, operation: other },
    { ...running, details: undefined },
    { ...running, details: { ...details, rewrapped: undefined } },
    { ...running, details: { ...details, currentBucket: "unrelated" } },
    { ...running, details: { ...details, buckets: ["red", 1] } },
    { ...running, details: { ...details, failed: -1 } },
    { ...running, details: { ...details, alreadyCurrent: "01" } },
    { ...running, details: { ...details, notApplicable: "18446744073709551616" } },
    { ...running, progress: { state: "PARTIAL", completed: "6" } },
    { ...running, progress: { state: "SUCCEEDED", completed: "6" }, details: { ...details, failed: "1" } },
    { ...running, progress: { state: "UNKNOWN", completed: "6" } },
    { ...running, progress: { state: "RUNNING", completed: 6 } },
  ]) {
    const { api, calls } = client([row])
    await assert.rejects(api.getKmsRekeyStatus(operation))
    assert.deepEqual(
      calls.map(({ path }) => path),
      [status],
    )
  }
})

test("only a fully identified native NOT_FOUND denotes a never-run sweep", async () => {
  const missing = (reason: string, code = "NOT_FOUND") =>
    Response.json(
      {
        error: {
          status: code,
          message: "no rekey sweep has run",
          details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "admin.rustfs.com", reason }],
        },
      },
      { status: 404 },
    )
  const { api, calls } = client([
    missing("NOT_FOUND"),
    missing("INVALID"),
    missing("NOT_FOUND", "ABORTED"),
    missing("NOT_FOUND"),
    new Response("not found", { status: 404 }),
  ])
  assert.equal(await api.getKmsRekeyStatus(), null)
  await assert.rejects(api.getKmsRekeyStatus())
  await assert.rejects(api.getKmsRekeyStatus())
  await assert.rejects(api.getKmsRekeyStatus(operation))
  await assert.rejects(api.getKmsRekeyStatus())
  assert.equal(calls.length, 5)
})

test("malformed scopes and unrelated cancellation targets cause no writes", async () => {
  const { api, calls } = client([])
  for (const scope of [
    { buckets: [""] },
    { buckets: ["red", "red"] },
    { prefix: "pre\0fix" },
    { prefix: "界".repeat(342) },
  ])
    await assert.rejects(api.rekeyKms(scope))
  for (const input of [
    { ...expected, state: "completed" as const },
    { ...expected, operation: other },
    { ...expected, operation: "operations/rebalance-" + id },
    { ...expected, operation: undefined },
  ])
    await assert.rejects(api.cancelKmsRekey(input))
  assert.deepEqual(calls, [])
})

test("lost or inconsistent rekey receipts cannot replay a write or borrow another sweep's details", async () => {
  for (const replies of [
    [new TypeError("lost response")],
    [{ ...accepted, name: "operations/rebalance-" + id }],
    [{ ...accepted, metadata: { ...accepted.metadata, target: "rebalance" } }],
    [{ ...accepted, done: true }],
    [accepted, { ...running, operation: other }],
    [accepted, new Response(null, { status: 403 })],
  ]) {
    const { api, calls } = client(replies)
    await assert.rejects(api.rekeyKms({ buckets: ["red", "blue"] }), KmsRekeyUnconfirmed)
    assert.deepEqual(
      calls.filter(({ method }) => method === "POST").map(({ path }) => path),
      ["kms:rekey"],
    )
  }
  for (const replies of [[new TypeError("lost")], [{ unexpected: true }], [{}, { ...running, operation: other }]]) {
    const { api, calls } = client(replies)
    await assert.rejects(api.cancelKmsRekey(expected), KmsRekeyUnconfirmed)
    assert.deepEqual(
      calls.filter(({ method }) => method === "POST").map(({ path }) => path),
      [operation + ":cancel"],
    )
  }
})

test("explicit control errors preserve their status without launching another call", async () => {
  for (const status of [403, 409, 501]) {
    const { api, calls } = client([new Response(null, { status })])
    await assert.rejects(api.rekeyKms({}), (error) => (error as { status: number }).status === status)
    assert.deepEqual(
      calls.map(({ path }) => path),
      ["kms:rekey"],
    )
  }
})
