import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { ApiClient } from "../../lib/api-client"
import {
  getHourlyLifecycle,
  getHourlyLifecycleError,
  isPositiveLifecycleHours,
  MAX_LIFECYCLE_HOURS,
  putHourlyLifecycle,
  toHourlyLifecycleRow,
} from "../../lib/hourly-lifecycle"
import { getLifecycleActions, lifecycleRowKey } from "../../lib/lifecycle-display"

const revision = "8d176cc2-30c1-43ff-9d47-e33a08ab4a42"
const rule = {
  id: "cache",
  status: "Enabled" as const,
  hours: 6,
  filter: { prefix: "runner/", objectSizeGreaterThan: 0 },
}

test("hourly lifecycle uses the admin proxy path and sends the loaded revision with its update", async () => {
  const unicodeRule = { ...rule, filter: { prefix: "缓存/🌦️/" } }
  const config = { version: 1, revision, rules: [unicodeRule] }
  const requests: Request[] = []
  const api = new ApiClient(
    {
      async fetch(input, init) {
        requests.push(new Request(input, init))
        return Response.json(config)
      },
    },
    { baseUrl: "https://admin.example/proxy/rustfs/admin/v3" },
  )

  const current = await getHourlyLifecycle(api, "runner-cache")
  assert.deepEqual(current, config)
  assert.ok(current)
  await putHourlyLifecycle(api, "runner-cache", current.revision, current.rules)

  assert.equal(requests[0].url, "https://admin.example/proxy/rustfs/admin/v4/buckets/runner-cache/lifecycle/hourly")
  assert.equal(requests[1].headers.get("If-Match"), `"${revision}"`)
  const body = Buffer.from(await requests[1].arrayBuffer())
  assert.equal(requests[1].headers.get("X-Amz-Content-Sha256"), createHash("sha256").update(body).digest("hex"))
  assert.deepEqual(JSON.parse(body.toString("utf8")), { version: 1, rules: [unicodeRule] })
})

test("hourly lifecycle distinguishes an unconfigured bucket from an older server and a denied read", async () => {
  let response = Response.json({ version: 1, revision, rules: [] })
  const api = new ApiClient({ fetch: async () => response }, { baseUrl: "https://admin.example/rustfs/admin/v3" })
  assert.deepEqual(await getHourlyLifecycle(api, "cache"), { version: 1, revision, rules: [] })

  response = new Response(null, { status: 426 })
  assert.equal(await getHourlyLifecycle(api, "cache"), null)

  response = new Response("<Error><Code>NotImplemented</Code></Error>", { status: 501 })
  assert.equal(await getHourlyLifecycle(api, "cache"), null)

  response = Response.json({ Code: "NoSuchBucket" }, { status: 404 })
  await assert.rejects(getHourlyLifecycle(api, "cache"), { status: 404, code: "NoSuchBucket" })

  response = Response.json({ Code: "AccessDenied" }, { status: 403 })
  await assert.rejects(getHourlyLifecycle(api, "cache"), { status: 403 })
})

test("hourly lifecycle refuses malformed or ambiguous configuration before an update", async () => {
  const api = new ApiClient(
    { fetch: async () => Response.json({ version: 1, revision, rules: [rule, rule] }) },
    { baseUrl: "https://admin.example/rustfs/admin/v3" },
  )
  await assert.rejects(getHourlyLifecycle(api, "cache"), /Invalid hourly lifecycle configuration/)
})

test("hourly lifecycle enforces the server's duration range and distinguishes revision and cluster errors", () => {
  assert.equal(isPositiveLifecycleHours(0), false)
  assert.equal(isPositiveLifecycleHours(0.5), false)
  assert.equal(isPositiveLifecycleHours(MAX_LIFECYCLE_HOURS), true)
  assert.equal(isPositiveLifecycleHours(MAX_LIFECYCLE_HOURS + 1), false)
  assert.equal(getHourlyLifecycleError({ status: 409, code: "HourlyLifecycleUnavailable" }), "unavailable")
  assert.equal(getHourlyLifecycleError({ status: 412 }), "conflict")
  assert.equal(getHourlyLifecycleError({ status: 409, reason: "ETAG_MISMATCH" }), "conflict")
  assert.equal(getHourlyLifecycleError({ status: 409, reason: "REQUEST_ID_REUSED" }), "failed")
  assert.equal(getHourlyLifecycleError({ unconfirmedHourlyWrite: true }), "unconfirmed")
})

test("hourly rule displays current-version expiration and has a separate row identity from a day rule", () => {
  const hourlyRow = toHourlyLifecycleRow(rule)
  assert.deepEqual(getLifecycleActions(hourlyRow), [{ type: "Expire", version: "Current Version", hours: 6 }])
  assert.notEqual(lifecycleRowKey(hourlyRow), lifecycleRowKey({ ID: rule.id }))
})
