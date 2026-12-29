import test from "node:test"
import assert from "node:assert/strict"
import { ApiClient, type ApiTransport } from "../../lib/api-client"
import { createAdminClient } from "../../lib/admin-client"
import { ApiErrorHandler } from "../../lib/api-error-handler"
import { logger } from "../../lib/logger"

const token = "ef69e051-3d0a-4734-ba3b-26799c7dc237"
const job = {
  name: "healJobs/" + token,
  etag: '"' + "a".repeat(64) + '"',
  progress: { state: "RUNNING", completed: "18446744073709551615" },
  items: [{ field: "objects", reason: "REPAIRED" }],
}
const offer = { name: "apiCapabilities", apiVersion: "v5", methods: ["GetHealJob"] }
const base = "https://admin.example.test:9001/tenant/rustfs/admin/v5"
const signal = new AbortController().signal

function capture(replies: (Response | Error)[] = []) {
  const requests: Array<{ url: string; options: Parameters<ApiTransport["fetch"]>[1] }> = []
  const transport: ApiTransport = {
    async fetch(input, options) {
      requests.push({ url: String(input), options })
      if (String(input) === base + "/apiCapabilities") return Response.json(offer)
      const reply = replies.shift()
      if (reply instanceof Error) throw reply
      assert.ok(reply, "Unexpected request")
      return reply
    },
  }
  const api = createAdminClient(new ApiClient(transport, { baseUrl: base, management: true }), transport, {
    signal,
    errorHandler: new ApiErrorHandler({}),
  })
  return { api, requests }
}

test("heal status uses the original V5 job and opaque page token without starting work", async (t) => {
  const debug = t.mock.method(logger, "log", () => {})
  const { api, requests } = capture([
    Response.json({ ...job, nextPageToken: "next+/=", detail: "private" }),
    Response.json({ ...job, progress: { state: "SUCCEEDED" } }),
  ])
  const first = await api.getHealJob(token, signal)
  assert.deepEqual(first, { state: "RUNNING", completed: "18446744073709551615", count: 1, nextPageToken: "next+/=" })
  assert.deepEqual(await api.getHealJob(job.name, signal, first.nextPageToken), {
    state: "SUCCEEDED",
    completed: undefined,
    count: 1,
    nextPageToken: undefined,
  })
  const url = base + "/" + job.name + "?pageSize=50"
  assert.deepEqual(
    requests.map((r) => r.url),
    [base + "/apiCapabilities", url, url + "&pageToken=next%2B%2F%3D"],
  )
  for (const { options } of requests) {
    assert.equal(options?.method, "GET")
    assert.equal(options?.body, undefined)
    assert.equal(options?.redirect, "error")
    assert.ok(options?.signal)
  }
  assert.equal(debug.mock.calls.length, 0)
})

test("missing, malformed or aborted heal lookups never start or query a task", async () => {
  const { api, requests } = capture()
  for (const id of [
    "",
    " ",
    token + " ",
    "?forceStart=true",
    token + "&forceStop=true",
    "../" + token,
    "clientToken=" + token,
    "healJobs/../" + token,
  ]) {
    await assert.rejects(api.getHealJob(id, signal))
  }
  await assert.rejects(api.getHealJob(token, signal, ""))
  await assert.rejects(api.getHealJob(token, AbortSignal.abort()), { name: "AbortError" })
  assert.deepEqual(
    requests.map((r) => r.url),
    [base + "/apiCapabilities"],
  )
})

test("expired, denied or malformed heal status never falls back to a new job or page", async () => {
  for (const failure of [
    new TypeError("failed request"),
    new Response(null, { status: 403 }),
    new Response(null, { status: 404 }),
    Response.json({ clientToken: token }),
    Response.json({ ...job, name: "other" }),
    Response.json({ ...job, etag: "bad" }),
    Response.json({ ...job, items: "invalid" }),
    Response.json({ ...job, nextPageToken: "again" }),
    Response.json({ ...job, progress: { state: "UNKNOWN" } }),
    Response.json({ ...job, progress: { state: "SUCCEEDED", completed: "-1" } }),
  ]) {
    const { api, requests } = capture([failure])
    await assert.rejects(api.getHealJob(token, signal, "again"))
    assert.deepEqual(
      requests.map((r) => r.url),
      [base + "/apiCapabilities", base + "/" + job.name + "?pageSize=50&pageToken=again"],
    )
  }
})
