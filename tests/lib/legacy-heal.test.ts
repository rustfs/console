import test from "node:test"
import assert from "node:assert/strict"
import { ApiClient, type ApiTransport } from "../../lib/api-client"
import { queryLegacyHeal } from "../../lib/legacy-heal"
import { logger } from "../../lib/logger"

const token = "ef69e051-3d0a-4734-ba3b-26799c7dc237"
const root = { bucket: "", prefix: "", clientToken: token }
const base = "https://admin.example.test:9001/tenant/rustfs/admin/v3"
const signal = new AbortController().signal

function capture(replies: (Response | Error)[] = []) {
  const requests: Array<{ url: string; options: Parameters<ApiTransport["fetch"]>[1] }> = []
  const api = new ApiClient(
    {
      async fetch(input, options) {
        requests.push({ url: String(input), options })
        const reply = replies.shift()
        if (reply instanceof Error) throw reply
        assert.ok(reply, "Unexpected request")
        return reply
      },
    },
    { baseUrl: base },
  )
  return { api, requests }
}

test("legacy heal status sends only the original v3 token, scope and cursor with no start payload", async (t) => {
  const debug = t.mock.method(logger, "log", () => {})
  for (const [bucket, prefix, encoded] of [
    ["", "", ""],
    ["photos", "", "photos"],
    ["photos", "dir 1/中文+%/#?/", "photos/dir%201%2F%E4%B8%AD%E6%96%87%2B%25%2F%23%3F%2F"],
    ["photos", "/a%2F//b", "photos/%2Fa%252F%2F%2Fb"],
  ]) {
    const { api, requests } = capture([
      Response.json({
        summary: "running",
        nextSeq: 3,
        truncated: true,
        items: [{}, {}],
        detail: "private",
        clientAddress: "private",
      }),
      Response.json({ summary: "finished", nextSeq: 3 }),
    ])
    const target = { ...root, bucket, prefix }
    const first = await queryLegacyHeal(api, target, signal)
    assert.deepEqual(first, { state: "running", count: 2, truncated: true, sinceSeq: 2 })
    assert.deepEqual(await queryLegacyHeal(api, target, signal, first.sinceSeq), {
      state: "finished",
      count: 0,
      truncated: false,
      sinceSeq: 2,
    })
    const url = base + "/heal/" + encoded + "?clientToken=" + token
    assert.deepEqual(
      requests.map((r) => r.url),
      [url, url + "&sinceSeq=2"],
    )
    for (const { options } of requests) {
      assert.equal(options?.method, "POST")
      assert.equal(options?.body, undefined)
      assert.equal(options?.redirect, "error")
      assert.equal(options?.signal, signal)
    }
  }
  assert.equal(debug.mock.calls.length, 0)
})

test("malformed, blank and missing legacy identities cannot start a root or scoped heal", async () => {
  const { api, requests } = capture()
  for (const change of [
    { clientToken: "" },
    { clientToken: " " },
    { clientToken: token + " " },
    { clientToken: "healJobs/" + token },
    { clientToken: "?forceStart=true" },
    { clientToken: token + "&forceStop=true" },
    { clientToken: "invalid" },
    { prefix: "missing-bucket" },
    { bucket: "../" },
    { bucket: "photos " },
    { bucket: "photos", prefix: ".." },
    { bucket: "photos", prefix: "." },
    { bucket: "photos", prefix: "\0" },
    { bucket: "photos", prefix: "字".repeat(342) },
  ])
    await assert.rejects(queryLegacyHeal(api, { ...root, ...change }, signal))
  for (const since of [-1, NaN, 1.5, 2 ** 53]) await assert.rejects(queryLegacyHeal(api, root, signal, since))
  await assert.rejects(queryLegacyHeal(api, root, AbortSignal.abort()))
  assert.deepEqual(requests, [])
})

test("unavailable, denied or malformed legacy status never starts or looks up another task", async () => {
  for (const failure of [
    new TypeError("failed request"),
    new Response(null, { status: 403 }),
    new Response(null, { status: 404 }),
    Response.json({ clientToken: token }),
    Response.json({ summary: "unknown response" }),
    Response.json({ summary: "finished", items: "invalid" }),
    Response.json({ summary: "running", truncated: "false" }),
    Response.json({ summary: "running", nextSeq: 2 ** 53 }),
    Response.json({ summary: "running", nextSeq: 4 }),
  ]) {
    const { api, requests } = capture([failure])
    await assert.rejects(queryLegacyHeal(api, root, signal, 4))
    assert.deepEqual(
      requests.map((r) => r.url),
      [base + "/heal/?clientToken=" + token + "&sinceSeq=4"],
    )
  }
  for (const summary of ["notFound", "stopped"]) {
    const { api, requests } = capture([Response.json({ summary })])
    assert.equal((await queryLegacyHeal(api, root, signal)).state, summary)
    assert.equal(requests.length, 1)
  }
})
