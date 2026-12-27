import assert from "node:assert/strict"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { subscriptionRows } from "@/lib/event-target-api"

const base = "https://admin.example.test:9043/proxy/rustfs/admin/"
const probe = base + "v5/apiCapabilities"
const target = "webhook:primary +%"
const path = base + "v5/notificationTargets/" + encodeURIComponent(target) + "/subscriptions?pageSize=50"
const method = "ListTargetSubscriptions"
const offered = (methods: string[]) => Response.json({ name: "apiCapabilities", apiVersion: "v5", methods })
const row = {
  name: `notificationTargets/${target}/subscriptions/${"a".repeat(64)}`,
  bucket: "logs",
  events: ["s3:ObjectCreated:*"],
}
const first = { pageSize: 50 }

function fixture(responses: Response[], methods = method) {
  const requests: string[] = []
  const session = new AbortController()
  const transport: ApiTransport = {
    async fetch(input) {
      requests.push(String(input))
      const next = responses.shift()
      assert.ok(next, "unexpected extra request")
      return next
    },
  }
  const api = new ApiClient(transport, { baseUrl: base + "v3", management: true })
  const admin = createAdminClient(api, transport, {
    mode: "auto",
    methods,
    accessKeyId: "reader",
    signal: session.signal,
    errorHandler: new ApiErrorHandler(),
  })
  const read = admin.listTargetSubscriptions("webhook", "primary +%")
  return { read, requests, session }
}

test("subscription pages encode one target segment and keep an empty page with a continuation", async () => {
  const token = "next +%&"
  const { read, requests, session } = fixture([
    offered([method]),
    Response.json({ subscriptions: [], nextPageToken: token }),
    Response.json({ subscriptions: [row, { ...row, name: row.name.replace(/a{64}$/, "b".repeat(64)) }] }),
  ])
  const signal = new AbortController().signal
  const empty = await read(first, signal)
  assert.deepEqual(empty?.rows, [])
  assert.equal(empty?.nextPageToken, token)
  assert.deepEqual(requests, [probe, path])
  const page = await read({ ...first, pageToken: token }, signal)
  assert.deepEqual(page?.rows[0], row)
  assert.equal(page?.rows[1].id, undefined)
  assert.equal(page?.nextPageToken, undefined)
  session.abort()
  await assert.rejects(read(first, signal), { name: "AbortError" })
  assert.deepEqual(requests, [probe, path, path + "&pageToken=next%20%2B%25%26"])
})

test("only an unselected or unadvertised first subscription page may choose legacy", async (t) => {
  const signal = new AbortController().signal
  const off = fixture([], "")
  assert.equal(await off.read(first, signal), undefined)
  assert.deepEqual(off.requests, [])
  const old = fixture([offered([])])
  assert.equal(await old.read(first, signal), undefined)
  await assert.rejects(old.read({ ...first, pageToken: "foreign" }, signal))
  assert.deepEqual(old.requests, [probe])

  let now = 1_000
  t.mock.method(Date, "now", () => now)
  const active = fixture([
    offered([method]),
    Response.json({ subscriptions: [row], nextPageToken: "next" }),
    offered([]),
  ])
  await active.read(first, signal)
  now += 60_000
  await assert.rejects(active.read({ ...first, pageToken: "next" }, signal))
  await assert.rejects(active.read(first, signal))
  assert.deepEqual(active.requests, [probe, path, probe])
})

test("a rejected, malformed or cross-target subscription page cannot trigger a legacy read", async () => {
  for (const reply of [
    new Response(null, { status: 403 }),
    new Response(null, { status: 501 }),
    Response.json({ subscriptions: [row, row] }),
    Response.json({ subscriptions: [{ ...row, name: row.name.replace("webhook", "other") }] }),
    Response.json({ subscriptions: [{ ...row, events: [] }] }),
    Response.json({ subscriptions: [{ ...row, id: "internal", prefix: "private/" }] }),
    Response.json({ subscriptions: [], nextPageToken: "current" }),
  ]) {
    const { read, requests } = fixture([offered([method]), reply])
    await assert.rejects(read({ ...first, pageToken: "current" }, new AbortController().signal))
    assert.deepEqual(requests, [probe, path + "&pageToken=current"])
  }
})

test("only legacy subscription rows expose rule IDs and filters", () => {
  const item = { bucket: "logs", id: "daily", events: ["s3:ObjectCreated:*"], prefix: "in/", suffix: ".csv" }
  assert.deepEqual(subscriptionRows([item]), [item])
  assert.throws(() => subscriptionRows([{ ...item, events: null }]))
})
