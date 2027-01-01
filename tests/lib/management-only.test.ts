import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { ApiClient } from "@/lib/api-client"
import { createKvClient, isKvMissing } from "@/lib/kv-cache/client"

const baseUrl = "https://management.example.test/proxy/rustfs/admin/v5"
const path = "https://management.example.test/proxy/rustfs/admin/consoleKv/cache-demo"
const bindingEtag = '"bound"'
const admin = {
  getKvOverview: async () => {
    throw new Error("unexpected lookup")
  },
}
const entry = { key: "team/key", etag: "version", sizeBytes: "123", lastModified: "2026-12-01T12:00:00Z" }

test("browser modules do not import SDK clients or dispatch S3 and STS commands", () => {
  const offenders: string[] = []
  for (const root of ["app", "components", "contexts", "hooks", "lib"]) {
    for (const item of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!item.isFile() || !/\.[cm]?[jt]sx?$/.test(item.name)) continue
      const file = join(item.parentPath, item.name)
      const source = readFileSync(file, "utf8")
      if (
        /(?:\b(?:import|export)\s+(?!type\b)(?:[^"'`;]*?\sfrom\s+)?|(?:require|import)\s*\(\s*)["']@aws-sdk\/(?:client-s3|client-sts|lib-storage|s3-request-presigner)["']|\bnew\s+(?:S3Client|STSClient|\w+Command)\s*\(|\bdataRequest\s*\(|\bAssumeRole\b/.test(
          source,
        )
      )
        offenders.push(file)
    }
  }
  assert.deepEqual(offenders, [])
})

test("management transport refuses direct destinations, old paths and path escapes before dispatch", async () => {
  const api = new ApiClient({ fetch: async () => assert.fail("unexpected dispatch") }, { management: true, baseUrl })
  for (const route of [
    "/",
    "/bucket/item",
    "/rustfs/admin/v3/info",
    "https://data.example.test/",
    "//sts.example.test/",
    "/rustfs/admin/consoleKv/%2e%2E/bucket",
    "/rustfs/admin/consoleTables/../data",
    "/rustfs/admin/consoleVectors/thing#x",
    "/rustfs/admin/consoleKv/x\\y",
  ])
    await assert.rejects(api.get(route))
})

test("cache operations use a single management origin, binding, cursor, contract and redirect policy", async () => {
  const calls: unknown[] = []
  const responses = [
    {},
    { items: [entry], nextToken: "team/key" },
    { items: [], nextToken: null },
    entry,
    { hits: 1, present: [true, false] },
    {},
  ]
  const transport = new ApiClient(
    {
      fetch: async (url, init) => {
        assert.equal(url, path)
        assert.equal(init?.method, "POST")
        assert.equal(init?.redirect, "error")
        assert.equal(init?.credentials, "omit")
        assert.equal(init?.cache, "no-store")
        assert.equal(new Headers(init?.headers).get("x-rustfs-admin-contract"), "distributed-v2")
        calls.push(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)))
        return Response.json(responses.shift())
      },
    },
    { management: true, baseUrl },
  )
  const client = createKvClient(transport, admin, bindingEtag)
  const bucket = "cache-demo"
  await client.create(bucket)
  const first = await client.list(bucket, { prefix: "team/", limit: 1 })
  assert.equal(first.items[0].size, 123n)
  assert.equal(first.nextToken, entry.key)
  assert.equal((await client.list(bucket, { prefix: "team/", limit: 1, token: first.nextToken })).nextToken, undefined)
  assert.equal((await client.head(bucket, entry.key)).key, entry.key)
  const keys = [entry.key, "team/absent"]
  assert.deepEqual(await client.query(bucket, keys), { hits: 1, present: [true, false] })
  await client.remove(bucket, true)
  assert.deepEqual(calls, [
    { action: "create" },
    { action: "list", bindingEtag, prefix: "team/", limit: 1 },
    { action: "list", bindingEtag, prefix: "team/", token: entry.key, limit: 1 },
    { action: "head", bindingEtag, key: entry.key },
    { action: "query", bindingEtag, keys },
    { action: "remove", bindingEtag, force: true },
  ])
})

test("missing binding, wrong entry, prefix drift, repeating cursors and unavailable admin operations never trigger a fallback", async () => {
  const replies = [
    Response.json({ ...entry, key: "other" }),
    Response.json({ items: [entry], nextToken: null }),
    Response.json({ items: [], nextToken: "repeat" }),
    Response.json({ items: [entry, entry], nextToken: null }),
    Response.json({ hits: 1, present: [false] }),
    Response.json({ code: "NotImplemented" }, { status: 501 }),
    Response.json({ code: "AccessDenied" }, { status: 403 }),
  ]
  let count = 0
  const api = new ApiClient(
    {
      fetch: async (url) => {
        assert.equal(url, path)
        return replies[count++]
      },
    },
    { management: true, baseUrl },
  )
  const bucket = "cache-demo"
  await assert.rejects(createKvClient(api, admin).remove(bucket, true), /Missing KV binding/)
  assert.equal(count, 0)
  const client = createKvClient(api, admin, bindingEtag)
  await assert.rejects(client.head(bucket, entry.key), /Invalid KV entry/)
  await assert.rejects(client.list(bucket, { prefix: "other/" }), /Invalid KV listing/)
  await assert.rejects(client.list(bucket, { token: "repeat" }), /Invalid KV continuation/)
  await assert.rejects(client.list(bucket), /Invalid KV listing/)
  await assert.rejects(client.query(bucket, [entry.key]), /Inconsistent/)
  await assert.rejects(client.list(bucket), { status: 501 })
  await assert.rejects(client.remove(bucket, true), { status: 403 })
  assert.equal(count, replies.length)
})

test("only a bound missing key is a miss, and nonempty cache deletion preserves the management error reason", async () => {
  const replies: [[number, string], [number, string], [number, string]] = [
    [404, "NOT_FOUND"],
    [404, "KV_ENTRY_NOT_FOUND"],
    [409, "BUCKET_NOT_EMPTY"],
  ]
  const api = new ApiClient(
    {
      fetch: async (url) => {
        assert.equal(url, path)
        const [status, reason] = replies.shift()!
        return Response.json(
          {
            error: {
              code: status,
              status: status === 409 ? "FAILED_PRECONDITION" : "NOT_FOUND",
              details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "admin.rustfs.com", reason }],
            },
          },
          { status },
        )
      },
    },
    { management: true, baseUrl },
  )
  const client = createKvClient(api, admin, bindingEtag)
  await assert.rejects(client.head("cache-demo", entry.key), (err) => !isKvMissing(err))
  await assert.rejects(client.head("cache-demo", entry.key), isKvMissing)
  await assert.rejects(client.remove("cache-demo"), { status: 409, reason: "BUCKET_NOT_EMPTY" })
  assert.equal(replies.length, 0)
})

test("deleting one distributed cache entry sends one bound management operation even on denial", async () => {
  const calls: unknown[] = []
  const api = new ApiClient(
    {
      fetch: async (url, init) => {
        assert.equal(url, path)
        calls.push(JSON.parse(new TextDecoder().decode(init?.body as Uint8Array)))
        return new Response(null, { status: 403 })
      },
    },
    { management: true, baseUrl },
  )
  await assert.rejects(createKvClient(api, admin, bindingEtag).deleteEntry("cache-demo", entry.key), { status: 403 })
  assert.deepEqual(calls, [{ action: "deleteEntry", key: entry.key, bindingEtag }])
})
