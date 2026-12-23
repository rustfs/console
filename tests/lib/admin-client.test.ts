import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { AwsClient, AwsV4Signer } from "@/lib/aws4fetch"
import { adminV5 } from "@/lib/admin-v5-contract"
import { createByteFormatter } from "@/lib/storage-units"

const origin = "https://admin.example.test:9043/proxy"
const baseUrl = `${origin}/rustfs/admin/v3`
const probe = `${origin}/rustfs/admin/v5/apiCapabilities`
const quota = `${origin}/rustfs/admin/v5/buckets/photos/quota`
const legacyQuota = `${baseUrl}/quota/photos`
const capabilities = { name: "apiCapabilities", apiVersion: "v5", methods: ["GetApiCapabilities", "GetBucketQuota"] }
const measured = {
  name: "buckets/photos/quota",
  etag: '"q7"',
  mode: "HARD",
  limitBytes: "9007199254740993",
  usageState: "MEASURED",
  usedBytes: "0",
  reservationProtocol: 2,
}
const legacy = { bucket: "photos", quota: 1000, size: null, quota_type: "hard" }

function fixture(responses: Array<Response | Promise<Response>>, mode: "legacy" | "auto" = "auto", endpoint = baseUrl) {
  const requests: string[] = []
  const handled: number[] = []
  const session = new AbortController()
  const transport: ApiTransport = {
    async fetch(input) {
      requests.push(String(input))
      const response = responses.shift()
      assert.ok(response, "Unexpected extra request")
      return response
    },
  }
  const errorHandler = new ApiErrorHandler({
    onUnauthorized: async () => {
      handled.push(401)
    },
    onForbidden: async () => {
      handled.push(403)
    },
  })
  const api = new ApiClient(transport, { baseUrl: endpoint, errorHandler })
  const client = createAdminClient(api, transport, { mode, signal: session.signal, errorHandler })
  return { client, requests, handled, session }
}

test("legacy mode never probes and keeps the old missing-quota behavior", async () => {
  const { client, requests } = fixture([Response.json(legacy), new Response(null, { status: 404 })], "legacy")
  assert.deepEqual(await client.getBucketQuota("photos"), legacy)
  assert.equal(await client.getBucketQuota("photos"), null)
  assert.deepEqual(requests, [legacyQuota, legacyQuota])
})

test("the Rust legacy quota fixture and its v5 equivalent agree on fractional limits and unmeasured usage", async () => {
  const raw = readFileSync(new URL("../contracts/golden/bucket_quota_unmeasured.json", import.meta.url), "utf8")
  const old = fixture([new Response(raw)], "legacy")
  const current = fixture([
    Response.json(capabilities),
    Response.json({
      name: "buckets/analytics-lake/quota",
      etag: '"q7"',
      mode: "HARD",
      limitBytes: "1610612736",
      usageState: "UNKNOWN",
      reservationProtocol: 2,
    }),
  ])
  const format = createByteFormatter("binary", "en-US")
  for (const { client } of [old, current]) {
    const value = await client.getBucketQuota("analytics-lake")
    assert.equal(format(value?.quota), "1.5 GiB")
    assert.equal(value?.size, null)
  }
})

test("all generated read routes use the selected management origin and reverse-proxy prefix", () => {
  const routes = {
    GetApiCapabilities: "/apiCapabilities",
    GetBucketQuota: "/buckets/{bucket}/quota",
    GetAccount: "/account",
    GetStorageUnits: "/storageUnits",
  }
  for (const management of [origin, "https://management.example.test"]) {
    const api = new ApiClient(
      { fetch: async () => assert.fail("No request expected") },
      {
        baseUrl: `${management}/rustfs/admin/v3/`,
      },
    )
    for (const [name, { method, path }] of Object.entries(adminV5)) {
      assert.equal(method, "GET")
      assert.equal(api.resolveUrl(path), `${management}/rustfs/admin/v5${routes[name as keyof typeof routes]}`)
    }
    assert.equal(
      api.resolveUrl("/rustfs/admin/v4/runtime/capabilities"),
      `${management}/rustfs/admin/v4/runtime/capabilities`,
    )
  }
  assert.deepEqual(Object.keys(adminV5).sort(), Object.keys(routes).sort())
})

test("auto probes once per session, deduplicates reads, and retains exact uint64 values", async () => {
  const { client, requests } = fixture(
    [
      Response.json(capabilities),
      Response.json(measured),
      Response.json({ ...measured, usedBytes: "18446744073709551615" }),
      Response.json({ name: measured.name, etag: '"q8"', mode: "UNLIMITED", usageState: "UNKNOWN" }),
    ],
    "auto",
    baseUrl + "/",
  )
  assert.deepEqual(requests, [probe])
  const [first, second] = await Promise.all([client.getBucketQuota("photos"), client.getBucketQuota("photos")])
  assert.equal(first, second)
  assert.equal(first?.quota, 9007199254740993n)
  assert.equal(first?.size, 0n)
  assert.equal(first?.etag, measured.etag)
  assert.equal((await client.getBucketQuota("photos"))?.size, 18446744073709551615n)
  const unmeasured = await client.getBucketQuota("photos")
  assert.equal(unmeasured?.quota, null)
  assert.equal(unmeasured?.size, null)
  assert.deepEqual(requests, [probe, quota, quota, quota])
})

test("an unavailable method or unsupported full view selects legacy before any business request", async () => {
  for (const partial of [
    { ...capabilities, methods: ["GetApiCapabilities"] },
    { ...capabilities, supportedViews: [{ method: "GetBucketQuota", views: ["CONFIG"] }] },
  ]) {
    const { client, requests } = fixture([Response.json(partial), Response.json(legacy)])
    assert.deepEqual(await client.getBucketQuota("photos"), legacy)
    assert.deepEqual(requests, [probe, legacyQuota])
  }
})

test("an indeterminate probe never opts into either protocol", async () => {
  for (const response of [
    new Response("<html>Proxy login</html>"),
    new Response(null, { status: 404 }),
    new Response(null, { status: 426 }),
    new Response("<html>NotImplemented</html>", { status: 501 }),
    Response.json({ code: "NotImplemented" }, { status: 501 }),
    Response.json({ ...capabilities, apiVersion: "v4" }),
    Response.json({ ...capabilities, methods: ["GetBucketQuota", "GetBucketQuota"] }),
    Response.json({ ...capabilities, methods: [123] }),
    Response.json({ ...capabilities, supportedViews: null }),
    Response.json({ ...capabilities, features: "not an array" }),
    Response.json({ ...capabilities, supportedViews: [{ method: "GetBucketQuota" }] }),
    Response.json(capabilities, { status: 503 }),
    new Response(JSON.stringify(capabilities), { headers: { "content-type": "text/html" } }),
  ]) {
    const { client, requests } = fixture([response])
    await assert.rejects(client.getBucketQuota("photos"))
    assert.deepEqual(requests, [probe])
  }
})

test("a manual retry can recover from failed discovery, and a new capability set only affects later reads", async (t) => {
  let now = 10_000
  t.mock.method(Date, "now", () => now)
  const { client, requests } = fixture([
    new Response(null, { status: 503 }),
    Response.json(capabilities),
    Response.json(measured),
    Response.json({ ...capabilities, methods: ["GetApiCapabilities"] }),
    Response.json(legacy),
  ])
  await assert.rejects(client.getBucketQuota("photos"), { status: 503 })
  assert.deepEqual(requests, [probe])
  assert.equal((await client.getBucketQuota("photos"))?.size, 0n)
  now += 60_000
  assert.deepEqual(await client.getBucketQuota("photos"), legacy)
  assert.deepEqual(requests, [probe, probe, quota, probe, legacyQuota])
})

test("invalid quota fields never turn into an unlimited bucket or zero usage", async () => {
  for (const fields of [
    { name: "buckets/other/quota" },
    { etag: "unquoted" },
    { mode: "SOMEDAY" },
    { mode: "UNLIMITED" },
    { limitBytes: undefined },
    { limitBytes: "0" },
    { usedBytes: -1 },
    { usedBytes: "01" },
    { usedBytes: "18446744073709551616" },
    { usageState: "UNKNOWN" },
    { usageState: "PENDING" },
    { usedBytes: null },
    { reservationProtocol: 0 },
  ]) {
    const { client, requests } = fixture([Response.json(capabilities), Response.json({ ...measured, ...fields })])
    await assert.rejects(client.getBucketQuota("photos"))
    assert.deepEqual(requests, [probe, quota])
  }
})

test("401 expires the session, 403 stays local, and a v5 404 is not an empty quota", async () => {
  for (const status of [401, 403, 404, 503]) {
    for (const atProbe of [true, false]) {
      const failure = Response.json(
        {
          error: {
            code: status,
            status: "REQUEST_FAILED",
            message: "Failed",
            details: [
              {
                "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                domain: "admin.rustfs.com",
                reason: "NOT_ALLOWED",
              },
            ],
          },
        },
        { status },
      )
      const { client, requests, handled } = fixture(atProbe ? [failure] : [Response.json(capabilities), failure])
      await assert.rejects(client.getBucketQuota("photos"), { status, code: "REQUEST_FAILED", reason: "NOT_ALLOWED" })
      assert.deepEqual(handled, status === 401 ? [401] : [])
      assert.deepEqual(requests, atProbe ? [probe] : [probe, quota])
    }
  }
})

test("an old session cannot expire a replacement or publish late probe results", async () => {
  const stale = Promise.withResolvers<Response>()
  const old = fixture([stale.promise])
  const next = fixture([Response.json(capabilities), Response.json(measured)])
  const pending = old.client.getBucketQuota("photos")
  old.session.abort()
  stale.resolve(new Response(null, { status: 401 }))
  await assert.rejects(pending, { name: "AbortError" })
  assert.deepEqual(old.requests, [probe])
  assert.deepEqual(old.handled, [])
  assert.equal((await next.client.getBucketQuota("photos"))?.size, 0n)
  assert.deepEqual(next.requests, [probe, quota])
})

test("late quota reads from a previous session are discarded even when the transport ignores cancellation", async () => {
  const stale = Promise.withResolvers<Response>()
  const dispatched = Promise.withResolvers<void>()
  const session = new AbortController()
  const transport: ApiTransport = {
    async fetch(input) {
      if (input === probe) return Response.json(capabilities)
      dispatched.resolve()
      return stale.promise
    },
  }
  const client = createAdminClient(new ApiClient(transport, { baseUrl }), transport, {
    mode: "auto",
    signal: session.signal,
    errorHandler: new ApiErrorHandler(),
  })
  const pending = client.getBucketQuota("photos")
  await dispatched.promise
  session.abort()
  stale.resolve(Response.json(measured))
  await assert.rejects(pending, { name: "AbortError" })
})

test("refuses ambiguous admin bases and bucket path segments before signing", async () => {
  for (const invalid of [
    baseUrl + "?x=1",
    baseUrl + "#x",
    "https://user@admin.test/rustfs/admin/v3",
    "https://admin.test/storage",
  ]) {
    const { client, requests } = fixture([], "auto", invalid)
    await assert.rejects(client.getBucketQuota("photos"))
    assert.deepEqual(requests, [])
  }
  const { client, requests } = fixture([Response.json(capabilities)])
  for (const bucket of ["", "..", "../logs", "photos%2Farchive", "a\\b"])
    await assert.rejects(client.getBucketQuota(bucket))
  assert.deepEqual(requests, [probe])
})

test("signs the selected management address once with STS and never follows a redirect", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/proxy"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const requests: Request[] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    return Response.json(requests.length === 1 ? capabilities : measured)
  })
  const credentials = {
    accessKeyId: "test",
    secretAccessKey: "secret",
    sessionToken: "temporary",
    region: "us-east-1",
    service: "s3",
  }
  const signer = new AwsClient(credentials)
  const client = createAdminClient(new ApiClient(signer, { baseUrl }), signer, {
    mode: "auto",
    signal: new AbortController().signal,
    errorHandler: new ApiErrorHandler(),
  })
  await client.getBucketQuota("photos")
  assert.deepEqual(
    requests.map((request) => request.url),
    [probe, quota],
  )
  for (const request of requests) {
    assert.equal(request.method, "GET")
    assert.equal(request.redirect, "error")
    assert.equal(request.credentials, "omit")
    assert.equal(request.cache, "no-store")
    assert.equal(request.headers.get("X-Amz-Security-Token"), "temporary")
    const upstream = new AwsV4Signer({
      ...credentials,
      method: "GET",
      url: request.url.replace(origin, new URL(origin).origin),
      datetime: request.headers.get("X-Amz-Date")!,
      headers: { Accept: "application/json" },
    })
    assert.equal(request.headers.get("Authorization"), await upstream.authHeader())
  }
})
