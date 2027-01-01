import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import test from "node:test"
import { createAdminClient, UnconfirmedQuotaWrite, type AdminClient } from "@/lib/admin-client"
import { localSiteDeployment, readSiteBinding, registerSiteBindings } from "@/lib/site-replication-bindings"
import { readUserDetailView } from "@/lib/user-detail-view"
import { EffectivePermissionClient } from "@/lib/effective-permissions"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { AwsClient, AwsV4Signer } from "@/lib/aws4fetch"
import { adminV5, type SaveBucketLifecycleRuleRequest } from "@/lib/admin-v5-contract"
import { newStandardAdminRule } from "@/lib/admin-lifecycle"
import { buildOnDemandMigrationConfig, createOnDemandMigrationFormValues } from "@/lib/on-demand-migration"
import { replicationRuleInput, replicationSaveAttempt } from "@/lib/admin-replication"
import { buildLifecycleFilter, buildNoncurrentVersionExpirationRule } from "@/lib/bucket-lifecycle"
import { createStorageUnitStore } from "@/lib/storage-unit-settings"
import type { KvClient } from "@/lib/kv-cache/client"
import { bindKvClient, removeCacheBucket } from "@/lib/kv-cache/workspace"
import { getRuntimeCapabilityFieldState } from "@/lib/runtime-capabilities"
import { getVersionCheckDisplayState } from "@/lib/version-check"
import { createByteFormatter } from "@/lib/storage-units"
import { normalizeResyncResponse } from "@/lib/site-replication-operations"
import {
  poolName,
  poolRow,
  windowStatus,
  availablePoolSection,
  poolOverview,
  fileMethods,
  fileOffer,
  idle,
  lock,
  filePage,
  checkedFile,
  filePlan,
  reloadId,
  reloadName,
  runningReload,
  completedReload,
} from "./pool-file-fixture"

const origin = "https://admin.example.test:9043/proxy"
const baseUrl = `${origin}/rustfs/admin/v5`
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
const quotaEditMethods = "GetBucketQuota,UpdateBucketQuota,ClearBucketQuota"
const quotaEditCapabilities = {
  ...capabilities,
  methods: [...capabilities.methods, "UpdateBucketQuota", "ClearBucketQuota"],
  supportedViews: [{ method: "GetBucketQuota", views: ["FULL", "CONFIG"] }],
}

function fixture(
  responses: Array<Response | Promise<Response>>,
  mode: "legacy" | "auto" = "auto",
  endpoint = baseUrl,
  methods?: string,
) {
  const requests: string[] = []
  const handled: number[] = []
  const options: Array<Parameters<ApiTransport["fetch"]>[1]> = []
  const session = new AbortController()
  const transport: ApiTransport = {
    async fetch(input, init) {
      options.push(init)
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
  const client = createAdminClient(api, transport, {
    methods: mode === "legacy" ? "" : methods,
    accessKeyId: "alice",
    signal: session.signal,
    errorHandler,
  })
  return { client, requests, handled, session, options }
}

const hourlyMethods = "GetHourlyLifecycle,UpdateHourlyLifecycle"
const hourlyOffer = { ...capabilities, methods: hourlyMethods.split(",") }
const hourlyPath = origin + "/rustfs/admin/v5/buckets/photos/hourlyLifecycle"
const hourlyRevision = "06b666de-25ec-43de-88af-ac6ca3ab9f23"
const hourlyRules = [
  {
    id: "keep",
    enabled: false,
    expireHours: 21,
    prefix: "缓存/+&%2F/",
    tags: [{ key: "task", value: "image" }],
    objectSizeGreaterThan: "0",
    objectSizeLessThan: "9007199254740991",
  },
  { id: "drop", enabled: true, expireHours: 1 },
]
const hourlyResource = { name: "buckets/photos/hourlyLifecycle", etag: '"' + hourlyRevision + '"', rules: hourlyRules }

test("hourly lifecycle sends one rules-only PATCH including the original revision, exact sizes and signed Unicode body", async () => {
  const saved = { ...hourlyResource, rules: hourlyRules.slice(0, 1) }
  const { client, requests, options } = fixture(
    [Response.json(hourlyOffer), Response.json(hourlyResource), Response.json(saved)],
    "auto",
    baseUrl,
    hourlyMethods,
  )
  const loaded = await client.getBucketHourlyLifecycle("photos")
  assert.ok(loaded)
  assert.equal(loaded.revision, hourlyRevision)
  assert.equal(loaded.rules[0].status, "Disabled")
  assert.equal(loaded.rules[1].hours, 1)
  const result = await client.putBucketHourlyLifecycle("photos", loaded.revision, loaded.rules.slice(0, 1))
  assert.equal(result.rules.length, 1)
  assert.deepEqual(requests.slice(0, 2), [probe, hourlyPath])
  assert.equal(requests.length, 3)
  const url = new URL(requests[2])
  assert.equal(url.origin + url.pathname, hourlyPath)
  assert.deepEqual(Array.from(url.searchParams.keys()), ["updateMask", "requestId"])
  assert.equal(url.searchParams.get("updateMask"), "rules")
  assert.match(
    url.searchParams.get("requestId") ?? "",
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )
  assert.equal(options[2]?.method, "PATCH")
  const body = String(options[2]?.body)
  assert.deepEqual(JSON.parse(body), saved)
  assert.equal(
    new Headers(options[2]?.headers).get("X-Amz-Content-Sha256"),
    createHash("sha256").update(body).digest("hex"),
  )
})

test("missing hourly lifecycle methods cannot read or write older routes", async () => {
  const { client, requests } = fixture([Response.json(capabilities)])
  assert.equal(await client.getBucketHourlyLifecycle("photos"), null)
  await assert.rejects(client.putBucketHourlyLifecycle("photos", hourlyRevision, []), /unavailable/)
  assert.deepEqual(requests, [probe])
})

test("hourly lifecycle clears the last rule without loading or changing standard lifecycle", async () => {
  const cleared = { ...hourlyResource, rules: [] }
  const { client, requests, options } = fixture(
    [Response.json(hourlyOffer), Response.json(cleared)],
    "auto",
    baseUrl,
    "UpdateHourlyLifecycle",
  )
  assert.deepEqual((await client.putBucketHourlyLifecycle("photos", hourlyRevision, [])).rules, [])
  assert.equal(requests.length, 2)
  assert.ok(requests[1].startsWith(hourlyPath + "?"))
  assert.deepEqual(JSON.parse(String(options[1]?.body)), cleared)
})

test("hourly lifecycle refuses to replace unknown actions, malformed filters and crossed resources", async () => {
  for (const body of [
    { ...hourlyResource, name: "buckets/other/hourlyLifecycle" },
    { ...hourlyResource, etag: hourlyRevision },
    { ...hourlyResource, rules: [hourlyRules[0], hourlyRules[0]] },
    ...[
      { transitionHours: 9 },
      { tier: "archive" },
      { expireHours: 0 },
      { expireHours: 2147483648 },
      { enabled: 0 },
      { tags: null },
      { tags: [{ key: "x", value: "y", other: "?" }] },
      { objectSizeLessThan: "9007199254740992" },
      { objectSizeLessThan: "9223372036854775808" },
      { objectSizeGreaterThan: "20", objectSizeLessThan: "3" },
      {
        tags: [
          { key: "one", value: "a" },
          { key: "one", value: "b" },
        ],
      },
      { objectSizeLessThan: "01" },
      { objectSizeGreaterThan: 1 },
    ].map((extra) => ({ ...hourlyResource, rules: [{ ...hourlyRules[0], ...extra }] })),
  ]) {
    const { client, requests } = fixture(
      [Response.json(hourlyOffer), Response.json(body)],
      "auto",
      baseUrl,
      hourlyMethods,
    )
    await assert.rejects(client.getBucketHourlyLifecycle("photos"))
    assert.deepEqual(requests, [probe, hourlyPath])
  }
})

test("hourly lifecycle keeps failed reads and uncertain writes on the negotiated management route", async () => {
  const denied = fixture(
    [Response.json(hourlyOffer), new Response(null, { status: 403 })],
    "auto",
    baseUrl,
    hourlyMethods,
  )
  await assert.rejects(denied.client.getBucketHourlyLifecycle("photos"), { status: 403 })
  assert.deepEqual(denied.requests, [probe, hourlyPath])
  assert.deepEqual(denied.handled, [])
  const lost = Promise.withResolvers<Response>()
  const { client, requests, options } = fixture(
    [Response.json(hourlyOffer), lost.promise],
    "auto",
    baseUrl,
    hourlyMethods,
  )
  const write = client.putBucketHourlyLifecycle("photos", hourlyRevision, [])
  await new Promise((resolve) => setImmediate(resolve))
  lost.reject(new TypeError("connection reset"))
  await assert.rejects(write, { unconfirmedHourlyWrite: true })
  assert.equal(requests.length, 2)
  assert.deepEqual(
    options.map((option) => option?.method),
    ["GET", "PATCH"],
  )
})

test("hourly lifecycle validates a complete replacement before crossing the network", async () => {
  const { client, requests } = fixture([Response.json(hourlyOffer)], "auto", baseUrl, hourlyMethods)
  const current = { id: "rule", status: "Enabled" as const, hours: 3, filter: {} }
  for (const rules of [
    [current, current],
    [{ ...current, filter: { objectSizeLessThan: Number.MAX_SAFE_INTEGER + 1 } }],
    [{ ...current, filter: { prefix: "x".repeat(256 * 1024) } }],
    [{ ...current, transitionHours: 2 }],
    Array.from({ length: 1001 }, (_, index) => ({ ...current, id: String(index) })),
  ])
    await assert.rejects(client.putBucketHourlyLifecycle("photos", hourlyRevision, rules))
  await assert.rejects(client.putBucketHourlyLifecycle("photos", "stale", []))
  await assert.rejects(client.putBucketHourlyLifecycle("other/photos", hourlyRevision, []))
  assert.deepEqual(requests, [probe])
})

test("hourly lifecycle never replays a denied, stale or lost Admin write on v4", async () => {
  for (const status of [403, 409, 500]) {
    const { client, requests, options, handled } = fixture(
      [Response.json(hourlyOffer), new Response(null, { status })],
      "auto",
      baseUrl,
      hourlyMethods,
    )
    await assert.rejects(client.putBucketHourlyLifecycle("photos", hourlyRevision, []), { status })
    assert.deepEqual(
      options.map((item) => item?.method),
      ["GET", "PATCH"],
    )
    assert.ok(requests[1].startsWith(hourlyPath + "?"))
    assert.deepEqual(handled, [])
  }
})

const provisionMethods = ["ProvisionBucket", "ResumeBucketProvisioning", "GetOperation"]
const objectMethods = ["CreateObjectDeletion", "CreateObjectTransfer", "GetOperation", "ListOperationResults"]
const objectOffer = {
  ...capabilities,
  methods: [...capabilities.methods, ...objectMethods],
  features: ["OBJECT_MANAGEMENT_V2/CreateObjectDeletion", "OBJECT_MANAGEMENT_V2/CreateObjectTransfer"],
}
const moveRequest = {
  source: { bucket: "photos", object: "a+%2F& 汉字" },
  destination: { bucket: "backup", object: "archive/a+%2F& 汉字" },
  mode: "MOVE" as const,
}
const exactDelete = { scope: "EXACT", object: moveRequest.source.object, confirm: true, allVersions: false } as const

test("object jobs stay unavailable before choosing a supported management route", async () => {
  for (const { client, requests } of [
    fixture([], "legacy", baseUrl, objectMethods.join(",")),
    fixture([Response.json(capabilities)], "auto", baseUrl, objectMethods.join(",")),
    fixture([Response.json(objectOffer)], "auto", baseUrl, "GetBucketQuota"),
  ]) {
    assert.equal(await client.getObjectTransfer(), undefined)
    assert.equal(await client.getObjectDeletion(), undefined)
    assert.ok(requests.every((url) => url === probe))
  }
  const { client, requests } = fixture(
    [Response.json(objectOffer)],
    "auto",
    baseUrl,
    "CreateObjectDeletion,CreateObjectTransfer",
  )
  await assert.rejects(client.getObjectDeletion())
  await assert.rejects(client.getObjectTransfer())
  assert.deepEqual(requests, [probe])
})

test("object transfer after a lost POST only reads the same job and distinguishes partial moves", async () => {
  for (const reason of ["SOURCE_RETAINED", "DELETE_UNCONFIRMED"]) {
    const result = Promise.withResolvers<Response>()
    const lost = Promise.withResolvers<Response>()
    const { client, requests, options } = fixture(
      [Response.json(objectOffer), lost.promise, result.promise],
      "auto",
      baseUrl,
      objectMethods.join(","),
    )
    const submit = await client.getObjectTransfer()
    assert.ok(submit)
    const sending = submit(moveRequest)
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(JSON.parse(String(options[1]?.body)), moveRequest)
    assert.equal(new URL(requests[1]).pathname, "/proxy/rustfs/admin/objectTransfers")
    const id = new URL(requests[1]).searchParams.get("requestId")
    assert.match(id ?? "", /^[a-f0-9-]{36}$/)
    lost.reject(new TypeError("connection reset"))
    const pending = await sending
    assert.equal(pending.state, "UNCONFIRMED")
    assert.ok(pending.read)
    assert.equal(requests.length, 2)
    const name = "operations/object-transfer-" + id
    result.resolve(
      Response.json({
        name,
        done: true,
        metadata: { target: "buckets/backup", state: "PARTIAL", resultsAvailable: false, cancelable: false },
        response: {
          "@type": "type.googleapis.com/rustfs.admin.v5.TransferResult",
          state: "COPIED_" + reason,
          source: moveRequest.source,
          destination: moveRequest.destination,
          steps: [
            { step: "COPY", state: "SUCCEEDED" },
            { step: "DELETE_SOURCE", state: "FAILED", reason, retryable: false },
          ],
        },
      }),
    )
    const terminal = await pending.read()
    assert.equal(terminal.state, "COPIED_" + reason)
    assert.equal(terminal.read, undefined)
    assert.equal(requests[2], origin + "/rustfs/admin/v5/" + name)
    assert.deepEqual(
      options.map((option) => option?.method),
      ["GET", "POST", "GET"],
    )
  }
})
const provisionOffer = { ...capabilities, methods: [...capabilities.methods, ...provisionMethods] }
test("KV deletion binds the exact selection, recovers a lost response by GET only and never falls back after dispatch", async () => {
  const tag = '"' + "e".repeat(64) + '"'
  const keys = ["a/中文 +%2F", "last"]
  const controller = new AbortController()
  const lost = Promise.withResolvers<Response>()
  const terminal = Promise.withResolvers<Response>()
  const { client, requests, options } = fixture(
    [Response.json(objectOffer), lost.promise, terminal.promise],
    "auto",
    baseUrl,
    objectMethods.join(","),
  )
  for (const missing of [undefined, "bad"]) {
    await assert.rejects(client.getKvEntryDeletion("photos", keys, missing, controller.signal))
  }
  await assert.rejects(client.getKvEntryDeletion("photos", ["safe", "dir/"], tag, controller.signal))
  assert.deepEqual(requests, [probe])
  const submit = await client.getKvEntryDeletion("photos", keys, tag, controller.signal)
  assert.ok(submit)
  const sending = submit()
  await new Promise((resolve) => setImmediate(resolve))
  const url = new URL(requests[1])
  assert.equal(url.pathname, "/proxy/rustfs/admin/v5/buckets/photos/objectDeletions")
  const name = "operations/object-deletion-" + url.searchParams.get("requestId")
  assert.deepEqual(JSON.parse(String(options[1]?.body)), {
    scope: "SELECTION",
    objects: keys.map((object) => ({ object })),
    allVersions: false,
    confirm: true,
    bindingEtag: tag,
  })
  lost.reject(new TypeError("lost response"))
  const job = await sending
  assert.equal(job.state, "UNCONFIRMED")
  assert.ok(job.read)
  await assert.rejects(submit())
  terminal.resolve(
    Response.json({
      name,
      done: true,
      metadata: { target: "buckets/photos", state: "PARTIAL", resultsAvailable: true, cancelable: false },
      response: {
        "@type": "type.googleapis.com/rustfs.admin.v5.DeletionResult",
        state: "PARTIAL",
        deletedCount: "1",
        failedCount: "0",
        skippedCount: "1",
      },
    }),
  )
  const done = await job.read()
  assert.equal(done.state, "PARTIAL")
  assert.equal(requests[2], origin + "/rustfs/admin/v5/" + name)
  assert.ok(done.results)
  controller.abort()
  await assert.rejects(done.results(), { name: "AbortError" })
  assert.deepEqual(
    options.map((option) => option?.method),
    ["GET", "POST", "GET"],
  )
})

test("cluster cache deletion chooses a bound management operation only after discovery", async () => {
  const tag = '"' + "a".repeat(64) + '"'
  const methods = ["GetApiCapabilities", "GetKvOverview"]
  const { client, requests } = fixture(
    [Response.json({ ...capabilities, methods })],
    "auto",
    baseUrl,
    [...objectMethods, "GetKvOverview"].join(","),
  )
  const signal = new AbortController().signal
  assert.equal(await client.getKvEntryDeletion("photos", ["one"], tag, signal), undefined)
  await assert.rejects(
    client.getKvEntryDeletion("photos", ["one", "one"], tag, signal),
    /Invalid KV deletion selection/,
  )
  assert.deepEqual(requests, [probe])
  for (const status of [403, 501]) {
    const blocked = fixture(
      [new Response(null, { status })],
      "auto",
      baseUrl,
      [...objectMethods, "GetKvOverview"].join(","),
    )
    await assert.rejects(blocked.client.getKvEntryDeletion("photos", ["one"], tag, signal))
    assert.deepEqual(blocked.requests, [probe])
  }
})

test("KV deletion requires an authorized binding when a local job is unavailable", async () => {
  const signal = new AbortController().signal
  for (const { client, requests } of [
    fixture([], "legacy", baseUrl, objectMethods.join(",")),
    fixture([Response.json(capabilities)], "auto", baseUrl, objectMethods.join(",")),
    fixture([Response.json(objectOffer)], "auto", baseUrl, "GetBucketQuota"),
  ]) {
    await assert.rejects(
      client.getKvEntryDeletion("photos", ["one"], undefined, signal),
      /KV deletion capability unavailable/,
    )
    assert.ok(requests.every((request) => request === probe))
  }
  const { client, requests } = fixture([Response.json(objectOffer)], "auto", baseUrl, "CreateObjectDeletion")
  await assert.rejects(client.getKvEntryDeletion("photos", ["one"], undefined, signal), /lookup unavailable/)
  assert.deepEqual(requests, [probe])
})

test("ordinary object deletion never dispatches a selection bound to a KV engine", async () => {
  const { client, requests } = fixture([Response.json(objectOffer)], "auto", baseUrl, objectMethods.join(","))
  const submit = await client.getObjectDeletion()
  assert.ok(submit)
  await assert.rejects(
    submit("photos", {
      scope: "SELECTION",
      objects: [{ object: "cat" }],
      bindingEtag: '"binding-v2"',
      confirm: true,
      allVersions: false,
    }),
  )
  assert.deepEqual(requests, [probe])
})

test("object deletion rejects mixed scopes, invalid versions and unbounded selections before sending", async () => {
  const { client, requests } = fixture([Response.json(objectOffer)], "auto", baseUrl, objectMethods.join(","))
  const submit = await client.getObjectDeletion()
  assert.ok(submit)
  const selection = { scope: "SELECTION", objects: [{ object: "cat" }], confirm: true, allVersions: false }
  for (const invalid of [
    { ...exactDelete, confirm: false },
    { ...exactDelete, allVersions: true, versionId: "null" },
    { ...exactDelete, versionId: "00000000-0000-0000-0000-000000000000" },
    { ...exactDelete, prefix: "child/" },
    { ...exactDelete, object: "x".repeat(1025) },
    ...["", "///", "not-a-folder"].map((prefix) => ({ scope: "PREFIX", prefix, confirm: true, allVersions: false })),
    { ...selection, allVersions: true },
    { ...selection, bindingEtag: "private" },
    { ...selection, objects: [] },
    { ...selection, objects: [{ object: "cat" }, { object: "cat" }] },
    { ...selection, objects: [{ object: "dir/" }] },
    { ...selection, objects: [{ bucket: "other", object: "cat" }] },
    { ...selection, objects: Array.from({ length: 1001 }, (_, i) => ({ object: String(i) })) },
  ])
    await assert.rejects(submit("photos", invalid as Parameters<typeof submit>[1]))
  const move = await client.getObjectTransfer()
  assert.ok(move)
  for (const invalid of [
    { ...moveRequest, destination: moveRequest.source },
    { ...moveRequest, destination: { ...moveRequest.destination, versionId: "null" } },
    { ...moveRequest, overwrite: true },
    { ...moveRequest, expectedSourceContentEtag: "bad etag" },
    { ...moveRequest, source: { ...moveRequest.source, object: "dir/" } },
  ])
    await assert.rejects(move(invalid))
  assert.deepEqual(requests, [probe])
})

test("object deletion keeps the operation, exact selection and pagination bound to the issuing session", async () => {
  const first = Promise.withResolvers<Response>()
  const next = Promise.withResolvers<Response>()
  const items = Promise.withResolvers<Response>()
  const last = Promise.withResolvers<Response>()
  const { client, requests, options, session } = fixture(
    [Response.json(objectOffer), first.promise, next.promise, items.promise, last.promise],
    "auto",
    baseUrl,
    objectMethods.join(","),
  )
  const submit = await client.getObjectDeletion()
  assert.ok(submit)
  const input = {
    scope: "SELECTION" as const,
    objects: [{ object: moveRequest.source.object }, { object: "two", versionId: "null" }, { object: "three" }],
    confirm: true as const,
    allVersions: false as const,
  }
  const sending = submit("photos", input)
  await new Promise((resolve) => setImmediate(resolve))
  const url = new URL(requests[1])
  assert.equal(url.pathname, "/proxy/rustfs/admin/buckets/photos/objectDeletions")
  assert.deepEqual(JSON.parse(String(options[1]?.body)), input)
  const name = "operations/object-deletion-" + url.searchParams.get("requestId")
  const metadata = { target: "buckets/photos", state: "PENDING", resultsAvailable: false, cancelable: true }
  first.resolve(Response.json({ name, done: false, metadata }, { status: 202 }))
  const pending = await sending
  assert.equal(pending.state, "RUNNING")
  assert.ok(pending.read)
  next.resolve(
    Response.json({
      name,
      done: true,
      metadata: { ...metadata, state: "PARTIAL", resultsAvailable: true, cancelable: false },
      response: {
        "@type": "type.googleapis.com/rustfs.admin.v5.DeletionResult",
        state: "PARTIAL",
        deletedCount: "1",
        failedCount: "1",
        skippedCount: "1",
      },
    }),
  )
  const done = await pending.read()
  assert.equal(done.state, "PARTIAL")
  assert.deepEqual(done.counts, { deleted: "1", failed: "1", skipped: "1" })
  assert.ok(done.results)
  const result = (inputIndex: number, state: string) => ({
    name: name + "/results/" + inputIndex,
    sequence: String(inputIndex + 1),
    inputIndex,
    state,
    retryable: false,
  })
  items.resolve(Response.json({ results: [result(0, "SUCCEEDED"), result(1, "SKIPPED")], nextPageToken: "o+1=&" }))
  const page = await done.results()
  assert.deepEqual(page.items[1], { sequence: "2", item: input.objects[1], state: "SKIPPED" })
  assert.ok(page.next)
  last.resolve(Response.json({ results: [result(2, "FAILED")] }))
  assert.equal((await page.next()).items[0].item?.object, "three")
  const jobUrl = origin + "/rustfs/admin/v5/" + name
  assert.deepEqual(requests.slice(2), [
    jobUrl,
    jobUrl + "/results?pageSize=20",
    jobUrl + "/results?pageSize=20&pageToken=o%2B1%3D%26",
  ])
  session.abort()
  await assert.rejects(page.next())
  await assert.rejects(pending.read())
  assert.equal(requests.length, 5)
})

test("failed deletion pages keep original sparse positions and restart without mixing filters or repeating writes", async () => {
  const first = Promise.withResolvers<Response>()
  const responses: Array<Response | Promise<Response>> = [Response.json(objectOffer), first.promise]
  const { client, requests, options, session } = fixture(responses, "auto", baseUrl, objectMethods.join(","))
  const submit = await client.getObjectDeletion()
  assert.ok(submit)
  const objects = Array.from({ length: 8 }, (_, index) => ({ object: "object-" + index }))
  const sending = submit("photos", { scope: "SELECTION", objects, confirm: true, allVersions: false })
  await new Promise((resolve) => setImmediate(resolve))
  const name = "operations/object-deletion-" + new URL(requests[1]).searchParams.get("requestId")
  first.resolve(
    Response.json({
      name,
      done: true,
      metadata: { target: "buckets/photos", state: "PARTIAL", resultsAvailable: true, cancelable: false },
      response: {
        "@type": "type.googleapis.com/rustfs.admin.v5.DeletionResult",
        state: "PARTIAL",
        deletedCount: "6",
        failedCount: "2",
        skippedCount: "0",
      },
    }),
  )
  const job = await sending
  assert.ok(job.results)
  assert.equal(requests.length, 2)
  const row = (index: number, state = "FAILED") => ({
    name: name + "/results/" + index,
    sequence: String(index + 1),
    inputIndex: index,
    state,
    retryable: false,
  })
  responses.push(
    Response.json({ results: [row(0, "SUCCEEDED")], nextPageToken: "all" }),
    Response.json({ results: [row(2)], nextPageToken: "f+&=" }),
    Response.json({ results: [row(6)] }),
    Response.json({ results: [row(2), row(6)] }),
    Response.json({ results: [row(0, "SUCCEEDED")], nextPageToken: "new-all" }),
  )
  const all = await job.results()
  assert.ok(all.next)
  const page = await job.results("FAILED")
  assert.deepEqual(page.items[0], { sequence: "3", item: objects[2], state: "FAILED" })
  assert.ok(page.next)
  assert.equal((await page.next()).items[0].item?.object, objects[6].object)
  assert.equal((await job.results("FAILED")).items.length, 2)
  assert.equal((await job.results()).items[0].item?.object, objects[0].object)
  const url = origin + "/rustfs/admin/v5/" + name + "/results?pageSize=20"
  const filter = "&filter=state%20%3D%20%22FAILED%22"
  assert.deepEqual(requests.slice(2), [url, url + filter, url + "&pageToken=f%2B%26%3D" + filter, url + filter, url])
  assert.ok(options.slice(2).every((option) => option?.method === "GET"))
  for (const results of [
    [row(2)],
    [row(2), row(6), row(7)],
    [row(2), row(2)],
    [row(2), row(1)],
    [row(2), row(8)],
    [row(2), row(6, "SKIPPED")],
    [row(2), { ...row(6), inputIndex: 1 }],
    [row(2), { ...row(6), sequence: "8" }],
    [row(2), { ...row(6), name: "operations/other/results/6" }],
  ]) {
    responses.push(Response.json({ results }))
    await assert.rejects(job.results("FAILED"))
  }
  responses.push(Response.json({ results: [row(2)] }))
  await assert.rejects(page.next())
  session.abort()
  await assert.rejects(page.next())
  assert.equal(options.filter((option) => option?.method === "POST").length, 1)
})

test("object transfer accepts a 202 receipt and only polls the original copy", async () => {
  const first = Promise.withResolvers<Response>()
  const next = Promise.withResolvers<Response>()
  const { client, requests, options } = fixture(
    [Response.json(objectOffer), first.promise, next.promise],
    "auto",
    baseUrl,
    objectMethods.join(","),
  )
  const submit = await client.getObjectTransfer()
  assert.ok(submit)
  const sending = submit({ ...moveRequest, mode: "COPY" })
  await new Promise((resolve) => setImmediate(resolve))
  const name = "operations/object-transfer-" + new URL(requests[1]).searchParams.get("requestId")
  const metadata = { target: "buckets/backup", state: "PENDING", resultsAvailable: false, cancelable: false }
  first.resolve(Response.json({ name, done: false, metadata }, { status: 202 }))
  const pending = await sending
  assert.equal(pending.state, "RUNNING")
  assert.ok(pending.read)
  next.resolve(
    Response.json({
      name,
      done: true,
      metadata: { ...metadata, state: "SUCCEEDED" },
      response: {
        "@type": "type.googleapis.com/rustfs.admin.v5.TransferResult",
        state: "COPIED",
        source: moveRequest.source,
        destination: moveRequest.destination,
        steps: [{ step: "COPY", state: "SUCCEEDED" }],
      },
    }),
  )
  assert.equal((await pending.read()).state, "SUCCEEDED")
  assert.equal(requests[2], origin + "/rustfs/admin/v5/" + name)
  assert.deepEqual(
    options.map((o) => o?.method),
    ["GET", "POST", "GET"],
  )
})

test("object job HTTP rejection never falls back and unknown replies cannot report success", async () => {
  for (const status of [403, 409, 500]) {
    const { client, requests, options } = fixture(
      [
        Response.json(objectOffer),
        new Response(null, { status }),
        Response.json({ name: "operations/other", done: true }),
      ],
      "auto",
      baseUrl,
      objectMethods.join(","),
    )
    const submit = await client.getObjectDeletion()
    assert.ok(submit)
    if (status === 500) {
      const job = await submit("photos", exactDelete)
      assert.equal(job.state, "UNCONFIRMED")
      assert.ok(job.read)
      await assert.rejects(job.read())
    } else await assert.rejects(submit("photos", exactDelete), { status })
    assert.equal(options.filter((item) => item?.method === "POST").length, 1)
    assert.ok(
      requests.every((url, i) =>
        i === 1
          ? new URL(url).pathname === "/proxy/rustfs/admin/buckets/photos/objectDeletions"
          : url.startsWith(origin + "/rustfs/admin/v5/"),
      ),
    )
  }
})

test("object jobs reject crossed operation results, targets and copy steps without repeating a POST", async () => {
  for (const fault of ["task", "bucket", "key", "step", "action", "mode", "version", "target"]) {
    const first = Promise.withResolvers<Response>()
    const { client, requests } = fixture(
      [Response.json(objectOffer), first.promise],
      "auto",
      baseUrl,
      objectMethods.join(","),
    )
    const submit = await client.getObjectTransfer()
    assert.ok(submit)
    const sending = submit(moveRequest)
    await new Promise((resolve) => setImmediate(resolve))
    const id = new URL(requests[1]).searchParams.get("requestId")
    first.resolve(
      Response.json({
        name: "operations/object-transfer-" + (fault === "task" ? "other" : id),
        done: true,
        metadata: {
          target: "buckets/" + (fault === "bucket" ? "photos" : "backup"),
          state: "SUCCEEDED",
          resultsAvailable: false,
          cancelable: false,
        },
        response: {
          "@type": "type.googleapis.com/rustfs.admin.v5." + (fault === "action" ? "DeletionResult" : "TransferResult"),
          state: fault === "mode" ? "COPIED" : "MOVED",
          source: {
            ...moveRequest.source,
            ...(fault === "version" && { versionId: "null" }),
            ...(fault === "key" && { object: "other" }),
          },
          destination: { ...moveRequest.destination, ...(fault === "target" && { bucket: "photos" }) },
          steps: [
            { step: "COPY", state: "SUCCEEDED" },
            { step: "DELETE_SOURCE", state: fault === "step" ? "FAILED" : "SUCCEEDED" },
          ],
        },
      }),
    )
    assert.equal((await sending).state, "UNCONFIRMED")
    assert.equal(requests.length, 2)
  }
})

test("object deletion uses exact decimal counts for prefixes and rejects mismatched rows", async () => {
  const first = Promise.withResolvers<Response>()
  const results = Promise.withResolvers<Response>()
  const end = Promise.withResolvers<Response>()
  const { client, requests, options } = fixture(
    [
      Response.json(objectOffer),
      first.promise,
      results.promise,
      Response.json({ results: [], nextPageToken: "scan" }),
      Response.json({ results: [], nextPageToken: "scan" }),
      end.promise,
    ],
    "auto",
    baseUrl,
    objectMethods.join(","),
  )
  const submit = await client.getObjectDeletion()
  assert.ok(submit)
  const input = { scope: "PREFIX" as const, prefix: "a+&%2F/", confirm: true as const, allVersions: true }
  const sending = submit("photos", input)
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(JSON.parse(String(options[1]?.body)), input)
  const name = "operations/object-deletion-" + new URL(requests[1]).searchParams.get("requestId")
  first.resolve(
    Response.json({
      name,
      done: true,
      metadata: { target: "buckets/photos", state: "PARTIAL", resultsAvailable: true, cancelable: false },
      response: {
        "@type": "type.googleapis.com/rustfs.admin.v5.DeletionResult",
        state: "PARTIAL",
        deletedCount: "9007199254740993",
        failedCount: "1",
        skippedCount: "0",
      },
    }),
  )
  const done = await sending
  assert.equal(done.counts?.deleted, "9007199254740993")
  assert.ok(done.results)
  results.resolve(
    Response.json({
      results: [{ sequence: "1", name: name + "/results/0", inputIndex: 0, state: "FAILED", retryable: false }],
      nextPageToken: "next",
    }),
  )
  await assert.rejects(done.results())
  const empty = await done.results("FAILED")
  assert.deepEqual(empty.items, [])
  assert.ok(empty.next)
  assert.equal(requests.length, 4)
  await assert.rejects(empty.next())
  end.resolve(
    Response.json({
      results: [
        { sequence: "9007199254740994", name: name + "/results/9007199254740993", state: "FAILED", retryable: false },
      ],
    }),
  )
  assert.deepEqual((await empty.next()).items, [{ sequence: "9007199254740994", state: "FAILED", item: undefined }])
})

const setupInput = {
  bucket: "photos",
  objectLock: true,
  versioning: true,
  retention: { mode: "GOVERNANCE" as const, days: 30 },
  quota: { limitBytes: "9007199254740993" },
}
const setupId = "90b99526-2414-4eb8-b41e-23dab444a309"
function setupOperation(id: string, state: "PENDING" | "PARTIAL" | "SUCCEEDED" = "SUCCEEDED", resume = false) {
  return {
    name: "operations/" + (resume ? "resume-bucket-provisioning-" : "provision-bucket-") + id,
    done: state !== "PENDING",
    metadata: { target: "buckets/photos", state, resultsAvailable: false, cancelable: false },
    response:
      state === "PENDING"
        ? undefined
        : {
            "@type": "type.googleapis.com/rustfs.admin.v5.BucketSetup",
            name: "bucketSetups/" + setupId,
            bucket: "photos",
            state,
            steps: ["CREATE_WITH_LOCK", "VERSIONING", "RETENTION", "QUOTA"].map((step) =>
              step === "QUOTA" && state === "PARTIAL"
                ? { step, state: "FAILED", reason: "QUOTA_UNAVAILABLE", retryable: true }
                : { step, state: "SUCCEEDED" },
            ),
            etag: '"setup-2"',
          },
  }
}

test("bucket provisioning requires an explicit full offer and never falls back on failed discovery", async () => {
  for (const omitted of provisionMethods) {
    const { client, requests } = fixture(
      [Response.json({ ...provisionOffer, methods: provisionOffer.methods.filter((m) => m !== omitted) })],
      "auto",
      baseUrl,
      provisionMethods.join(","),
    )
    assert.equal(await client.getBucketProvisioner(), undefined)
    assert.deepEqual(requests, [probe])
  }
  const legacy = fixture([], "legacy", baseUrl, provisionMethods.join(","))
  assert.equal(await legacy.client.getBucketProvisioner(), undefined)
  assert.deepEqual(legacy.requests, [])
  const failed = fixture([new Response(null, { status: 403 })], "auto", baseUrl, provisionMethods.join(","))
  await assert.rejects(failed.client.getBucketProvisioner(), { status: 403 })
  assert.deepEqual(failed.requests, [probe])
})

test("provisioning confirms each lost receipt with identical bytes, polls only its own operation and resumes the original setup", async () => {
  const queue: (Response | Promise<Response>)[] = [Response.json(provisionOffer), new Response(null, { status: 503 })]
  const { client, requests, options } = fixture(queue, "auto", baseUrl, provisionMethods.join(","))
  const provision = await client.getBucketProvisioner()
  assert.ok(provision)
  const input = structuredClone(setupInput)
  const first = await provision(input)
  assert.equal(first.state, "UNCONFIRMED")
  const sent = JSON.parse(String(options[1]?.body))
  assert.deepEqual(sent, { ...setupInput, requestId: sent.requestId })
  assert.match(sent.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  input.quota.limitBytes = "42"
  input.bucket = "other"
  assert.deepEqual(requests, [probe, origin + "/rustfs/admin/v5/buckets:provision"])
  queue.push(Response.json(setupOperation(sent.requestId, "PENDING")))
  const pending = await first.next()
  assert.equal(pending.state, "PENDING")
  assert.equal(options[2]?.body, options[1]?.body)
  assert.equal(requests[2], requests[1])
  queue.push(new Response(null, { status: 500 }), Response.json(setupOperation(sent.requestId, "PARTIAL")))
  await assert.rejects(pending.next(), { status: 500 })
  const partial = await pending.next()
  assert.equal(partial.state, "PARTIAL")
  assert.deepEqual(partial.failed, ["QUOTA"])
  assert.ok(partial.next)
  assert.equal(requests[3], origin + "/rustfs/admin/v5/operations/provision-bucket-" + sent.requestId)
  assert.equal(requests[4], requests[3])
  queue.push(new Response(null, { status: 502 }))
  const resume = await partial.next()
  assert.equal(resume.state, "UNCONFIRMED")
  const request = JSON.parse(String(options[5]?.body))
  assert.deepEqual(request, { requestId: request.requestId, etag: '"setup-2"' })
  assert.notEqual(request.requestId, sent.requestId)
  queue.push(Response.json(setupOperation(request.requestId, "SUCCEEDED", true)))
  assert.deepEqual(await resume.next(), { state: "SUCCEEDED" })
  assert.equal(requests[5], origin + "/rustfs/admin/v5/bucketSetups/" + setupId + ":resume")
  assert.equal(requests[6], requests[5])
  assert.equal(options[6]?.body, options[5]?.body)
  assert.deepEqual(
    options.map((o) => o?.method),
    ["GET", "POST", "POST", "GET", "GET", "POST", "POST"],
  )
})

test("provisioning refuses an invalid combination before writing and never revives a previous session", async () => {
  const queue = [Response.json(provisionOffer), new Response(null, { status: 503 })]
  const { client, requests, session } = fixture(queue, "auto", baseUrl, provisionMethods.join(","))
  const provision = await client.getBucketProvisioner()
  assert.ok(provision)
  for (const input of [
    { ...setupInput, versioning: false },
    { ...setupInput, objectLock: false },
    { ...setupInput, retention: { ...setupInput.retention, years: 1 } },
    { ...setupInput, quota: { limitBytes: "18446744073709551616" } },
  ])
    await assert.rejects(provision(input))
  assert.deepEqual(requests, [probe])
  const retry = await provision(setupInput)
  assert.equal(retry.state, "UNCONFIRMED")
  session.abort()
  await assert.rejects(retry.next(), { name: "AbortError" })
  assert.equal(requests.length, 2)
})

test("a metadata reload failure without a quota can resume without creating the same bucket again", async () => {
  const replies = [Response.json(provisionOffer), new Response(null, { status: 503 })]
  const { client, requests, options } = fixture(replies, "auto", baseUrl, provisionMethods.join(","))
  const provision = await client.getBucketProvisioner()
  assert.ok(provision)
  const retry = await provision({ bucket: "photos", objectLock: false, versioning: false })
  assert.equal(retry.state, "UNCONFIRMED")
  const { requestId } = JSON.parse(String(options[1]?.body))
  const created = { step: "CREATE", state: "SUCCEEDED" }
  const reload = { step: "RELOAD", state: "FAILED", reason: "METADATA_RELOAD_UNCONFIRMED", retryable: true }
  const partial = setupOperation(requestId, "PARTIAL")
  partial.response!.steps = [created, reload]
  replies.push(
    Response.json({
      ...partial,
      response: { ...partial.response, steps: [created, { ...reload, state: "SUCCEEDED" }] },
    }),
  )
  await assert.rejects(retry.next(), /setup steps/)
  replies.push(Response.json(partial), new Response(null, { status: 503 }))
  const result = await retry.next()
  assert.equal(result.state, "PARTIAL")
  assert.deepEqual(result.failed, ["RELOAD"])
  assert.ok(result.next)
  const resume = await result.next()
  assert.equal(resume.state, "UNCONFIRMED")
  const complete = setupOperation(JSON.parse(String(options[4]?.body)).requestId, "SUCCEEDED", true)
  complete.response!.steps = [created]
  replies.push(Response.json(complete))
  assert.deepEqual(await resume.next(), { state: "SUCCEEDED" })
  assert.deepEqual(requests.slice(4), Array(2).fill(origin + "/rustfs/admin/v5/bucketSetups/" + setupId + ":resume"))
  assert.equal(options[4]?.body, options[5]?.body)
})

test("a partial or mismatched bucket operation is never a success or a new provisioning request", async () => {
  const replies = [Response.json(provisionOffer), new Response(null, { status: 503 })]
  const { client, requests, options } = fixture(replies, "auto", baseUrl, provisionMethods.join(","))
  const provision = await client.getBucketProvisioner()
  assert.ok(provision)
  const retry = await provision(setupInput)
  assert.equal(retry.state, "UNCONFIRMED")
  const { requestId } = JSON.parse(String(options[1]?.body))
  const valid = setupOperation(requestId)
  const expected = valid.response!
  for (const receipt of [
    { ...valid, name: "operations/provision-bucket-" + setupId },
    { ...valid, metadata: { ...valid.metadata, target: "buckets/other" } },
    { ...valid, response: { ...expected, bucket: "other" } },
    { ...valid, response: { ...expected, "@type": "type.googleapis.com/rustfs.admin.v5.SavedReplicationRule" } },
    { ...valid, response: { ...expected, name: "bucketSetups/../../elsewhere" } },
    { ...valid, response: { ...expected, etag: "invalid" } },
    { ...valid, response: { ...expected, steps: expected.steps.slice(0, -1) } },
    {
      ...valid,
      metadata: { ...valid.metadata, state: "PARTIAL" },
      response: { ...expected, state: "PARTIAL", steps: [...expected.steps, { step: "RELOAD", state: "FAILED" }] },
    },
    { ...valid, response: { ...expected, steps: [...expected.steps.slice(1), expected.steps[1]] } },
    { ...valid, response: { ...expected, steps: setupOperation(requestId, "PARTIAL").response!.steps } },
    { ...valid, done: false },
    { ...valid, error: { code: 7, message: "forbidden" } },
  ]) {
    replies.push(Response.json(receipt))
    await assert.rejects(retry.next())
  }
  const partial = setupOperation(requestId, "PARTIAL")
  partial.response!.steps[3].retryable = false
  replies.push(Response.json(partial))
  assert.deepEqual(await retry.next(), { state: "PARTIAL", failed: ["QUOTA"], next: undefined })
  assert.ok(requests.slice(1).every((url) => url === origin + "/rustfs/admin/v5/buckets:provision"))
  assert.ok(options.slice(1).every((request) => request?.body === options[1]?.body))
})

test("same-name recreation and terminal permission failures never run completed steps again", async () => {
  const replies = [Response.json(provisionOffer), new Response(null, { status: 503 })]
  const { client, requests, options } = fixture(replies, "auto", baseUrl, provisionMethods.join(","))
  const provision = await client.getBucketProvisioner()
  assert.ok(provision)
  const receipt = await provision(setupInput)
  assert.equal(receipt.state, "UNCONFIRMED")
  const { requestId } = JSON.parse(String(options[1]?.body))
  replies.push(Response.json(setupOperation(requestId, "PARTIAL")), new Response(null, { status: 503 }))
  const partial = await receipt.next()
  assert.equal(partial.state, "PARTIAL")
  assert.ok(partial.next)
  const retry = await partial.next()
  assert.equal(retry.state, "UNCONFIRMED")
  const resumeId = JSON.parse(String(options[3]?.body)).requestId
  const replaced = setupOperation(resumeId, "SUCCEEDED", true)
  replaced.response!.name = "bucketSetups/cc48d16e-a338-40a8-9ad7-b76fd0728247"
  const regressed = setupOperation(resumeId, "PARTIAL", true)
  regressed.response!.steps[2].state = "FAILED"
  replies.push(
    Response.json(replaced),
    Response.json(regressed),
    new Response(null, { status: 409 }),
    Response.json(setupOperation(resumeId, "PENDING", true)),
  )
  await assert.rejects(retry.next(), /identity/)
  await assert.rejects(retry.next(), /progress/)
  await assert.rejects(retry.next(), { status: 409 })
  const current = await retry.next()
  assert.equal(current.state, "PENDING")
  replies.push(
    Response.json({
      ...replaced,
      metadata: { ...replaced.metadata, state: "FAILED" },
      response: undefined,
      error: { code: 7, message: "forbidden", details: [] },
    }),
  )
  assert.deepEqual(await current.next(), { state: "FAILED", status: 403 })
  assert.ok(
    requests.slice(3, -1).every((url) => url === origin + "/rustfs/admin/v5/bucketSetups/" + setupId + ":resume"),
  )
  assert.ok(options.slice(3, -1).every((request) => request?.body === options[3]?.body))
  assert.equal(options.at(-1)?.method, "GET")
})

test("quota editing reads CONFIG and sends one conditional request per save", async () => {
  const config = { ...measured, usageState: "UNKNOWN", usedBytes: undefined }
  const { client, requests, options } = fixture(
    [
      Response.json(quotaEditCapabilities),
      Response.json(config),
      Response.json({ ...config, etag: '"q8"', limitBytes: "9007199254740995", reloadState: "INCOMPLETE" }),
      Response.json({ ...config, etag: '"q9"', mode: "UNLIMITED", limitBytes: undefined, reloadState: "COMPLETE" }),
    ],
    "auto",
    baseUrl,
    quotaEditMethods,
  )
  const current = await client.getBucketQuotaConfig("photos")
  assert.deepEqual(current, { etag: '"q7"', quota: 9007199254740993n, size: null })
  const saved = await client.saveBucketQuota("photos", current.etag, 9007199254740995n)
  assert.equal(saved.quota.quota, 9007199254740995n)
  assert.equal(saved.reloadState, "INCOMPLETE")
  assert.equal((await client.saveBucketQuota("photos", saved.quota.etag, null)).quota.quota, null)
  assert.deepEqual(requests, [probe, `${quota}?view=CONFIG`, `${quota}?updateMask=limitBytes`, `${quota}:clear`])
  assert.equal(options[2]?.method, "PATCH")
  assert.deepEqual(JSON.parse(String(options[2]?.body)), {
    name: "buckets/photos/quota",
    etag: '"q7"',
    limitBytes: "9007199254740995",
  })
  assert.equal(options[3]?.method, "POST")
  assert.deepEqual(JSON.parse(String(options[3]?.body)), { etag: '"q8"' })
})

const quotaRequestIdCapabilities = { ...quotaEditCapabilities, features: ["BUCKET_QUOTA_REQUEST_ID"] }

test("quota retries require explicit confirmation and replay the exact same scoped PATCH or clear", async () => {
  for (const limit of [9007199254740993n, null]) {
    const receipt = {
      ...measured,
      etag: '"q8"',
      reloadState: "COMPLETE",
      ...(limit === null ? { mode: "UNLIMITED", limitBytes: undefined } : {}),
    }
    const { client, requests, options } = fixture(
      [Response.json(quotaRequestIdCapabilities), new Response(null, { status: 503 }), Response.json(receipt)],
      "auto",
      baseUrl,
      quotaEditMethods,
    )
    const error = await client.saveBucketQuota("photos", '"q7"', limit).catch((error: unknown) => error)
    assert.ok(error instanceof UnconfirmedQuotaWrite)
    assert.equal(requests.length, 2)
    const url = new URL(requests[1])
    const body = JSON.parse(String(options[1]?.body))
    const id = limit === null ? body.requestId : url.searchParams.get("requestId")
    assert.match(id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
    if (limit === null) {
      assert.equal(requests[1], quota + ":clear")
      assert.deepEqual(body, { etag: '"q7"', requestId: id })
    } else {
      assert.equal(requests[1], quota + "?updateMask=limitBytes&requestId=" + id)
      assert.deepEqual(body, { etag: '"q7"', name: "buckets/photos/quota", limitBytes: limit.toString() })
    }
    assert.equal((await error.retry()).quota.quota, limit)
    assert.deepEqual(requests, [probe, requests[1], requests[1]])
    assert.equal(options[1]?.body, options[2]?.body)
    assert.equal(options[1]?.method, options[2]?.method)
  }
})

test("quota request IDs belong to one submission and cannot be replayed after a session change", async () => {
  const { client, requests, session } = fixture(
    [
      Response.json(quotaRequestIdCapabilities),
      new Response(null, { status: 500 }),
      new Response(null, { status: 500 }),
    ],
    "auto",
    baseUrl,
    quotaEditMethods,
  )
  const failed = () => client.saveBucketQuota("photos", '"q7"', 10n).catch((error: unknown) => error)
  const first = await failed()
  assert.ok(first instanceof UnconfirmedQuotaWrite)
  await failed()
  assert.notEqual(requests[1], requests[2])
  session.abort()
  await assert.rejects(first.retry(), { name: "AbortError" })
  assert.equal(requests.length, 3)
})

test("explicit denials, conflicts, incomplete capabilities and old services cannot acquire a quota replay", async () => {
  for (const [offer, status] of [
    [quotaRequestIdCapabilities, 403],
    [quotaRequestIdCapabilities, 409],
    [quotaEditCapabilities, 503],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(offer), new Response(null, { status })],
      "auto",
      baseUrl,
      quotaEditMethods,
    )
    await assert.rejects(
      client.saveBucketQuota("photos", '"q7"', 10n),
      (error: unknown) => error instanceof Error && !("retry" in error),
    )
    assert.equal(requests.length, 2)
    if (status === 503) assert.equal(requests[1], quota + "?updateMask=limitBytes")
  }
  for (const omitted of ["GetBucketQuota", "ClearBucketQuota", "UpdateBucketQuota", "CONFIG"]) {
    const offer = {
      ...quotaRequestIdCapabilities,
      methods: quotaRequestIdCapabilities.methods.filter((name) => name !== omitted),
      ...(omitted === "CONFIG" ? { supportedViews: undefined } : {}),
    }
    const { client, requests } = fixture([Response.json(offer)], "auto", baseUrl, quotaEditMethods)
    await assert.rejects(client.saveBucketQuota("photos", '"q7"', 10n), /unavailable/)
    assert.deepEqual(requests, [probe])
  }
})

test("a lost quota response never replays against downgraded discovery", async (t) => {
  let now = 10_000
  t.mock.method(Date, "now", () => now)
  const { client, requests } = fixture(
    [
      Response.json(quotaRequestIdCapabilities),
      Promise.reject(new TypeError("connection lost")),
      Response.json(quotaEditCapabilities),
    ],
    "auto",
    baseUrl,
    quotaEditMethods,
  )
  const lost = await client.saveBucketQuota("photos", '"q7"', null).catch((error: unknown) => error)
  assert.ok(lost instanceof UnconfirmedQuotaWrite)
  assert.deepEqual(requests, [probe, quota + ":clear"])
  now += 60_000
  await assert.rejects(lost.retry(), /unavailable/)
  assert.deepEqual(requests, [probe, quota + ":clear", probe])
})

test("quota write conflicts surface without sending a second write", async () => {
  const conflict = Response.json(
    {
      error: {
        status: "ABORTED",
        details: [
          { "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "admin.rustfs.com", reason: "ETAG_MISMATCH" },
        ],
      },
    },
    { status: 409 },
  )
  const { client, requests } = fixture(
    [Response.json(quotaEditCapabilities), conflict],
    "auto",
    baseUrl,
    quotaEditMethods,
  )
  await assert.rejects(client.saveBucketQuota("photos", '"q7"', 1000n), { status: 409, reason: "ETAG_MISMATCH" })
  assert.deepEqual(requests, [probe, `${quota}?updateMask=limitBytes`])
})

test("quota editing requires configuration reads and both mutation capabilities", async () => {
  for (const offer of [capabilities, { ...quotaEditCapabilities, supportedViews: undefined }]) {
    const { client, requests } = fixture([Response.json(offer)], "auto", baseUrl, quotaEditMethods)
    assert.equal(await client.supportsBucketQuotaEdits(), false)
    await assert.rejects(client.saveBucketQuota("photos", '"q7"', null), /Quota editing is unavailable/)
    assert.deepEqual(requests, [probe])
  }
})

test("read-only quota rollout cannot start an unversioned edit", async () => {
  for (const omitted of ["UpdateBucketQuota", "ClearBucketQuota", "client"] as const) {
    const offer = {
      ...quotaEditCapabilities,
      methods: quotaEditCapabilities.methods.filter((name) => name !== omitted),
    }
    const { client, requests } = fixture(
      [Response.json(offer), Response.json(measured), Response.json(legacy)],
      "auto",
      baseUrl,
      omitted === "client" ? "GetBucketQuota" : quotaEditMethods,
    )
    assert.equal((await client.getBucketQuota("photos"))?.etag, measured.etag)
    assert.deepEqual(requests, [probe, quota])
    await assert.rejects(client.getBucketQuotaConfig("photos"))
    assert.deepEqual(requests, [probe, quota])
  }
})

test("a disabled quota method makes no business requests", async () => {
  const { client, requests } = fixture([], "legacy")
  await assert.rejects(client.getBucketQuota("photos"))
  await assert.rejects(client.getBucketQuotaConfig("photos"))
  assert.deepEqual(requests, [])
})

test("the Rust legacy quota fixture and its v5 equivalent agree on fractional limits and unmeasured usage", async () => {
  const raw = readFileSync(new URL("../contracts/golden/bucket_quota_unmeasured.json", import.meta.url), "utf8")
  const old = JSON.parse(raw)
  const v5 = readFileSync(new URL("../contracts/golden/v5/bucket_quota_unmeasured.json", import.meta.url), "utf8")
  const current = fixture([
    Response.json(capabilities),
    new Response(v5, { headers: { "Content-Type": "application/json" } }),
  ])
  const format = createByteFormatter("binary", "en-US")
  for (const value of [old, await current.client.getBucketQuota("analytics-lake")]) {
    assert.equal(format(value?.quota), "1.5 GiB")
    assert.equal(value?.size, null)
  }
})

test("generated routes use the selected management origin and reverse-proxy prefix", () => {
  const routes = {
    GetApiCapabilities: "/apiCapabilities",
    GetBucketQuota: "/buckets/{bucket}/quota",
    UpdateBucketQuota: "/buckets/{bucket}/quota",
    ClearBucketQuota: "/buckets/{bucket}/quota:clear",
    CheckBucketQuota: "/buckets/{bucket}/quota:check",
    MigrateQuotaProtocol: "/buckets:migrateQuotaProtocol",
    RecoverOrphanedBucket: "/buckets/{bucket}:recover",
    ProvisionBucket: "/buckets:provision",
    ResumeBucketProvisioning: "/bucketSetups/{setup}:resume",
    GetAccount: "/account",
    GetAccountAdminStatus: "/account/adminStatus",
    GetAccountMfa: "/account/mfa",
    GetAccountUsage: "/account/usage",
    CheckAccountPermissions: "/account:checkPermissions",
    ListPools: "/pools",
    GetPool: "/pools/{pool}",
    GetPoolMaintenance: "/poolMaintenance",
    CheckPoolConfig: "/pools:checkConfig",
    EnterPoolMaintenance: "/pools:enterMaintenance",
    ExitPoolMaintenance: "/pools:exitMaintenance",
    PreflightPoolReload: "/pools:preflightReload",
    ReloadPools: "/pools:reload",
    RestartNode: "/nodes/{node}:restart",
    StopNode: "/nodes/{node}:stop",
    FreezeNode: "/nodes/{node}:freeze",
    UnfreezeNode: "/nodes/{node}:unfreeze",
    FlushObjectDataCache: "/objectDataCache:flush",
    CreateSpeedTest: "/speedTests",
    GetTopLocks: "/topLocks",
    ListLocks: "/locks",
    ForceUnlock: "/locks/{lock}:forceUnlock",
    ListHealResponsibilities: "/healResponsibilities",
    ListNodeHealResponsibilities: "/nodes/{node}/healResponsibilities",
    GetNodeHealResponsibility: "/nodes/{node}/healResponsibilities/{responsibility}",
    RefreshHealResponsibility: "/healResponsibilities/{responsibility}:refresh",
    RecheckHealResponsibility: "/healResponsibilities/{responsibility}:recheck",
    AcceptHealUnverifiedRisk: "/healResponsibilities/{responsibility}:acceptUnverifiedRisk",
    RefreshNodeHealResponsibility: "/nodes/{node}/healResponsibilities/{responsibility}:refresh",
    RecheckNodeHealResponsibility: "/nodes/{node}/healResponsibilities/{responsibility}:recheck",
    AcceptNodeHealUnverifiedRisk: "/nodes/{node}/healResponsibilities/{responsibility}:acceptUnverifiedRisk",
    ResetScannerCycle: "/scanner:resetCycle",
    ResetScannerUsage: "/scanner:resetUsage",
    CreateDecommission: "/decommissions",
    CancelDecommission: "/decommissions/{decommission}:cancel",
    ClearDecommission: "/decommissions/{decommission}:clear",
    StartRebalance: "/cluster:startRebalance",
    CreateDiagnosticReport: "/diagnosticReports",
    ListDecommissions: "/decommissions",
    GetRebalance: "/rebalance",
    GetBackgroundHeal: "/backgroundHeal",
    CreateHealJob: "/healJobs",
    GetHealJob: "/healJobs/{job}",
    CancelHealJob: "/healJobs/{job}:cancel",
    ListDeleteResidues: "/deleteResidues",
    GetDeleteResidue: "/deleteResidues/{residue}",
    DiscardDeleteResidue: "/deleteResidues/{residue}:discard",
    ListLogEntries: "/logEntries",
    ListTraceEntries: "/traceEntries",
    ListMetricSamples: "/metricSamples",
    GetHealSummary: "/healSummary",
    GetConfigurationDirectives: "/configuration/directives",
    UpdateConfigurationDirectives: "/configuration/directives",
    InspectDeleteResidue: "/deleteResidueInspection",
    CreateIntegrityJobFromManifest: "/buckets/{bucket}/integrityJobs:createFromManifest",
    GetReplacementRecovery: "/replacementRecovery",
    GetObjectDataCache: "/objectDataCache",
    GetProfilingStatus: "/profilingStatus",
    CreateProfile: "/profiles",
    StopProfile: "/profiles/{profile}:stop",
    GetTlsDiagnostics: "/tlsDiagnostics",
    GetScanner: "/scanner",
    GetScannerProgress: "/scanner/progress",
    GetScannerConfig: "/scanner/config",
    UpdateScannerConfig: "/scanner/config",
    GetExpiryStatus: "/expiryStatus",
    GetUsageRecoveryIntent: "/usageRecoveryIntents/{intent}",
    GetSiteResync: "/siteResyncs/{resync}",
    GetSiteReplication: "/siteReplication",
    GetSiteReplicationStatus: "/siteReplication/status",
    GetSiteReplicationMetadata: "/siteReplication/metadata",
    GetSiteAdminEndpoint: "/siteReplication/adminEndpoint",
    RegisterSiteAdminEndpoint: "/siteReplication/adminEndpoint",
    GetSiteRepairStatus: "/siteReplication/repairStatus",
    GetSiteRemovalCapabilities: "/siteReplication/removalCapabilities",
    TestSiteNetwork: "/siteReplication:testNetwork",
    GetKms: "/kms",
    GetKmsStatus: "/kms/status",
    ListKmsKeys: "/kmsKeys",
    GetKmsKey: "/kmsKeys/{key}",
    GetKmsConfig: "/kms/config",
    CreateKmsKey: "/kmsKeys",
    UpdateKmsKey: "/kmsKeys/{key}",
    AddKmsKeyTags: "/kmsKeys/{key}:addTags",
    RemoveKmsKeyTags: "/kmsKeys/{key}:removeTags",
    EnableKmsKey: "/kmsKeys/{key}:enable",
    DisableKmsKey: "/kmsKeys/{key}:disable",
    ScheduleKmsKeyDeletion: "/kmsKeys/{key}:scheduleDeletion",
    CancelKmsKeyDeletion: "/kmsKeys/{key}:cancelDeletion",
    RotateKmsKey: "/kmsKeys/{key}:rotate",
    ConfigureKms: "/kms:configure",
    ReconfigureKms: "/kms:reconfigure",
    StartKms: "/kms:start",
    StopKms: "/kms:stop",
    ReloadKms: "/kms:reload",
    ClearKmsCache: "/kms:clearCache",
    DestroyKmsKey: "/kmsKeys/{key}:destroy",
    GenerateDataKey: "/kmsKeys/{key}:generateDataKey",
    RekeyKms: "/kms:rekey",
    GetGatewayKeyInventory: "/gatewayKeyInventory",
    UpdateKmsConfig: "/kms/config",
    GetKmsBackupStatus: "/kms/backupStatus",
    GetKmsLocalBackupStatus: "/kms/localBackupStatus",
    CreateKmsLocalBackup: "/kmsLocalBackups",
    ValidateKmsLocalRestore: "/kmsLocalRestores:validate",
    CreateKmsLocalRestore: "/kmsLocalRestores",
    AbortKmsLocalRestore: "/kmsLocalRestores:abort",
    GetTlsCertificate: "/tlsCertificate",
    GetKmsRekeyStatus: "/kms/rekeyStatus",
    GetStorageUnits: "/storageUnits",
    UpdateStorageUnits: "/storageUnits",
    GetModuleSwitches: "/moduleSwitches",
    UpdateModuleSwitches: "/moduleSwitches",
    GetConfigSchema: "/configSchemas/{schema}",
    ListConfigRevisions: "/configRevisions",
    GetConfigSection: "/configSections/{section}",
    UpdateConfigSection: "/configSections/{section}",
    ResetConfigSection: "/configSections/{section}:reset",
    ListUsers: "/users",
    CreateUser: "/users",
    ResetUserSecret: "/users/{user}:resetSecret",
    ResetUserMfa: "/users/{user}:resetMfa",
    GetUser: "/users/{user}",
    EnableUser: "/users/{user}:enable",
    DisableUser: "/users/{user}:disable",
    DeleteUser: "/users/{user}",
    GetUserMfa: "/users/{user}/mfa",
    ChangeAccountPassword: "/account:changePassword",
    EnrollAccountMfa: "/account/mfa:enroll",
    ActivateAccountMfa: "/account/mfa:activate",
    DisableAccountMfa: "/account/mfa:disable",
    RegenerateMfaRecoveryCodes: "/account/mfa:regenerateRecoveryCodes",
    BeginMfaChallenge: "/account:beginMfaChallenge",
    ListServiceAccounts: "/serviceAccounts",
    GetServiceAccount: "/serviceAccounts/{serviceAccount}",
    CreateServiceAccount: "/serviceAccounts",
    IssueServiceAccount: "/serviceAccounts:issue",
    UpdateServiceAccount: "/serviceAccounts/{serviceAccount}",
    DeleteServiceAccount: "/serviceAccounts/{serviceAccount}",
    RotateServiceAccountSecret: "/serviceAccounts/{serviceAccount}:rotateSecret",
    ListAccessKeys: "/accessKeys",
    GetAccessKey: "/accessKeys/{key}",
    SearchAccessKeys: "/accessKeys:search",
    RevokeAccessKeySessions: "/accessKeys:revokeSessions",
    GetTemporaryAccount: "/temporaryAccounts/{temporaryAccount}",
    GetOidcRuntime: "/oidcRuntime",
    ListIdentityProviders: "/identityProviders",
    GetIdentityProvider: "/identityProviders/{provider}",
    CreateIdentityProvider: "/identityProviders",
    UpdateIdentityProvider: "/identityProviders/{provider}",
    DeleteIdentityProvider: "/identityProviders/{provider}",
    ValidateIdentityProvider: "/identityProviders:validate",
    RevokeIdentityProviderTokens: "/identityProviders/{provider}:revokeTokens",
    BatchReplacePolicyBindings: "/policyBindings:batchReplace",
    BatchDeleteUsers: "/users:batchDelete",
    BatchDeleteServiceAccounts: "/serviceAccounts:batchDelete",
    CreateKmsBackup: "/kmsBackups",
    CreateKmsRestore: "/kmsRestores",
    ValidateKmsRestore: "/kmsRestores:validate",
    AbortKmsRestore: "/kmsRestores/{restore}:abort",
    CreatePluginDelegation: "/pluginDelegations",
    GetPluginDelegation: "/pluginDelegations/{delegation}",
    RevokePluginDelegation: "/pluginDelegations/{delegation}:revoke",
    IssuePluginAttempt: "/pluginDelegations/{delegation}:issueAttempt",
    GetConfiguration: "/configuration",
    UpdateConfiguration: "/configuration",
    RestoreConfigRevision: "/configRevisions/{revision}:restore",
    PurgeConfigRevisions: "/configRevisions:purge",
    SetUserAccess: "/users/{user}:setAccess",
    CreateIamImport: "/iamImports",
    CreateInspectionArchive: "/inspectionArchives",
    PublishTlsCertificate: "/tlsCertificate:publish",
    CreatePluginRun: "/pluginDelegations/{delegation}/runs",
    ListPluginRuns: "/pluginDelegations/{delegation}/runs",
    GetPluginRun: "/pluginDelegations/{delegation}/runs/{run}",
    ListPluginRunEvents: "/pluginDelegations/{delegation}/runs/{run}/events",
    CancelPluginRun: "/pluginDelegations/{delegation}/runs/{run}:cancel",
    ReplayPluginRun: "/pluginDelegations/{delegation}/runs/{run}:replay",
    ListGroups: "/groups",
    CreateGroup: "/groups",
    GetGroup: "/groups/{group}",
    DeleteGroup: "/groups/{group}",
    AddGroupMembers: "/groups/{group}:addMembers",
    RemoveGroupMembers: "/groups/{group}:removeMembers",
    BatchModifyGroupMembers: "/groups:batchModifyMembers",
    EnableGroup: "/groups/{group}:enable",
    DisableGroup: "/groups/{group}:disable",
    ListPolicies: "/policies",
    CreatePolicy: "/policies",
    UpdatePolicy: "/policies/{policy}",
    DeletePolicy: "/policies/{policy}",
    SearchPolicyBindings: "/policyBindings:search",
    AttachPolicies: "/policyBindings:attach",
    DetachPolicies: "/policyBindings:detach",
    ReplacePolicyBindings: "/policyBindings:replace",
    ListExtensions: "/extensions",
    ListExtensionInstances: "/extensionInstances",
    ListPlugins: "/plugins",
    ListPluginInstances: "/pluginInstances",
    GetPluginInstance: "/pluginInstances/{instance}",
    CreatePluginInstance: "/pluginInstances",
    UpdatePluginInstance: "/pluginInstances/{instance}",
    DeletePluginInstance: "/pluginInstances/{instance}",
    ListAuditTargets: "/auditTargets",
    CreateAuditTarget: "/auditTargets",
    UpdateAuditTarget: "/auditTargets/{target}",
    DeleteAuditTarget: "/auditTargets/{target}",
    ListNotificationTargets: "/notificationTargets",
    CreateNotificationTarget: "/notificationTargets",
    UpdateNotificationTarget: "/notificationTargets/{target}",
    DeleteNotificationTarget: "/notificationTargets/{target}",
    ListTargetSubscriptions: "/notificationTargets/{target}/subscriptions",
    GetBucketNotifications: "/buckets/{bucket}/notifications",
    SaveBucketNotificationRule: "/buckets/{bucket}/notifications:saveRule",
    RemoveBucketNotificationRule: "/buckets/{bucket}/notifications:removeRule",
    GetBucketMigration: "/buckets/{bucket}/migration",
    UpdateBucketMigration: "/buckets/{bucket}/migration",
    ResetBucketMigration: "/buckets/{bucket}/migration:reset",
    GetBucketMigrationStatus: "/buckets/{bucket}/migrationStatus",
    GetBucketBackfill: "/buckets/{bucket}/backfill",
    StartBucketBackfill: "/buckets/{bucket}/backfill:start",
    CancelBucketBackfill: "/buckets/{bucket}/backfill:cancel",
    GetBucketReplication: "/buckets/{bucket}/replication",
    GetOperation: "/operations/{operation}",
    ListOperations: "/operations",
    ListOperationResults: "/operations/{operation}/results",
    CancelOperation: "/operations/{operation}:cancel",
    CreateUpload: "/uploads",
    GetUpload: "/uploads/{upload}",
    DeleteUpload: "/uploads/{upload}",
    WriteUpload: "/uploads/{upload}",
    CreateIamExport: "/iamExports",
    GetArtifact: "/artifacts/{artifact}",
    DownloadArtifact: "/artifacts/{artifact}",
    SaveBucketReplicationRule: "/buckets/{bucket}/replication:saveRule",
    RemoveBucketReplicationRule: "/buckets/{bucket}/replication:removeRule",
    ListReplicationTargets: "/buckets/{bucket}/replicationTargets",
    DeleteReplicationTarget: "/buckets/{bucket}/replicationTargets/{target}",
    CreateReplicationTarget: "/buckets/{bucket}/replicationTargets",
    UpdateReplicationTarget: "/buckets/{bucket}/replicationTargets/{target}",
    CreateSiteResync: "/siteResyncs",
    CancelSiteResync: "/siteResyncs/{resync}:cancel",
    AddReplicationSites: "/siteReplication:addSites",
    RemoveReplicationSites: "/siteReplication:removeSites",
    RepairSiteReplication: "/siteReplication:repair",
    UpdateSiteReplication: "/siteReplication",
    EditSiteReplicationState: "/siteReplication:editState",
    UpdateReplicationSite: "/replicationSites/{site}",
    RotateSiteServiceAccount: "/siteReplication:rotateServiceAccount",
    CreateReplicationDiff: "/replicationDiffs",
    RepairLegacyReplicaMetadata: "/legacyReplicaMetadata:repair",
    RepairReplicaMetadata: "/buckets/{bucket}:repairReplicaMetadata",
    RepairReplicaTags: "/buckets/{bucket}:repairReplicaTags",
    CreateBucketMetadataExport: "/bucketMetadataExports",
    CreateBucketMetadataImport: "/bucketMetadataImports",
    CreateTransitionJob: "/transitionJobs",
    CancelTransitionJob: "/transitionJobs/{job}:cancel",
    ListBatchJobs: "/batchJobs",
    CreateBatchJob: "/batchJobs",
    GetBatchJob: "/batchJobs/{job}",
    GetBatchJobStatus: "/batchJobs/{job}/status",
    CancelBatchJob: "/batchJobs/{job}:cancel",
    ReconcileTransitionState: "/transitionState:reconcile",
    ReconcileTransitionTransaction: "/transitionTransactions/{transaction}:reconcile",
    RetryTransitionRecovery: "/recoveryRecords/{record}:retryTransition",
    AbandonRemoteCleanup: "/recoveryRecords/{record}:abandonRemoteCleanup",
    GetBucketLifecycle: "/buckets/{bucket}/lifecycle",
    GetHourlyLifecycle: "/buckets/{bucket}/hourlyLifecycle",
    UpdateHourlyLifecycle: "/buckets/{bucket}/hourlyLifecycle",
    GetBucketUsage: "/buckets/{bucket}/usage",
    GetIntegrityReadiness: "/integrityReadiness",
    GetBucketIntegrityInventory: "/buckets/{bucket}/integrityInventory",
    GetIntegrityJob: "/buckets/{bucket}/integrityJobs/{job}",
    CreateIntegrityJob: "/buckets/{bucket}/integrityJobs",
    PauseIntegrityJob: "/buckets/{bucket}/integrityJobs/{job}:pause",
    ResumeIntegrityJob: "/buckets/{bucket}/integrityJobs/{job}:resume",
    CancelIntegrityJob: "/buckets/{bucket}/integrityJobs/{job}:cancel",
    GetBucketDurability: "/buckets/{bucket}/durability",
    UpdateBucketDurability: "/buckets/{bucket}/durability",
    ResetBucketDurability: "/buckets/{bucket}/durability:reset",
    GetBucketEtagConfig: "/buckets/{bucket}/etagConfig",
    UpdateBucketEtagConfig: "/buckets/{bucket}/etagConfig",
    ResetBucketEtagConfig: "/buckets/{bucket}/etagConfig:reset",
    SaveBucketLifecycleRule: "/buckets/{bucket}/lifecycle:saveRule",
    RemoveBucketLifecycleRule: "/buckets/{bucket}/lifecycle:removeRule",
    ListTiers: "/tiers",
    CreateTier: "/tiers",
    UpdateTier: "/tiers/{tier}",
    DeleteTier: "/tiers/{tier}",
    ClearTiers: "/tiers:clear",
    RetryTierCleanup: "/tiers/{tier}:retryCleanup",
    CancelTierMutation: "/tiers/{tier}/mutations/{mutation}:cancel",
    GetTierDeletionCheck: "/tiers/{tier}/deletionCheck",
    GetTierStats: "/tierStats",
    VerifyTier: "/tiers/{tier}:verify",
    GetLatestTierMutation: "/tiers/{tier}/latestMutation",
    GetTierMutation: "/tiers/{tier}/mutations/{mutation}",
    GetTransitionJob: "/transitionJobs/{job}",
    GetTransitionTransaction: "/transitionTransactions/{transaction}",
    GetTransitionState: "/transitionState",
    ListRecoveryRecords: "/recoveryRecords",
    GetRecoveryRecord: "/recoveryRecords/{record}",
    ExportRecoveryRecord: "/recoveryRecords/{record}:export",
    GetReplicationMetrics: "/replicationMetrics",
    ListReplicationFailures: "/replicationFailures",
    GetLegacyReplicaMetadata: "/legacyReplicaMetadata",
    GetPolicy: "/policies/{policy}",
    GetKvOverview: "/buckets/{bucket}/kvOverview",
    VerifyKvEntryRead: "/buckets/{bucket}/kvEntries:verifyRead",
    GetBucketQuotaStats: "/buckets/{bucket}/quotaStats",
    GetRuntimeCapabilities: "/runtimeCapabilities",
    GetReleaseInfo: "/releaseInfo",
    GetServerLicense: "/serverLicense",
    ImportServerLicense: "/serverLicense:import",
    GetCluster: "/cluster",
    GetClusterSnapshot: "/clusterSnapshot",
    GetStorage: "/storage",
    GetDataUsage: "/dataUsage",
    GetHealthReport: "/healthReport",
    ListBucketSummaries: "/bucketSummaries",
    DeleteBucket: "/buckets/{bucket}",
    ListObjectEntries: "/buckets/{bucket}/objectEntries",
    GetBucketSettings: "/buckets/{bucket}/settings",
    UpdateBucketSettings: "/buckets/{bucket}/settings",
    ClearBucketSetting: "/buckets/{bucket}/settings:clear",
    InspectObject: "/buckets/{bucket}/objects:inspect",
    ModifyObjectTags: "/buckets/{bucket}/objects:modifyTags",
    CreateObjectZipDownload: "/objectZipDownloads",
    CreateObjectDeletion: "/buckets/{bucket}/objectDeletions",
    CreateObjectTransfer: "/objectTransfers",
    SearchObjectVersions: "/buckets/{bucket}/objectVersions:search",
    CheckVectorKeys: "/vectorBuckets/{vectorBucket}/indexes/{index}/vectors:checkKeys",
    QueryVectorsByKey: "/vectorBuckets/{vectorBucket}/indexes/{index}/vectors:queryByKey",
  }
  for (const management of [origin, "https://management.example.test/proxy"]) {
    const api = new ApiClient(
      { fetch: async () => assert.fail("No request expected") },
      {
        baseUrl: `${management}/rustfs/admin/v5/`,
      },
    )
    for (const name of Object.keys(adminV5) as Array<keyof typeof adminV5>) {
      const { method, path } = adminV5[name]
      if (
        name === "RegisterSiteAdminEndpoint" ||
        name === "UpdateConfigurationDirectives" ||
        name === "UpdateScannerConfig"
      ) {
        assert.equal(method, "PUT")
        assert.equal(api.resolveUrl(path), `${management}/rustfs/admin/v5${routes[name]}`)
        continue
      }
      if (name === "WriteUpload" || name === "DownloadArtifact") {
        assert.equal(method, name === "WriteUpload" ? "PUT" : "GET")
        assert.equal(api.resolveUrl(path), `${management}/rustfs/admin/media/v5${routes[name]}`)
        continue
      }
      if (
        name === "DeleteReplicationTarget" ||
        name === "DeleteUpload" ||
        name === "DeleteBucket" ||
        name === "DeleteGroup" ||
        name === "DeletePolicy" ||
        name === "DeletePluginInstance" ||
        name === "DeleteUser" ||
        name === "DeleteServiceAccount" ||
        name === "DeleteIdentityProvider" ||
        name === "DeleteAuditTarget" ||
        name === "DeleteNotificationTarget" ||
        name === "DeleteTier"
      ) {
        assert.equal(method, "DELETE")
        assert.equal(api.resolveUrl(path), `${management}/rustfs/admin/v5${routes[name]}`)
        continue
      }
      if (
        [
          "UpdateBucketQuota",
          "UpdateBucketSettings",
          "UpdateBucketMigration",
          "UpdateBucketDurability",
          "UpdateBucketEtagConfig",
          "UpdateHourlyLifecycle",
          "UpdateTier",
          "UpdateKmsConfig",
          "UpdateKmsKey",
          "UpdateServiceAccount",
          "UpdateIdentityProvider",
          "UpdateConfiguration",
          "UpdatePolicy",
          "UpdatePluginInstance",
          "UpdateAuditTarget",
          "UpdateNotificationTarget",
          "UpdateStorageUnits",
          "UpdateModuleSwitches",
          "UpdateConfigSection",
          "UpdateReplicationSite",
          "UpdateReplicationTarget",
          "UpdateSiteReplication",
        ].includes(name)
      ) {
        assert.equal(method, "PATCH")
        assert.equal(api.resolveUrl(path), `${management}/rustfs/admin/v5${routes[name]}`)
        continue
      }
      assert.equal(
        method,
        [
          "InspectObject",
          "ModifyObjectTags",
          "CreateObjectZipDownload",
          "CreateObjectDeletion",
          "CreateObjectTransfer",
          "CheckBucketQuota",
          "MigrateQuotaProtocol",
          "CreateIntegrityJob",
          "CreateIntegrityJobFromManifest",
          "PauseIntegrityJob",
          "ResumeIntegrityJob",
          "CancelIntegrityJob",
          "VerifyTier",
          "CreateTier",
          "ConfigureKms",
          "ReconfigureKms",
          "StartKms",
          "StopKms",
          "ReloadKms",
          "ClearKmsCache",
          "DestroyKmsKey",
          "GenerateDataKey",
          "RekeyKms",
          "CreateIdentityProvider",
          "ValidateIdentityProvider",
          "RevokeIdentityProviderTokens",
          "BatchReplacePolicyBindings",
          "BatchDeleteUsers",
          "BatchDeleteServiceAccounts",
          "CreateKmsBackup",
          "CreateKmsLocalBackup",
          "ValidateKmsLocalRestore",
          "CreateKmsLocalRestore",
          "AbortKmsLocalRestore",
          "CreateKmsRestore",
          "ValidateKmsRestore",
          "AbortKmsRestore",
          "CreatePluginDelegation",
          "RevokePluginDelegation",
          "IssuePluginAttempt",
          "RestoreConfigRevision",
          "PurgeConfigRevisions",
          "SetUserAccess",
          "CreateIamImport",
          "CreateInspectionArchive",
          "PublishTlsCertificate",
          "CreatePluginRun",
          "CancelPluginRun",
          "ReplayPluginRun",
          "CreateServiceAccount",
          "IssueServiceAccount",
          "RotateServiceAccountSecret",
          "CreateKmsKey",
          "AddKmsKeyTags",
          "RemoveKmsKeyTags",
          "EnableKmsKey",
          "DisableKmsKey",
          "ScheduleKmsKeyDeletion",
          "CancelKmsKeyDeletion",
          "RotateKmsKey",
          "ClearTiers",
          "RetryTierCleanup",
          "CancelTierMutation",
          "ExportRecoveryRecord",
          "CreateReplicationTarget",
          "CreateSiteResync",
          "CancelSiteResync",
          "AddReplicationSites",
          "RemoveReplicationSites",
          "RepairSiteReplication",
          "EditSiteReplicationState",
          "RotateSiteServiceAccount",
          "CreateReplicationDiff",
          "RepairLegacyReplicaMetadata",
          "RepairReplicaMetadata",
          "RepairReplicaTags",
          "CreateBucketMetadataExport",
          "CreateBucketMetadataImport",
          "CreateTransitionJob",
          "CancelTransitionJob",
          "CreateBatchJob",
          "CancelBatchJob",
          "ReconcileTransitionState",
          "ReconcileTransitionTransaction",
          "RetryTransitionRecovery",
          "AbandonRemoteCleanup",
          "TestSiteNetwork",
          "RecoverOrphanedBucket",
          "ResetBucketMigration",
          "ResetBucketDurability",
          "ResetBucketEtagConfig",
          "StartBucketBackfill",
          "SearchObjectVersions",
          "SearchAccessKeys",
          "RevokeAccessKeySessions",
          "SearchPolicyBindings",
          "AttachPolicies",
          "DetachPolicies",
          "ReplacePolicyBindings",
          "CreatePluginInstance",
          "CreateAuditTarget",
          "CreateNotificationTarget",
          "CreateUser",
          "ResetUserSecret",
          "ResetUserMfa",
          "ResetConfigSection",
          "EnableUser",
          "DisableUser",
          "SaveBucketLifecycleRule",
          "RemoveBucketLifecycleRule",
          "SaveBucketNotificationRule",
          "RemoveBucketNotificationRule",
          "RemoveBucketReplicationRule",
          "SaveBucketReplicationRule",
          "CancelBucketBackfill",
          "CancelOperation",
          "CreateUpload",
          "ImportServerLicense",
          "CreateIamExport",
          "CreateGroup",
          "CreatePolicy",
          "AddGroupMembers",
          "RemoveGroupMembers",
          "BatchModifyGroupMembers",
          "EnableGroup",
          "DisableGroup",
          "ClearBucketQuota",
          "ProvisionBucket",
          "ResumeBucketProvisioning",
          "ClearBucketSetting",
          "ChangeAccountPassword",
          "EnrollAccountMfa",
          "ActivateAccountMfa",
          "DisableAccountMfa",
          "RegenerateMfaRecoveryCodes",
          "BeginMfaChallenge",
          "CheckPoolConfig",
          "EnterPoolMaintenance",
          "ExitPoolMaintenance",
          "PreflightPoolReload",
          "ReloadPools",
          "RestartNode",
          "StopNode",
          "FreezeNode",
          "UnfreezeNode",
          "FlushObjectDataCache",
          "CreateSpeedTest",
          "ForceUnlock",
          "RefreshHealResponsibility",
          "RecheckHealResponsibility",
          "AcceptHealUnverifiedRisk",
          "RefreshNodeHealResponsibility",
          "RecheckNodeHealResponsibility",
          "AcceptNodeHealUnverifiedRisk",
          "ResetScannerCycle",
          "ResetScannerUsage",
          "CreateDecommission",
          "CancelDecommission",
          "ClearDecommission",
          "StartRebalance",
          "CreateDiagnosticReport",
          "CreateProfile",
          "StopProfile",
          "CreateHealJob",
          "CancelHealJob",
          "DiscardDeleteResidue",
          "CheckAccountPermissions",
          "CheckVectorKeys",
          "QueryVectorsByKey",
          "VerifyKvEntryRead",
        ].includes(name)
          ? "POST"
          : "GET",
      )
      assert.equal(api.resolveUrl(path), `${management}/rustfs/admin/v5${routes[name]}`)
    }
  }
  assert.deepEqual(Object.keys(adminV5).sort(), Object.keys(routes).sort())
  const invalid = new ApiClient(
    { fetch: async () => assert.fail("No request expected") },
    {
      baseUrl: `${origin}/rustfs/s3/`,
    },
  )
  assert.throws(() => invalid.resolveUrl(adminV5.WriteUpload.path), /Invalid management endpoint/)
  assert.throws(() => invalid.resolveUrl(adminV5.DownloadArtifact.path), /Invalid management endpoint/)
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

test("an unavailable method or unsupported full view fails closed before any business request", async () => {
  for (const partial of [
    { ...capabilities, methods: ["GetApiCapabilities"] },
    { ...capabilities, supportedViews: [{ method: "GetBucketQuota", views: ["CONFIG"] }] },
  ]) {
    const { client, requests } = fixture([Response.json(partial), Response.json(legacy)])
    await assert.rejects(client.getBucketQuota("photos"))
    assert.deepEqual(requests, [probe])
  }
})

const oldDiscoveryXml =
  '<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>NotImplemented</Code><Message>Not implemented</Message></Error>'

function oldDiscoveryResponse(body = oldDiscoveryXml, status = 501) {
  return new Response(body, { status, headers: { "Content-Type": "application/xml" } })
}

function signedQuotaClient(signal = new AbortController().signal) {
  const signer = new AwsClient({
    accessKeyId: "test",
    secretAccessKey: "secret",
    sessionToken: "temporary",
    region: "us-east-1",
    service: "s3",
  })
  return createAdminClient(new ApiClient(signer, { baseUrl, management: true }), signer, {
    methods: quotaEditMethods,
    accessKeyId: signer.accessKeyId,
    signal,
    errorHandler: new ApiErrorHandler(),
  })
}

test("a signed discovery failure cannot enable an older protocol", async (t) => {
  const requests: Request[] = []
  let response = oldDiscoveryResponse()
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    if (request.url === probe) return response
    assert.equal(request.url, legacyQuota)
    return Response.json(legacy)
  })
  const client = signedQuotaClient()
  await assert.rejects(client.getBucketQuota("photos"), { status: 501 })
  assert.deepEqual(
    requests.map((request) => request.url),
    [probe],
  )
  for (const request of requests) {
    assert.equal(request.method, "GET")
    assert.equal(request.redirect, "error")
    assert.match(request.headers.get("Authorization") ?? "", /^AWS4-HMAC-SHA256 /)
    assert.equal(request.headers.get("X-Amz-Security-Token"), "temporary")
  }

  for (response of [
    oldDiscoveryResponse("<html><Error><Code>NotImplemented</Code></Error></html>"),
    oldDiscoveryResponse("<Error><Code>AccessDenied</Code></Error>"),
    oldDiscoveryResponse("<Error><Code>NotImplemented</Code>"),
    oldDiscoveryResponse("<Error><Code>NotImplemented</Code><Code>AccessDenied</Code></Error>"),
    oldDiscoveryResponse(oldDiscoveryXml, 403),
    oldDiscoveryResponse(oldDiscoveryXml, 404),
    oldDiscoveryResponse(oldDiscoveryXml, 503),
    Object.defineProperty(oldDiscoveryResponse(), "url", { value: probe.replace(":9043", ":9000") }),
    Object.defineProperty(oldDiscoveryResponse(), "redirected", { value: true }),
  ]) {
    requests.length = 0
    await assert.rejects(signedQuotaClient().getBucketQuota("photos"), { status: response.status })
    assert.deepEqual(
      requests.map((request) => request.url),
      [probe],
    )
  }

  requests.length = 0
  response = oldDiscoveryResponse()
  const session = new AbortController()
  session.abort()
  await assert.rejects(signedQuotaClient(session.signal).getBucketQuota("photos"), { name: "AbortError" })
  assert.deepEqual(
    requests.map((request) => request.url),
    [],
  )
})

test("a legacy-looking XML error on a business request cannot switch versions or repeat a write", async (t) => {
  const requests: string[] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request.url)
    return request.url === probe ? Response.json(quotaEditCapabilities) : oldDiscoveryResponse()
  })
  const client = signedQuotaClient()
  await assert.rejects(client.getBucketQuota("photos"), { status: 501 })
  await assert.rejects(client.saveBucketQuota("photos", measured.etag, 4096n), { status: 501 })
  assert.deepEqual(requests, [probe, quota, quota + "?updateMask=limitBytes"])
})

test("an indeterminate probe never opts into either protocol", async () => {
  for (const response of [
    new Response("<html>Proxy login</html>"),
    new Response(null, { status: 404 }),
    new Response(null, { status: 426 }),
    new Response("<html>NotImplemented</html>", { status: 501 }),
    oldDiscoveryResponse(), // Unsigned transport, even when the XML matches.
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
  await assert.rejects(client.getBucketQuota("photos"))
  assert.deepEqual(requests, [probe, probe, quota, probe])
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
    "https://user@admin.test/rustfs/admin/v5",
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
  const payloads = [
    { ...detailCapabilities, methods: Object.keys(adminV5), features: ["OBJECT_MANAGEMENT_V2/ListObjectEntries"] },
    measured,
    units,
    moduleSwitches,
    groupDetail,
    policyDetail,
    userDetail,
    { identityProviders: [oidcProvider] },
    oidcProvider,
    auditPage,
    notificationPage,
    runtime,
    release,
    { ...overview, sampleState: "PERMISSION_DENIED" },
    summaryBody,
    directoryBody,
  ]
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    return Response.json(payloads.shift())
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
    methods: Object.keys(adminV5).join(","),
    signal: new AbortController().signal,
    errorHandler: new ApiErrorHandler(),
  })
  await client.getBucketQuota("photos")
  await client.getStorageUnits()
  await client.getModuleSwitches()
  await client.getGroupForView(directoryName)
  await client.getPolicyForView(directoryName)
  await client.getUserForView(directoryName)
  await client.listIdentityProviders({ pageSize: 50, providerType: "OIDC" })
  await client.getIdentityProvider(oidcId)
  await client.listAuditTargets({ pageSize: 50, search: "web +%" })
  await client.listNotificationTargets({ pageSize: 50, pageToken: "opaque +%/" })
  await client.getRuntimeCapabilities()
  await client.getReleaseInfo()
  await client.getKvOverview("photos", true)
  await client.listBucketSummaries({ ...listing, search: "red fox" })
  const read = await client.selectObjectEntries()
  assert.ok(read)
  await read({ ...directory, search: undefined })
  assert.deepEqual(
    requests.map((request) => request.url),
    [
      probe,
      quota,
      unitsUrl,
      modulesUrl,
      groupDetailUrl,
      policyDetailUrl,
      userDetailUrl,
      directoryBase + "identityProviders?pageSize=50&providerType=OIDC",
      directoryBase + "identityProviders/" + encodeURIComponent(oidcId),
      directoryBase + "auditTargets?pageSize=50&filter=name%20%3A%20%22web%20%2B%25%22&includeModuleState=true",
      directoryBase + "notificationTargets?pageSize=50&pageToken=opaque%20%2B%25%2F&includeModuleState=true",
      runtimeUrl,
      releaseUrl,
      sampleUrl,
      origin + "/rustfs/admin/v5/bucketSummaries?pageSize=50&filter=bucket%20%3A%20%22red%20fox%22",
      origin +
        "/rustfs/admin/buckets/photos/objectEntries?pageSize=100&prefix=%E7%9B%AE%E5%BD%95%20%2B%25%2F&delimiter=%2F&includeActions=true&deletedView=HIDE",
    ],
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
      headers: {
        Accept: "application/json",
        ...(request.url.includes("objectEntries") && { "X-RustFS-Admin-Contract": "distributed-v2" }),
      },
    })
    assert.equal(request.headers.get("Authorization"), await upstream.authHeader())
  }
})

const directoryBase = origin + "/rustfs/admin/v5/"
const creationOffer = { ...capabilities, methods: ["CreateGroup"] }

test("CreateGroup sends one signed JSON write with literal member IDs and no readback", async () => {
  for (const members of [[], ["first+人", "name%2F"]]) {
    const group = "team+%2F#?组"
    const { client, requests, options } = fixture(
      [Response.json(creationOffer), Response.json({ name: "groups/" + group, status: "ENABLED" })],
      "auto",
      baseUrl,
      "CreateGroup",
    )
    const creation = await client.prepareGroupCreation()
    assert.equal(creation.createOnly, true)
    await creation.submit(group, members)
    assert.deepEqual(requests, [probe, directoryBase + "groups?groupId=" + encodeURIComponent(group)])
    const init = options[1]
    assert.equal(init?.method, "POST")
    assert.equal(init?.redirect, "error")
    const body = String(init?.body)
    assert.deepEqual(JSON.parse(body), members.length ? { members: members.map((name) => "users/" + name) } : {})
    assert.equal(
      new Headers(init?.headers).get("X-Amz-Content-Sha256"),
      createHash("sha256").update(body).digest("hex"),
    )
  }
})

test("group creation fails without a create method", async () => {
  for (const [mode, methods, discovery] of [
    ["legacy", "CreateGroup", undefined],
    ["auto", "GetBucketQuota", creationOffer],
    ["auto", "CreateGroup", capabilities],
  ] as const) {
    const { client, requests } = fixture(
      [...(discovery ? [Response.json(discovery)] : []), new Response(null, { status: 204 })],
      mode,
      baseUrl,
      methods,
    )
    await assert.rejects(client.prepareGroupCreation())
    assert.deepEqual(requests, discovery ? [probe] : [])
  }
})

test("CreateGroup never retries a write or merges members after a failure", async () => {
  for (const response of [
    ...[403, 409, 503].map((status) => Response.json({ error: { message: "denied" } }, { status })),
    Response.json({ name: "groups/other", status: "ENABLED" }),
    Response.json({ name: "groups/team", status: "DISABLED" }),
    new Response("not JSON"),
  ]) {
    const { client, requests } = fixture([Response.json(creationOffer), response], "auto", baseUrl, "CreateGroup")
    const creation = await client.prepareGroupCreation()
    await assert.rejects(creation.submit("team", ["alice"]))
    assert.deepEqual(requests, [probe, directoryBase + "groups?groupId=team"])
  }
})

test("CreateGroup rejects invalid IDs, oversized requests, failed discovery and a closed session before writing", async () => {
  const { client, session, requests } = fixture([Response.json(creationOffer)], "auto", baseUrl, "CreateGroup")
  const creation = await client.prepareGroupCreation()
  for (const name of ["", "a b", "..", "a/b", "\ud800", "组".repeat(84)]) {
    await assert.rejects(creation.submit(name, []))
  }
  for (const members of [["a/b"], ["\ud800"], ["a".repeat(256)], Array(4200).fill("a".repeat(250))]) {
    await assert.rejects(creation.submit("team", members))
  }
  session.abort()
  await assert.rejects(creation.submit("team", []))
  assert.deepEqual(requests, [probe])
  const failed = fixture([new Response(null, { status: 503 })], "auto", baseUrl, "CreateGroup")
  await assert.rejects(failed.client.prepareGroupCreation())
  assert.deepEqual(failed.requests, [probe])
})

const directoryName = "Team +%2F#?中文"
const directoryMethods = "ListUsers,ListGroups,ListPolicies,GetGroup,GetPolicy"
const directoryCapabilities = { ...capabilities, methods: directoryMethods.split(",") }
const groupDetailUrl = directoryBase + "groups/" + encodeURIComponent(directoryName)
const policyDetailUrl = directoryBase + "policies/" + encodeURIComponent(directoryName)
const groupDetail = {
  name: "groups/" + directoryName,
  status: "DISABLED",
  members: ["users/alice"],
  memberCount: "1",
  policies: ["policies/a,b", "policies/" + directoryName],
}
const policyDetail = {
  name: "policies/" + directoryName,
  builtIn: true,
  document: {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow", Action: "s3:GetObject", Resource: "arn:aws:s3:::reports/*" }],
  },
}
const userSummary = { name: "users/alice", accessKey: "alice", status: "ENABLED" }

const groupMethods = "GetGroup,AddGroupMembers,RemoveGroupMembers,EnableGroup,DisableGroup"
const groupOffer = { ...capabilities, methods: groupMethods.split(",") }
const revision = '"group+revision/1"'

test("each group change binds one signed POST to the observed ID and revision", async () => {
  for (const [verb, before, after, members] of [
    ["enable", "DISABLED", "ENABLED", undefined],
    ["disable", "ENABLED", "DISABLED", undefined],
    ["addMembers", "DISABLED", "DISABLED", ["one+人", "two%2F"]],
    ["removeMembers", "DISABLED", "DISABLED", ["alice"]],
  ] as const) {
    const { client, requests, options } = fixture(
      [
        Response.json(groupOffer),
        Response.json({ ...groupDetail, etag: revision, status: before }),
        Response.json({ name: groupDetail.name, status: after }),
      ],
      "auto",
      baseUrl,
      groupMethods,
    )
    const snapshot = await client.getGroupForEdit(directoryName)
    assert.ok(snapshot)
    assert.equal(snapshot.group.status, before.toLowerCase())
    assert.deepEqual(snapshot.group.members, ["alice"])
    const { editor } = snapshot
    assert.ok(editor.canToggle && editor.canAdd && editor.canRemove)
    if (members) {
      await editor.changeMembers(
        verb === "addMembers" ? [...members] : [],
        verb === "removeMembers" ? [...members] : [],
      )
    } else {
      await editor.toggleStatus()
    }
    await assert.rejects(editor.toggleStatus(), /unavailable/)
    assert.deepEqual(requests, [probe, groupDetailUrl, groupDetailUrl + ":" + verb])
    assert.equal(options[2]?.method, "POST")
    assert.equal(options[2]?.redirect, "error")
    const body = String(options[2]?.body)
    assert.deepEqual(JSON.parse(body), {
      etag: revision,
      ...(members && { members: members.map((name) => "users/" + name) }),
    })
    assert.equal(
      new Headers(options[2]?.headers).get("X-Amz-Content-Sha256"),
      createHash("sha256").update(body).digest("hex"),
    )
  }
})

const batchMethods = groupMethods + ",BatchModifyGroupMembers,GetOperation"
const batchOffer = { ...capabilities, methods: batchMethods.split(",") }
const batchUrl = directoryBase + "groups:batchModifyMembers"
const batchName = "operations/batch-modify-group-members-60f69ed1-734c-43b2-9e8c-684a21296d2f"
const pendingBatch = {
  name: batchName,
  done: false,
  metadata: {
    target: "groups",
    state: "RUNNING",
    totalCount: 1,
    succeededCount: 0,
    failedRequests: {},
    cancelable: false,
    resultsAvailable: false,
  },
}
const doneBatch = {
  ...pendingBatch,
  done: true,
  response: {},
  metadata: { ...pendingBatch.metadata, state: "SUCCEEDED", succeededCount: 1 },
}

function batchFixture(...responses: Response[]) {
  return fixture(
    [Response.json(batchOffer), Response.json({ ...groupDetail, etag: revision }), ...responses],
    "auto",
    baseUrl,
    batchMethods,
  )
}

test("mixed edits sign the displayed group and read the issued operation without replay after a failed lookup", async () => {
  const { client, requests, options } = batchFixture(
    Response.json(pendingBatch),
    new Response(null, { status: 503 }),
    Response.json(pendingBatch),
    Response.json(doneBatch),
  )
  const current = await client.getGroupForEdit(directoryName)
  assert.ok(current?.editor.batchModifyMembers)
  const op = await current.editor.batchModifyMembers(["new+人", "two%2F"], ["alice"])
  assert.equal(op.name, batchName)
  await assert.rejects(op.check())
  await assert.rejects(current.editor.changeMembers(["carol"], []))
  assert.deepEqual(await op.check(), { done: false })
  assert.deepEqual(await op.check(), { done: true })
  assert.deepEqual(requests, [probe, groupDetailUrl, batchUrl, ...Array(3).fill(directoryBase + batchName)])
  assert.deepEqual(
    options.slice(2).map((init) => init?.method),
    ["POST", "GET", "GET", "GET"],
  )
  const body = String(options[2]?.body)
  const { requestId, ...input } = JSON.parse(body)
  assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.deepEqual(input, {
    requests: [
      { name: groupDetail.name, etag: revision, add: ["users/new+人", "users/two%2F"], remove: ["users/alice"] },
    ],
  })
  assert.equal(
    new Headers(options[2]?.headers).get("X-Amz-Content-Sha256"),
    createHash("sha256").update(body).digest("hex"),
  )
})

test("mixed edits require both negotiated methods at open and submit", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  for (const missing of ["BatchModifyGroupMembers", "GetOperation"]) {
    const limited = { ...batchOffer, methods: batchOffer.methods.filter((method) => method !== missing) }
    for (const [methods, offer] of [
      [batchMethods, limited],
      [limited.methods.join(","), batchOffer],
    ] as const) {
      const { client, requests } = fixture(
        [Response.json(offer), Response.json({ ...groupDetail, etag: revision })],
        "auto",
        baseUrl,
        methods,
      )
      const current = await client.getGroupForEdit(directoryName)
      assert.ok(current)
      assert.equal(current.editor.batchModifyMembers, undefined)
      assert.deepEqual(requests, [probe, groupDetailUrl])
    }
    const { client, requests } = batchFixture(Response.json(limited))
    const current = await client.getGroupForEdit(directoryName)
    assert.ok(current?.editor.batchModifyMembers)
    now += 60_001
    await assert.rejects(current.editor.batchModifyMembers(["bob"], ["alice"]), /unavailable/)
    assert.deepEqual(requests, [probe, groupDetailUrl, probe])
  }
})

test("batch membership changes reject duplicates, overlapping or invalid users and enforce the combined limit", async () => {
  const { client, requests } = batchFixture(Response.json(doneBatch))
  const change = (await client.getGroupForEdit(directoryName))?.editor.batchModifyMembers
  assert.ok(change)
  const users = Array.from({ length: 100 }, (_, index) => "user-" + index)
  for (const [add, remove] of [
    [[], ["alice"]],
    [["bob"], []],
    [["bob"], ["bob"]],
    [["bob", "bob"], ["alice"]],
    [["../bob"], ["alice"]],
    [users, ["alice"]],
  ])
    await assert.rejects(change(add, remove))
  const operation = await change(users.slice(1), ["alice"])
  assert.deepEqual(await operation.check(), { done: true })
  await assert.rejects(change(["new"], ["alice"]))
  assert.deepEqual(requests, [probe, groupDetailUrl, batchUrl])
})

test("a lost membership POST receipt is uncertain, but an explicit rejection stays a rejection", async () => {
  for (const failure of [
    new TypeError("Failed to fetch"),
    new DOMException("timeout", "TimeoutError"),
    new Response(null, { status: 403 }),
  ]) {
    const responses: (Response | Promise<Response>)[] = [
      Response.json(batchOffer),
      Response.json({ ...groupDetail, etag: revision }),
    ]
    const { client, requests } = fixture(responses, "auto", baseUrl, batchMethods)
    const change = (await client.getGroupForEdit(directoryName))?.editor.batchModifyMembers
    assert.ok(change)
    responses.push(failure instanceof Response ? failure : Promise.reject(failure))
    await assert.rejects(
      change(["bob"], ["alice"]),
      failure instanceof Response ? { status: 403, reason: undefined } : { reason: "GROUP_CHANGE_UNCONFIRMED" },
    )
    await assert.rejects(change(["bob"], ["alice"]), /unavailable/)
    assert.deepEqual(requests, [probe, groupDetailUrl, batchUrl])
  }
})

test("a failed or unbound batch submission cannot be replayed against the same group revision", async () => {
  for (const reply of [
    new Response(null, { status: 503 }),
    Response.json({ ...pendingBatch, name: batchName.replace("batch-modify-group-members", "save-replication-rule") }),
  ]) {
    const { client, requests } = batchFixture(reply)
    const change = (await client.getGroupForEdit(directoryName))?.editor.batchModifyMembers
    assert.ok(change)
    const writes = await Promise.allSettled([change(["bob"], ["alice"]), change(["bob"], ["alice"])])
    assert.deepEqual(
      writes.map(({ status }) => status),
      ["rejected", "rejected"],
    )
    assert.deepEqual(requests, [probe, groupDetailUrl, batchUrl])
  }
})

test("a group operation must confirm exactly one success and report errors for the requested group", async () => {
  const error = { code: 10, message: "Group changed", details: [] }
  const { client, requests } = batchFixture(
    Response.json(pendingBatch),
    Response.json({ ...doneBatch, name: batchName.replace("60f69ed1", "60f69ed2") }),
    Response.json({ ...doneBatch, metadata: { ...doneBatch.metadata, target: "buckets/photos/replication" } }),
    Response.json({ ...doneBatch, metadata: { ...doneBatch.metadata, totalCount: 2 } }),
    Response.json({ ...doneBatch, metadata: { ...doneBatch.metadata, succeededCount: 0 } }),
    Response.json({ ...doneBatch, response: { ruleId: "other" } }),
    Response.json({ ...doneBatch, response: undefined }),
    Response.json({ ...doneBatch, metadata: { ...doneBatch.metadata, failedRequests: { 0: error } } }),
    Response.json({ ...pendingBatch, done: true, metadata: { ...pendingBatch.metadata, state: "FAILED" }, error }),
  )
  const change = (await client.getGroupForEdit(directoryName))?.editor.batchModifyMembers
  assert.ok(change)
  const op = await change(["bob"], ["alice"])
  for (let i = 0; i < 6; i++) await assert.rejects(op.check(), /Invalid group operation/)
  for (let i = 0; i < 2; i++) assert.equal((await op.check()).error?.message, "Group changed")
  assert.deepEqual(requests, [probe, groupDetailUrl, batchUrl, ...Array(8).fill(directoryBase + batchName)])
})

test("only group operation conflicts and permission denials carry the corresponding edit status", async () => {
  for (const [code, status, reason] of [
    [10, 409, "ETAG_MISMATCH"],
    [7, 403, undefined],
    [2, undefined, undefined],
  ] as const) {
    const error = { code, message: "Operation failed", details: [] }
    const { client, requests } = batchFixture(
      Response.json(pendingBatch),
      Response.json({
        ...pendingBatch,
        done: true,
        metadata: { ...pendingBatch.metadata, state: "FAILED", failedRequests: code === 10 ? { 0: error } : {} },
        error: code === 10 ? undefined : error,
      }),
    )
    const change = (await client.getGroupForEdit(directoryName))?.editor.batchModifyMembers
    assert.ok(change)
    const op = await change(["bob"], ["alice"])
    const result = await op.check()
    assert.ok(result.done && result.error)
    assert.equal(result.error.message, error.message)
    assert.equal(Reflect.get(result.error, "status"), status)
    assert.equal(Reflect.get(result.error, "reason"), reason)
    await assert.rejects(change(["bob"], ["alice"]), /unavailable/)
    assert.deepEqual(requests, [probe, groupDetailUrl, batchUrl, directoryBase + batchName])
  }
})

test("group editing selects the legacy adapter only before a conditional read", async () => {
  for (const [mode, configured, methods] of [
    ["legacy", groupMethods, groupOffer.methods],
    ["auto", "GetGroup", groupOffer.methods],
    ["auto", "EnableGroup", groupOffer.methods],
    ["auto", groupMethods, ["GetGroup"]],
    ["auto", groupMethods, ["EnableGroup"]],
  ] as const) {
    const { client, requests } = fixture([Response.json({ ...capabilities, methods })], mode, baseUrl, configured)
    assert.equal(await client.getGroupForEdit(directoryName), undefined)
    await assert.rejects(client.getGroupForEdit(directoryName, true), /unavailable/)
    assert.deepEqual(requests, mode === "legacy" ? [] : [probe])
  }
  for (const bad of [
    groupDetail,
    { ...groupDetail, etag: "weak" },
    { ...groupDetail, etag: revision, memberCount: "2" },
  ]) {
    const { client, requests } = fixture([Response.json(groupOffer), Response.json(bad)], "auto", baseUrl, groupMethods)
    await assert.rejects(client.getGroupForEdit(directoryName))
    assert.deepEqual(requests, [probe, groupDetailUrl])
  }
})

test("group edit methods are independent and reject mixed, empty and oversized deltas before sending", async () => {
  const id = "组".repeat(85)
  const { client, requests, session } = fixture(
    [
      Response.json({ ...capabilities, methods: ["GetGroup", "AddGroupMembers", "DisableGroup"] }),
      Response.json({ ...groupDetail, name: "groups/" + id, etag: revision }),
    ],
    "auto",
    baseUrl,
    groupMethods,
  )
  await assert.rejects(client.getGroupForView(id + "x"))
  await assert.rejects(client.getGroupForEdit(id + "x"))
  const snapshot = await client.getGroupForEdit(id)
  assert.ok(snapshot)
  const { editor } = snapshot
  assert.ok(editor.canAdd && !editor.canRemove && !editor.canToggle)
  await assert.rejects(editor.toggleStatus())
  await assert.rejects(editor.changeMembers([], ["alice"]))
  await assert.rejects(editor.changeMembers(["bob"], ["alice"]))
  await assert.rejects(editor.changeMembers([], []))
  for (const invalid of [["a/b"], ["\ud800"], [id + "x"], Array(4200).fill("a".repeat(250))])
    await assert.rejects(editor.changeMembers(invalid, []))
  session.abort()
  await assert.rejects(editor.changeMembers(["bob"], []), { name: "AbortError" })
  assert.deepEqual(requests, [probe, directoryBase + "groups/" + encodeURIComponent(id)])
})

test("conditional editing never downgrades or silently refreshes a revision after conflict or an uncertain write", async () => {
  for (const result of [
    new Response(null, { status: 403 }),
    new Response(null, { status: 409 }),
    new Response(null, { status: 503 }),
    Response.json({ name: "groups/wrong", status: "ENABLED" }),
    Response.json({ name: groupDetail.name, status: "DISABLED" }),
    new Response("bad", { headers: { "Content-Type": "application/json" } }),
  ]) {
    const { client, requests } = fixture(
      [Response.json(groupOffer), Response.json({ ...groupDetail, etag: revision }), result],
      "auto",
      baseUrl,
      groupMethods,
    )
    const snapshot = await client.getGroupForEdit(directoryName)
    assert.ok(snapshot)
    await assert.rejects(snapshot.editor.toggleStatus())
    await assert.rejects(snapshot.editor.changeMembers(["bob"], []))
    assert.deepEqual(requests, [probe, groupDetailUrl, groupDetailUrl + ":enable"])
  }
})

test("the same group revision cannot drive concurrent writes or survive withdrawn capabilities", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  for (const revoked of [false, true]) {
    const { client, requests } = fixture(
      [
        Response.json(groupOffer),
        Response.json({ ...groupDetail, etag: revision }),
        revoked
          ? Response.json({ ...capabilities, methods: ["GetGroup"] })
          : Response.json({ name: groupDetail.name, status: "ENABLED" }),
      ],
      "auto",
      baseUrl,
      groupMethods,
    )
    const snapshot = await client.getGroupForEdit(directoryName)
    assert.ok(snapshot)
    if (revoked) now += 61_000
    const result = await Promise.allSettled([snapshot.editor.toggleStatus(), snapshot.editor.toggleStatus()])
    assert.equal(result.filter((item) => item.status === "fulfilled").length, revoked ? 0 : 1)
    assert.deepEqual(requests, [probe, groupDetailUrl, revoked ? probe : groupDetailUrl + ":enable"])
  }
})

test("IAM pages never list an entire directory when a method is unavailable", async () => {
  for (const [mode, methods, advertised] of [
    ["legacy", directoryMethods, directoryCapabilities],
    ["auto", "GetBucketQuota", directoryCapabilities],
    ["auto", directoryMethods, capabilities],
  ] as const) {
    const { client, requests } = fixture(mode === "auto" ? [Response.json(advertised)] : [], mode, baseUrl, methods)
    const query = { pageSize: 50, search: "sales" }
    await assert.rejects(client.listUsers(query))
    await assert.rejects(client.listGroups(query))
    await assert.rejects(client.listPolicies(query))
    assert.equal(await client.getGroupForView(directoryName), undefined)
    assert.equal(await client.getPolicyForView(directoryName), undefined)
    assert.deepEqual(requests, mode === "auto" ? [probe] : [])
  }
})

test("IAM lists page by opaque cursor, filter by literal name and never expand a list row", async () => {
  const pageToken = "opaque+/=&% 中"
  const { client, requests } = fixture(
    [
      Response.json(directoryCapabilities),
      Response.json({ users: [userSummary], nextPageToken: pageToken }),
      Response.json({ users: [] }),
      Response.json({ groups: [groupDetail] }),
      Response.json({
        policies: [
          policyDetail,
          { name: "policies/readonly", builtIn: false },
          { name: "policies/custom", builtIn: false },
        ],
      }),
    ],
    "auto",
    baseUrl,
    directoryMethods,
  )
  const search = 'a" +\\%#?中'
  const query = { pageSize: 50, search }
  const first = await client.listUsers({ ...query, orderBy: "name desc" })
  assert.deepEqual(first, { server: true, rows: [{ accessKey: "alice", status: "enabled" }], nextPageToken: pageToken })
  assert.equal(requests.length, 2)
  const next = await client.listUsers({ ...query, orderBy: "name desc", pageToken: first.nextPageToken })
  assert.deepEqual(next.rows, [])
  assert.deepEqual((await client.listGroups(query)).rows, [
    { name: directoryName, status: "disabled", memberCount: "1" },
  ])
  assert.deepEqual((await client.listPolicies(query)).rows, [
    { name: directoryName, builtIn: true },
    { name: "readonly", builtIn: true },
    { name: "custom", builtIn: false },
  ])
  assert.deepEqual(
    requests.map((url) => url.split("?")[0]),
    [probe, ...["users", "users", "groups", "policies"].map((id) => directoryBase + id)],
  )
  for (const [index, url] of requests.slice(1).entries()) {
    const query = new URL(url).searchParams
    assert.equal(query.get("filter"), "name : " + JSON.stringify(search))
    assert.equal(query.get("pageSize"), "50")
    assert.equal(query.get("orderBy"), index < 2 ? "name desc" : null)
    assert.equal(query.get("pageToken"), index === 1 ? pageToken : null)
  }
})

test("directory view reads bind the exact raw ID and retain full group and policy data", async () => {
  const { client, requests } = fixture(
    [Response.json(directoryCapabilities), Response.json(groupDetail), Response.json(policyDetail)],
    "auto",
    baseUrl,
    directoryMethods,
  )
  assert.deepEqual(await client.getGroupForView(directoryName), {
    name: directoryName,
    status: "disabled",
    members: ["alice"],
    policies: ["a,b", directoryName],
  })
  assert.deepEqual(await client.getPolicyForView(directoryName), {
    name: directoryName,
    builtIn: true,
    policy: policyDetail.document,
  })
  for (const id of ["", ".", "..", " /", "a/b", "a\\b", " bad", "bad ", "x\0y", "x\u0085y"]) {
    await assert.rejects(client.getGroupForView(id), /directory ID/)
    await assert.rejects(client.getPolicyForView(id), /directory ID/)
  }
  assert.deepEqual(requests, [probe, groupDetailUrl, policyDetailUrl])
})

test("each directory operation checks support independently before dispatch, never between cursor pages", async (t) => {
  let now = 0
  t.mock.method(Date, "now", () => now)
  const { client, requests } = fixture(
    [
      Response.json({ ...capabilities, methods: ["ListUsers", "GetGroup"] }),
      Response.json({ users: [], nextPageToken: "next" }),

      Response.json(groupDetail),
      Response.json(capabilities),
    ],
    "auto",
    baseUrl,
    directoryMethods,
  )
  const first = await client.listUsers({ pageSize: 50 })
  await assert.rejects(client.listGroups({ pageSize: 50 }))
  assert.equal((await client.getGroupForView(directoryName))?.members[0], "alice")
  assert.equal(await client.getPolicyForView(directoryName), undefined)
  now += 60_000
  await assert.rejects(client.listUsers({ pageSize: 50, pageToken: first.nextPageToken }), /capability changed/)
  assert.deepEqual(requests, [probe, directoryBase + "users?pageSize=50", groupDetailUrl, probe])
})

test("access errors, protocol failures and timeouts do not replay directory reads or cross sessions", async () => {
  for (const status of [401, 403, 404, 501]) {
    const { client, handled, requests } = fixture(
      [Response.json(directoryCapabilities), ...Array.from({ length: 5 }, () => new Response(null, { status }))],
      "auto",
      baseUrl,
      directoryMethods,
    )
    const query = { pageSize: 50 }
    for (const read of [client.listUsers, client.listGroups, client.listPolicies])
      await assert.rejects(read(query), { status })
    for (const detail of [client.getGroupForView, client.getPolicyForView])
      await assert.rejects(detail(directoryName), { status })
    assert.deepEqual(handled, status === 401 ? [401, 401, 401, 401, 401] : [])
    assert.deepEqual(requests, [
      probe,
      ...["users", "groups", "policies"].map((id) => directoryBase + id + "?pageSize=50"),
      groupDetailUrl,
      policyDetailUrl,
    ])
  }
  const responses: Array<Response | Promise<Response>> = [Response.json(directoryCapabilities)]
  const { client, requests, session } = fixture(responses, "auto", baseUrl, directoryMethods)
  responses.push(Promise.reject(new DOMException("timeout", "TimeoutError")))
  await assert.rejects(client.listGroups({ pageSize: 50 }), { name: "TimeoutError" })
  session.abort()
  await assert.rejects(client.listUsers({ pageSize: 50 }), { name: "AbortError" })
  await assert.rejects(client.getPolicyForView(directoryName), { name: "AbortError" })
  assert.deepEqual(requests, [probe, directoryBase + "groups?pageSize=50"])
})

test("missing, contradictory or repeated directory values are not empty pages or empty bindings", async () => {
  const responses: Array<Response> = [Response.json(directoryCapabilities)]
  const { client, requests } = fixture(responses, "auto", baseUrl, directoryMethods)
  const page = { pageSize: 1, pageToken: "token" }
  const cases: [unknown[], () => Promise<unknown>][] = [
    [
      [
        {},
        { users: null },
        { users: [{ ...userSummary, accessKey: "bob" }] },
        { users: [{ ...userSummary, status: "enabled" }] },
        { users: [userSummary, userSummary] },
        { users: [], nextPageToken: "token" },
      ],
      () => client.listUsers(page),
    ],
    [
      [
        { groups: [{ name: "policies/team", status: "ENABLED" }] },
        { groups: [], nextPageToken: "" },
        { groups: [{ name: "groups/team" }] },
      ],
      () => client.listGroups(page),
    ],
    [
      [{ policies: [{ name: "policies/a" }] }, { policies: [{ name: "policies/a/b", builtIn: true }] }],
      () => client.listPolicies(page),
    ],
    [
      [
        { ...groupDetail, members: undefined },
        { ...groupDetail, policies: undefined },
        { ...groupDetail, policies: ["groups/a"] },
        { ...groupDetail, memberCount: "0" },
        { ...groupDetail, name: "groups/wrong" },
      ],
      () => client.getGroupForView(directoryName),
    ],
    [
      [
        { ...policyDetail, document: undefined },
        { ...policyDetail, document: { Statement: [null] } },
        { ...policyDetail, name: "policies/wrong" },
      ],
      () => client.getPolicyForView(directoryName),
    ],
  ]
  for (const [values, read] of cases)
    for (const value of values) {
      responses.push(Response.json(value))
      await assert.rejects(read())
    }
  assert.equal(requests.length, 1 + cases.reduce((count, [values]) => count + values.length, 0))
  assert.ok(requests.every((url) => url.startsWith(directoryBase)))
})

const modulesUrl = origin + "/rustfs/admin/v5/moduleSwitches"

const modulesCapabilities = { ...capabilities, methods: ["GetModuleSwitches"] }
const notify = {
  module: "NOTIFY",
  source: "ENV",
  enabled: true,
  persistedEnabled: false,
  canUpdate: false,
  reason: "ENVIRONMENT_OVERRIDE",
}
const audit = { module: "AUDIT", source: "CONSOLE", enabled: false, persistedEnabled: false, canUpdate: true }
const moduleSwitches = { name: "moduleSwitches", etag: '"s1"', switches: [audit, notify] }
const legacyModules = {
  notify_enabled: false,
  audit_enabled: false,
  persisted_notify_enabled: false,
  persisted_audit_enabled: false,
  notify_source: "default",
  audit_source: "default",
} as const
const changes = { notify_enabled: true, audit_enabled: false }

test("v5 switches share only pending reads, retain effective and persisted values and never enable a legacy save", async () => {
  const defaults = { source: "DEFAULT", enabled: false, canUpdate: false, reason: "PERMISSION_DENIED" }
  const { client, requests } = fixture(
    [
      Response.json(modulesCapabilities),
      Response.json(moduleSwitches),
      Response.json({
        ...moduleSwitches,
        switches: [
          { ...defaults, module: "NOTIFY" },
          { ...defaults, module: "AUDIT", enabled: true, source: "UNKNOWN", reason: "RUNTIME_MISMATCH" },
        ],
      }),
    ],
    "auto",
    baseUrl,
    "GetModuleSwitches",
  )
  const [snapshot, shared] = await Promise.all([client.getModuleSwitches(), client.getModuleSwitches()])
  assert.equal(snapshot, shared)
  assert.deepEqual(snapshot, {
    ...legacyModules,
    notify_enabled: true,
    notify_source: "env",
    audit_source: "console",
    v5: {
      etag: '"s1"',
      notify: { canUpdate: false, reason: "ENVIRONMENT_OVERRIDE" },
      audit: { canUpdate: true, reason: undefined },
    },
  })
  await assert.rejects(client.saveModuleSwitches(snapshot, { notify_enabled: true, audit_enabled: true }))
  const viewer = await client.getModuleSwitches()
  assert.equal(viewer.notify_source, "default")
  assert.equal(viewer.v5?.notify.reason, "PERMISSION_DENIED")
  assert.equal(viewer.audit_source, "unknown")
  assert.equal(viewer.audit_enabled, true)
  assert.equal(viewer.persisted_notify_enabled, undefined)
  assert.equal(viewer.persisted_audit_enabled, undefined)
  assert.equal(viewer.v5?.audit.reason, "RUNTIME_MISMATCH")
  await assert.rejects(client.saveModuleSwitches(viewer, changes))
  assert.deepEqual(requests, [probe, modulesUrl, modulesUrl])
})

const switchWriteMethods = "GetModuleSwitches,UpdateModuleSwitches"
const switchWriteOffer = { ...capabilities, methods: switchWriteMethods.split(","), features: ["MODULE_CONVERGENCE"] }
const writableSwitches = { ...moduleSwitches, etag: '"' + "1".repeat(64) + '"' }
const changedModules = { notify_enabled: true, audit_enabled: true }
const confirmedSwitches = {
  ...writableSwitches,
  etag: '"' + "2".repeat(64) + '"',
  switches: [notify, { ...audit, enabled: true, persistedEnabled: true }],
  reloadState: "COMPLETE",
}

function checkPreferencePatch(url: string, init: RequestInit | undefined, path: string, mask: string, data: object) {
  assert.equal(init?.method, "PATCH")
  const query = new URL(url).searchParams
  assert.equal(url.split("?")[0], path)
  assert.deepEqual([...query.keys()].sort(), ["requestId", "updateMask"])
  assert.equal(query.get("updateMask"), mask)
  assert.match(query.get("requestId")!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.deepEqual(JSON.parse(String(init?.body)), data)
}

test("module changes use the read generation and send only the changed, editable module once", async () => {
  for (const reloadState of ["COMPLETE", "INCOMPLETE", "UNKNOWN"]) {
    const result =
      reloadState === "COMPLETE"
        ? confirmedSwitches
        : {
            ...confirmedSwitches,
            reloadState,
            switches: [
              { ...audit, source: "UNKNOWN", persistedEnabled: true, canUpdate: false, reason: "RUNTIME_MISMATCH" },
              notify,
            ],
          }
    const { client, requests, options } = fixture(
      [Response.json(switchWriteOffer), Response.json(writableSwitches), Response.json(result)],
      "auto",
      baseUrl,
      switchWriteMethods,
    )
    const current = await client.getModuleSwitches()
    assert.equal(current.v5?.canSave, true)
    await assert.rejects(client.saveModuleSwitches({ ...current }, changedModules))
    await assert.rejects(client.saveModuleSwitches(current, { ...changedModules, notify_enabled: false }))
    await assert.rejects(client.saveModuleSwitches(current, changes))
    const saving = client.saveModuleSwitches(current, changedModules)
    await assert.rejects(client.saveModuleSwitches(current, changedModules))
    const saved = await saving
    assert.ok("v5" in saved)
    assert.equal(saved.v5?.reloadState, reloadState)
    assert.equal(saved.v5?.etag, result.etag)
    assert.equal(saved.audit_enabled, reloadState === "COMPLETE")
    assert.equal(saved.persisted_audit_enabled, true)
    await assert.rejects(client.saveModuleSwitches(current, changedModules))
    assert.equal(requests.length, 3)
    checkPreferencePatch(requests[2], options[2], modulesUrl, "switches", {
      name: "moduleSwitches",
      etag: writableSwitches.etag,
      switches: [{ module: "AUDIT", enabled: true }],
    })
  }
})

test("a write-only module reply is committed, never interpreted as two disabled switches", async () => {
  const { client, requests } = fixture(
    [
      Response.json(switchWriteOffer),
      Response.json(writableSwitches),
      Response.json({ ...confirmedSwitches, switches: [] }),
    ],
    "auto",
    baseUrl,
    switchWriteMethods,
  )
  const current = await client.getModuleSwitches()
  assert.deepEqual(await client.saveModuleSwitches(current, changedModules), {
    readDenied: true,
    reloadState: "COMPLETE",
  })
  await assert.rejects(client.saveModuleSwitches(current, changedModules))
  assert.equal(requests.length, 3)
})

test("module writes require both methods, convergence, an editable snapshot and the same session", async (t) => {
  let now = 0
  t.mock.method(Date, "now", () => now)
  const absent = { ...switchWriteOffer, features: [] }
  for (const [methods, offer] of [
    ["GetModuleSwitches", switchWriteOffer],
    [switchWriteMethods, absent],
    [switchWriteMethods, modulesCapabilities],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(offer), Response.json(writableSwitches)],
      "auto",
      baseUrl,
      methods,
    )
    const current = await client.getModuleSwitches()
    assert.ok(!current.v5?.canSave)
    await assert.rejects(client.saveModuleSwitches(current, changedModules))
    assert.deepEqual(requests, [probe, modulesUrl])
  }
  const { client, requests } = fixture(
    [Response.json(switchWriteOffer), Response.json(writableSwitches), Response.json(absent)],
    "auto",
    baseUrl,
    switchWriteMethods,
  )
  const current = await client.getModuleSwitches()
  now += 60_000
  await assert.rejects(client.saveModuleSwitches(current, changedModules))
  assert.deepEqual(requests, [probe, modulesUrl, probe])
})

test("failed and inconsistent module receipts do not trigger another PATCH or a v3 PUT", async () => {
  for (const failure of [
    ...[403, 409, 503].map((status) => new Response(null, { status })),
    new DOMException("timeout", "TimeoutError"),
    ...[
      { reloadState: undefined },
      { reloadState: "OK" },
      { name: "wrong" },
      { etag: "invalid" },
      { switches: [notify, audit] },
      { switches: [notify, notify] },
      { switches: [notify] },
      { switches: [notify, { ...audit, enabled: true, persistedEnabled: false }] },
    ].map((change) => Response.json({ ...confirmedSwitches, ...change })),
  ]) {
    const responses: Array<Response | Promise<Response>> = [
      Response.json(switchWriteOffer),
      Response.json(writableSwitches),
    ]
    const { client, requests, options } = fixture(responses, "auto", baseUrl, switchWriteMethods)
    const current = await client.getModuleSwitches()
    responses.push(failure instanceof Response ? failure : Promise.reject(failure))
    await assert.rejects(client.saveModuleSwitches(current, changedModules))
    await assert.rejects(client.saveModuleSwitches(current, changedModules))
    assert.equal(requests.length, 3)
    assert.equal(options.at(-1)?.method, "PATCH")
  }
})

test("unsupported module switches never read or save an unversioned configuration", async () => {
  for (const [mode, methods, discovered] of [
    ["legacy", "GetModuleSwitches", modulesCapabilities],
    ["auto", "GetBucketQuota", modulesCapabilities],
    ["auto", "GetStorageUnits", modulesCapabilities],
    ["auto", "GetModuleSwitches", capabilities],
  ] as const) {
    const { client, requests } = fixture(mode === "auto" ? [Response.json(discovered)] : [], mode, baseUrl, methods)
    await assert.rejects(client.getModuleSwitches())
    await assert.rejects(client.saveModuleSwitches(legacyModules, changes))
    assert.deepEqual(requests, mode === "auto" ? [probe] : [])
  }
})

test("a denied, timed out or malformed v5 module read cannot reopen an earlier write path", async (t) => {
  let now = 0
  t.mock.method(Date, "now", () => now)
  for (const failure of [
    ...[401, 403, 404, 501].map((status) => new Response(null, { status })),
    new DOMException("timeout", "TimeoutError"),
    ...[
      { etag: "weak" },
      { name: "other" },
      { reloadState: "COMPLETE" },
      { switches: [notify, notify] },
      { switches: [audit] },
      { switches: [notify, { ...audit, enabled: "false" }] },
      { switches: [notify, { ...audit, persistedEnabled: null }] },
      { switches: [notify, { ...audit, source: "OTHER" }] },
      { switches: [audit, { ...notify, canUpdate: true, reason: undefined }] },
      { switches: [notify, { ...audit, reason: "PERMISSION_DENIED" }] },
      { switches: [notify, { ...audit, source: "DEFAULT" }] },
      { switches: [notify, { ...audit, source: "UNKNOWN", canUpdate: false, reason: "UNRECOGNIZED" }] },
    ].map((change) => Response.json({ ...moduleSwitches, ...change })),
  ]) {
    const responses: Array<Response | Promise<Response>> = [
      Response.json(modulesCapabilities),
      Response.json(moduleSwitches),
      Response.json(modulesCapabilities),
    ]
    const { client, requests, handled } = fixture(responses, "auto", baseUrl, "GetModuleSwitches")
    const baseline = await client.getModuleSwitches()
    now += 60_000
    responses.push(failure instanceof Response ? failure : Promise.reject(failure))
    await assert.rejects(client.getModuleSwitches())
    await assert.rejects(client.saveModuleSwitches(baseline, changes))
    assert.deepEqual(handled, failure instanceof Response && failure.status === 401 ? [401] : [])
    assert.deepEqual(requests, [probe, modulesUrl, probe, modulesUrl])
  }
})

const kmsMethods = "GetKms,GetKmsStatus,GetKmsConfig"
const legacyKmsConfig = {
  backend: "local",
  default_key_id: null,
  cache_enabled: false,
  cache_max_keys: 0,
  cache_ttl_seconds: 540,
}
const kmsConfig = {
  name: "kms/config",
  provider: "local",
  etag: '"revision"',
  credentialsConfigured: false,
  settings: { cacheEnabled: false, cacheMaxKeys: "0", cacheTtlSeconds: "540" },
}
const displayedKmsVersion = '"' + "a".repeat(64) + '"'
const rereadKmsVersion = '"' + "b".repeat(64) + '"'
const appliedKmsVersion = '"' + "c".repeat(64) + '"'
const kmsWriteMethods = "GetKms,CreateKmsKey,UpdateKmsConfig"
const kmsWriteOffer = { ...capabilities, methods: [...capabilities.methods, ...kmsWriteMethods.split(",")] }
const kmsCreatePath = origin + "/rustfs/admin/v5/kmsKeys"
const kmsPatchPath = origin + "/rustfs/admin/v5/kms/config"
const kmsReceipt = { name: "kmsKeys/alias%2Fid%252F%20%2B", state: "ENABLED" }
const kmsInput = { description: "single + create", tags: { created_by: "console", name: "new key" } }

test("an ordinary KMS key needs no service reads and does not touch the default", async () => {
  const tx = fixture(
    [Response.json({ ...capabilities, methods: ["GetApiCapabilities", "CreateKmsKey"] }), Response.json(kmsReceipt)],
    "auto",
    baseUrl,
    "CreateKmsKey",
  )
  assert.deepEqual(await tx.client.createKmsKey(kmsInput), { state: "CREATED", keyId: "alias/id%2F +" })
  assert.equal(tx.requests.length, 2)
  const url = new URL(tx.requests[1])
  assert.equal(url.origin + url.pathname, kmsCreatePath)
  assert.deepEqual([...url.searchParams.keys()], ["requestId"])
  assert.match(
    url.searchParams.get("requestId")!,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )
  assert.equal(tx.options[1]?.method, "POST")
  assert.deepEqual(JSON.parse(String(tx.options[1]?.body)), {
    keyUsage: "ENCRYPT_DECRYPT",
    description: kmsInput.description,
    tags: [
      { key: "created_by", value: "console" },
      { key: "name", value: "new key" },
    ],
  })
})

test("a selected default uses only the displayed configuration revision", async () => {
  const assignment = { state: "APPLIED", configEtag: appliedKmsVersion }
  const tx = fixture(
    [Response.json(kmsWriteOffer), Response.json({ ...kmsReceipt, defaultAssignment: assignment })],
    "auto",
    baseUrl,
    kmsWriteMethods,
  )
  assert.deepEqual(await tx.client.createKmsKey({}, { etag: displayedKmsVersion }), {
    ...assignment,
    keyId: "alias/id%2F +",
  })
  assert.deepEqual(JSON.parse(String(tx.options[1]?.body)), {
    keyUsage: "ENCRYPT_DECRYPT",
    defaultConfigEtag: displayedKmsVersion,
  })
  assert.equal(tx.requests.length, 2)
})

test("a committed key recovers with a conditional default-only PATCH, never another create", async () => {
  const tx = fixture(
    [
      Response.json(kmsWriteOffer),
      Response.json({
        ...kmsReceipt,
        defaultAssignment: { state: "FAILED", error: { code: 10, message: "stale", details: [] } },
      }),
      new Response(null, { status: 503 }),
      Response.json({ ...kmsConfig, etag: appliedKmsVersion, defaultKey: "alias/id%2F +" }),
    ],
    "auto",
    baseUrl,
    kmsWriteMethods,
  )
  const result = await tx.client.createKmsKey(kmsInput, { etag: displayedKmsVersion })
  assert.equal(result?.state, "FAILED")
  assert.equal(tx.requests.length, 2)
  assert.equal(result.keyId, "alias/id%2F +")
  const pending = await result.assign(rereadKmsVersion)
  assert.equal(pending.state, "UNCONFIRMED")
  assert.equal(tx.requests.length, 3)
  assert.deepEqual(await pending.check(), { state: "APPLIED", keyId: result.keyId, configEtag: appliedKmsVersion })
  assert.deepEqual(
    tx.options.slice(1).map((r) => r?.method),
    ["POST", "PATCH", "PATCH"],
  )
  const query = new URL(tx.requests[2])
  assert.equal(query.origin + query.pathname, kmsPatchPath)
  assert.deepEqual([...query.searchParams.keys()], ["updateMask", "requestId"])
  assert.equal(query.searchParams.get("updateMask"), "defaultKey")
  assert.notEqual(query.searchParams.get("requestId"), new URL(tx.requests[1]).searchParams.get("requestId"))
  assert.equal(tx.requests[2], tx.requests[3])
  assert.deepEqual(JSON.parse(String(tx.options[2]?.body)), {
    name: "kms/config",
    etag: rereadKmsVersion,
    defaultKey: result.keyId,
  })
  assert.equal(tx.options[2]?.body, tx.options[3]?.body)
})

test("a lost KMS receipt only checks the original submission in this session", async () => {
  const tx = fixture(
    [Response.json(kmsWriteOffer), new Response(""), Response.json(kmsReceipt)],
    "auto",
    baseUrl,
    kmsWriteMethods,
  )
  const pending = await tx.client.createKmsKey(kmsInput)
  assert.equal(pending?.state, "UNCONFIRMED")
  assert.equal(tx.requests.length, 2)
  assert.equal((await pending.check()).state, "CREATED")
  assert.equal(tx.requests[1], tx.requests[2])
  assert.equal(tx.options[1]?.body, tx.options[2]?.body)
  tx.session.abort()
  await assert.rejects(pending.check(), { name: "AbortError" })
  assert.equal(tx.requests.length, 3)
})

test("an old or disabled create may use the legacy flow only before a write", async () => {
  const old = fixture([Response.json(capabilities)], "auto", baseUrl, kmsWriteMethods)
  assert.equal(await old.client.createKmsKey(kmsInput), undefined)
  assert.equal(old.requests.length, 1)
  const off = fixture([], "legacy", baseUrl, kmsWriteMethods)
  assert.equal(await off.client.createKmsKey(kmsInput), undefined)
  assert.deepEqual(off.requests, [])
  for (const methods of ["CreateKmsKey", "CreateKmsKey,UpdateKmsConfig", "CreateKmsKey,GetKms"]) {
    const tx = fixture([Response.json(kmsWriteOffer)], "auto", baseUrl, methods)
    await assert.rejects(tx.client.createKmsKey(kmsInput, { etag: displayedKmsVersion }))
    assert.equal(tx.requests.length, 1)
  }
  const noVersion = fixture([Response.json(kmsWriteOffer)], "auto", baseUrl, kmsWriteMethods)
  await assert.rejects(noVersion.client.createKmsKey(kmsInput, {}))
  assert.equal(noVersion.requests.length, 1)
  for (const status of [400, 403, 409]) {
    const tx = fixture(
      [Response.json(kmsWriteOffer), Response.json({ error: { message: "stopped" } }, { status })],
      "auto",
      baseUrl,
      kmsWriteMethods,
    )
    await assert.rejects(tx.client.createKmsKey(kmsInput, { etag: displayedKmsVersion }), { status })
    assert.equal(tx.requests.length, 2)
    assert.equal(tx.options[1]?.method, "POST")
  }
})

const kmsRuntime = {
  name: "kms/status",
  state: "RUNNING",
  provider: "local",
  backendStatus: "unhealthy",
  cacheEnabled: false,
  checks: [{ field: "backend", reason: "UNHEALTHY" }],
  cacheStats: { hitCount: "18446744073709551615", missCount: "1", entryCount: "0", evictionCount: "2" },
  clusterConfig: { consistent: false },
  capabilities: {
    encrypt: true,
    decrypt: false,
    generateDataKey: true,
    rotate: false,
    enableDisable: true,
    scheduleDeletion: false,
    versioning: true,
    physicalDelete: false,
    updateKeyMetadata: true,
    rewrap: false,
    productionSupported: false,
  },
}

test("KMS overview, diagnostics and configure-only summary select their management routes independently", async () => {
  const legacyService = { status: "Running", backend_type: "Local", healthy: false, config_summary: null }

  const service = { name: "kms", state: "RUNNING", provider: "local", healthy: false, etag: '"v1"' }
  for (const method of ["GetKms", "GetKmsStatus", "GetKmsConfig"]) {
    const { client, requests } = fixture(
      [
        Response.json({ ...capabilities, methods: ["GetApiCapabilities", method] }),
        Response.json(method === "GetKms" ? service : method === "GetKmsStatus" ? kmsRuntime : kmsConfig),
      ],
      "auto",
      baseUrl,
      kmsMethods,
    )
    if (method === "GetKms") assert.deepEqual(await client.getKms(), legacyService)
    else await assert.rejects(client.getKms())
    if (method === "GetKmsStatus") {
      const runtime = await client.getKmsStatus()
      assert.equal(runtime.backend_status, "unhealthy")
      assert.equal(runtime.capabilities?.enable_disable, true)
      assert.equal(runtime.capabilities?.schedule_deletion, false)
      assert.equal(runtime.capabilities?.production_supported, false)
      assert.equal(runtime.cache_stats?.hit_count, "18446744073709551615")
      assert.equal(runtime.cache_enabled, false)
      assert.equal(runtime.cluster_config?.consistent, false)
      assert.deepEqual(runtime.checks, kmsRuntime.checks)
    } else await assert.rejects(client.getKmsStatus())
    if (method === "GetKmsConfig") assert.deepEqual(await client.getKmsConfig(), legacyKmsConfig)
    else await assert.rejects(client.getKmsConfig())
    assert.deepEqual(requests, [
      probe,
      origin + "/rustfs/admin/v5/kms" + (method === "GetKms" ? "" : method === "GetKmsStatus" ? "/status" : "/config"),
    ])
  }
})

test("disabled KMS reads make no management requests", async () => {
  const { client, requests } = fixture([], "legacy")
  await assert.rejects(client.getKms())
  await assert.rejects(client.getKmsStatus())
  await assert.rejects(client.getKmsConfig())
  assert.deepEqual(requests, [])
})

test("KMS probe failures, rejected reads and malformed responses cannot fall through to v3", async () => {
  const offer = { ...capabilities, methods: ["GetApiCapabilities", "GetKms", "GetKmsStatus", "GetKmsConfig"] }
  for (const [read, suffix] of [
    ["getKms", ""],
    ["getKmsStatus", "/status"],
    ["getKmsConfig", "/config"],
  ] as const) {
    const discovery = fixture([new Response(null, { status: 503 })], "auto", baseUrl, kmsMethods)
    await assert.rejects(discovery.client[read](), { status: 503 })
    assert.deepEqual(discovery.requests, [probe])
    for (const status of [401, 403, 404, 503, 200]) {
      const reply = status === 200 ? Response.json({}) : new Response(null, { status })
      const { client, requests, handled } = fixture([Response.json(offer), reply], "auto", baseUrl, kmsMethods)
      await assert.rejects(client[read](), status === 200 ? /Invalid KMS/ : { status })
      assert.deepEqual(requests, [probe, `${origin}/rustfs/admin/v5/kms${suffix}`])
      assert.deepEqual(handled, status === 401 ? [401] : [])
    }
  }
})

test("running KMS requires a complete capability matrix and exact counters", async () => {
  for (const fields of [
    { state: "CONFIGURED" },
    { backendStatus: "available" },
    { checks: [{ field: "backend" }] },
    { clusterConfig: { consistent: "false" } },
    { cacheEnabled: 1 },
    { cacheStats: { ...kmsRuntime.cacheStats, hitCount: "18446744073709551616" } },
    { capabilities: { ...kmsRuntime.capabilities, physicalDelete: undefined } },
    { capabilities: { ...kmsRuntime.capabilities, enableDisable: 1 } },
  ]) {
    const { client, requests } = fixture(
      [
        Response.json({ ...capabilities, methods: ["GetApiCapabilities", "GetKmsStatus"] }),
        Response.json({ ...kmsRuntime, ...fields }),
      ],
      "auto",
      baseUrl,
      kmsMethods,
    )
    await assert.rejects(client.getKmsStatus(), /Invalid KMS|[Uu]int64/)
    assert.deepEqual(requests, [probe, `${origin}/rustfs/admin/v5/kms/status`])
  }
})

const unitCapabilities = { ...capabilities, methods: ["GetApiCapabilities", "GetStorageUnits"] }
const units = { name: "storageUnits", mode: "DECIMAL", canUpdate: false, etag: '"u1"' }
const unitsUrl = `${origin}/rustfs/admin/v5/storageUnits`

test("an operator can roll back one method before dispatch without changing other v5 reads", async () => {
  const { client, requests } = fixture(
    [Response.json({ ...capabilities, methods: Object.keys(adminV5) }), Response.json(units)],
    "auto",
    baseUrl,
    " GetStorageUnits,GetKvOverview, GetRuntimeCapabilities,GetReleaseInfo ",
  )
  await assert.rejects(client.getBucketQuota("photos"))
  assert.deepEqual(await client.getStorageUnits(), { mode: "decimal", can_update: false })
  assert.deepEqual(requests, [probe, unitsUrl])
})

test("site resync refresh reads the named RustFS job through the selected management origin", async () => {
  const legacy = readFileSync(new URL("../contracts/golden/site_replication_resync.json", import.meta.url), "utf8")
  const wire = readFileSync(new URL("../contracts/golden/v5/site_replication_resync.json", import.meta.url), "utf8")
  const initial = normalizeResyncResponse(JSON.parse(legacy))
  const offer = { ...capabilities, methods: ["GetApiCapabilities", "GetSiteResync"] }
  const { client, requests } = fixture(
    [Response.json(offer), new Response(wire, { headers: { "Content-Type": "application/json" } })],
    "auto",
    baseUrl,
    "GetSiteResync",
  )
  const job = await client.getSiteResync("site-b", initial, "refresh")
  assert.ok(job)
  assert.equal(job.state, initial.state)
  assert.equal(job.status, initial.status)
  assert.equal(job.completedBuckets, 0n)
  assert.equal(job.replicatedBytes, 524288000n)
  assert.equal(job.failedBuckets, 1n)
  assert.equal(job.buckets[0].errorDetail, "REPLICATION_FAILED")
  assert.deepEqual(requests, [probe, `${origin}/rustfs/admin/v5/siteResyncs/${initial.resyncId}?pageSize=50`])
})

test("site resync reads require rollout and explicit support, and never resend or downgrade a failed native request", async () => {
  const initial = normalizeResyncResponse({ id: "job.1", truncated: true, nextContinuationToken: "old-token" })
  const path = `${origin}/rustfs/admin/v5/siteResyncs/job.1?pageSize=50`
  const offer = { ...capabilities, methods: ["GetApiCapabilities", "GetSiteResync"] }
  for (const [mode, methods] of [
    ["legacy", "GetSiteResync"],
    ["auto", "GetBucketQuota"],
    ["auto", "GetKvOverview,GetStorageUnits"],
  ] as const) {
    const { client, requests } = fixture([Response.json(offer)], mode, baseUrl, methods)
    assert.equal(await client.getSiteResync("remote", initial, "poll"), undefined)
    assert.deepEqual(requests, mode === "auto" ? [probe] : [])
  }
  const missing = fixture([Response.json(capabilities)], "auto", baseUrl, "GetSiteResync")
  assert.equal(await missing.client.getSiteResync("remote", initial, "refresh"), undefined)
  assert.deepEqual(missing.requests, [probe])
  for (const status of [404, 503]) {
    const discovery = fixture([new Response(null, { status })], "auto", baseUrl, "GetSiteResync")
    await assert.rejects(discovery.client.getSiteResync("remote", initial, "refresh"), { status })
    assert.deepEqual(discovery.requests, [probe])
  }
  for (const status of [401, 403, 404, 503, 200]) {
    const response = status === 200 ? Response.json({}) : new Response(null, { status })
    const { client, requests, handled, options } = fixture(
      [Response.json(offer), response],
      "auto",
      baseUrl,
      "GetSiteResync",
    )
    await assert.rejects(
      client.getSiteResync("remote", initial, "poll"),
      status === 200 ? /Invalid site resync/ : { status },
    )
    assert.deepEqual(requests, [probe, path])
    assert.equal(options[1]?.method, "GET")
    assert.equal(options[1]?.body, undefined)
    assert.deepEqual(handled, status === 401 ? [401] : [])
  }
})

test("a missing quota method never enables a different protocol", async () => {
  for (const [mode, methods] of [
    ["auto", ""],
    ["auto", "GetAccountUsage,GetOther"],
    ["auto", "GetBackgroundHeal,GetTlsCertificate"],
    ["auto", "GetExpiryStatus,GetUsageRecoveryIntent"],
    ["auto", "GetHealSummary"],
    ["auto", "GetReplacementRecovery"],
    ["auto", "GetObjectDataCache"],
    ["auto", "GetProfilingStatus"],
    ["auto", "GetTlsDiagnostics"],
    ["auto", "CheckPoolConfig,EnterPoolMaintenance,ExitPoolMaintenance,PreflightPoolReload,ReloadPools"],
    ["auto", "RestartNode,StopNode,ResetScannerCycle,ResetScannerUsage"],
    ["auto", "CreateDecommission,CancelDecommission,ClearDecommission,StartRebalance,CreateDiagnosticReport"],
    ["auto", "CreateHealJob,CancelHealJob"],
    ["auto", "FreezeNode,UnfreezeNode,FlushObjectDataCache,CreateSpeedTest"],
    ["auto", "GetTopLocks"],
    ["auto", "ListLocks,ForceUnlock"],
    ["auto", "SearchPolicyBindings"],
    ["auto", "ListHealResponsibilities,ListNodeHealResponsibilities,GetNodeHealResponsibility"],
    ["auto", "RefreshHealResponsibility,RecheckHealResponsibility,AcceptHealUnverifiedRisk"],
    ["auto", "RefreshNodeHealResponsibility,RecheckNodeHealResponsibility,AcceptNodeHealUnverifiedRisk"],
    ["auto", "ListDeleteResidues,GetDeleteResidue,DiscardDeleteResidue"],
    ["auto", "ListLogEntries,ListTraceEntries,ListMetricSamples"],
    ["legacy", "GetBucketQuota"],
  ] as const) {
    const { client, requests } = fixture([Response.json(legacy)], mode, baseUrl, methods)
    await assert.rejects(client.getBucketQuota("photos"))
    assert.deepEqual(requests, [])
  }
})

test("a read-only heal job offer cannot enable quota or task changes", async () => {
  const { client, requests } = fixture(
    [Response.json({ ...capabilities, methods: ["GetHealJob"] })],
    "auto",
    baseUrl,
    "GetHealJob",
  )
  await assert.rejects(client.getBucketQuota("photos"))
  assert.deepEqual(requests, [probe])
})

test("target subscription opt-in probes capabilities without enabling quota or binding searches", async () => {
  const methods = "SearchPolicyBindings,ListTargetSubscriptions"
  const { client, requests } = fixture(
    [
      Response.json({ ...capabilities, methods: [...capabilities.methods, "ListTargetSubscriptions"] }),

      Response.json({ subscriptions: [] }),
    ],
    "auto",
    baseUrl,
    methods,
  )
  await assert.rejects(client.getBucketQuota("photos"))
  const list = client.listTargetSubscriptions("webhook", "photos")
  assert.deepEqual((await list({ pageSize: 50 }, new AbortController().signal))?.rows, [])
  assert.deepEqual(requests, [probe, directoryBase + "notificationTargets/webhook%3Aphotos/subscriptions?pageSize=50"])
})

test("storage preferences share discovery with quota but select their own method and preserve viewer rights", async () => {
  const { client, requests } = fixture([Response.json(unitCapabilities), Response.json(units), Response.json(legacy)])
  const store = createStorageUnitStore(client)
  await Promise.all([store.refresh(), store.refresh(), store.refresh()])
  assert.deepEqual(store.getSnapshot(), { status: "ready", mode: "decimal", canUpdate: false, saving: false })
  await assert.rejects(store.save("binary"))
  await assert.rejects(client.getBucketQuota("photos"))
  assert.deepEqual(requests, [probe, unitsUrl])
})

const unitWriteMethods = "GetStorageUnits,UpdateStorageUnits"
const unitWriteOffer = { ...capabilities, methods: unitWriteMethods.split(",") }
const editableUnits = { ...units, canUpdate: true, etag: '"storageUnits-unconfigured"' }
const savedUnits = { ...editableUnits, mode: "BINARY", etag: '"storageUnits-06b666de-25ec-43de-88af-ac6ca3ab9f23"' }

test("storage PATCH binds the advertised mode and updates the revision for the next save", async () => {
  const { client, requests, options } = fixture(
    [
      Response.json(unitWriteOffer),
      Response.json(editableUnits),
      Response.json(savedUnits),
      Response.json({
        ...editableUnits,
        canUpdate: false,
        etag: '"storageUnits-06b666de-25ec-43de-88af-ac6ca3ab9f24"',
      }),
    ],
    "auto",
    baseUrl,
    unitWriteMethods,
  )
  const store = createStorageUnitStore(client)
  await store.refresh()
  await store.save("decimal")
  await store.save("binary")
  assert.equal(store.getSnapshot().mode, "binary")
  await store.save("decimal")
  assert.equal(store.getSnapshot().mode, "decimal")
  await assert.rejects(store.save("binary"))
  assert.equal(requests.length, 4)
  checkPreferencePatch(requests[2], options[2], unitsUrl, "mode", {
    name: "storageUnits",
    mode: "BINARY",
    etag: editableUnits.etag,
  })
  checkPreferencePatch(requests[3], options[3], unitsUrl, "mode", {
    name: "storageUnits",
    mode: "DECIMAL",
    etag: savedUnits.etag,
  })
  assert.notEqual(
    new URL(requests[2]).searchParams.get("requestId"),
    new URL(requests[3]).searchParams.get("requestId"),
  )
})

test("native storage conflicts, timeouts and mismatched receipts leave the last mode intact without replay", async () => {
  for (const failure of [
    ...[403, 409, 503].map((status) => new Response(null, { status })),
    new DOMException("timeout", "TimeoutError"),
    ...[{ name: "wrong" }, { mode: "DECIMAL" }, { etag: "weak" }, { canUpdate: "true" }].map((change) =>
      Response.json({ ...savedUnits, ...change }),
    ),
  ]) {
    const responses: Array<Response | Promise<Response>> = [Response.json(unitWriteOffer), Response.json(editableUnits)]
    const { client, requests, options } = fixture(responses, "auto", baseUrl, unitWriteMethods)
    const store = createStorageUnitStore(client)
    await store.refresh()
    responses.push(failure instanceof Response ? failure : Promise.reject(failure))
    await assert.rejects(store.save("binary"))
    await assert.rejects(store.save("binary"))
    assert.equal(store.getSnapshot().mode, "decimal")
    assert.equal(store.getSnapshot().status, "unavailable")
    assert.equal(requests.length, 3)
    assert.equal(options.at(-1)?.method, "PATCH")
  }
})

test("losing the native storage update method cannot turn a pending edit into a PUT", async (t) => {
  let now = 0
  t.mock.method(Date, "now", () => now)
  const { client, requests } = fixture(
    [Response.json(unitWriteOffer), Response.json(editableUnits), Response.json(unitCapabilities)],
    "auto",
    baseUrl,
    unitWriteMethods,
  )
  const store = createStorageUnitStore(client)
  await store.refresh()
  now += 60_000
  await assert.rejects(store.save("binary"))
  assert.deepEqual(requests, [probe, unitsUrl, probe])
})

test("storage changes require a write method and revision", async () => {
  const { client, requests } = fixture([Response.json(unitCapabilities), Response.json({ ...units, canUpdate: true })])
  const store = createStorageUnitStore(client)
  await store.refresh()
  await assert.rejects(store.save("binary"))
  assert.equal(store.getSnapshot().mode, "decimal")
  assert.deepEqual(requests, [probe, unitsUrl])
})

test("an unconfirmed storage update is never replayed and requires a fresh read", async () => {
  for (const failure of [new Response(null, { status: 403 }), new DOMException("timeout", "TimeoutError")]) {
    const responses: Array<Response | Promise<Response>> = [Response.json(unitWriteOffer), Response.json(editableUnits)]
    const { client, requests, options, handled } = fixture(responses)
    const store = createStorageUnitStore(client)
    await store.refresh()
    responses.push(failure instanceof Response ? failure : Promise.reject(failure))
    await assert.rejects(store.save("binary"))
    await assert.rejects(store.save("binary"))
    assert.deepEqual(store.getSnapshot(), {
      etag: editableUnits.etag,
      mode: "decimal",
      canUpdate: false,
      status: "unavailable",
      saving: false,
    })
    assert.equal(requests.length, 3)
    assert.ok(requests[2].startsWith(unitsUrl + "?updateMask=mode&requestId="))
    assert.equal(options.at(-1)?.method, "PATCH")
    assert.deepEqual(handled, [])
  }
})

test("missing storage capabilities fail without issuing a settings request", async () => {
  const { client, requests } = fixture([Response.json(capabilities)])
  const store = createStorageUnitStore(client)
  await store.refresh()
  assert.equal(store.getSnapshot().status, "unavailable")
  assert.deepEqual(requests, [probe])
})

test("denied, malformed and timed out storage reads preserve the last confirmed format and prohibit writes", async () => {
  for (const error of [
    new Response(null, { status: 403 }),
    Response.json({ ...units, mode: "decimal" }),
    Response.json({ ...units, canUpdate: "true" }),
    Response.json({ ...units, name: "other" }),
    Response.json({ ...units, etag: "weak" }),
    new DOMException("timed out", "TimeoutError"),
  ]) {
    const responses: Array<Response | Promise<Response>> = [
      Response.json(unitCapabilities),
      Response.json({ ...units, canUpdate: true }),
    ]
    const { client, requests, handled } = fixture(responses)
    const store = createStorageUnitStore(client)
    await store.refresh()
    if (error instanceof Response) responses.push(error)
    else responses.push(Promise.reject(error))
    await store.refresh()
    assert.deepEqual(store.getSnapshot(), { status: "unavailable", mode: "decimal", canUpdate: false, saving: false })
    await assert.rejects(store.save("binary"))
    assert.deepEqual(requests, [probe, unitsUrl, unitsUrl])
    assert.deepEqual(handled, [])
  }
})

const serviceUrl = `${origin}/rustfs/admin/v5/serverLicense`
const serviceOffer = { ...capabilities, methods: ["GetServerLicense"] }
const service = {
  name: "serverLicense",
  deploymentId: "97c210e0-ab0c-4473-b76b-321ffd2acfe9",
  status: "ACTIVE",
  keyId: "a".repeat(64),
  licenseId: "01930528-7882-7c8a-9502-7db7aff268fd",
  planCode: "SUPPORT-PLUS",
  startsAt: "2026-01-01T00:00:00Z",
  expiresAt: "2027-01-01T00:00:00Z",
}

test("support periods use only the advertised v5 read and never expose credential contents", async () => {
  const { client, requests, options } = fixture([
    Response.json(serviceOffer),
    Response.json({ ...service, license: "private", sub: "customer" }),
    Response.json({ ...service, status: "EXPIRED" }),
  ])
  assert.deepEqual(await client.getServerLicense(), {
    deploymentId: service.deploymentId,
    planCode: service.planCode,
    status: service.status,
    startsAt: service.startsAt,
    expiresAt: service.expiresAt,
  })
  assert.equal((await client.getServerLicense())?.status, "EXPIRED")
  assert.deepEqual(requests, [probe, serviceUrl, serviceUrl])
  assert.equal(options[1]?.method, "GET")
  assert.equal(options[1]?.cache, "no-store")
  assert.equal(options[1]?.redirect, "error")
})

test("an unconfigured or empty deployment has no paid plan and a missing method has no fallback", async () => {
  for (const status of ["UNCONFIGURED", "MISSING"]) {
    const data = {
      ...service,
      status,
      keyId: status === "MISSING" ? service.keyId : null,
      licenseId: null,
      planCode: null,
      startsAt: null,
      expiresAt: null,
    }
    const { client } = fixture([Response.json(serviceOffer), Response.json(data)])
    assert.equal((await client.getServerLicense())?.status, status)
  }
  const { client, requests } = fixture([Response.json({ ...capabilities, methods: ["ImportServerLicense"] })])
  assert.equal(await client.getServerLicense(), null)
  assert.deepEqual(requests, [probe])
})

test("support rejects malformed reports and keeps permission or service failures local", async () => {
  for (const patch of [
    { name: "cluster" },
    { deploymentId: "" },
    { status: "UNKNOWN" },
    { planCode: "bad code" },
    { startsAt: "invalid" },
    { expiresAt: service.startsAt },
    { licenseId: null },
    { keyId: "wrong" },
    { status: "MISSING" },
    { status: "UNCONFIGURED" },
  ]) {
    const { client } = fixture([Response.json(serviceOffer), Response.json({ ...service, ...patch })])
    await assert.rejects(client.getServerLicense(), /Invalid support credential/)
  }
  for (const status of [403, 503]) {
    const { client, requests, handled } = fixture([Response.json(serviceOffer), new Response(null, { status })])
    await assert.rejects(client.getServerLicense(), { status })
    assert.deepEqual(requests, [probe, serviceUrl])
    assert.deepEqual(handled, [])
  }
})

const runtimeUrl = `${origin}/rustfs/admin/v5/runtimeCapabilities`
const releaseUrl = `${origin}/rustfs/admin/v5/releaseInfo`
const runtime = {
  name: "runtimeCapabilities",
  sampleTime: "2026-05-11T00:01:00Z",
  features: [
    { id: "replication.bucketReplication", supported: true },
    { id: "replication.bucketReplication.fields.Rule.DeleteReplication.Status", supported: true },
    { id: "replication.bucketReplication.fields.Rule.Historical", supported: false, reason: "READ_ONLY_HISTORICAL" },
    { id: "replication.remoteTargets", supported: false, reason: "UNKNOWN" },
    { id: "replication.remoteTargets.fields.endpoint", supported: true },
    { id: "storageClasses.write.STANDARD", supported: true },
    { id: "storageClasses.write.GLACIER", supported: false, reason: "UNSUPPORTED" },
  ],
}
const release = { name: "releaseInfo", currentVersion: "1.0.2" }
const systemCapabilities = { ...capabilities, methods: ["GetRuntimeCapabilities", "GetReleaseInfo"] }

test("runtime feature IDs preserve dotted field names and never grant an absent or disabled capability", async () => {
  const { client, requests } = fixture([Response.json(systemCapabilities), Response.json(runtime)])
  const [{ capabilities: value }, duplicate] = await Promise.all([
    client.getRuntimeCapabilities(),
    client.getRuntimeCapabilities(),
  ])
  assert.deepEqual(requests, [probe, runtimeUrl])
  assert.equal(value, duplicate.capabilities)
  assert.equal(getRuntimeCapabilityFieldState(value, "bucketReplication", "Rule.DeleteReplication.Status"), "supported")
  assert.equal(getRuntimeCapabilityFieldState(value, "bucketReplication", "Rule.Historical"), "read_only_historical")
  assert.equal(getRuntimeCapabilityFieldState(value, "bucketReplication", "Rule.Absent"), "unsupported")
  assert.equal(getRuntimeCapabilityFieldState(value, "remoteTargets", "endpoint"), "unsupported")
  assert.deepEqual(value?.storageClasses.supportedWriteClasses, ["STANDARD"])
})

test("invalid runtime features, session failures and timeouts never imply permission to edit or trigger v4", async () => {
  for (const error of [
    Response.json({ ...runtime, features: [...runtime.features, runtime.features[0]] }),
    Response.json({ ...runtime, features: [{ id: "replication.remoteTargets", supported: "yes" }] }),
    Response.json({ ...runtime, features: [{ id: "replication.remoteTargets", supported: true, reason: "UNKNOWN" }] }),
    Response.json({ error: { status: "AccessDenied" } }, { status: 403 }),
    new Response(null, { status: 401 }),
    new DOMException("timed out", "TimeoutError"),
  ]) {
    const { client, requests, handled } = fixture([
      Response.json(systemCapabilities),
      error instanceof Response ? error : Promise.reject(error),
    ])
    await assert.rejects(client.getRuntimeCapabilities())
    assert.deepEqual(requests, [probe, runtimeUrl])
    assert.deepEqual(handled, error instanceof Response && error.status === 401 ? [401] : [])
  }
})

test("a missing runtime method fails closed while release checks independently use v5", async () => {
  const { client, requests, handled } = fixture([
    Response.json({ ...capabilities, methods: ["GetReleaseInfo"] }),
    Response.json(release),
  ])
  await assert.rejects(client.getRuntimeCapabilities(), /Runtime capabilities unavailable/)
  assert.equal(getVersionCheckDisplayState(await client.getReleaseInfo(), false), "unavailable")
  assert.deepEqual(handled, [])
  assert.deepEqual(requests, [probe, releaseUrl])
})

test("release checks distinguish an unchecked server, an up-to-date release and an available update", async () => {
  const checked = { ...release, checkTime: "2026-05-11T00:01:00Z" }
  const { client, requests } = fixture([
    Response.json(systemCapabilities),
    Response.json(release),
    Response.json(checked),
    Response.json({ ...checked, availableVersion: "1.0.3" }),
  ])
  for (const expected of ["unavailable", "up_to_date", "update_available"]) {
    const value = await client.getReleaseInfo()
    assert.equal(value?.current_version, "1.0.2")
    assert.equal(getVersionCheckDisplayState(value, false), expected)
  }
  assert.deepEqual(requests, [probe, releaseUrl, releaseUrl, releaseUrl])
})

test("release check errors stay local, and disabled methods stay unavailable", async () => {
  for (const response of [
    Response.json({ ...release, currentVersion: "   " }),
    Response.json({ ...release, checkTime: "invalid" }),
    new Response(null, { status: 403 }),
  ]) {
    const { client, requests, handled } = fixture([Response.json(systemCapabilities), response])
    await assert.rejects(client.getReleaseInfo())
    assert.deepEqual(handled, [])
    assert.deepEqual(requests, [probe, releaseUrl])
  }
  const old = { current_version: "1.0.2", latest_version: "1.0.3", update_available: true }
  const { client, requests } = fixture([Response.json(old)], "legacy")
  await assert.rejects(client.getReleaseInfo())
  assert.deepEqual(requests, [])
})

const kvCapabilities = { ...capabilities, methods: ["GetKvOverview"] }
const kvUrl = `${origin}/rustfs/admin/v5/buckets/photos/kvOverview`
const sampleUrl = kvUrl + "?includeSample=true"
const placement = { version: "18446744073709551615", hash: "rendezvous", replicas: 2, nodes: [{ node: "", drives: 2 }] }
const overview = { name: "buckets/photos/kvOverview", bindingEtag: '"binding-1"', placement }
const sampleItem = {
  key: "a/b+%",
  sizeBytes: "9007199254740993",
  etag: '"entry"',
  lastModified: "2026-02-03T04:05:06Z",
}
const engine: Pick<KvClient, "placement"> = { placement: async () => assert.fail("unexpected engine probe") }
const verifyUrl = origin + "/rustfs/admin/v5/buckets/photos/kvEntries:verifyRead"
const verifyMethods = "GetKvOverview,VerifyKvEntryRead"
const verifyCapabilities = { ...capabilities, methods: verifyMethods.split(",") }

test("KV verification reuses the displayed binding and keeps zero bytes distinct from a confirmed miss", async () => {
  const { client, requests, options } = fixture(
    [
      verifyCapabilities,
      overview,
      { state: "READABLE", bytesVerified: "0" },
      { state: "READABLE", bytesVerified: "9007199254740993" },
      { state: "MISSING" },
    ].map((value) => Response.json(value)),
    "auto",
    baseUrl,
    verifyMethods,
  )
  const { bindingEtag } = await client.getKvOverview("photos", false)
  const run = (key: string) => client.verifyKvEntryRead("photos", key, bindingEtag)
  assert.deepEqual(await run("a/ +%"), { state: "readable", bytesVerified: 0n })
  assert.deepEqual(await run("🚀".repeat(256)), { state: "readable", bytesVerified: 9007199254740993n })
  assert.deepEqual(await run("absent"), { state: "missing" })
  assert.deepEqual(requests, [probe, kvUrl, verifyUrl, verifyUrl, verifyUrl])
  assert.deepEqual(JSON.parse(options[2]?.body as string), { key: "a/ +%", bindingEtag: overview.bindingEtag })
})

test("explicit reads require a verified binding and the V5 method", async () => {
  for (const [mode, methods, available, binding] of [
    ["legacy", verifyMethods, verifyCapabilities, undefined],
    ["auto", "VerifyKvEntryRead", verifyCapabilities, undefined],
    ["auto", "GetKvOverview,GetStorageUnits", verifyCapabilities, overview.bindingEtag],
    ["auto", "GetKvOverview", verifyCapabilities, overview.bindingEtag],
    ["auto", verifyMethods, kvCapabilities, overview.bindingEtag],
  ] as const) {
    const { client, requests } = fixture([Response.json(available), Response.json(overview)], mode, baseUrl, methods)
    await assert.rejects(client.verifyKvEntryRead("photos", "entry", binding), /verification capability unavailable/)
    assert.deepEqual(requests, mode === "legacy" ? [] : [probe])
  }
  const { client, requests } = fixture(
    [Response.json(kvCapabilities), Response.json({ ...overview, bindingEtag: '"changed"' })],
    "auto",
    baseUrl,
    verifyMethods,
  )
  const old = bindKvClient(engine, "photos", overview.bindingEtag, client)
  await assert.rejects(old.placement("photos"), /binding changed/)
  assert.deepEqual(requests, [probe, kvUrl])
})

test("invalid KV targets and unquoted or oversized bindings never reach either read protocol", async () => {
  const { client, requests } = fixture([Response.json(verifyCapabilities)], "auto", baseUrl, verifyMethods)
  const run = (key: string, etag = overview.bindingEtag, bucket = "photos") =>
    client.verifyKvEntryRead(bucket, key, etag)
  for (const key of ["", "bad\u0000key", "bad/../key", "🚀".repeat(257), "\uD800"])
    await assert.rejects(run(key), /Invalid KV target/)
  for (const etag of ["", "binding", 'W/"weak"', '""', '"x"y"'])
    await assert.rejects(run("ok", etag), /Invalid KV binding/)
  await assert.rejects(run("ok", overview.bindingEtag, "../photos"), /Invalid KV target/)
  await assert.rejects(run("ok", '"' + "中".repeat(6000) + '"'), /16 KiB/)
  assert.deepEqual(requests, [probe])
})

test("KV verification errors never turn into misses or trigger a native replay", async () => {
  const responses: Array<Response | Promise<Response>> = [Response.json(verifyCapabilities)]
  const { client, session, requests } = fixture(responses, "auto", baseUrl, verifyMethods)
  const run = (signal?: AbortSignal) => client.verifyKvEntryRead("photos", "key", overview.bindingEtag, signal)
  const invalid = [
    null,
    {},
    { state: "UNKNOWN" },
    { state: "missing" },
    { state: "MISSING", bytesVerified: "0" },
    { state: "MISSING", data: "bad" },
    { state: "READABLE" },
    { state: "READABLE", bytesVerified: "0", metadata: {} },
    ...[0, null, "", "00", "-1", "1.5", "18446744073709551616"].map((bytesVerified) => ({
      state: "READABLE",
      bytesVerified,
    })),
  ]
  for (const body of invalid) {
    responses.push(Response.json(body))
    await assert.rejects(run(), /KV read verification|uint64|Uint64/)
  }
  const statuses = [401, 403, 404, 409, 413, 429, 500, 503, 504]
  for (const status of statuses) {
    responses.push(Response.json({ error: { status: status === 409 ? "ABORTED" : "OTHER" } }, { status }))
    await assert.rejects(run(), { status })
  }
  responses.push(Promise.reject(new DOMException("Timeout", "TimeoutError")))
  await assert.rejects(run(), { name: "TimeoutError" })
  await assert.rejects(run(AbortSignal.abort()), { name: "AbortError" })
  const late = Promise.withResolvers<Response>()
  responses.push(late.promise)
  const task = run()
  await new Promise<void>((resolve) => setImmediate(resolve))
  session.abort()
  late.resolve(Response.json({ state: "MISSING" }))
  await assert.rejects(task, { name: "AbortError" })
  assert.deepEqual(requests, [probe, ...Array(invalid.length + statuses.length + 2).fill(verifyUrl)])
})

test("one overview returns exact placement and up to four samples, copying only authorized placement fields", async () => {
  const { client, requests } = fixture([
    Response.json(kvCapabilities),
    Response.json({
      ...overview,
      placement: { ...placement, internal: "skip", nodes: [{ ...placement.nodes[0], details: "skip" }] },
      sampleState: "AVAILABLE",
      sample: [sampleItem],
    }),
  ])
  const result = await client.getKvOverview("photos", true)
  assert.deepEqual(requests, [probe, sampleUrl])
  assert.equal(result.bindingEtag, overview.bindingEtag)
  assert.deepEqual(JSON.parse(result.placement.raw), placement)
  assert.deepEqual(result.sample, {
    state: "AVAILABLE",
    items: [
      {
        key: sampleItem.key,
        size: 9007199254740993n,
        etag: sampleItem.etag,
        lastModified: new Date(sampleItem.lastModified),
      },
    ],
  })
})

test("a denied or unavailable sample keeps placement without a list retry, distinct from an empty cache", async () => {
  for (const sampleState of ["PERMISSION_DENIED", "UNAVAILABLE", "AVAILABLE"]) {
    const { client, requests } = fixture([
      Response.json(kvCapabilities),
      Response.json({ ...overview, sampleState, ...(sampleState === "AVAILABLE" ? { sample: [] } : {}) }),
    ])
    const result = await client.getKvOverview("photos", true)
    assert.equal(result.placement.version, placement.version)
    assert.deepEqual(
      result.sample,
      sampleState === "AVAILABLE" ? { state: sampleState, items: [] } : { state: sampleState },
    )
    assert.deepEqual(requests, [probe, sampleUrl])
  }
})

test("a placement-only KV request never includes samples, and a recreated binding blocks later operations", async () => {
  const { client, requests } = fixture([
    Response.json(kvCapabilities),
    Response.json(overview),
    Response.json({ ...overview, bindingEtag: '"binding-2"' }),
  ])
  const snapshot = await client.getKvOverview("photos", false)
  assert.equal(snapshot.sample, undefined)
  const bound = bindKvClient(
    { ...engine, remove: async () => assert.fail("unexpected delete") },
    "photos",
    snapshot.bindingEtag,
    client,
  )
  await assert.rejects(
    removeCacheBucket(bound, "photos", false, "photos", async () => true),
    /binding changed/i,
  )
  assert.deepEqual(requests, [probe, kvUrl, kvUrl])
})

test("missing KV overview, service failure and invalid response all fail without a native retry", async () => {
  const old = fixture([Response.json(capabilities)])
  await assert.rejects(old.client.getKvOverview("photos", true), /overview capability unavailable/)
  assert.deepEqual(old.requests, [probe])
  const ok = { ...overview, sampleState: "AVAILABLE", sample: [sampleItem] }
  for (const response of [
    new Response(null, { status: 403 }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 503 }),
    Response.json({ ...ok, name: "buckets/other/kvOverview" }),
    Response.json({ ...ok, bindingEtag: "unquoted" }),
    Response.json({ ...ok, placement: { ...placement, version: 9007199254740992 } }),
    Response.json({ ...ok, placement: { ...placement, nodes: [] } }),
    Response.json({ ...overview, sampleState: "UNAVAILABLE", sample: [sampleItem] }),
    Response.json({
      ...overview,
      sampleState: "AVAILABLE",
      sample: Array.from({ length: 5 }, (_, i) => ({ ...sampleItem, key: String(i) })),
    }),
    Response.json({ ...overview, sampleState: "AVAILABLE", sample: [sampleItem, sampleItem] }),
    Response.json({
      ...overview,
      sampleState: "AVAILABLE",
      sample: [{ ...sampleItem, sizeBytes: "18446744073709551616" }],
    }),
    Response.json({ ...overview, sampleState: "AVAILABLE", sample: [{ ...sampleItem, lastModified: "invalid" }] }),
    Response.json(overview),
  ]) {
    const { client, requests } = fixture([Response.json(kvCapabilities), response])
    await assert.rejects(client.getKvOverview("photos", true))
    assert.deepEqual(requests, [probe, sampleUrl])
  }
})

test("KV reads reject unsolicited samples and timeouts without inspecting the engine", async () => {
  const responses: Array<Response | Promise<Response>> = [
    Response.json(kvCapabilities),
    Response.json({ ...overview, sampleState: "AVAILABLE", sample: [] }),
  ]
  const { client, requests } = fixture(responses)
  await assert.rejects(client.getKvOverview("photos", false), /Unexpected KV sample/)
  const timeout = Promise.reject<Response>(new DOMException("timeout", "TimeoutError"))
  responses.push(timeout)
  await assert.rejects(client.getKvOverview("photos", true), { name: "TimeoutError" })
  assert.deepEqual(requests, [probe, kvUrl, sampleUrl])
})

test("KV cancellation during discovery skips both the overview and the engine fallback", async () => {
  const gate = Promise.withResolvers<Response>()
  const { client, requests } = fixture([gate.promise])
  const controller = new AbortController()
  const reading = client.getKvOverview("photos", true, controller.signal)
  controller.abort()
  gate.resolve(Response.json(kvCapabilities))
  await assert.rejects(reading, { name: "AbortError" })
  assert.deepEqual(requests, [probe])
})

const listingCapabilities = {
  ...capabilities,
  features: ["OBJECT_MANAGEMENT_V2/ListObjectEntries"],
  methods: ["GetApiCapabilities", "ListBucketSummaries", "ListObjectEntries"],
  supportedViews: [{ method: "ListBucketSummaries", views: ["BASIC", "FULL", "CATALOG"] }],
}
const directory = {
  bucket: "photos",
  prefix: "目录 +%/",
  deletedView: "HIDE" as const,
  pageSize: 100,
  search: "  中文 +%  ",
}
const directoryBody = { objectEntries: [], commonPrefixes: [], versioning: { state: "NOT_CONFIGURED" } }
const zipOffer = {
  ...listingCapabilities,
  features: ["OBJECT_MANAGEMENT_V2/CreateObjectZipDownload", "OBJECT_MANAGEMENT_V2/ReadObjectDownload"],
  methods: [...listingCapabilities.methods, "CreateObjectZipDownload"],
}
const zipId = "2837e54e-a409-4d8e-b907-caf9380db3d6"
const zipSelection = {
  bucket: "photos",
  basePrefix: "目录 +%/",
  rows: [
    { Key: "目录 +%/plain?.txt", type: "object" as const, VersionId: "null" },
    { Key: "目录 +%/nested/", type: "prefix" as const },
  ],
}
const zipTicket = {
  name: "objectZipDownloads/" + zipId,
  artifact: "/rustfs/admin/media/objectDownloads/zip-" + zipId,
  expireTime: "2099-01-01T00:00:00Z",
}

test("ZIP creation binds literal keys, optional versions and prefixes to one management request", async (t) => {
  t.mock.method(crypto, "randomUUID", () => zipId)
  const f = fixture(
    [Response.json(zipOffer), Response.json(zipTicket)],
    "auto",
    baseUrl,
    "CreateObjectZipDownload,ReadObjectDownload",
  )
  const create = await f.client.getObjectZipDownload(true)
  assert.ok(create)
  assert.deepEqual(await create(zipSelection), {
    uri: zipTicket.artifact,
    expireTime: zipTicket.expireTime,
    contentType: "application/zip",
  })
  assert.equal(f.requests.length, 2)
  assert.match(
    f.requests[1],
    /\/proxy\/rustfs\/admin\/objectZipDownloads\?requestId=[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )
  assert.equal(f.options[1]?.method, "POST")
  assert.deepEqual(JSON.parse(String(f.options[1]?.body)), {
    bucket: "photos",
    basePrefix: "目录 +%/",
    objects: [{ object: "目录 +%/plain?.txt", versionId: "null" }],
    prefixes: ["目录 +%/nested/"],
    fileName: "目录 +%.zip",
    delivery: "ADMIN_MEDIA",
  })
})

test("ZIP selection rejects empty, mixed, ambiguous and out-of-scope paths before creating a ticket", async () => {
  const f = fixture([Response.json(zipOffer)], "auto", baseUrl, "CreateObjectZipDownload,ReadObjectDownload")
  const create = await f.client.getObjectZipDownload(true)
  assert.ok(create)
  const [item, folder] = zipSelection.rows
  for (const rows of [
    [],
    [{ ...item, Key: "other/object" }],
    [{ ...item, Key: "目录 +%/../secret" }],
    [{ ...item, VersionId: "" }],
    [item, { ...item, VersionId: zipId }],
    [{ ...folder, Key: "other/" }],
    [{ ...folder, Key: "目录 +%/missing-slash" }],
    Array(1001).fill(item),
  ])
    await assert.rejects(create({ ...zipSelection, rows }))
  assert.deepEqual(f.requests, [probe])
})

test("ZIP negotiation requires management support and never retries an expired or rejected ticket", async (t) => {
  t.mock.method(crypto, "randomUUID", () => zipId)
  const disabled = fixture([], "legacy")
  assert.equal(await disabled.client.getObjectZipDownload(), undefined)
  assert.deepEqual(disabled.requests, [])
  const old = fixture(
    [Response.json(listingCapabilities)],
    "auto",
    baseUrl,
    "CreateObjectZipDownload,ReadObjectDownload",
  )
  assert.equal(await old.client.getObjectZipDownload(), undefined)
  assert.deepEqual(old.requests, [probe])
  for (const response of [
    ...[403, 404, 409, 503].map((status) => Response.json({}, { status })),
    ...[
      { expireTime: "2001-01-01T00:00:00Z" },
      { expireTime: "expired" },
      { name: "objectZipDownloads/other" },
      { artifact: "https://other.example.test" + zipTicket.artifact },
      { artifact: "//other.example.test" + zipTicket.artifact },
      { artifact: zipTicket.artifact + "&token=again" },
      { artifact: zipTicket.artifact + "#download" },
      { artifact: zipTicket.artifact.replace("/media/", "/media/v5/") },
    ].map((change) => Response.json({ ...zipTicket, ...change })),
  ]) {
    const f = fixture(
      [Response.json(zipOffer), response],
      "auto",
      baseUrl,
      "CreateObjectZipDownload,ReadObjectDownload",
    )
    const create = await f.client.getObjectZipDownload(true)
    assert.ok(create)
    await assert.rejects(create(zipSelection))
    assert.equal(f.requests.length, 2)
  }
})
const listing = { view: "FULL" as const, pageSize: 50 }
const siteMethods = "GetSiteReplication,GetSiteReplicationStatus"
const siteOffer = {
  ...capabilities,
  features: ["SITE_DRIFT_PAGING"],
  methods: ["GetApiCapabilities", "GetSiteReplication", "GetSiteReplicationStatus"],
  supportedViews: [{ method: "GetSiteReplication", views: ["BASIC", "HEALTH"] }],
}
const sitePath = origin + "/rustfs/admin/v5/siteReplication"
const siteTopology = {
  name: "siteReplication",
  enabled: true,
  etag: '"topology"',
  sites: ["west", "east"].map((id) => ({
    name: "replicationSites/" + id,
    displayName: id,
    s3Endpoint: "https://" + id + ".example.test",
    adminEndpoint: "https://" + id + "-admin.example.test",
    state: "ENABLED",
    etag: '"' + id + '"',
    options: {
      sync: "ENABLED",
      replicateIlmExpiry: false,
      bandwidthSet: true,
      bandwidthLimitPerBucket: "9007199254740993",
    },
  })),
}
const siteStatus = {
  name: "siteReplication/status",
  state: "DEGRADED",
  unreachable: ["replicationSites/east"],
  sampleTime: "2026-01-02T00:00:00Z",
  peers: [
    { site: "replicationSites/west", state: "REACHABLE", queue: { pendingCount: "0", failedCount: "0" } },
    {
      site: "replicationSites/east",
      state: "UNREACHABLE",
      lastError: { field: "site", reason: "PEER_UNREACHABLE", message: "remote details" },
      queue: { pendingCount: "2", failedCount: "1" },
    },
  ],
  drift: [],
}
const siteOverview = {
  ...siteTopology,
  identityStatus: { state: "AVAILABLE" },
  localSite: "replicationSites/west",
  healthStatus: { state: "AVAILABLE" },
  health: siteStatus,
}

test("site HEALTH reads topology, management reachability and backlog once without exposing remote text", async () => {
  const f = fixture([Response.json(siteOffer), Response.json(siteOverview)], "auto", baseUrl, siteMethods)
  const data = await f.client.getSiteOverview("HEALTH")
  assert.equal(data?.name, "west")
  assert.equal(data?.localDeploymentId, "west")
  assert.equal(data?.sites[0].defaultBandwidth.limit, 9007199254740993n)
  assert.equal(data?.sites[0].endpoint, "https://west.example.test")
  assert.equal(data?.sites[0].adminEndpoint, "https://west-admin.example.test")
  assert.equal(data?.health?.level, "critical")
  assert.equal(data?.health?.connections.east.state, "offline")
  assert.equal(data?.health?.connections.east.error, undefined)
  assert.equal(data?.health?.drift, null)
  assert.equal(data?.retryStats?.pending, 2)
  assert.equal(data?.retryStats?.failed, 1)
  assert.deepEqual(f.requests, [probe, sitePath + "?view=HEALTH"])
})

test("site HEALTH never treats a redacted site write receipt as complete peer details", async () => {
  for (const field of ["state", "s3Endpoint", "options"]) {
    const sites = siteOverview.sites.map((site) => ({ ...site, [field]: undefined }))
    const f = fixture(
      [Response.json(siteOffer), Response.json({ ...siteOverview, sites })],
      "auto",
      baseUrl,
      siteMethods,
    )
    await assert.rejects(f.client.getSiteOverview("HEALTH"), /Invalid site replication response/)
    assert.deepEqual(f.requests, [probe, sitePath + "?view=HEALTH"])
  }
})

test("site HEALTH shares only concurrent scans and samples again on refresh", async () => {
  const pending = Promise.withResolvers<Response>()
  const f = fixture(
    [Response.json(siteOffer), pending.promise, Response.json(siteOverview)],
    "auto",
    baseUrl,
    siteMethods,
  )
  const initial = f.client.getSiteOverview("HEALTH")
  const simultaneous = f.client.getSiteOverview("HEALTH")
  pending.resolve(Response.json(siteOverview))
  const [first, second] = await Promise.all([initial, simultaneous])
  assert.equal(first?.localDeploymentId, "west")
  assert.equal(second?.localDeploymentId, "west")
  assert.deepEqual(f.requests, [probe, sitePath + "?view=HEALTH"])
  assert.equal((await f.client.getSiteOverview())?.name, "west")
  assert.equal(f.requests.length, 3)
})

test("site HEALTH hides unavailable identity and health sections without supplementary reads", async () => {
  for (const state of ["PERMISSION_DENIED", "UNAVAILABLE", "UNSUPPORTED", "UNKNOWN"]) {
    const f = fixture(
      [
        Response.json(siteOffer),
        Response.json({ ...siteOverview, identityStatus: { state }, healthStatus: { state } }),
      ],
      "auto",
      baseUrl,
      siteMethods,
    )
    const data = await f.client.getSiteOverview("HEALTH")
    assert.equal(data?.localDeploymentId, "")
    assert.equal(data?.name, "")
    assert.equal(data?.health, undefined)
    assert.equal(data?.retryStats, undefined)
    assert.equal(f.requests.length, 2)
  }
})

test("site HEALTH ignores stale sections and does not infer denied identity from endpoints", async () => {
  const stale = { state: "AVAILABLE", stale: true }
  const f = fixture(
    [
      Response.json(siteOffer),
      Response.json({ ...siteOverview, identityStatus: stale, healthStatus: stale }),
      Response.json({ ...siteOverview, identityStatus: { state: "PERMISSION_DENIED" } }),
    ],
    "auto",
    baseUrl,
    siteMethods,
  )
  const data = await f.client.getSiteOverview()
  assert.equal(data?.health, undefined)
  assert.equal(data?.name, "")
  const limited = await f.client.getSiteOverview("HEALTH")
  assert.equal(limited?.localDeploymentId, "")
  assert.equal(limited?.health?.level, "critical")
  assert.deepEqual(f.requests, [probe, sitePath + "?view=HEALTH", sitePath + "?view=HEALTH"])
})

test("site BASIC keeps status opt-in independent and never repeats failed reads", async () => {
  const basic = { ...siteOffer, supportedViews: undefined }
  const f = fixture([Response.json(basic), Response.json(siteTopology)], "auto", baseUrl, "GetSiteReplication")
  assert.equal((await f.client.getSiteOverview())?.health, undefined)
  assert.deepEqual(f.requests, [probe, sitePath + "?view=BASIC"])
  const failed = fixture(
    [Response.json(basic), Response.json(siteTopology), Response.json({}, { status: 403 })],
    "auto",
    baseUrl,
    siteMethods,
  )
  await assert.rejects(failed.client.getSiteOverview())
  assert.deepEqual(failed.requests, [probe, sitePath + "?view=BASIC", sitePath + "/status"])
})

test("site BASIC checks never fetch inventory; a BASIC-only page reads status only for enabled topology", async () => {
  const offer = { ...siteOffer, supportedViews: undefined }
  const f = fixture(
    [
      Response.json(offer),
      Response.json(siteTopology),
      Response.json(siteTopology),
      Response.json(siteStatus),
      Response.json({ ...siteTopology, enabled: false, sites: [] }),
    ],
    "auto",
    baseUrl,
    siteMethods,
  )
  assert.equal((await f.client.getSiteOverview("BASIC"))?.health, undefined)
  assert.equal((await f.client.getSiteOverview("HEALTH"))?.health?.level, "critical")
  assert.equal((await f.client.getSiteOverview("HEALTH"))?.enabled, false)
  assert.deepEqual(f.requests, [
    probe,
    sitePath + "?view=BASIC",
    sitePath + "?view=BASIC",
    sitePath + "/status",
    sitePath + "?view=BASIC",
  ])
})

test("site status projects stable drift reasons and never reports hidden queues as zero", async () => {
  const health = {
    ...siteStatus,
    state: "DRIFT",
    unreachable: [],
    peers: siteTopology.sites.map(({ name }) => ({ site: name, state: "REACHABLE" })),
    drift: [
      { field: "buckets/photos", reason: "BUCKET_MISMATCH" },
      { field: "groups/ops", reason: "GROUP_MISMATCH" },
    ],
  }
  const f = fixture(
    [Response.json(siteOffer), Response.json({ ...siteOverview, health })],
    "auto",
    baseUrl,
    siteMethods,
  )
  const data = await f.client.getSiteOverview("HEALTH")
  assert.equal(data?.health?.level, "degraded")
  assert.equal(data?.retryStats, undefined)
  assert.deepEqual(
    data?.health?.drift?.map(({ entity, name }) => [entity, name]),
    [
      ["bucket", "photos"],
      ["group", "ops"],
    ],
  )
})

const detailedHealth = {
  ...siteStatus,
  state: "DRIFT",
  unreachable: [],
  peers: siteTopology.sites.map(({ name }) => ({ site: name, state: "REACHABLE" })),
  drift: [{ field: "buckets/media", reason: "BUCKET_MISMATCH" }],
}

test("site details fetch only on demand and bind each cursor to its original selector and session", async () => {
  const status = { ...detailedHealth, peers: [detailedHealth.peers[1]] }
  const f = fixture(
    [
      Response.json(siteOffer),
      Response.json(siteOverview),
      Response.json({ ...status, nextPageToken: "next+/=" }),
      Response.json({ ...status, drift: [{ field: "groups/ops", reason: "GROUP_MISMATCH" }] }),
      Response.json({ ...detailedHealth, drift: [{ field: "users/a+b & c", reason: "USER_MISMATCH" }] }),
    ],
    "auto",
    baseUrl,
    siteMethods,
  )
  const data = await f.client.getSiteOverview()
  assert.ok(data?.details)
  assert.equal(f.requests.length, 2)
  const scope = { site: "east" }
  const result = await data.details(scope)
  scope.site = "west"
  assert.ok(result.next)
  assert.equal(result.health.drift?.[0].name, "media")
  const next = await result.next()
  assert.equal(next.health.drift?.[0].name, "ops")
  assert.equal(next.next, undefined)
  const user = await data.details({ user: "a+b & c" })
  assert.equal(user.health.drift?.[0].name, "a+b & c")
  assert.deepEqual(f.requests.slice(2), [
    sitePath + "/status?pageSize=10&site=replicationSites%2Feast",
    sitePath + "/status?pageSize=10&pageToken=next%2B%2F%3D&site=replicationSites%2Feast",
    sitePath + "/status?pageSize=10&user=users%2Fa%2Bb%20%26%20c",
  ])
  f.session.abort()
  await assert.rejects(result.next())
  assert.equal(f.requests.length, 5)
})

test("site details isolate bucket, policy, user, and group filters and reject crossed results", async () => {
  const filters = [
    ["bucket", "buckets"],
    ["policy", "policies"],
    ["user", "users"],
    ["group", "groups"],
  ] as const
  for (const [key, collection] of filters) {
    const status = {
      ...detailedHealth,
      drift: [{ field: collection + "/item", reason: key.toUpperCase() + "_MISMATCH" }],
    }
    const f = fixture(
      [Response.json(siteOffer), Response.json(siteOverview), Response.json(status), Response.json(status)],
      "auto",
      baseUrl,
      siteMethods,
    )
    const detail = (await f.client.getSiteOverview())?.details
    assert.ok(detail)
    assert.equal((await detail({ [key]: "item" })).health.drift?.[0].entity, key)
    assert.equal(f.requests[2], sitePath + "/status?pageSize=10&" + key + "=" + collection + "%2Fitem")
    await assert.rejects(detail({ [key]: "other" }))
    assert.equal(f.requests.length, 4)
  }
})

test("site details reject malformed selectors, mixed peers, duplicate pages, and errors without fallback", async () => {
  const row = { ...detailedHealth, nextPageToken: "same" }
  const f = fixture(
    [
      Response.json(siteOffer),
      Response.json(siteOverview),
      Response.json(row),
      Response.json(row),
      Response.json(row),
      Response.json({}, { status: 403 }),
    ],
    "auto",
    baseUrl,
    siteMethods,
  )
  const detail = (await f.client.getSiteOverview())?.details
  assert.ok(detail)
  for (const filter of [
    { site: "missing" },
    { site: "west" },
    { group: "../ops" },
    { policy: " untrimmed" },
    { bucket: "" },
    { user: "界".repeat(86) },
  ])
    await assert.rejects(detail(filter))
  assert.equal(f.requests.length, 2)
  await assert.rejects(detail({ site: "east" }))
  const result = await detail({})
  assert.ok(result.next)
  await assert.rejects(result.next())
  await assert.rejects(detail({}))
  assert.equal(f.requests.length, 6)
  assert.ok(f.requests.slice(2).every((url) => url.startsWith(sitePath + "/status?")))
})

test("site details stay unavailable when health or the separate method is not granted", async () => {
  for (const [offer, info] of [
    [{ ...siteOffer, methods: ["GetApiCapabilities", "GetSiteReplication"] }, siteOverview],
    [siteOffer, { ...siteOverview, healthStatus: { state: "PERMISSION_DENIED" } }],
  ]) {
    const f = fixture([Response.json(offer), Response.json(info)], "auto", baseUrl, siteMethods)
    assert.equal((await f.client.getSiteOverview())?.details, undefined)
    assert.equal(f.requests.length, 2)
  }
})

test("site discovery can select legacy only before a read; errors, inconsistent peers and mixed identities stop", async () => {
  const old = fixture([Response.json(capabilities)], "auto", baseUrl, siteMethods)
  assert.equal(await old.client.getSiteOverview("HEALTH"), undefined)
  assert.deepEqual(old.requests, [probe])
  const disabled = fixture([], "legacy")
  assert.equal(await disabled.client.getSiteOverview("HEALTH"), undefined)
  assert.deepEqual(disabled.requests, [])
  for (const response of [
    ...[403, 404, 503].map((status) => Response.json({}, { status })),
    ...[
      { localSite: "replicationSites/unknown" },
      {
        sites: [
          siteTopology.sites[0],
          { ...siteTopology.sites[1], adminEndpoint: "https://wrong.example.test?detail=private" },
        ],
      },
      { sites: [siteTopology.sites[0], siteTopology.sites[0]] },
      { health: { ...siteStatus, unreachable: [] } },
      { health: { ...siteStatus, peers: [] } },
      { health: { ...siteStatus, state: "HEALTHY" } },
      {
        health: {
          ...siteStatus,
          peers: [siteStatus.peers[0], { ...siteStatus.peers[1], queue: { pendingCount: "-1", failedCount: "0" } }],
        },
      },
    ].map((change) => Response.json({ ...siteOverview, ...change })),
  ]) {
    const f = fixture([Response.json(siteOffer), response], "auto", baseUrl, siteMethods)
    await assert.rejects(f.client.getSiteOverview("HEALTH"))
    assert.deepEqual(f.requests, [probe, sitePath + "?view=HEALTH"])
  }
})
const summaryBody = { bucketSummaries: [] }
const kindOffer = { ...listingCapabilities, features: ["BUCKET_KIND_FILTER"] }

test("bucket kinds select separate server pages and preserve public vector identities", async () => {
  const item = { name: "buckets/photos", bucket: "photos" }
  const vector = {
    ...item,
    name: "vectorBuckets/photos",
    kind: "VECTOR",
    arn: "arn:aws:s3vectors:us-east-1::bucket/photos",
    createTime: "2026-01-01T00:00:00Z",
  }
  const f = fixture([
    Response.json(kindOffer),
    Response.json({ bucketSummaries: [{ ...item, kind: "GENERAL" }], nextPageToken: "other" }),
    Response.json({
      bucketSummaries: [
        {
          ...item,
          kind: "TABLE",
          catalogStatus: { state: "AVAILABLE" },
          catalog: { enabled: true, disableSupported: true },
        },
      ],
    }),
    Response.json({ bucketSummaries: [vector] }),
  ])
  const general = await f.client.listBucketSummaries({ ...listing, kind: "GENERAL", search: "photo" })
  assert.equal(general?.kind, "GENERAL")
  assert.equal(general?.nextPageToken, "other")
  const tables = await f.client.listBucketSummaries({ ...listing, kind: "TABLE", view: "CATALOG" })
  assert.equal(tables?.rows[0].Catalog?.enabled, true)
  const vectors = await f.client.listBucketSummaries({ ...listing, kind: "VECTOR", view: "BASIC", search: "pho" })
  assert.equal(vectors?.rows[0].Name, "photos")
  assert.equal(vectors?.rows[0].VectorBucketArn, vector.arn)
  assert.equal(vectors?.rows[0].deleteBucket, undefined)
  const params = f.requests.slice(1).map((url) => new URL(url).searchParams)
  assert.deepEqual(
    params.map((p) => p.get("kind")),
    ["GENERAL", "TABLE", "VECTOR"],
  )
  assert.equal(params[0].get("filter"), 'bucket : "photo"')
  assert.equal(params[2].get("filter"), null)
  assert.equal(params[2].get("prefix"), "pho")
})

test("all S3 bucket searches omit the kind filter even with an account-wide Table grant", async () => {
  const reports = { name: "buckets/reports", bucket: "reports" }
  const f = fixture([
    Response.json(kindOffer),
    Response.json(summaryBody),
    Response.json({ bucketSummaries: [reports] }),
    new Response(null, { status: 403 }),
  ])
  const search = { ...listing, search: "reports" }
  const general = { ...search, kind: "GENERAL" as const }
  const canReadKind = async () => true
  assert.deepEqual((await f.client.listBucketSummaries(general, undefined, canReadKind))?.rows, [])
  const all = await f.client.listBucketSummaries(search, undefined, canReadKind)
  assert.equal(all?.rows[0].Name, "reports")
  await assert.rejects(f.client.listBucketSummaries(general, undefined, canReadKind), { status: 403 })
  assert.deepEqual(
    f.requests.slice(1).map((url) => {
      const params = new URL(url).searchParams
      return [params.get("kind"), params.get("filter")]
    }),
    [
      ["GENERAL", 'bucket : "reports"'],
      [null, 'bucket : "reports"'],
      ["GENERAL", 'bucket : "reports"'],
    ],
  )
})

test("classifying buckets requires an advertised selector and a catalog grant", async () => {
  for (const offer of [listingCapabilities, kindOffer]) {
    const f = fixture([Response.json(offer), Response.json(summaryBody)])
    let calls = 0
    const page = await f.client.listBucketSummaries({ ...listing, kind: "GENERAL" }, undefined, async () => {
      calls++
      return false
    })
    assert.equal(page?.kind, undefined)
    assert.equal(calls, offer === kindOffer ? 1 : 0)
    assert.equal(new URL(f.requests[1]).searchParams.has("kind"), false)
  }
  const legacy = fixture([Response.json(listingCapabilities)])
  assert.equal(await legacy.client.listBucketSummaries({ ...listing, kind: "VECTOR" }), undefined)
  assert.equal(await legacy.client.listBucketSummaries({ ...listing, kind: "TABLE", allowS3: false }), undefined)
  await assert.rejects(legacy.client.listBucketSummaries({ ...listing, kind: "TABLE", pageToken: "typed" }))
  assert.deepEqual(legacy.requests, [probe])
})

test("Vector listing can start on the management Vector API but cannot migrate an Admin cursor", async () => {
  const query = { ...listing, view: "BASIC" as const, kind: "VECTOR" as const }
  for (const offer of [capabilities, listingCapabilities, { ...kindOffer, supportedViews: undefined }]) {
    const f = fixture([Response.json(offer)])
    assert.equal(await f.client.listBucketSummaries(query), undefined)
    await assert.rejects(f.client.listBucketSummaries({ ...query, pageToken: "typed" }), /capability changed/)
    assert.deepEqual(f.requests, [probe])
  }
  const denied = fixture([Response.json(kindOffer), new Response(null, { status: 403 })])
  await assert.rejects(denied.client.listBucketSummaries(query), { status: 403 })
  assert.equal(denied.requests.length, 2)
})

test("management-only listings stop before reusing a typed cursor after the catalog grant is withdrawn", async () => {
  const f = fixture([Response.json(kindOffer), Response.json({ ...summaryBody, nextPageToken: "typed" })])
  const query = { ...listing, kind: "GENERAL" as const }
  const page = await f.client.listBucketSummaries(query, undefined, async () => true)
  assert.equal(new URL(f.requests[1]).searchParams.get("kind"), "GENERAL")
  assert.equal(page?.nextPageToken, "typed")
  await assert.rejects(
    f.client.listBucketSummaries({ ...query, pageToken: page.nextPageToken }, undefined, async () => false),
    /Bucket listing capability changed/,
  )
  assert.equal(f.requests.length, 2)
})

test("bucket summaries reject missing or inconsistent family information", async () => {
  for (const row of [
    {},
    { kind: "GENERAL" },
    { kind: "TABLE", catalogStatus: { state: "AVAILABLE" }, catalog: { enabled: false, disableSupported: true } },
  ]) {
    const f = fixture([
      Response.json(kindOffer),
      Response.json({ bucketSummaries: [{ name: "buckets/photos", bucket: "photos", ...row }] }),
    ])
    await assert.rejects(f.client.listBucketSummaries({ ...listing, view: "CATALOG", kind: "TABLE" }))
  }
})

const deleteOffer = { ...listingCapabilities, methods: [...listingCapabilities.methods, "DeleteBucket"] }
const deleteMethods = "ListBucketSummaries,DeleteBucket"
const deletePage = {
  bucketSummaries: [
    { name: "buckets/photos", bucket: "photos", etag: '"generation+/="' },
    { name: "buckets/missing", bucket: "missing" },
  ],
}

test("bucket deletion uses the listed generation once and does not probe objects", async () => {
  const f = fixture(
    [Response.json(deleteOffer), Response.json(deletePage), Response.json({})],
    "auto",
    baseUrl,
    deleteMethods,
  )
  const page = await f.client.listBucketSummaries(listing)
  assert.equal(page?.rows[1].deleteBucket, null)
  const remove = page?.rows[0].deleteBucket
  assert.ok(remove)
  await remove()
  assert.deepEqual(f.requests, [
    probe,
    origin + "/rustfs/admin/v5/bucketSummaries?pageSize=50",
    origin + "/rustfs/admin/v5/buckets/photos?etag=%22generation%2B%2F%3D%22",
  ])
  assert.equal(f.options[2]?.method, "DELETE")
  assert.equal(f.options[2]?.body, undefined)
  assert.equal(new Headers(f.options[2]?.headers).get("X-Amz-Content-Sha256"), createHash("sha256").digest("hex"))
})

test("bucket deletion selects native only when the listed action was never enabled", async () => {
  for (const [offer, methods] of [
    [listingCapabilities, deleteMethods],
    [deleteOffer, "ListBucketSummaries"],
  ] as const) {
    const f = fixture([Response.json(offer), Response.json(deletePage)], "auto", baseUrl, methods)
    const page = await f.client.listBucketSummaries(listing)
    assert.equal(page?.rows[0].deleteBucket, undefined)
    assert.equal(f.requests.length, 2)
  }
  const f = fixture([Response.json(deleteOffer), Response.json(deletePage)], "auto", baseUrl, deleteMethods)
  const page = await f.client.listBucketSummaries({ view: "BASIC", pageSize: 50 })
  assert.equal(page?.rows[0].deleteBucket, undefined)
})

test("a stale page, error or malformed delete receipt cannot replay or switch protocols", async () => {
  for (const response of [
    undefined,
    Response.json({ deleted: true }),
    Response.json(null),
    ...[403, 409, 503].map((status) => Response.json({}, { status })),
  ]) {
    const f = fixture(
      [Response.json(deleteOffer), Response.json(deletePage), ...(response ? [response] : [])],
      "auto",
      baseUrl,
      deleteMethods,
    )
    const page = new AbortController()
    const remove = (await f.client.listBucketSummaries(listing, page.signal))?.rows[0].deleteBucket
    assert.ok(remove)
    if (!response) page.abort()
    await assert.rejects(remove())
    assert.equal(f.requests.length, response ? 3 : 2)
  }
})

test("listing method and view controls are independent and choose legacy only before a request", async () => {
  const legacy = fixture([], "legacy")
  assert.equal(await legacy.client.selectObjectEntries(), undefined)
  await assert.rejects(legacy.client.listBucketSummaries(listing), /Bucket listing capability changed/)
  assert.deepEqual(legacy.requests, [])
  const bucketOnly = fixture(
    [Response.json(listingCapabilities), Response.json(summaryBody)],
    "auto",
    baseUrl,
    "ListBucketSummaries",
  )
  assert.equal(await bucketOnly.client.selectObjectEntries(), undefined)
  assert.deepEqual((await bucketOnly.client.listBucketSummaries(listing))?.rows, [])
  assert.equal(bucketOnly.requests.length, 2)
  const objectOnly = fixture(
    [Response.json(listingCapabilities), Response.json(directoryBody)],
    "auto",
    baseUrl,
    "ListObjectEntries",
  )
  await assert.rejects(objectOnly.client.listBucketSummaries(listing), /Bucket listing capability changed/)
  const read = await objectOnly.client.selectObjectEntries()
  assert.ok(read)
  assert.deepEqual((await read(directory)).Contents, [])
  assert.equal(objectOnly.requests.length, 2)
  const full = fixture([
    Response.json({ ...listingCapabilities, supportedViews: undefined }),
    Response.json(summaryBody),
  ])
  for (const view of ["BASIC", "CATALOG"] as const)
    await assert.rejects(full.client.listBucketSummaries({ ...listing, view }), /Bucket listing capability changed/)
  assert.deepEqual((await full.client.listBucketSummaries(listing))?.rows, [])
  assert.equal(full.requests.length, 2)
  const explicit = fixture([
    Response.json({ ...listingCapabilities, supportedViews: [{ method: "ListBucketSummaries", views: ["BASIC"] }] }),
  ])
  await assert.rejects(explicit.client.listBucketSummaries(listing), /Bucket listing capability changed/)
  assert.deepEqual(explicit.requests, [probe])
})

test("bucket filters and literal prefixes, raw object keys and cursors survive one signed request per page", async () => {
  const token = "next+%/?=&"
  const { client, requests } = fixture([
    Response.json(listingCapabilities),
    Response.json({ ...summaryBody, nextPageToken: token }),
    Response.json(summaryBody),
    Response.json({ ...directoryBody, nextPageToken: token }),
    Response.json({
      ...directoryBody,
      objectEntries: [{ object: directory.prefix + "中文 +%", sizeBytes: "9007199254740993" }],
    }),
  ])
  const q = { ...listing, search: 'hello "notes"', orderBy: "createTime desc" as const, view: "BASIC" as const }
  const first = await client.listBucketSummaries(q)
  await client.listBucketSummaries({ ...q, pageToken: first?.nextPageToken })
  const read = await client.selectObjectEntries()
  assert.ok(read)
  const empty = await read(directory)
  assert.deepEqual(empty.Contents, [])
  const more = await read({ ...directory, pageToken: empty.NextContinuationToken })
  assert.equal(more.Contents[0].Size, 9007199254740993n)
  assert.equal(more.Contents[0].Key, "目录 +%/中文 +%")
  assert.equal(requests.length, 5)
  for (const [index, url] of requests.slice(1).entries()) {
    const { pathname, searchParams } = new URL(url)
    assert.equal(searchParams.get("pageToken"), index % 2 ? token : null)
    assert.equal(
      pathname,
      "/proxy/rustfs/admin/" + (index <= 1 ? "v5/bucketSummaries" : "buckets/photos/objectEntries"),
    )
    if (index <= 1) {
      assert.equal(searchParams.get("filter"), 'bucket : "hello \\"notes\\""')
      assert.equal(searchParams.get("orderBy"), "createTime desc")
      assert.equal(searchParams.get("view"), "BASIC")
    } else {
      assert.equal(searchParams.get("prefix"), directory.prefix)
      assert.equal(searchParams.get("search"), directory.search.trim())
      assert.equal(searchParams.get("delimiter"), "/")
      assert.equal(searchParams.get("deletedView"), "HIDE")
      assert.match(url, /%20%2B%25%2F/)
    }
  }
})

test("revoking a capability between pages never forwards a continuation to S3 or a different endpoint", async (t) => {
  let now = 10_000
  t.mock.method(Date, "now", () => now)
  const { client, requests } = fixture([
    Response.json(listingCapabilities),
    Response.json({ ...summaryBody, nextPageToken: "older" }),
    Response.json({ ...directoryBody, nextPageToken: "older" }),
    Response.json(capabilities),
  ])
  const first = await client.listBucketSummaries(listing)
  const read = await client.selectObjectEntries()
  assert.ok(read)
  const objects = await read(directory)
  now += 60_000
  await assert.rejects(
    client.listBucketSummaries({ ...listing, pageToken: first?.nextPageToken }),
    /capability changed/,
  )
  await assert.rejects(read({ ...directory, pageToken: objects.NextContinuationToken }), /capability changed/)
  assert.equal(await client.selectObjectEntries(), undefined)
  assert.equal(requests.length, 4)
  assert.equal(requests.at(-1), probe)
})

test("directory access failures, timeouts and ambiguous bucket segments cannot select a second transport", async () => {
  for (const status of [401, 403, 404, 409, 503]) {
    const { client, requests, handled } = fixture([
      Response.json(listingCapabilities),
      new Response(null, { status }),
      new Response(null, { status }),
    ])
    await assert.rejects(client.listBucketSummaries(listing), { status })
    const read = await client.selectObjectEntries()
    assert.ok(read)
    await assert.rejects(read(directory), { status })
    assert.equal(requests.length, 3)
    assert.deepEqual(handled, status === 401 ? [401, 401] : [])
  }
  const failure = Promise.withResolvers<Response>()
  const { client, requests } = fixture([Response.json(listingCapabilities), failure.promise])
  const read = await client.selectObjectEntries()
  assert.ok(read)
  for (const bucket of ["..", "photos%2Fprivate", "logs/archive", "a\\b"])
    await assert.rejects(read({ ...directory, bucket }), /Invalid listing bucket/)
  const pending = read(directory)
  failure.reject(new DOMException("timeout", "TimeoutError"))
  await assert.rejects(pending, { name: "TimeoutError" })
  assert.equal(requests.length, 2)
  const session = fixture([Response.json(listingCapabilities)])
  const stale = await session.client.selectObjectEntries()
  assert.ok(stale)
  session.session.abort()
  await assert.rejects(stale(directory), { name: "AbortError" })
  assert.deepEqual(session.requests, [probe])
})

const detailMethods = ["GetBucketSettings", "InspectObject", "SearchObjectVersions"]
const detailsProbe = {
  ...capabilities,
  methods: detailMethods,
  features: ["OBJECT_MANAGEMENT_V2/InspectObject", "OBJECT_MANAGEMENT_V2/SearchObjectVersions"],
}
const target = { object: "目录 +%/item\n☃?#" }
const kvSettings = {
  name: "buckets/photos/settings",
  sections: { tags: { state: "AVAILABLE", etag: '"tags"' }, policy: { state: "PERMISSION_DENIED" } },
  tags: [{ key: "team", value: "ice" }],
  bindingEtag: '"binding"',
}
const tagEditMethods = ["GetBucketSettings", "UpdateBucketSettings", "ClearBucketSetting"]
const tagEditCapabilities = { ...capabilities, methods: tagEditMethods }
const tagSettingsUrl = `${origin}/rustfs/admin/v5/buckets/photos/settings`
const tagRevision = { etag: '"tags"', bindingEtag: '"binding"' }
const nextTags = [{ Key: "team", Value: "雪" }]
const patchedTags = {
  name: "buckets/photos/settings",
  sections: { tags: { state: "AVAILABLE", etag: '"tag-next"' } },
  tags: [{ key: "team", value: "雪" }],
  bindingEtag: '"binding"',
}

test("uses the tags and KV binding revisions for one PATCH or clear and reads just tags for refresh", async () => {
  const clearedTags = {
    name: patchedTags.name,
    sections: { tags: { state: "NOT_CONFIGURED", etag: '"tag-empty"' } },
    bindingEtag: '"binding"',
  }
  const { client, requests, options } = fixture(
    [
      Response.json(tagEditCapabilities),
      Response.json(kvSettings),
      Response.json(patchedTags),
      Response.json(clearedTags),
      Response.json(clearedTags),
    ],
    "auto",
    baseUrl,
    tagEditMethods.join(","),
  )
  const projected = await client.getBucketSettings("photos", "kv")
  assert.deepEqual(projected?.tagRevision, tagRevision)
  if (!projected?.tagRevision) assert.fail("Missing tag revision")
  const saved = await client.saveBucketTags("photos", projected.tagRevision, nextTags)
  assert.deepEqual(saved, {
    state: "AVAILABLE",
    tags: nextTags,
    revision: { ...tagRevision, etag: '"tag-next"' },
  })
  if (!("revision" in saved)) assert.fail("Missing saved revision")
  const cleared = await client.saveBucketTags("photos", saved.revision, [])
  assert.deepEqual(cleared, { state: "NOT_CONFIGURED", tags: [], revision: { ...tagRevision, etag: '"tag-empty"' } })
  assert.deepEqual(await client.getBucketTagSettings("photos", true), cleared)
  assert.deepEqual(requests, [
    probe,
    tagSettingsUrl + "?sections=policy&sections=tags",
    tagSettingsUrl + "?updateMask=tags",
    tagSettingsUrl + ":clear",
    tagSettingsUrl + "?sections=tags",
  ])
  assert.deepEqual(
    options.slice(2, 4).map((init) => init?.method),
    ["PATCH", "POST"],
  )
  assert.deepEqual(JSON.parse(String(options[2]?.body)), {
    name: patchedTags.name,
    ...tagRevision,
    tags: patchedTags.tags,
  })
  assert.deepEqual(JSON.parse(String(options[3]?.body)), {
    section: "tags",
    etag: '"tag-next"',
    bindingEtag: '"binding"',
  })
})

test("keeps tags read-only when either conditional method is missing from configuration or capabilities", async () => {
  for (const [methods, offer] of [
    [tagEditMethods.slice(0, -1), tagEditMethods],
    [tagEditMethods, tagEditMethods.slice(0, -1)],
  ]) {
    const { client, requests } = fixture(
      [Response.json({ ...tagEditCapabilities, methods: offer }), Response.json(kvSettings)],
      "auto",
      baseUrl,
      methods.join(","),
    )
    const settings = await client.getBucketSettings("photos", "kv")
    assert.equal(settings?.tags.status, "fulfilled")
    assert.equal(settings?.tagRevision, undefined)
    await assert.rejects(client.saveBucketTags("photos", tagRevision, nextTags), /editing is unavailable/)
    assert.deepEqual(requests, [probe, tagSettingsUrl + "?sections=policy&sections=tags"])
  }
})

test("does not retry or fall back to a legacy tag write after a conflict or an uncertain response", async () => {
  for (const [response, error] of [
    [Response.json({ error: { code: "FAILED_PRECONDITION" } }, { status: 409 }), { status: 409 }],
    [Response.json({ ...patchedTags, bindingEtag: '"different-binding"' }), /Could not confirm saved bucket tags/],
    [Response.json({ ...patchedTags, tags: [] }), /Missing bucket tags/],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(tagEditCapabilities), response],
      "auto",
      baseUrl,
      tagEditMethods.join(","),
    )
    await assert.rejects(client.saveBucketTags("photos", tagRevision, nextTags), error)
    assert.deepEqual(requests, [probe, tagSettingsUrl + "?updateMask=tags"])
  }
  for (const state of ["PERMISSION_DENIED", "UNAVAILABLE"]) {
    const { client, requests } = fixture(
      [Response.json(tagEditCapabilities), Response.json({ name: patchedTags.name, sections: { tags: { state } } })],
      "auto",
      baseUrl,
      tagEditMethods.join(","),
    )
    assert.deepEqual(await client.saveBucketTags("photos", tagRevision, []), { state })
    assert.deepEqual(requests, [probe, tagSettingsUrl + ":clear"])
  }
})

const corsEditCapabilities = { ...tagEditCapabilities, features: ["BUCKET_SETTINGS_CORS_WRITE"] }
const corsConfig = { CORSRules: [{ AllowedOrigins: ["https://console.example"], AllowedMethods: ["GET"] }] }
const emptyCors = { name: "buckets/photos/settings", sections: { cors: { state: "NOT_CONFIGURED", etag: '"empty"' } } }
const savedCors = {
  name: emptyCors.name,
  sections: { cors: { state: "AVAILABLE", etag: '"saved"' } },
  cors: { rules: [{ allowedOrigins: ["https://console.example"], allowedMethods: ["GET"] }] },
}

test("writes only CORS using the opened revision and reads just CORS to refresh", async () => {
  const cleared = { name: emptyCors.name, sections: { cors: { state: "NOT_CONFIGURED", etag: '"cleared"' } } }
  const { client, requests, options } = fixture(
    [
      Response.json(corsEditCapabilities),
      Response.json(emptyCors),
      Response.json(savedCors),
      Response.json(cleared),
      Response.json(cleared),
    ],
    "auto",
    baseUrl,
    tagEditMethods.join(","),
  )
  const settings = await client.getBucketSettings("photos", "all")
  if (settings?.view !== "all" || !settings.corsEtag) assert.fail("Missing CORS revision")
  const saved = await client.saveBucketCors("photos", settings.corsEtag, corsConfig)
  assert.deepEqual(saved, { state: "AVAILABLE", config: corsConfig, etag: '"saved"' })
  if (!("etag" in saved)) assert.fail("Missing saved revision")
  const clearedSetting = await client.saveBucketCors("photos", saved.etag, null)
  assert.deepEqual(clearedSetting, { state: "NOT_CONFIGURED", config: null, etag: '"cleared"' })
  assert.deepEqual(await client.getBucketCorsSettings("photos"), clearedSetting)
  assert.deepEqual(requests, [
    probe,
    tagSettingsUrl,
    tagSettingsUrl + "?updateMask=cors",
    tagSettingsUrl + ":clear",
    tagSettingsUrl + "?sections=cors",
  ])
  assert.deepEqual(JSON.parse(String(options[2]?.body)), {
    name: emptyCors.name,
    etag: '"empty"',
    cors: { rules: [{ ...savedCors.cors.rules[0], allowedHeaders: [], exposeHeaders: [] }] },
  })
  assert.deepEqual(JSON.parse(String(options[3]?.body)), { section: "cors", etag: '"saved"' })
})

test("keeps CORS read-only on a tag-only Admin v5 offer or when a settings write is disabled", async () => {
  for (const offer of [tagEditCapabilities, { ...corsEditCapabilities, methods: tagEditMethods.slice(0, -1) }]) {
    const { client, requests } = fixture(
      [Response.json(offer), Response.json(emptyCors)],
      "auto",
      baseUrl,
      tagEditMethods.join(","),
    )
    const settings = await client.getBucketSettings("photos", "all")
    assert.deepEqual(settings?.view === "all" && settings.cors, { status: "fulfilled", value: null })
    assert.equal(settings?.view === "all" ? settings.corsEtag : undefined, undefined)
    await assert.rejects(client.saveBucketCors("photos", '"empty"', corsConfig), /editing is unavailable/)
    assert.deepEqual(requests, [probe, tagSettingsUrl])
  }
})

test("does not replay a failed conditional CORS request", async () => {
  for (const [response, error] of [
    [Response.json({ error: { code: "FAILED_PRECONDITION" } }, { status: 409 }), { status: 409 }],
    [Response.json(savedCors, { status: 502 }), { status: 502 }],
    [
      Response.json({ ...savedCors, sections: { ...savedCors.sections, tags: { state: "NOT_CONFIGURED" } } }),
      /Invalid bucket CORS settings/,
    ],
    [
      Response.json({
        ...savedCors,
        cors: { rules: [{ allowedOrigins: ["https://other.example"], allowedMethods: ["GET"] }] },
      }),
      /Could not confirm saved/,
    ],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(corsEditCapabilities), response],
      "auto",
      baseUrl,
      tagEditMethods.join(","),
    )
    await assert.rejects(client.saveBucketCors("photos", '"empty"', corsConfig), error)
    assert.deepEqual(requests, [probe, tagSettingsUrl + "?updateMask=cors"])
  }
})

const encryptionEditCapabilities = { ...corsEditCapabilities, features: ["BUCKET_SETTINGS_ENCRYPTION_WRITE"] }
const emptyEncryption = {
  name: "buckets/photos/settings",
  sections: { encryption: { state: "NOT_CONFIGURED", etag: '"empty"' } },
}
const encryptionConfig = {
  rules: [{ sseAlgorithm: "aws:kms" as const, bucketKeyEnabled: false, blockedEncryptionTypes: ["SSE-C"] }],
}
const savedEncryption = {
  name: emptyEncryption.name,
  sections: { encryption: { state: "AVAILABLE", etag: '"saved"' } },
  encryption: { rules: [{ ...encryptionConfig.rules[0], kmsMasterKeyId: "default-key" }] },
}

test("writes only encryption at the loaded revision and accepts the resolved KMS key", async () => {
  const cleared = { ...emptyEncryption, sections: { encryption: { state: "NOT_CONFIGURED", etag: '"cleared"' } } }
  const { client, requests, options } = fixture(
    [
      Response.json(encryptionEditCapabilities),
      Response.json(emptyEncryption),
      Response.json(savedEncryption),
      Response.json(cleared),
      Response.json(cleared),
    ],
    "auto",
    baseUrl,
    tagEditMethods.join(","),
  )
  const settings = await client.getBucketSettings("photos", "all")
  if (settings?.view !== "all" || !settings.encryptionRevision) assert.fail("Missing encryption revision")
  const saved = await client.saveBucketEncryption("photos", settings.encryptionRevision.etag, encryptionConfig)
  assert.ok("etag" in saved)
  assert.equal(
    saved.config?.ServerSideEncryptionConfiguration.Rules[0].ApplyServerSideEncryptionByDefault?.KMSMasterKeyID,
    "default-key",
  )
  assert.equal(saved.config?.ServerSideEncryptionConfiguration.Rules[0].BucketKeyEnabled, false)
  assert.deepEqual(saved.config?.ServerSideEncryptionConfiguration.Rules[0].BlockedEncryptionTypes, ["SSE-C"])
  const clearedSetting = await client.saveBucketEncryption("photos", saved.etag, null)
  assert.deepEqual(clearedSetting, { state: "NOT_CONFIGURED", config: null, etag: '"cleared"' })
  assert.deepEqual(await client.getBucketEncryptionSettings("photos"), clearedSetting)
  assert.deepEqual(requests, [
    probe,
    tagSettingsUrl,
    tagSettingsUrl + "?updateMask=encryption",
    tagSettingsUrl + ":clear",
    tagSettingsUrl + "?sections=encryption",
  ])
  assert.deepEqual(JSON.parse(String(options[2]?.body)), {
    name: emptyEncryption.name,
    etag: '"empty"',
    encryption: encryptionConfig,
  })
  assert.deepEqual(JSON.parse(String(options[3]?.body)), { section: "encryption", etag: '"saved"' })
})

test("leaves encryption read-only with an older offer or unsupported stored rules", async () => {
  for (const [offer, response] of [
    [corsEditCapabilities, savedEncryption],
    [{ ...encryptionEditCapabilities, methods: tagEditMethods.slice(0, -1) }, savedEncryption],
    [encryptionEditCapabilities, { ...savedEncryption, encryption: { rules: [{ sseAlgorithm: "aws:kms:dsse" }] } }],
    [
      encryptionEditCapabilities,
      { ...savedEncryption, encryption: { rules: [{ blockedEncryptionTypes: ["SSE-C"] }] } },
    ],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(offer), Response.json(response)],
      "auto",
      baseUrl,
      tagEditMethods.join(","),
    )
    const settings = await client.getBucketSettings("photos", "all")
    assert.equal(settings?.view === "all" && settings.encryption.status, "fulfilled")
    assert.equal(settings?.view === "all" ? settings.encryptionRevision : undefined, undefined)
    assert.deepEqual(requests, [probe, tagSettingsUrl])
  }
})

test("does not retry a failed encryption write or accept a receipt with missing rule fields", async () => {
  for (const [response, error] of [
    [Response.json({ error: { code: "FAILED_PRECONDITION" } }, { status: 409 }), { status: 409 }],
    [Response.json(savedEncryption, { status: 502 }), { status: 502 }],
    [
      Response.json({
        ...savedEncryption,
        encryption: { rules: [{ sseAlgorithm: "aws:kms", kmsMasterKeyId: "default-key" }] },
      }),
      /Could not confirm saved bucket encryption/,
    ],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(encryptionEditCapabilities), response],
      "auto",
      baseUrl,
      tagEditMethods.join(","),
    )
    await assert.rejects(client.saveBucketEncryption("photos", '"empty"', encryptionConfig), error)
    assert.deepEqual(requests, [probe, tagSettingsUrl + "?updateMask=encryption"])
  }
})

const policyEditCapabilities = { ...corsEditCapabilities, features: ["BUCKET_SETTINGS_POLICY_WRITE"] }
const kvPolicyBinding = '"kv-binding"'
const emptyKvPolicy = {
  name: "buckets/photos/settings",
  sections: { policy: { state: "NOT_CONFIGURED", etag: '"empty"' } },
  bindingEtag: kvPolicyBinding,
}
const policyDocument =
  '{"Version": "2012-10-17", "Statement": [{"Effect":"Allow","Principal":{"AWS":"reader"},"Action":"s3:GetObject","Resource":"arn:aws:s3:::photos/*"}]}'
const savedKvPolicy = {
  ...emptyKvPolicy,
  sections: { policy: { state: "AVAILABLE", etag: '"saved"' } },
  policy: JSON.parse(policyDocument),
}

test("sends a conditional KV policy write with the original document and binding", async () => {
  const cleared = { ...emptyKvPolicy, sections: { policy: { state: "NOT_CONFIGURED", etag: '"cleared"' } } }
  const { client, requests, options } = fixture(
    [
      Response.json(policyEditCapabilities),
      Response.json(emptyKvPolicy),
      Response.json(savedKvPolicy),
      Response.json(cleared),
      Response.json(cleared),
    ],
    "auto",
    baseUrl,
    tagEditMethods.join(","),
  )
  const settings = await client.getBucketSettings("photos", "kv")
  assert.deepEqual(settings?.policyRevision, { etag: '"empty"', bindingEtag: kvPolicyBinding })
  if (!settings?.policyRevision) assert.fail("Missing policy revision")
  const saved = await client.saveBucketPolicy("photos", settings.policyRevision, policyDocument)
  assert.ok("revision" in saved)
  assert.deepEqual(saved.revision, { etag: '"saved"', bindingEtag: kvPolicyBinding })
  assert.ok(String(options[2]?.body).includes(policyDocument))
  assert.deepEqual(JSON.parse(String(options[2]?.body)), {
    name: emptyKvPolicy.name,
    etag: '"empty"',
    bindingEtag: kvPolicyBinding,
    policy: JSON.parse(policyDocument),
  })
  const clearedPolicy = await client.saveBucketPolicy("photos", saved.revision, null)
  assert.deepEqual(await client.getBucketPolicySettings("photos", true), clearedPolicy)
  assert.deepEqual(JSON.parse(String(options[3]?.body)), {
    section: "policy",
    etag: '"saved"',
    bindingEtag: kvPolicyBinding,
  })
  assert.deepEqual(requests, [
    probe,
    tagSettingsUrl + "?sections=policy&sections=tags",
    tagSettingsUrl + "?updateMask=policy",
    tagSettingsUrl + ":clear",
    tagSettingsUrl + "?sections=policy",
  ])
})

test("leaves policy read-only on older offers and never retries a conditional policy write", async () => {
  const old = fixture(
    [Response.json(encryptionEditCapabilities), Response.json(savedKvPolicy)],
    "auto",
    baseUrl,
    tagEditMethods.join(","),
  )
  const settings = await old.client.getBucketSettings("photos", "kv")
  assert.equal(settings?.policy.status, "fulfilled")
  assert.equal(settings?.policyRevision, undefined)
  assert.deepEqual(old.requests, [probe, tagSettingsUrl + "?sections=policy&sections=tags"])

  for (const [response, error] of [
    [Response.json({ error: { code: "ABORTED" } }, { status: 409 }), { status: 409 }],
    [Response.json(savedKvPolicy, { status: 502 }), { status: 502 }],
    [Response.json({ ...savedKvPolicy, bindingEtag: '"other-binding"' }), /Could not confirm saved bucket policy/],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(policyEditCapabilities), response],
      "auto",
      baseUrl,
      tagEditMethods.join(","),
    )
    const revision = { etag: '"empty"', bindingEtag: kvPolicyBinding }
    await assert.rejects(client.saveBucketPolicy("photos", revision, policyDocument), error)
    assert.deepEqual(requests, [probe, tagSettingsUrl + "?updateMask=policy"])
  }
})

const detailBody = {
  ...target,
  revision: "generation",
  metadata: { state: "AVAILABLE" },
  info: { sizeBytes: "0" },
  tags: { state: "AVAILABLE", canEdit: false },
  tagSet: [],
  retention: { state: "PERMISSION_DENIED" },
  legalHold: { state: "NOT_CONFIGURED" },
}

const objectTagMethods = "InspectObject,ModifyObjectTags"
const objectTagOffer = {
  ...detailsProbe,
  methods: [...detailMethods, "ModifyObjectTags"],
  features: [...detailsProbe.features, "OBJECT_MANAGEMENT_V2/ModifyObjectTags"],
}
const inspectedTags = {
  ...detailBody,
  info: { sizeBytes: "0", contentEtag: '"content"' },
  tags: { state: "AVAILABLE", canEdit: true, etag: '"tags-1"' },
  tagSet: [
    { key: "other", value: "" },
    { key: "old", value: "gone" },
  ],
}
const tagChange = { upsert: [{ key: "标签", value: "new+/=" }], remove: ["old"] }
const tagReceipt = { ...target, etag: '"tags-2"', tags: [...tagChange.upsert, { key: "other", value: "" }] }

test("object tag edits use only the inspected tag revision, exact key and original version selector", async () => {
  for (const versionId of [undefined, "null", "d0eced30-e081-4a55-84cf-93290f216853"]) {
    const resolved = versionId ?? "7347f5bb-9cfe-4407-85e6-5b3ce331ff8e"
    const f = fixture(
      [
        Response.json(objectTagOffer),
        Response.json({ ...inspectedTags, versionId: resolved }),
        Response.json({ ...tagReceipt, versionId: resolved }),
        Response.json({ ...target, versionId: resolved, etag: '"tags-3"', tags: [] }),
      ],
      "auto",
      baseUrl,
      objectTagMethods,
    )
    const tags = (await f.client.inspectObject("photos", { ...target, versionId }))?.tags.data
    assert.ok(tags?.modify)
    const first = await tags.modify(tagChange)
    assert.deepEqual(first.values, [
      { Key: "标签", Value: "new+/=" },
      { Key: "other", Value: "" },
    ])
    assert.ok(first.modify)
    const cleared = await first.modify({ remove: ["标签", "other"] })
    assert.deepEqual(cleared.values, [])
    assert.equal(cleared.etag, '"tags-3"')
    const prefix = origin + "/rustfs/admin/buckets/photos/objects:"
    assert.deepEqual(f.requests, [probe, prefix + "inspect", prefix + "modifyTags", prefix + "modifyTags"])
    const scope = versionId ? { ...target, versionId } : target
    assert.deepEqual(
      f.options.slice(2).map((option) => {
        const { requestId, ...input } = JSON.parse(String(option?.body))
        assert.match(requestId, /^[0-9a-f-]{36}$/)
        return input
      }),
      [
        { ...scope, revision: inspectedTags.revision, etag: '"tags-1"', ...tagChange },
        { ...scope, revision: inspectedTags.revision, etag: '"tags-2"', remove: ["标签", "other"] },
      ],
    )
  }
})

test("object tags stay read-only without an editable negotiated fresh tag section", async () => {
  for (const [offer, methods, tags] of [
    [detailsProbe, objectTagMethods, inspectedTags.tags],
    [objectTagOffer, "InspectObject", inspectedTags.tags],
    ...[
      { ...inspectedTags.tags, canEdit: false },
      { ...inspectedTags.tags, canEdit: undefined },
      { ...inspectedTags.tags, etag: undefined },
      { ...inspectedTags.tags, stale: true },
      { ...inspectedTags.tags, state: "PERMISSION_DENIED" },
    ].map((tags) => [objectTagOffer, objectTagMethods, tags] as const),
  ] as const) {
    const f = fixture([Response.json(offer), Response.json({ ...inspectedTags, tags })], "auto", baseUrl, methods)
    const data = await f.client.inspectObject("photos", target)
    assert.equal(data?.tags.data?.modify, undefined)
    assert.equal(f.requests.length, 2)
  }
})

test("object tag edits reject ambiguous keys and excessive merged tag sets before sending", async () => {
  const f = fixture([Response.json(objectTagOffer), Response.json(inspectedTags)], "auto", baseUrl, objectTagMethods)
  const modify = (await f.client.inspectObject("photos", target))?.tags.data?.modify
  assert.ok(modify)
  for (const change of [
    {},
    { remove: [] },
    { remove: ["key", "key"] },
    { remove: ["bad\n"] },
    { remove: ["👑"] },
    { upsert: [{ key: "foo", value: "A".repeat(257) }] },
    { upsert: [...tagChange.upsert, ...tagChange.upsert] },
    { ...tagChange, remove: ["标签"] },
    { upsert: Array.from({ length: 9 }, (_, i) => ({ key: String(i), value: "" })) },
  ])
    await assert.rejects(modify(change))
  assert.equal(f.requests.length, 2)
})

test("object tag failures, stale sessions and inconsistent receipts never switch to native writes", async () => {
  for (const response of [
    undefined,
    ...[403, 409, 503].map((status) => Response.json({}, { status })),
    ...[
      { object: "other" },
      { versionId: "null" },
      { etag: '"tags-1"' },
      { etag: "bad" },
      { tags: tagChange.upsert },
      { tags: [...tagReceipt.tags, ...tagReceipt.tags] },
    ].map((change) => Response.json({ ...tagReceipt, ...change })),
  ]) {
    const f = fixture(
      [Response.json(objectTagOffer), Response.json(inspectedTags), ...(response ? [response] : [])],
      "auto",
      baseUrl,
      objectTagMethods,
    )
    const modify = (await f.client.inspectObject("photos", target))?.tags.data?.modify
    assert.ok(modify)
    if (!response) f.session.abort()
    await assert.rejects(modify(tagChange))
    assert.equal(f.requests.length, response ? 3 : 2)
  }
})

test("signs raw UTF-8 JSON once on literal action paths and signs both settings sections through a proxy", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/proxy"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const requests: Request[] = []
  const vectorKeys = ["单键 +%/🗝", "key\u0000", "Key"]
  const bodies = [
    { ...detailsProbe, methods: [...detailMethods, "CheckVectorKeys", "QueryVectorsByKey", "VerifyKvEntryRead"] },
    kvSettings,
    { ...detailBody, versionId: "null" },
    { objectVersions: [] },
    { present: [true, false, true] },
    { matches: [], distanceMetric: "cosine" },
    { state: "READABLE", bytesVerified: "0" },
  ]
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    return Response.json(bodies.shift())
  })
  const credentials = {
    accessKeyId: "example",
    secretAccessKey: "sample",
    sessionToken: "session",
    region: "us-east-1",
    service: "s3",
  }
  const signer = new AwsClient(credentials)
  const client = createAdminClient(new ApiClient(signer, { baseUrl }), signer, {
    methods: [...detailMethods, "CheckVectorKeys", "QueryVectorsByKey", "VerifyKvEntryRead"].join(","),
    signal: new AbortController().signal,
    errorHandler: new ApiErrorHandler(),
  })
  const inspect = { ...target, versionId: "null" }
  const history = { ...target, pageSize: 50, pageToken: "opaque +%/" }
  const settings = await client.getBucketSettings("photos", "kv")
  assert.equal(settings?.bindingEtag, '"binding"')
  assert.equal((await client.inspectObject("photos", inspect))?.metadata.ContentLength, 0n)
  assert.deepEqual((await client.searchObjectVersions("photos", history))?.rows, [])
  assert.deepEqual(await client.checkVectorKeys(vectorScope, vectorKeys), [true, false, true])
  const byKey = { key: vectorKeys[0], topK: 7, text: { metadataKey: "标题", text: "相似项 🚀" } }
  const search = await client.queryVectorsByKey(vectorScope, byKey)
  assert.ok(search)
  assert.deepEqual((await search.load()).items, [])
  const verify = { key: " 目录/键+%🗝 ", bindingEtag: overview.bindingEtag }
  assert.deepEqual(await client.verifyKvEntryRead("photos", verify.key, verify.bindingEtag), {
    state: "readable",
    bytesVerified: 0n,
  })
  const prefix = origin + "/rustfs/admin/v5/buckets/photos/"
  assert.deepEqual(
    requests.map((r) => r.url),
    [
      probe,
      prefix + "settings?sections=policy&sections=tags",
      origin + "/rustfs/admin/buckets/photos/objects:inspect",
      origin + "/rustfs/admin/buckets/photos/objectVersions:search",
      vectorCheckUrl,
      vectorQueryUrl,
      verifyUrl,
    ],
  )
  for (const [index, request] of requests.entries()) {
    const json = [
      undefined,
      undefined,
      { ...inspect, includeActions: true },
      { object: history.object, includeActions: true, pageSize: history.pageSize, pageToken: history.pageToken },
      { keys: vectorKeys },
      byKey,
      verify,
    ][index]
    const headers = new Headers({ Accept: "application/json" })
    if (index === 2 || index === 3) headers.set("X-RustFS-Admin-Contract", "distributed-v2")
    assert.equal(request.method, json ? "POST" : "GET")
    assert.equal(request.redirect, "error")
    assert.equal(request.headers.get("X-Amz-Security-Token"), "session")
    if (json) {
      const bytes = Buffer.from(await request.arrayBuffer())
      assert.deepEqual(bytes, Buffer.from(JSON.stringify(json), "utf8"))
      assert.equal(request.headers.get("Content-Type"), "application/json")
      const digest = createHash("sha256").update(bytes).digest("hex")
      assert.equal(request.headers.get("X-Amz-Content-Sha256"), digest)
      headers.set("X-Amz-Content-Sha256", digest)
      headers.set("Content-Type", "application/json")
    }
    const upstream = new AwsV4Signer({
      ...credentials,
      method: request.method,
      url: request.url.replace(origin, new URL(origin).origin),
      datetime: request.headers.get("X-Amz-Date")!,
      headers,
      signAllQueryValues: true,
    })
    if (json) assert.match(upstream.encodedPath, /%3A(inspect|search|checkKeys|queryByKey|verifyRead)$/)
    if (index === 1) assert.equal(upstream.encodedSearch, "sections=policy&sections=tags")
    assert.equal(request.headers.get("Authorization"), await upstream.authHeader())
  }
})

test("each read-only details method can be switched off before dispatch, never mid-cursor", async () => {
  const ops = [
    (client: ReturnType<typeof fixture>["client"]) => client.getBucketSettings("photos", "kv"),
    (client: ReturnType<typeof fixture>["client"]) => client.inspectObject("photos", target),
    (client: ReturnType<typeof fixture>["client"]) => client.searchObjectVersions("photos", target),
  ]
  const payloads = [kvSettings, detailBody, { objectVersions: [] }]
  for (const [index, method] of detailMethods.entries()) {
    for (const turnOff of ["client", "server"]) {
      const enabled = detailMethods.filter((name) => name !== method)
      const discovery =
        turnOff === "server"
          ? {
              ...capabilities,
              methods: enabled,
              features: detailsProbe.features.filter((feature) => feature !== "OBJECT_MANAGEMENT_V2/" + method),
            }
          : detailsProbe
      const { client, requests } = fixture(
        [Response.json(discovery), ...payloads.filter((_, i) => i !== index).map((value) => Response.json(value))],
        "auto",
        baseUrl,
        turnOff === "client" ? enabled.join(",") : undefined,
      )
      for (const [i, op] of ops.entries()) assert.equal((await op(client)) === undefined, index === i)
      if (method === "SearchObjectVersions")
        await assert.rejects(client.searchObjectVersions("photos", { ...target, pageToken: "v5-cursor" }))
      assert.equal(requests.length, 3)
    }
  }
  const old = fixture([], "legacy")
  for (const op of ops) assert.equal(await op(old.client), undefined)
  assert.deepEqual(old.requests, [])
})

test("settings, inspection and version errors never issue fallback reads, redirects or writes", async () => {
  for (const status of [401, 403, 404, 409, 429, 500, 503]) {
    const { client, requests, handled } = fixture([
      Response.json(detailsProbe),
      ...detailMethods.map(() => new Response(null, { status })),
    ])
    await assert.rejects(client.getBucketSettings("photos", "all"), { status })
    await assert.rejects(client.inspectObject("photos", target), { status })
    await assert.rejects(client.searchObjectVersions("photos", { ...target, pageToken: "old" }), { status })
    assert.equal(requests.length, 4)
    assert.deepEqual(handled, status === 401 ? [401, 401, 401] : [])
  }
})

test("cancelled inspections cannot populate another session or trigger a native read", async () => {
  const pending = Promise.withResolvers<Response>()
  const first = fixture([Response.json(detailsProbe), pending.promise])
  const task = first.client.inspectObject("photos", target)
  await new Promise<void>((done) => setImmediate(done))
  assert.equal(first.requests.length, 2)
  first.session.abort()
  pending.resolve(Response.json(detailBody))
  await assert.rejects(task, { name: "AbortError" })
  const next = fixture([Response.json(detailsProbe), Response.json({ ...detailBody, revision: "other" })])
  assert.equal((await next.client.inspectObject("photos", target))?.revision, "other")
  assert.equal(next.requests.length, 2)
})

const accountMethods = "GetAccount,CheckAccountPermissions"
const accountCapabilities = {
  ...capabilities,
  methods: accountMethods.split(","),
  supportedViews: [{ method: "GetAccount", views: ["BASIC", "SESSION"] }],
}
const basicAccount = {
  name: "account",
  accessKey: "parent",
  sessionAccessKey: "alice",
  identityType: "STS",
  credentialsSource: "IAM",
  displayName: "Account name",
  status: "ENABLED",
  isAdmin: true,
  isOwner: false,
  memberOf: ["team"],
  mutable: { username: false, password: false },
  mfa: { enabled: true, enrollmentAvailable: false },
}
const currentAccount = {
  ...basicAccount,
  policyStatus: { state: "AVAILABLE" },
  policies: ["read"],
  policy: { Statement: [{ Effect: "Allow", Action: "s3:GetObject", Resource: "*" }] },
}
const accountUrl = origin + "/rustfs/admin/v5/account"
const sessionUrl = accountUrl + "?view=SESSION"

const ownMethods = [
  "ChangeAccountPassword",
  "EnrollAccountMfa",
  "ActivateAccountMfa",
  "DisableAccountMfa",
  "RegenerateMfaRecoveryCodes",
]
const ownOffer = { ...capabilities, methods: ownMethods }
const issuedAt = "2026-01-01T00:00:00Z"
const enrollment = {
  secretBase32: "EXAMPLE",
  otpauthUri: "otpauth://totp/test",
  qrSvg: "<svg/>",
  digits: 6,
  algorithm: "SHA1",
  periodSeconds: 30,
  expireTime: issuedAt,
}
const newCodes = { recoveryCodes: ["ABCD-ABCD-ABCD-ABCD-ABCD"], generateTime: issuedAt }

test("self-service uses one signed no-store request per action and never sends a target", async () => {
  const { client, requests, options } = fixture(
    [ownOffer, { sessionsRevoked: false }, enrollment, newCodes, enrollment, newCodes, {}].map((item) =>
      Response.json(item),
    ),
    "auto",
    baseUrl,
    ownMethods.join(","),
  )
  const access = client.accountChanges
  const currentSecretKey = "original test key"
  const newSecretKey = "updated test key"
  const code = "123456"
  assert.deepEqual(await access.changePassword(currentSecretKey, newSecretKey), { sessionsRevoked: false })
  const expectedEnrollment = {
    secret_base32: enrollment.secretBase32,
    otpauth_uri: enrollment.otpauthUri,
    qr_svg: enrollment.qrSvg,
    qr_utf8: "",
    algorithm: "SHA1",
    digits: 6,
    period_seconds: 30,
    expires_at: issuedAt,
  }
  assert.deepEqual(await access.enrollMfa(), expectedEnrollment)
  const expectedCodes = { recovery_codes: newCodes.recoveryCodes, generated_at: issuedAt }
  assert.deepEqual(await access.activateMfa(code), expectedCodes)
  assert.deepEqual(await access.enrollMfa({ code, current_secret_key: currentSecretKey }), expectedEnrollment)
  assert.deepEqual(await access.regenerateRecoveryCodes(code), expectedCodes)
  assert.equal(await access.disableMfa(code, currentSecretKey), true)
  assert.deepEqual(requests, [
    probe,
    ...[
      ":changePassword",
      "/mfa:enroll",
      "/mfa:activate",
      "/mfa:enroll",
      "/mfa:regenerateRecoveryCodes",
      "/mfa:disable",
    ].map((path) => accountUrl + path),
  ])
  const payloads = [
    { currentSecretKey, newSecretKey },
    {},
    { code },
    { currentSecretKey, code },
    { code },
    { currentSecretKey, code },
  ]
  for (const [index, request] of options.slice(1).entries()) {
    const body = String(request?.body)
    assert.deepEqual(JSON.parse(body), payloads[index])
    assert.equal(request?.method, "POST")
    assert.equal(request?.redirect, "error")
    assert.equal(request?.cache, "no-store")
    assert.equal(
      new Headers(request?.headers).get("X-Amz-Content-Sha256"),
      createHash("sha256").update(body).digest("hex"),
    )
  }
})

test("self-service enrollment never starts when activation is unavailable", async () => {
  const { client, requests } = fixture(
    [Response.json({ ...ownOffer, methods: ["EnrollAccountMfa"] }), Response.json(enrollment)],
    "auto",
    baseUrl,
    ownMethods.join(","),
  )
  assert.equal(await client.accountChanges.enrollMfa(), undefined)
  assert.deepEqual(requests, [probe])
})

test("self-service legacy eligibility is per method and never follows a failed write", async () => {
  const legacy = fixture([], "legacy", baseUrl, ownMethods.join(","))
  assert.equal(await legacy.client.accountChanges.enrollMfa(), undefined)
  assert.equal(await legacy.client.accountChanges.activateMfa("legacy"), undefined)
  assert.equal(legacy.requests.length, 0)
  const partial = fixture(
    [Response.json({ ...ownOffer, methods: ["ChangeAccountPassword"] })],
    "auto",
    baseUrl,
    ownMethods.join(","),
  )
  assert.equal(await partial.client.accountChanges.disableMfa("123456", "old test key"), undefined)
  assert.deepEqual(partial.requests, [probe])
  for (const response of [
    new Response(null, { status: 301 }),
    Response.json({ error: { message: "secret marker", status: "secret marker" } }, { status: 403 }),
    new Response("secret marker", { headers: { "Content-Type": "application/json" } }),
    Response.json({ ...newCodes, recoveryCodes: [] }),
  ]) {
    const { client, requests, handled } = fixture(
      [Response.json(ownOffer), response],
      "auto",
      baseUrl,
      ownMethods.join(","),
    )
    await assert.rejects(client.accountChanges.activateMfa("123456"), (e: Error) => {
      assert.doesNotMatch(e.message + JSON.stringify(e), /secret marker|123456/)
      return true
    })
    assert.deepEqual(requests, [probe, accountUrl + "/mfa:activate"])
    assert.deepEqual(handled, [])
  }
})

test("self-service rejects incomplete proofs and invalid receipts and retains expiry handling", async () => {
  const { client, requests, handled } = fixture(
    [
      Response.json(ownOffer),
      Response.json({}),
      Response.json({}),
      Response.json({ extra: "value" }),
      Response.json({}, { status: 401 }),
    ],
    "auto",
    baseUrl,
    ownMethods.join(","),
  )
  const access = client.accountChanges
  await assert.rejects(access.enrollMfa({ code: "123456", current_secret_key: "" }))
  await assert.rejects(access.disableMfa("", "old test key"))
  await assert.rejects(access.activateMfa(newCodes.recoveryCodes[0]))
  await assert.rejects(access.changePassword("old test key", "old test key"))
  await assert.rejects(access.changePassword("old test key", "short"))
  await assert.rejects(access.changePassword("old test key", "密".repeat(5500)))
  await assert.rejects(access.enrollMfa())
  await assert.rejects(access.changePassword("old test key", "new test key"))
  await assert.rejects(access.disableMfa("123456", "old test key"))
  await assert.rejects(access.regenerateRecoveryCodes(newCodes.recoveryCodes[0]))
  assert.deepEqual(requests, [
    probe,
    accountUrl + "/mfa:enroll",
    accountUrl + ":changePassword",
    accountUrl + "/mfa:disable",
    accountUrl + "/mfa:regenerateRecoveryCodes",
  ])
  assert.deepEqual(handled, [401])
})

test("admin status respects rollout limits and discovery and preserves a false result", async () => {
  const method = "GetAccountAdminStatus"
  const advertised = { ...capabilities, methods: [method] }
  const status = { name: "account/adminStatus", isAdmin: false }
  const current = fixture([Response.json(advertised), Response.json(status)], "auto", baseUrl, method)
  assert.equal(await current.client.getAccountAdminStatus!(), false)
  assert.deepEqual(current.requests, [probe, accountUrl + "/adminStatus"])

  const old = fixture([Response.json(capabilities)], "auto", baseUrl, method)
  assert.equal(await old.client.getAccountAdminStatus!(), undefined)
  assert.deepEqual(old.requests, [probe])

  assert.equal(fixture([], "auto", baseUrl, "").client.getAccountAdminStatus, undefined)
  assert.equal(fixture([], "legacy", baseUrl, method).client.getAccountAdminStatus, undefined)
})

test("an advertised admin status rejects HTTP errors and malformed responses", async () => {
  const method = "GetAccountAdminStatus"
  for (const response of [
    new Response(null, { status: 403 }),
    new Response(null, { status: 404 }),
    new Response(null, { status: 503 }),
    Response.json({ name: "account/adminStatus", isAdmin: "true" }),
    Response.json({ name: "account", isAdmin: true }),
  ]) {
    const { client, requests } = fixture(
      [Response.json({ ...capabilities, methods: [method] }), response],
      "auto",
      baseUrl,
      method,
    )
    await assert.rejects(client.getAccountAdminStatus!())
    assert.deepEqual(requests, [probe, accountUrl + "/adminStatus"])
  }
})

test("identity and preflight respect restricted rollouts and independent server capabilities", async () => {
  for (const [mode, methods] of [
    ["legacy", accountMethods],
    ["auto", "GetBucketQuota"],
  ] as const) {
    const { client, requests } = fixture([Response.json(accountCapabilities)], mode, baseUrl, methods)
    assert.equal(client.getAccountSession, undefined)
    assert.equal(client.getAccountInfo, undefined)
    assert.equal(client.checkAccountPermissions, undefined)
    assert.deepEqual(requests, mode === "legacy" ? [] : [probe])
  }
  const checks = fixture([Response.json(capabilities)], "auto", baseUrl, "CheckAccountPermissions")
  assert.equal(checks.client.getAccountSession, undefined)
  assert.equal(await checks.client.checkAccountPermissions!([{ id: "0", action: "admin:ServerInfo" }]), undefined)
  assert.deepEqual(checks.requests, [probe])
  const account = fixture([Response.json(capabilities)], "auto", baseUrl, "GetAccount")
  assert.equal(account.client.checkAccountPermissions, undefined)
  assert.equal(await account.client.getAccountSession!(), undefined)
  assert.equal(await account.client.getAccountInfo!(), undefined)
  assert.deepEqual(account.requests, [probe])
})

test("mixed vector rollouts use the native session and keep permission checks independent", async () => {
  const vectorMethods = ["CheckVectorKeys", "QueryVectorsByKey"]
  for (const enabled of [[vectorMethods[0]], [vectorMethods[1]], vectorMethods]) {
    for (const advertised of [enabled, []]) {
      const available = { ...accountCapabilities, methods: [...accountCapabilities.methods, ...advertised] }
      const responses = [
        Response.json(available),
        Response.json(currentAccount),
        Response.json({ results: [{ id: "0", decision: "DENIED" }] }),
      ]
      const methods = [accountMethods, ...enabled].join(", ")
      const { client, requests } = fixture(responses, "auto", baseUrl, methods)
      assert.equal((await client.getAccountSession!())?.profile.session_access_key, "alice")
      const result = await client.checkAccountPermissions!([{ id: "0", action: "admin:ServerInfo" }])
      assert.equal(result?.results[0].decision, "DENIED")
      const expected = [probe, sessionUrl, accountUrl + ":checkPermissions"]
      if (advertised.includes("CheckVectorKeys")) {
        responses.push(Response.json({ present: [true] }))
        expected.push(vectorCheckUrl)
      }
      const preview = await client.checkVectorKeys(vectorScope, ["key"])
      assert.deepEqual(preview, advertised.includes("CheckVectorKeys") ? [true] : undefined)
      const query = await client.queryVectorsByKey(vectorScope, keyRequest)
      assert.equal(!!query, advertised.includes("QueryVectorsByKey"))
      if (query) {
        responses.push(Response.json(keyPage))
        await query.load()
        expected.push(vectorQueryUrl)
      }
      assert.deepEqual(requests, expected)
    }
  }
  const legacy = fixture([], "legacy", baseUrl, [accountMethods, ...vectorMethods].join(","))
  assert.equal(legacy.client.getAccountSession, undefined)
  assert.equal(legacy.client.getAccountInfo, undefined)
  assert.equal(legacy.client.checkAccountPermissions, undefined)
  assert.equal(await legacy.client.checkVectorKeys(vectorScope, ["key"]), undefined)
  assert.equal(await legacy.client.queryVectorsByKey(vectorScope, keyRequest), undefined)
  assert.deepEqual(legacy.requests, [])
})

test("session bootstrap, profile and MFA reuse one signed identity without reading usage or parent credentials", async () => {
  const restricted = {
    ...basicAccount,
    isAdmin: false,
    policyStatus: { state: "PERMISSION_DENIED" },
    mfa: { enabled: true, remainingCodes: 0 },
  }
  const { client, requests, session } = fixture(
    [accountCapabilities, currentAccount, restricted].map((value) => Response.json(value)),
    "auto",
    baseUrl,
    "GetAccount",
  )
  const [snapshot, profile] = await Promise.all([client.getAccountSession!(), client.getAccountInfo!()])
  assert.equal(profile, snapshot?.profile)
  assert.equal(profile?.is_admin, true)
  assert.equal(snapshot?.isOwner, false)
  assert.equal(snapshot?.info.account_name, "parent")
  assert.deepEqual(snapshot?.info.policy, currentAccount.policy)
  assert.equal(Object.hasOwn(snapshot!.info, "buckets"), false)
  assert.equal(profile?.identity_type, "sts")
  assert.equal(profile?.status, "enabled")
  assert.equal(profile?.mfa.recovery_codes_remaining, undefined)
  assert.equal(await client.getAccountInfo!(), profile)
  assert.deepEqual(requests, [probe, sessionUrl])
  const next = await client.getAccountInfo!(true)
  assert.equal(next?.is_admin, false)
  assert.equal(next?.mfa.recovery_codes_remaining, 0)
  assert.equal(next?.policies, undefined)
  assert.equal((await client.getAccountSession!())?.info.policy, undefined)
  assert.deepEqual(requests, [probe, sessionUrl, sessionUrl])
  session.abort()
  await assert.rejects(client.getAccountInfo!(), { name: "AbortError" })
})

test("BASIC-only servers select legacy bootstrap before dispatch and expose just the profile", async () => {
  for (const supportedViews of [undefined, [{ method: "GetAccount", views: ["BASIC"] }]]) {
    const { client, requests } = fixture(
      [Response.json({ ...accountCapabilities, supportedViews }), Response.json(basicAccount)],
      "auto",
      baseUrl,
      "GetAccount",
    )
    assert.equal(await client.getAccountSession!(), undefined)
    assert.deepEqual(requests, [probe])
    assert.equal((await client.getAccountInfo!())?.access_key, "parent")
    assert.deepEqual(requests, [probe, accountUrl + "?view=BASIC"])
  }
})

test("invalid identities, leaked policy sections and errors never trigger a BASIC or v3 retry", async () => {
  for (const reason of [
    { ...currentAccount, sessionAccessKey: "other" },
    { ...currentAccount, isOwner: "true" },
    { ...currentAccount, mfa: { enabled: false, remainingCodes: -1 } },
    { ...currentAccount, policyStatus: { state: "PERMISSION_DENIED" } },
    { ...currentAccount, policy: null },
    { ...currentAccount, policyStatus: undefined },
    401,
    403,
    404,
    501,
    503,
  ]) {
    const response = typeof reason === "number" ? new Response(null, { status: reason }) : Response.json(reason)
    const { client, requests, handled } = fixture(
      [Response.json(accountCapabilities), response],
      "auto",
      baseUrl,
      accountMethods,
    )
    await assert.rejects(client.getAccountSession!())
    await assert.rejects(client.getAccountInfo!())
    assert.deepEqual(requests, [probe, sessionUrl])
    assert.deepEqual(handled, reason === 401 ? [401] : [])
  }
})

test("permission preflight signs the exact UTF-8 body and retains distinct absent, null and supplied facts", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/proxy"
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const requests: Request[] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    if (requests.length === 1) return Response.json(accountCapabilities)
    return Response.json({
      results: [
        { id: "2", decision: "ALLOWED" },
        { id: "0", decision: "UNKNOWN", potential: true },
        { id: "1", decision: "DENIED" },
      ],
    })
  })
  const credentials = {
    accessKeyId: "alice",
    secretAccessKey: "sample",
    sessionToken: "token",
    service: "s3",
    region: "us-east-1",
  }
  const signer = new AwsClient(credentials)
  const client = createAdminClient(new ApiClient(signer, { baseUrl }), signer, {
    methods: "CheckAccountPermissions",
    signal: new AbortController().signal,
    errorHandler: new ApiErrorHandler(),
  })
  const effective = new EffectivePermissionClient(
    async () => assert.fail("unexpected v4 preflight"),
    () => {},
    client,
  )
  const context = { bucket: "photos", objectKey: "目录 +%/item", authType: "REST-QUERY-STRING" as const }
  const load = (extra = {}) => effective.load({ action: "s3:PutObject", context: { ...context, ...extra } })
  const none = { ifMatch: null, ifNoneMatch: null, copySource: null }
  const supplied = {
    ifMatch: '"old"',
    ifNoneMatch: "*",
    copySource: { bucket: "source", objectKey: "path", versionId: "null" },
  }
  assert.deepEqual(await Promise.all([load(), load(none), load(supplied), load()]), [
    { decision: "unknown", potential: true },
    { decision: "denied" },
    { decision: "allowed" },
    { decision: "unknown", potential: true },
  ])
  assert.deepEqual(
    requests.map((r) => r.url),
    [probe, accountUrl + ":checkPermissions"],
  )
  const request = requests[1]
  const bytes = Buffer.from(await request.arrayBuffer())
  const digest = createHash("sha256").update(bytes).digest("hex")
  assert.equal(request.method, "POST")
  assert.equal(request.headers.get("Content-Type"), "application/json")
  assert.equal(request.headers.get("X-Amz-Security-Token"), "token")
  assert.equal(request.headers.get("X-Amz-Content-Sha256"), digest)
  const base = { action: "s3:PutObject", bucket: "photos", object: context.objectKey, authType: context.authType }
  assert.deepEqual(JSON.parse(bytes.toString()), {
    checks: [
      { ...base, id: "0" },
      { ...base, id: "1", ...none },
      { ...base, id: "2", ...supplied, copySource: { bucket: "source", object: "path", versionId: "null" } },
    ],
  })
  const upstream = new AwsV4Signer({
    ...credentials,
    method: "POST",
    url: request.url.replace(origin, new URL(origin).origin),
    datetime: request.headers.get("X-Amz-Date")!,
    headers: { Accept: "application/json", "Content-Type": "application/json", "X-Amz-Content-Sha256": digest },
  })
  assert.equal(request.headers.get("Authorization"), await upstream.authHeader())
})

test("v5 splits at 128 checks and 64 KiB and does not dispatch invalid batches", async () => {
  const invalid = fixture([Response.json(accountCapabilities)], "auto", baseUrl, accountMethods)
  const check = { id: "0", action: "s3:GetObject", object: "a" }
  for (const checks of [
    [],
    [check, check],
    [{ ...check, action: "s3:*" }],
    [{ ...check, object: "界".repeat(22000) }],
    Array.from({ length: 129 }, (_, id) => ({ ...check, id: String(id) })),
  ]) {
    await assert.rejects(invalid.client.checkAccountPermissions!(checks))
  }
  assert.deepEqual(invalid.requests, [probe])
  for (const key of ["a", "界".repeat(335)]) {
    const batches: string[] = []
    const admin = {
      getAccountSession: undefined,
      async checkAccountPermissions(checks: Parameters<NonNullable<typeof invalid.client.checkAccountPermissions>>[0]) {
        batches.push(JSON.stringify({ checks }))
        return { results: checks.map(({ id }) => ({ id, decision: "ALLOWED" as const })) }
      },
    }
    const effective = new EffectivePermissionClient(
      async () => assert.fail("unexpected v4"),
      () => {},
      admin,
    )
    const results = await Promise.all(
      Array.from({ length: 129 }, (_, index) =>
        effective.load({ action: "s3:GetObject", context: { bucket: "photos", objectKey: key + index } }),
      ),
    )
    assert.ok(results.every((value) => value.decision === "allowed"))
    assert.ok(batches.every((body) => Buffer.byteLength(body) <= 65536))
    if (key === "a")
      assert.deepEqual(
        batches.map((body) => JSON.parse(body).checks.length),
        [128, 1],
      )
    else assert.ok(batches.length > 2)
  }
})

test("selected preflight errors, invalid responses and incomplete decisions stay unknown without retries or v4", async () => {
  for (const value of [
    401,
    403,
    404,
    405,
    426,
    501,
    503,
    "timeout",
    { results: [] },
    { results: [{ id: "0", decision: "allowed" }] },
    { results: [{ id: "0", decision: "ALLOWED", potential: false }] },
    { results: [{ id: "other", decision: "ALLOWED" }] },
    {
      results: [
        { id: "0", decision: "ALLOWED" },
        { id: "0", decision: "DENIED" },
      ],
    },
  ]) {
    const response =
      typeof value === "number"
        ? new Response(null, { status: value })
        : value === "timeout"
          ? new Promise<Response>((_, reject) =>
              queueMicrotask(() => reject(new DOMException("Timed out", "TimeoutError"))),
            )
          : Response.json(value)
    const { client, requests, handled } = fixture(
      [Response.json(accountCapabilities), response],
      "auto",
      baseUrl,
      accountMethods,
    )
    let v4 = 0
    const effective = new EffectivePermissionClient(
      async () => {
        v4++
        return {}
      },
      () => {},
      client,
    )
    assert.deepEqual(await effective.load({ action: "s3:ListBucket" }), { decision: "unknown" })
    assert.equal(effective.status, "unavailable")
    assert.equal(effective.hasPending(), false)
    assert.equal(v4, 0)
    assert.deepEqual(requests, [probe, accountUrl + ":checkPermissions"])
    assert.deepEqual(handled, value === 401 ? [401] : [])
  }
})

test("missing v5 preflight selects v4 once and never promotes a SESSION policy on v4 404", async () => {
  for (const hasSession of [true, false]) {
    const { client, requests } = fixture(
      [
        Response.json({ ...accountCapabilities, methods: hasSession ? ["GetAccount"] : [] }),
        Response.json(currentAccount),
      ],
      "auto",
      baseUrl,
      accountMethods,
    )
    await client.getAccountSession!()
    let calls = 0
    const effective = new EffectivePermissionClient(
      async () => {
        calls++
        throw Object.assign(new Error("missing"), { status: 404 })
      },
      () => {},
      client,
    )
    assert.deepEqual(await effective.load({ action: "s3:GetObject" }), { decision: "unknown" })
    assert.equal(effective.status, hasSession ? "unavailable" : "unsupported")
    assert.equal(calls, 1)
    assert.deepEqual(requests, hasSession ? [probe, sessionUrl] : [probe])
  }
})

const targetMethods = "ListAuditTargets,ListNotificationTargets"
const targetCapabilities = { ...capabilities, methods: targetMethods.split(",") }
const auditRow = {
  name: "auditTargets/webhook:Team +% 中文",
  state: "UNKNOWN",
  enabled: true,
  source: "MIXED",
  kind: "webhook",
  settings: {},
}
const notificationRow = {
  ...auditRow,
  name: "notificationTargets/webhook:primary",
  source: "ENV",
  arn: "arn:rustfs:sqs:us-east-1:primary:webhook",
  state: "DISABLED",
  enabled: false,
}
const auditPage = { auditTargets: [auditRow], moduleStatus: { state: "PERMISSION_DENIED" } }
const notificationPage = {
  notificationTargets: [notificationRow],
  moduleStatus: { state: "AVAILABLE" },
  moduleEnabled: false,
}
const auditUrl = directoryBase + "auditTargets?pageSize=50&includeModuleState=true"
const notificationUrl = directoryBase + "notificationTargets?pageSize=50&includeModuleState=true"
const targetQuery = { pageSize: 50 }

const subscriptionsUrl = directoryBase + "buckets/photos/notifications"
const subscriptionMethods = "GetBucketNotifications,ListNotificationTargets"
const subscriptionCapabilities = {
  ...capabilities,
  features: ["CANDIDATE_PAGING"],
  methods: subscriptionMethods.split(","),
  supportedViews: [{ method: "ListNotificationTargets", views: ["FULL", "ARN"] }],
}
const primaryChoice = { name: notificationRow.name, arn: notificationRow.arn, selectable: true }
const subscriptions = {
  name: "buckets/photos/notifications",
  rules: { state: "AVAILABLE", canEdit: false },
  subscriptions: ["QUEUE", "TOPIC", "LAMBDA"].map((kind, index) => ({
    ruleId: "rule-" + index,
    readOnly: true,
    rule: {
      kind,
      target: primaryChoice.arn,
      prefix: "logs/ +%",
      suffix: ".json",
      events: ["s3:ObjectCreated:*", "s3:ObjectTransition:*", "s3:ObjectRestore:*", "s3:Future"],
    },
  })),
  module: { state: "AVAILABLE" },
  notifyEnabled: false,
  targets: { state: "AVAILABLE" },
  targetChoices: [primaryChoice],
}

test("bucket subscriptions respect rollout limits and discovery before choosing one protocol", async () => {
  for (const [mode, methods, advertised, probes] of [
    ["legacy", subscriptionMethods, subscriptionCapabilities, 0],
    ["auto", "GetBucketQuota", subscriptionCapabilities, 1],
    ["auto", "ListNotificationTargets", subscriptionCapabilities, 1],
    ["auto", subscriptionMethods, targetCapabilities, 1],
  ] as const) {
    const { client, requests } = fixture([Response.json(advertised)], mode, baseUrl, methods)
    assert.equal(await client.getBucketNotifications("photos"), undefined)
    assert.deepEqual(requests, probes ? [probe] : [])
  }
})

test("one bucket read preserves all native rule types, filters and event names even when notifications are off", async () => {
  const { client, requests, options } = fixture(
    [Response.json(subscriptionCapabilities), Response.json(subscriptions)],
    "auto",
    baseUrl,
    subscriptionMethods,
  )
  const result = await client.getBucketNotifications("photos")
  assert.deepEqual(requests, [probe, subscriptionsUrl])
  assert.equal(options[1]?.method, "GET")
  assert.equal(result?.module.data, false)
  assert.deepEqual(
    result?.rules.data?.map((item) => item.type),
    ["SQS", "SNS", "Lambda"],
  )
  assert.deepEqual(result?.rules.data?.[1], {
    id: "rule-1",
    sourceId: "rule-1",
    type: "SNS",
    arn: primaryChoice.arn,
    events: subscriptions.subscriptions[1].rule.events,
    prefix: "logs/ +%",
    suffix: ".json",
  })
  assert.equal(result?.targets.data?.rows[0].arn, primaryChoice.arn)
  assert.equal(result?.nextTargets, undefined)
})

test("unavailable rule sections are distinct from unconfigured and confirmed empty subscriptions", async () => {
  const withoutRules = { ...subscriptions, subscriptions: undefined }
  const states = ["NOT_CONFIGURED", "UNSUPPORTED", "UNAVAILABLE", "UNKNOWN", "PERMISSION_DENIED"]
  const responses = [
    subscriptionCapabilities,
    ...states.map((state) => ({ ...withoutRules, rules: { state, canEdit: false } })),
    { ...subscriptions, subscriptions: [] },
  ]
  const { client, requests } = fixture(
    responses.map((item) => Response.json(item)),
    "auto",
    baseUrl,
    subscriptionMethods,
  )
  for (const state of states) {
    const result = await client.getBucketNotifications("photos")
    assert.equal(result?.rules.state, state)
    assert.equal(result?.rules.data, undefined)
    assert.equal(result?.module.data, false)
  }
  assert.deepEqual((await client.getBucketNotifications("photos"))?.rules.data, [])
  assert.deepEqual(requests, [probe, ...Array(states.length + 1).fill(subscriptionsUrl)])
})

test("denied or malformed optional notification sections cannot erase subscriptions or disclose target choices", async () => {
  const responses = [
    subscriptionCapabilities,
    {
      ...subscriptions,
      module: { state: "PERMISSION_DENIED" },
      targets: { state: "PERMISSION_DENIED" },
      nextTargetPageToken: "do-not-read",
    },
    { ...subscriptions, notifyEnabled: undefined, targetChoices: undefined },
    { ...subscriptions, module: undefined, targets: { state: "UNSUPPORTED" } },
    { ...subscriptions, notifyEnabled: true, targetChoices: [primaryChoice, primaryChoice] },
  ]
  const { client, requests } = fixture(
    responses.map((item) => Response.json(item)),
    "auto",
    baseUrl,
    subscriptionMethods,
  )
  for (const [moduleState, targetState] of [
    ["PERMISSION_DENIED", "PERMISSION_DENIED"],
    ["UNAVAILABLE", "UNAVAILABLE"],
    ["UNAVAILABLE", "UNSUPPORTED"],
    ["AVAILABLE", "UNAVAILABLE"],
  ]) {
    const result = await client.getBucketNotifications("photos")
    assert.equal(result?.module.state, moduleState)
    assert.equal(result?.module.data, moduleState === "AVAILABLE" ? true : undefined)
    assert.equal(result?.targets.state, targetState)
    assert.equal(result?.targets.data, undefined)
    assert.equal(result?.nextTargets, undefined)
    assert.equal(result?.rules.data?.length, 3)
  }
  assert.deepEqual(requests, [probe, ...Array(4).fill(subscriptionsUrl)])
})

test("only explicitly requested, authorized ARN continuations use a bucket target token", async () => {
  const first = { ...subscriptions, nextTargetPageToken: "next +%/" }
  const next = {
    notificationTargets: [{ name: "notificationTargets/webhook:other", arn: "arn:rustfs:sqs:us-east-1:other:webhook" }],
  }
  const { client, requests } = fixture(
    [subscriptionCapabilities, first, next].map((v) => Response.json(v)),
    "auto",
    baseUrl,
    subscriptionMethods,
  )
  const result = await client.getBucketNotifications("photos")
  assert.deepEqual(requests, [probe, subscriptionsUrl])
  assert.ok(result?.nextTargets)
  const page = await result.nextTargets(result.targets.data!.nextPageToken!)
  assert.equal(page.rows[0].name, next.notificationTargets[0].name)
  assert.deepEqual(requests, [
    probe,
    subscriptionsUrl,
    directoryBase + "notificationTargets?view=ARN&pageToken=next%20%2B%25%2F",
  ])
  for (const [methods, caps] of [
    ["GetBucketNotifications", subscriptionCapabilities],
    [subscriptionMethods, { ...subscriptionCapabilities, supportedViews: undefined }],
  ] as const) {
    const flow = fixture([Response.json(caps), Response.json(first)], "auto", baseUrl, methods)
    assert.equal((await flow.client.getBucketNotifications("photos"))?.nextTargets, undefined)
    assert.deepEqual(flow.requests, [probe, subscriptionsUrl])
  }
})

test("expiring discovery during a subscription read cannot trigger another probe or hide the rules", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const pending = Promise.withResolvers<Response>()
  const { client, requests } = fixture(
    [
      Response.json(subscriptionCapabilities),
      pending.promise,
      Response.json({ ...subscriptionCapabilities, supportedViews: [] }),
    ],
    "auto",
    baseUrl,
    subscriptionMethods,
  )
  now += 59_000
  const task = client.getBucketNotifications("photos")
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.deepEqual(requests, [probe, subscriptionsUrl])
  now += 2_000
  pending.resolve(Response.json({ ...subscriptions, nextTargetPageToken: "next" }))
  const result = await task
  assert.equal(result?.rules.data?.length, 3)
  assert.deepEqual(requests, [probe, subscriptionsUrl])
  assert.ok(result?.nextTargets)
  await assert.rejects(result.nextTargets("next"), /capability changed/)
  assert.deepEqual(requests, [probe, subscriptionsUrl, probe])
})

test("invalid subscriptions or failed reads never select the old edit flow or restart a target page", async () => {
  const rule = subscriptions.subscriptions[0]
  const malformed = [
    { name: "buckets/other/notifications" },
    { rules: { state: "AVAILABLE", canEdit: true } },
    { subscriptions: undefined },
    { subscriptions: [rule, rule] },
    { subscriptions: [{ ...rule, readOnly: false }] },
    { subscriptions: [{ ...rule, ruleId: " " }] },
    { subscriptions: [{ ...rule, rule: { ...rule.rule, kind: "OTHER" } }] },
    { subscriptions: [{ ...rule, rule: { ...rule.rule, events: [] } }] },
  ]
  const responses = [
    Response.json(subscriptionCapabilities),
    ...malformed.map((fields) => Response.json({ ...subscriptions, ...fields })),
    new Response(null, { status: 403 }),
    new Response(null, { status: 503 }),
    Response.json({ ...subscriptions, nextTargetPageToken: "next" }),
    new Response(null, { status: 403 }),
  ]
  const { client, requests } = fixture(responses, "auto", baseUrl, subscriptionMethods)
  for (let i = 0; i < malformed.length + 2; i++) await assert.rejects(client.getBucketNotifications("photos"))
  const result = await client.getBucketNotifications("photos")
  assert.ok(result?.nextTargets)
  await assert.rejects(result.nextTargets("next"), { status: 403 })
  assert.deepEqual(requests, [
    probe,
    ...Array(malformed.length + 3).fill(subscriptionsUrl),
    directoryBase + "notificationTargets?view=ARN&pageToken=next",
  ])
})

test("notification rule writes send one conditional request and use the returned view", async () => {
  const etag = `"${"a".repeat(64)}"`
  const newEtag = `"${"b".repeat(64)}"`
  const save = "SaveBucketNotificationRule"
  const remove = "RemoveBucketNotificationRule"
  const methods = subscriptionMethods + "," + save + "," + remove
  const offer = { ...subscriptionCapabilities, methods: methods.split(",") }
  const view = {
    ...subscriptions,
    notifyEnabled: true,
    rules: { state: "AVAILABLE", canEdit: true, etag },
    subscriptions: subscriptions.subscriptions.map((row, index) => ({ ...row, readOnly: index === 1 })),
  }
  const { client, requests, options } = fixture(
    [
      Response.json(offer),
      Response.json(view),
      Response.json({ ...view, rules: { ...view.rules, etag: newEtag }, nextTargetPageToken: "after-save" }),
      new Response(null, { status: 409 }),
      new Response(null, { status: 403 }),
      Response.json({ notificationTargets: [] }),
    ],
    "auto",
    baseUrl,
    methods,
  )
  const current = await client.getBucketNotifications("photos")
  assert.ok(current?.canSaveRule && current.canRemoveRule && current.rules.canEdit)
  assert.equal(current.rules.data?.[1].readOnly, true)
  assert.equal(current.targets.data?.nextPageToken, undefined)
  const body = {
    intent: "UPDATE" as const,
    ruleId: "rule-0",
    etag,
    rule: { kind: "QUEUE" as const, target: primaryChoice.arn, events: ["s3:ObjectCreated:Copy"], prefix: "photos/" },
  }
  const updated = await client.saveBucketNotificationRule("photos", body)
  assert.equal(updated.rules.etag, newEtag)
  await assert.rejects(client.removeBucketNotificationRule("photos", { ruleId: "rule-0", etag }), { status: 409 })
  await assert.rejects(client.saveBucketNotificationRule("photos", body), { status: 403 })
  assert.deepEqual(requests, [
    probe,
    subscriptionsUrl,
    subscriptionsUrl + ":saveRule",
    subscriptionsUrl + ":removeRule",
    subscriptionsUrl + ":saveRule",
  ])
  assert.ok(current.nextTargets && updated.targets.data?.nextPageToken)
  await current.nextTargets(updated.targets.data.nextPageToken)
  assert.equal(requests.at(-1), directoryBase + "notificationTargets?view=ARN&pageToken=after-save")
  assert.equal(options[2]?.method, "POST")
  assert.deepEqual(JSON.parse(options[2]?.body as string), body)
})

test("target lists can be restricted independently, require FULL and defer legacy selection to the page", async () => {
  for (const [mode, methods] of [
    ["legacy", targetMethods],
    ["auto", "GetBucketQuota"],
    ["auto", "GetModuleSwitches"],
    ["auto", ""],
  ] as const) {
    const { client, requests } = fixture([Response.json(targetCapabilities)], mode, baseUrl, methods)
    assert.equal(await client.listAuditTargets(targetQuery), undefined)
    assert.equal(await client.listNotificationTargets(targetQuery), undefined)
    assert.deepEqual(requests, mode === "auto" && methods !== "" ? [probe] : [])
  }
  const arnOnly = { ...targetCapabilities, supportedViews: [{ method: "ListNotificationTargets", views: ["ARN"] }] }
  const { client, requests } = fixture(
    [Response.json(arnOnly), Response.json(auditPage)],
    "auto",
    baseUrl,
    targetMethods,
  )
  assert.equal(await client.listNotificationTargets(targetQuery), undefined)
  assert.ok(await client.listAuditTargets(targetQuery))
  assert.deepEqual(requests, [probe, auditUrl])
  for (const methods of [targetMethods, "ListNotificationTargets"]) {
    const { client, requests } = fixture(
      [
        Response.json({
          ...capabilities,
          methods: methods === targetMethods ? ["ListNotificationTargets"] : targetCapabilities.methods,
        }),
        Response.json(notificationPage),
      ],
      "auto",
      baseUrl,
      methods,
    )
    assert.equal(await client.listAuditTargets(targetQuery), undefined)
    assert.ok(await client.listNotificationTargets(targetQuery))
    assert.deepEqual(requests, [probe, notificationUrl])
  }
})

test("target FULL pages carry their own authorized module state but no editable settings or selectable ARNs", async () => {
  const broken = {
    ...auditRow,
    name: "auditTargets/webhook:broken",
    enabled: false,
    state: "ERROR",
    source: "CONFIG",
    lastError: { field: "enabled", reason: "CONFIGURATION_INVALID", message: "not for display" },
  }
  const { client, requests } = fixture(
    [
      Response.json(targetCapabilities),
      Response.json({ ...auditPage, auditTargets: [auditRow, broken], nextPageToken: "opaque+/%" }),
      Response.json({ auditTargets: [], moduleStatus: { state: "UNAVAILABLE" } }),
      Response.json(notificationPage),
      Response.json({ ...notificationPage, notificationTargets: [], moduleEnabled: true }),
    ],
    "auto",
    baseUrl,
    targetMethods,
  )
  const first = await client.listAuditTargets(targetQuery)
  assert.deepEqual(first, {
    server: true,
    metadata: { state: "PERMISSION_DENIED" },
    nextPageToken: "opaque+/%",
    rows: [
      { service: "webhook", account_id: "Team +% 中文", status: "enable", health_state: "unknown", source: "mixed" },
      {
        service: "webhook",
        account_id: "broken",
        status: "error",
        health_state: "error",
        source: "config",
        health_reason: "configuration_invalid",
      },
    ],
  })
  const more = await client.listAuditTargets({ ...targetQuery, pageToken: first.nextPageToken })
  assert.deepEqual(more?.metadata, { state: "UNAVAILABLE" })
  assert.deepEqual(more?.rows, [])
  const notify = await client.listNotificationTargets(targetQuery)
  assert.deepEqual(notify?.metadata, { state: "AVAILABLE", enabled: false })
  assert.deepEqual(notify?.rows, [
    { service: "webhook", account_id: "primary", source: "env", status: "disable", health_state: "disabled" },
  ])
  const empty = await client.listNotificationTargets({ ...targetQuery, search: 'Team "A"' })
  assert.deepEqual(empty?.metadata, { state: "AVAILABLE", enabled: true })
  assert.deepEqual(empty?.rows, [])
  assert.deepEqual(requests, [
    probe,
    auditUrl,
    directoryBase + "auditTargets?pageSize=50&pageToken=opaque%2B%2F%25&includeModuleState=true",
    notificationUrl,
    directoryBase +
      "notificationTargets?pageSize=50&filter=name%20%3A%20%22Team%20%5C%22A%5C%22%22&includeModuleState=true",
  ])
})

test("target refusals and timeouts never replay on a list, switch or ARN endpoint", async (t) => {
  let now = 0
  t.mock.method(Date, "now", () => now)
  const responses: Array<Response | Promise<Response>> = [Response.json(targetCapabilities)]
  const { client, requests, session, handled } = fixture(responses, "auto", baseUrl, targetMethods)
  for (const read of [client.listAuditTargets, client.listNotificationTargets]) {
    for (const status of [401, 403, 404, 501]) {
      responses.push(new Response(null, { status }))
      await assert.rejects(read(targetQuery), { status })
    }
    responses.push(Promise.reject(new DOMException("timeout", "TimeoutError")))
    await assert.rejects(read(targetQuery), { name: "TimeoutError" })
  }
  now += 60_000
  responses.push(Response.json(capabilities))
  await assert.rejects(client.listNotificationTargets({ ...targetQuery, pageToken: "old" }), /capability changed/)
  session.abort()
  await assert.rejects(client.listAuditTargets(targetQuery), { name: "AbortError" })
  assert.deepEqual(handled, [401, 401])
  assert.deepEqual(requests, [probe, ...Array(5).fill(auditUrl), ...Array(5).fill(notificationUrl), probe])
})

test("malformed target identities, settings, states and module claims fail closed", async () => {
  const responses = [Response.json(targetCapabilities)]
  const { client, requests } = fixture(responses, "auto", baseUrl, targetMethods)
  const invalid = [
    { auditTargets: undefined },
    { moduleStatus: undefined },
    { moduleStatus: { state: "AVAILABLE" } },
    { moduleEnabled: false },
    { moduleStatus: { state: "UNAVAILABLE" }, moduleEnabled: true },
    { nextPageToken: "" },
    { auditTargets: [auditRow, auditRow] },
    ...["", " ", ".", "..", "a/b", "a\\b", "a:b", "a\nb"].map((id) => ({
      auditTargets: [{ ...auditRow, name: "auditTargets/webhook:" + id }],
    })),
    ...[
      { kind: "kafka" },
      { source: "UNKNOWN" },
      { enabled: false },
      { settings: undefined },
      { settings: { token: "must not surface" } },
      { state: "ONLINE" },
      { lastError: { field: "enabled", reason: "CONFIGURATION_INVALID" } },
    ].map((row) => ({ auditTargets: [{ ...auditRow, ...row }] })),
  ]
  for (const value of invalid) {
    responses.push(Response.json({ ...auditPage, ...value }))
    await assert.rejects(client.listAuditTargets(targetQuery))
  }
  for (const value of [
    { name: notificationRow.name, arn: notificationRow.arn },
    { ...notificationRow, arn: undefined },
    { ...notificationRow, arn: "arn:rustfs:sqs:us-east-1:other:webhook" },
  ]) {
    responses.push(Response.json({ ...notificationPage, notificationTargets: [value] }))
    await assert.rejects(client.listNotificationTargets(targetQuery))
  }
  assert.deepEqual(requests, [probe, ...Array(invalid.length).fill(auditUrl), ...Array(3).fill(notificationUrl)])
})

const identityMethods = "GetUser,ListIdentityProviders,GetIdentityProvider"
const detailCapabilities = {
  ...capabilities,
  methods: identityMethods.split(","),
  supportedViews: [{ method: "GetUser", views: ["BASIC", "DETAIL"] }],
}
const userDetailUrl = directoryBase + "users/" + encodeURIComponent(directoryName) + "?view=DETAIL"
const available = { state: "AVAILABLE" }
const userDetail = {
  name: "users/" + directoryName,
  accessKey: directoryName,
  status: "ENABLED",
  mfaStatus: available,
  mfa: { name: "users/" + directoryName + "/mfa", enabled: true, activatedAt: "2024-03-12T01:23:45Z" },
  keyStatus: available,
  serviceAccountCount: "9007199254740993",
  groupStatus: available,
  groupNames: ["groups/a,b"],
  policyStatus: available,
  policies: ["policies/" + directoryName],
}
const userWrites = "ListUsers,GetUser,EnableUser,DisableUser,DeleteUser"
const userOffer = { ...detailCapabilities, methods: userWrites.split(",") }
const userRevision = '"' + "a".repeat(64) + '"'
const userResource = directoryBase + "users/" + encodeURIComponent(directoryName)
const userRow = { ...userSummary, name: userDetail.name, accessKey: directoryName, etag: userRevision }

const credentialMethods = "CreateUser,GetUser,ResetUserSecret,DisableUser"
const credentialOffer = { ...detailCapabilities, methods: credentialMethods.split(",") }

const accessMethods = "GetUser,SetUserAccess"
const accessOffer = { ...detailCapabilities, methods: accessMethods.split(",") }
const accessEtag = '"' + "b".repeat(64) + '"'
const accessDetail = { ...userDetail, etag: userRevision, accessEtag }

test("distributed access edits offer only direct policies and reject mixed changes before sending", async () => {
  const { client, requests, options } = fixture(
    [
      Response.json({ ...accessOffer, features: ["USER_ACCESS_POLICIES_ONLY"] }),
      Response.json(accessDetail),
      Response.json({ ...userRow, status: "ENABLED", accessEtag: '"' + "c".repeat(64) + '"' }),
    ],
    "auto",
    baseUrl,
    accessMethods,
  )
  const snapshot = await client.getUserForEdit(directoryName)
  assert.ok(snapshot?.editor.access?.save)
  assert.equal(snapshot.editor.access.policiesOnly, true)
  await assert.rejects(snapshot.editor.access.save({ policies: [], addGroups: ["ops"] }))
  await assert.rejects(snapshot.editor.access.save({ removeGroups: ["ops"] }))
  assert.deepEqual(requests, [probe, userDetailUrl])
  await snapshot.editor.access.save({ policies: [] })
  assert.deepEqual(requests, [probe, userDetailUrl, userResource + ":setAccess"])
  const { requestId, ...body } = JSON.parse(String(options[2]?.body))
  assert.match(requestId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(body, { etag: accessEtag, policies: [] })
})

test("one conditional user access change keeps direct policy clearing distinct from group-only edits", async () => {
  for (const policies of [undefined, [], ["reader"]]) {
    const { client, requests, options } = fixture(
      [
        Response.json(accessOffer),
        Response.json(accessDetail),
        Response.json({ ...userRow, status: "ENABLED", accessEtag: '"' + "c".repeat(64) + '"' }),
      ],
      "auto",
      baseUrl,
      accessMethods,
    )
    const snapshot = await client.getUserForEdit(directoryName)
    assert.ok(snapshot?.editor.access?.save)
    const change = { policies, addGroups: ["开发"], removeGroups: ["a,b"] }
    await snapshot.editor.access.save(change)
    await assert.rejects(snapshot.editor.access.save(change))
    assert.deepEqual(requests, [probe, userDetailUrl, userResource + ":setAccess"])
    const { requestId, ...body } = JSON.parse(String(options[2]?.body))
    assert.match(requestId, /^[0-9a-f-]{36}$/)
    assert.deepEqual(body, {
      etag: accessEtag,
      ...(policies && { policies: policies.map((policy) => "policies/" + policy) }),
      addGroups: ["groups/开发"],
      removeGroups: ["groups/a,b"],
    })
  }
})

test("user access requires a complete conditional snapshot, disjoint groups and bounded assignments", async () => {
  for (const value of [
    { ...accessDetail, accessEtag: undefined },
    { ...accessDetail, groupNames: undefined, groupStatus: { state: "PERMISSION_DENIED" } },
  ]) {
    const { client, requests } = fixture(
      [Response.json(accessOffer), Response.json(value)],
      "auto",
      baseUrl,
      accessMethods,
    )
    const snapshot = await client.getUserForEdit(directoryName)
    assert.ok(snapshot?.editor.access)
    assert.equal(snapshot.editor.access.save, undefined)
    assert.deepEqual(requests, [probe, userDetailUrl])
  }
  const { client, requests } = fixture(
    [Response.json(accessOffer), Response.json(accessDetail)],
    "auto",
    baseUrl,
    accessMethods,
  )
  const snapshot = await client.getUserForEdit(directoryName)
  assert.ok(snapshot?.editor.access?.save)
  for (const invalid of [
    {},
    { addGroups: ["one"], removeGroups: ["one"] },
    { policies: ["a,b"] },
    { policies: ["again", "again"] },
    { addGroups: Array.from({ length: 100 }, (_, i) => String(i)), removeGroups: ["old"] },
  ])
    await assert.rejects(snapshot.editor.access.save(invalid))
  assert.deepEqual(requests, [probe, userDetailUrl])
})

test("a failed user access change cannot resend, switch protocol or accept another account's receipt", async () => {
  for (const result of [
    new Response(null, { status: 409 }),
    new Response(null, { status: 403 }),
    Response.json({ ...accessDetail, accessKey: "wrong" }),
  ]) {
    const { client, requests } = fixture(
      [Response.json(accessOffer), Response.json(accessDetail), result],
      "auto",
      baseUrl,
      accessMethods,
    )
    const snapshot = await client.getUserForEdit(directoryName)
    assert.ok(snapshot?.editor.access?.save)
    await assert.rejects(snapshot.editor.access.save({ policies: [] }))
    await assert.rejects(snapshot.editor.access.save({ policies: [] }))
    assert.deepEqual(requests, [probe, userDetailUrl, userResource + ":setAccess"])
  }
})

test("user creation signs only the write-only body and binds the receipt to the requested account", async () => {
  const { client, requests, options } = fixture(
    [Response.json(credentialOffer), Response.json(userRow)],
    "auto",
    baseUrl,
    "CreateUser",
  )
  const creator = await client.getUserCreator()
  assert.ok(creator)
  await creator.create(directoryName, "test secret")
  await assert.rejects(creator.create(directoryName, "test secret"), /unavailable/)
  assert.equal(requests.length, 2)
  const url = new URL(requests[1])
  assert.equal(url.origin + url.pathname, directoryBase + "users")
  assert.equal(url.searchParams.get("userId"), directoryName)
  assert.deepEqual([...url.searchParams.keys()], ["userId", "requestId"])
  assert.match(
    url.searchParams.get("requestId")!,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  )
  const body = String(options[1]?.body)
  assert.equal(options[1]?.method, "POST")
  assert.deepEqual(JSON.parse(body), { secretKey: "test secret" })
  assert.equal(
    new Headers(options[1]?.headers).get("X-Amz-Content-Sha256"),
    createHash("sha256").update(body).digest("hex"),
  )
})

const initialAccessOffer = { ...credentialOffer, features: ["CREATE_USER_INITIAL_ACCESS"] }

test("user creation signs initial assignments once only with the advertised feature", async () => {
  for (const [groups, policies] of [
    [[], []],
    [[directoryName], []],
    [[], [directoryName]],
    [["ops", "backup"], ["reader"]],
  ]) {
    const { client, requests, options } = fixture(
      [Response.json(initialAccessOffer), Response.json(userRow)],
      "auto",
      baseUrl,
      "CreateUser",
    )
    const creator = await client.getUserCreator()
    assert.ok(creator?.initialAccess)
    await creator.create(directoryName, "test secret", { groups, policies })
    const expected = {
      ...(groups.length && { groups: groups.map((id) => "groups/" + id) }),
      ...(policies.length && { policies: policies.map((id) => "policies/" + id) }),
    }
    const body = String(options[1]?.body)
    assert.deepEqual(JSON.parse(body), {
      secretKey: "test secret",
      ...(Object.keys(expected).length && { initialAccess: expected }),
    })
    assert.equal(
      new Headers(options[1]?.headers).get("X-Amz-Content-Sha256"),
      createHash("sha256").update(body).digest("hex"),
    )
    assert.equal(requests.length, 2)
  }
})

test("user creation refuses to discard assignments or send malformed references", async () => {
  for (const offer of [credentialOffer, initialAccessOffer]) {
    const { client, requests } = fixture([Response.json(offer)], "auto", baseUrl, "CreateUser")
    const creator = await client.getUserCreator()
    assert.ok(creator)
    const submit = (groups: string[], policies: string[] = []) =>
      creator.create(directoryName, "test secret", { groups, policies })
    if (offer === credentialOffer) await assert.rejects(submit(["ops"]))
    for (const list of [
      ["a/b"],
      ["a", "a"],
      ["a__XLDIR__"],
      ["é".repeat(128)],
      Array.from({ length: 101 }, (_, n) => String(n)),
    ]) {
      await assert.rejects(submit(list))
      await assert.rejects(submit([], list))
    }
    await assert.rejects(submit([], ["a,b"]))
    await assert.rejects(submit(Array.from({ length: 100 }, (_, n) => "x".repeat(168) + n)))
    assert.deepEqual(requests, [probe])
  }
})

test("denied or stale initial assignments never trigger a second creation or a legacy step", async () => {
  for (const status of [403, 404, 409]) {
    const { client, requests } = fixture(
      [Response.json(initialAccessOffer), new Response(null, { status })],
      "auto",
      baseUrl,
      "CreateUser",
    )
    const creator = await client.getUserCreator()
    assert.ok(creator?.initialAccess)
    await assert.rejects(creator.create(directoryName, "test secret", { groups: ["ops"], policies: ["reader"] }))
    await assert.rejects(creator.create(directoryName, "test secret"))
    assert.equal(requests.length, 2)
  }
})

test("invalid UTF-8 lengths and identifiers cannot dispatch credential writes", async () => {
  const { client, requests } = fixture(
    [Response.json(credentialOffer), Response.json({ ...userDetail, etag: userRevision })],
    "auto",
    baseUrl,
    credentialMethods,
  )
  const creator = await client.getUserCreator()
  assert.ok(creator)
  for (const id of ["a/b", "ab", "é".repeat(125) + "a", "test\ud800"])
    await assert.rejects(creator.create(id, "test secret"), /Invalid/)
  await assert.rejects(creator.create(directoryName, "ééé"), /Invalid/)
  const edit = await client.getUserForEdit(directoryName)
  assert.ok(edit?.editor.resetSecret)
  await assert.rejects(edit.editor.resetSecret("ééé"), /Invalid/)
  assert.deepEqual(requests, [probe, userDetailUrl])
})

test("conditional secret rotation uses the opened revision once and reports unresolved sessions", async () => {
  for (const sessionsRevoked of [true, false]) {
    const { client, requests, options } = fixture(
      [
        Response.json(credentialOffer),
        Response.json({ ...userDetail, etag: userRevision }),
        Response.json({ sessionsRevoked, propagationState: "NOT_CONFIGURED" }),
      ],
      "auto",
      baseUrl,
      credentialMethods,
    )
    const snapshot = await client.getUserForEdit(directoryName)
    assert.ok(snapshot?.editor.resetSecret)
    assert.equal(await snapshot.editor.resetSecret("test secret"), sessionsRevoked)
    await assert.rejects(snapshot.editor.resetSecret("test secret"), /unavailable/)
    await assert.rejects(snapshot.editor.toggleStatus(), /unavailable/)
    assert.deepEqual(requests, [probe, userDetailUrl, userResource + ":resetSecret"])
    assert.equal(options[2]?.method, "POST")
    assert.deepEqual(JSON.parse(String(options[2]?.body)), { newSecretKey: "test secret", etag: userRevision })
  }
})

test("lost, denied, conflicting or malformed credential results cannot cause another write", async () => {
  for (const result of [
    () => new Response(null, { status: 409 }),
    () => new Response(null, { status: 403 }),
    () => Response.json({ ...userRow, accessKey: "other" }),
    () => Response.json({ ...userRow, etag: undefined }),
    () => Response.json({ ...userRow, status: "DISABLED" }),
    () => Response.json({ sessionsRevoked: "yes" }),
    undefined,
  ]) {
    const create = fixture(
      [Response.json(credentialOffer), ...(result ? [result()] : [])],
      "auto",
      baseUrl,
      credentialMethods,
    )
    const creator = await create.client.getUserCreator()
    assert.ok(creator)
    await assert.rejects(creator.create(directoryName, "test secret"))
    await assert.rejects(creator.create(directoryName, "test secret"), /unavailable/)
    assert.equal(create.requests.length, 2)
    const reset = fixture(
      [
        Response.json(credentialOffer),
        Response.json({ ...userDetail, etag: userRevision }),
        ...(result ? [result()] : []),
      ],
      "auto",
      baseUrl,
      credentialMethods,
    )
    const edit = await reset.client.getUserForEdit(directoryName)
    assert.ok(edit?.editor.resetSecret)
    await assert.rejects(edit.editor.resetSecret("test secret"))
    await assert.rejects(edit.editor.resetSecret("test secret"), /unavailable/)
    assert.deepEqual(reset.requests, [probe, userDetailUrl, userResource + ":resetSecret"])
  }
})

test("credential operations select legacy before opening and fail closed on discovery errors", async () => {
  const legacy = fixture([], "legacy", baseUrl, credentialMethods)
  assert.equal(await legacy.client.getUserCreator(), undefined)
  assert.equal(await legacy.client.getUserForEdit(directoryName), undefined)
  assert.deepEqual(legacy.requests, [])
  const old = fixture([Response.json(detailCapabilities)], "auto", baseUrl, credentialMethods)
  assert.equal(await old.client.getUserCreator(), undefined)
  assert.equal(await old.client.getUserForEdit(directoryName), undefined)
  assert.deepEqual(old.requests, [probe])
  const failed = fixture([new Response(null, { status: 503 })], "auto", baseUrl, credentialMethods)
  await assert.rejects(failed.client.getUserCreator())
  assert.deepEqual(failed.requests, [probe])
})

test("user status binds the observed user and revision to exactly one signed directional action", async () => {
  for (const [action, before, after] of [
    ["enable", "DISABLED", "ENABLED"],
    ["disable", "ENABLED", "DISABLED"],
  ]) {
    const { client, requests, options } = fixture(
      [
        Response.json(userOffer),
        Response.json({ ...userDetail, status: before, etag: userRevision }),
        Response.json({ ...userRow, status: after, etag: '"' + "b".repeat(64) + '"' }),
      ],
      "auto",
      baseUrl,
      userWrites,
    )
    const snapshot = await client.getUserForEdit(directoryName)
    assert.ok(snapshot?.editor.canToggle)
    assert.deepEqual(snapshot.user, { status: before.toLowerCase(), memberOf: ["a,b"], policies: [directoryName] })
    await snapshot.editor.toggleStatus()
    await assert.rejects(snapshot.editor.toggleStatus(), /unavailable/)
    assert.deepEqual(requests, [probe, userDetailUrl, userResource + ":" + action])
    assert.equal(options[2]?.method, "POST")
    const body = String(options[2]?.body)
    const { requestId, ...condition } = JSON.parse(body)
    assert.deepEqual(condition, { etag: userRevision })
    assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    assert.equal(
      new Headers(options[2]?.headers).get("X-Amz-Content-Sha256"),
      createHash("sha256").update(body).digest("hex"),
    )
  }
})

test("user editing never sends the opposite action or treats hidden bindings as empty", async () => {
  const { client, requests } = fixture(
    [
      Response.json({ ...userOffer, methods: ["GetUser", "EnableUser"] }),
      Response.json({
        ...userDetail,
        etag: userRevision,
        groupStatus: { state: "PERMISSION_DENIED" },
        groupNames: undefined,
      }),
    ],
    "auto",
    baseUrl,
    userWrites,
  )
  const snapshot = await client.getUserForEdit(directoryName)
  assert.ok(snapshot)
  assert.equal(snapshot.editor.canToggle, false)
  assert.equal(snapshot.user.memberOf, undefined)
  await assert.rejects(snapshot.editor.toggleStatus(), /unavailable/)
  assert.deepEqual(requests, [probe, userDetailUrl])
})

test("legacy users are selected only before opening a conditional form", async () => {
  const { client, requests } = fixture([Response.json(detailCapabilities)], "auto", baseUrl, userWrites)
  assert.equal(await client.getUserForEdit(directoryName), undefined)
  await assert.rejects(client.getUserForEdit(directoryName, true), /unavailable/)
  assert.deepEqual(requests, [probe])
})

test("user status rejects a lost session, stale revision or wrong response without an unconditional retry", async () => {
  for (const result of [
    new Response(null, { status: 409 }),
    new Response(null, { status: 403 }),
    Response.json({ ...userRow, status: "DISABLED", accessKey: "other" }),
    Response.json({ ...userRow, status: "ENABLED" }),
    Response.json({ ...userRow, status: "DISABLED", etag: undefined }),
    undefined,
  ]) {
    const { client, requests, session } = fixture(
      [Response.json(userOffer), Response.json({ ...userDetail, etag: userRevision }), ...(result ? [result] : [])],
      "auto",
      baseUrl,
      userWrites,
    )
    const snapshot = await client.getUserForEdit(directoryName)
    assert.ok(snapshot)
    if (!result) session.abort()
    await assert.rejects(snapshot.editor.toggleStatus())
    await assert.rejects(snapshot.editor.toggleStatus())
    assert.deepEqual(requests, [probe, userDetailUrl, ...(result ? [userResource + ":disable"] : [])])
  }
})

test("user deletion uses only the listed revision, no GetUser permission or legacy retries", async () => {
  for (const status of [200, 403, 409, 412]) {
    const { client, requests, options } = fixture(
      [
        Response.json({ ...userOffer, methods: ["ListUsers", "DeleteUser"] }),
        Response.json({ users: [userRow] }),
        Response.json({}, { status }),
      ],
      "auto",
      baseUrl,
      "ListUsers,DeleteUser",
    )
    const {
      rows: [row],
    } = await client.listUsers({ pageSize: 50 })
    assert.ok(row.remove)
    if (status === 200) await row.remove()
    else await assert.rejects(row.remove(), { status })
    await assert.rejects(row.remove(), /unavailable/)
    assert.equal(requests.length, 3)
    assert.ok(requests[2].startsWith(userResource + "?etag=" + encodeURIComponent(userRevision) + "&requestId="))
    assert.equal(options[2]?.method, "DELETE")
    assert.equal(options[2]?.body, undefined)
  }
})

test("user mutations reject missing or malformed revisions before dispatch", async () => {
  for (const etag of [undefined, "x", '"x"', '"' + "z".repeat(64) + '"']) {
    const { client, requests } = fixture(
      [
        Response.json(userOffer),
        Response.json({ ...userDetail, etag }),
        Response.json({ users: [{ ...userRow, etag }] }),
      ],
      "auto",
      baseUrl,
      userWrites,
    )
    await assert.rejects(client.getUserForEdit(directoryName), /revision/)
    const {
      rows: [row],
    } = await client.listUsers({ pageSize: 50 })
    assert.ok(row.remove)
    await assert.rejects(row.remove(), /revision/)
    assert.equal(requests.length, 3)
  }
})

const oidcId = "oidc:" + directoryName
const oidcProvider = {
  name: "identityProviders/" + oidcId,
  providerType: "OIDC",
  enabled: false,
  credentialsConfigured: true,
  settings: { source: "ENV", displayName: "Employees", hideFromUi: false, redirectUriDynamic: true },
}
const ldapProvider = {
  name: "identityProviders/ldap:_",
  providerType: "LDAP",
  enabled: true,
  credentialsConfigured: false,
  settings: {},
}

function userView(client: AdminClient, canReset = false) {
  const calls: string[] = []
  const readers = {
    getUserForView: client.getUserForView,
    async getUser() {
      calls.push("profile")
      return { status: "enabled", policyName: "viewer" }
    },
    async getUserMfa() {
      calls.push("mfa")
      return { access_key: directoryName, enabled: true, recovery_codes_remaining: 2 }
    },
    async listAllUserServiceAccounts() {
      calls.push("keys")
      return { accounts: [{}, {}] }
    },
  }
  const controller = new AbortController()
  const load = () => readUserDetailView(directoryName, readers, { canReset }, controller.signal)
  return { load, calls, controller }
}

const mfaResetMethods = "GetUser,ResetUserMfa"
const mfaResetOffer = { ...detailCapabilities, methods: mfaResetMethods.split(",") }
const mfaRevision = '"' + "b".repeat(64) + '"'
const mfaDetail = { ...userDetail, etag: userRevision, mfa: { ...userDetail.mfa, etag: mfaRevision } }

test("IAM controls respect both configured methods and advertised read views", async () => {
  const tx = fixture(
    [
      Response.json({
        ...detailCapabilities,
        methods: ["ListGroups", "AddGroupMembers", "GetUser", "GetServiceAccount", "UpdateServiceAccount"],
        supportedViews: [...detailCapabilities.supportedViews, { method: "GetServiceAccount", views: ["BASIC"] }],
        features: ["USER_ACCESS_POLICIES_ONLY"],
      }),
    ],
    "auto",
    baseUrl,
    "GetUser,GetServiceAccount,UpdateServiceAccount,ListGroups,DeleteServiceAccount",
  )
  const has = await tx.client.getIamActions()
  assert.equal(has("ListGroups"), true)
  assert.equal(has("GetUser", "DETAIL"), true)
  assert.equal(has("GetServiceAccount", "BASIC"), true)
  assert.equal(has("GetServiceAccount", "WITH_PARENT_POLICY"), false)
  assert.equal(has("AddGroupMembers"), false)
  assert.equal(has("DeleteServiceAccount"), false)
  assert.equal(has.hasFeature("USER_ACCESS_POLICIES_ONLY"), true)
  assert.equal(has.hasFeature("UNKNOWN_FEATURE"), false)
  assert.deepEqual(tx.requests, [probe])
  const unavailable = fixture([], "legacy")
  const legacyActions = await unavailable.client.getIamActions()
  assert.equal(legacyActions("ListGroups"), false)
  assert.equal(legacyActions.hasFeature("USER_ACCESS_POLICIES_ONLY"), false)
  assert.deepEqual(unavailable.requests, [])
})

test("distributed user detail survives a missing MFA reset capability without sending any legacy reads", async () => {
  const tx = fixture([Response.json(detailCapabilities), Response.json(userDetail)], "auto", baseUrl, mfaResetMethods)
  const view = userView(tx.client, true)
  const detail = await view.load()
  assert.ok(detail.kind === "detail" && !detail.user.resetMfa)
  assert.deepEqual(view.calls, [])
  assert.deepEqual(tx.requests, [probe, userDetailUrl])
})

test("administrator MFA reset signs the displayed enrollment revision and reason exactly once", async () => {
  const tx = fixture(
    [Response.json(mfaResetOffer), Response.json(mfaDetail), Response.json({})],
    "auto",
    baseUrl,
    mfaResetMethods,
  )
  const view = userView(tx.client, true)
  const result = await view.load()
  assert.ok(result.kind === "detail" && result.user.resetMfa)
  const reset = result.user.resetMfa
  for (const reason of ["", "  ", "a\nb", "a\u0000b", "界".repeat(171), "\ud800"]) {
    await assert.rejects(reset(reason))
  }
  assert.deepEqual(tx.requests, [probe, userDetailUrl])
  const reason = "界".repeat(170) + "ok"
  await Promise.all([reset(reason), assert.rejects(reset(reason))])
  assert.deepEqual(tx.requests, [probe, userDetailUrl, userResource + ":resetMfa"])
  assert.deepEqual(view.calls, [])
  const body = String(tx.options[2]?.body)
  assert.deepEqual(JSON.parse(body), { etag: mfaRevision, reason })
  assert.equal(tx.options[2]?.method, "POST")
  assert.equal(
    new Headers(tx.options[2]?.headers).get("X-Amz-Content-Sha256"),
    createHash("sha256").update(body).digest("hex"),
  )
})

test("administrator MFA reset never falls back on refusals, stale revisions or uncertain replies", async () => {
  for (const response of [
    ...[403, 409, 503].map((status) => Response.json({}, { status })),
    Response.json({ enabled: false }),
    Response.json([]),
    new Response("incomplete"),
  ]) {
    const tx = fixture(
      [Response.json(mfaResetOffer), Response.json(mfaDetail), response],
      "auto",
      baseUrl,
      mfaResetMethods,
    )
    const view = userView(tx.client, true)
    const result = await view.load()
    assert.ok(result.kind === "detail" && result.user.resetMfa)
    await assert.rejects(result.user.resetMfa("support request"))
    await assert.rejects(result.user.resetMfa("retry"))
    assert.deepEqual(tx.requests, [probe, userDetailUrl, userResource + ":resetMfa"])
    assert.deepEqual(view.calls, [])
  }
})

test("administrator MFA reset requires a current view, its own revision and an enabled enrollment", async () => {
  for (const etag of [undefined, "invalid"]) {
    const tx = fixture(
      [Response.json(mfaResetOffer), Response.json({ ...mfaDetail, mfa: { ...mfaDetail.mfa, etag } })],
      "auto",
      baseUrl,
      mfaResetMethods,
    )
    const view = userView(tx.client, true)
    await assert.rejects(view.load())
    assert.deepEqual(view.calls, [])
    assert.deepEqual(tx.requests, [probe, userDetailUrl])
  }
  for (const [canReset, detail] of [
    [false, mfaDetail],
    [true, { ...userDetail, mfaStatus: { state: "PERMISSION_DENIED" }, mfa: undefined }],
    [true, { ...mfaDetail, mfa: { ...mfaDetail.mfa, enabled: false, activatedAt: undefined } }],
  ] as const) {
    const tx = fixture([Response.json(mfaResetOffer), Response.json(detail)], "auto", baseUrl, mfaResetMethods)
    const result = await userView(tx.client, canReset).load()
    assert.ok(result.kind === "detail" && !result.user.resetMfa)
  }
  for (const source of ["dialog", "session"]) {
    const tx = fixture([Response.json(mfaResetOffer), Response.json(mfaDetail)], "auto", baseUrl, mfaResetMethods)
    const view = userView(tx.client, true)
    const result = await view.load()
    assert.ok(result.kind === "detail" && result.user.resetMfa)
    if (source === "dialog") view.controller.abort()
    else tx.session.abort()
    await assert.rejects(result.user.resetMfa("support request"))
    assert.deepEqual(tx.requests, [probe, userDetailUrl])
  }
  const ownDetail = {
    ...mfaDetail,
    name: "users/alice",
    accessKey: "alice",
    mfa: { ...mfaDetail.mfa, name: "users/alice/mfa" },
  }
  const own = fixture([Response.json(mfaResetOffer), Response.json(ownDetail)], "auto", baseUrl, mfaResetMethods)
  const self = await own.client.getUserForView("alice", undefined, true)
  assert.ok(self && !self.resetMfa)
  const missing = fixture([Response.json(mfaResetOffer)], "auto", baseUrl, "ResetUserMfa")
  const view = userView(missing.client, true)
  await assert.rejects(view.load())
  assert.deepEqual(view.calls, [])
  assert.deepEqual(missing.requests, [probe])
})

test("user DETAIL reads only the authorized snapshot and preserves exact counts, zero and independent denials", async () => {
  const partial = {
    ...userDetail,
    mfa: { ...userDetail.mfa, enabled: false, activatedAt: undefined },
    keyStatus: { state: "PERMISSION_DENIED" },
    serviceAccountCount: undefined,
    groupStatus: { state: "UNSUPPORTED" },
    groupNames: undefined,
    policyStatus: { state: "UNAVAILABLE" },
    policies: undefined,
  }
  const { client, requests } = fixture(
    [
      Response.json(detailCapabilities),
      Response.json(userDetail),
      Response.json(partial),
      Response.json({
        ...userDetail,
        mfaStatus: { state: "PERMISSION_DENIED" },
        mfa: undefined,
        serviceAccountCount: "0",
        groupNames: [],
        policies: [],
      }),
    ],
    "auto",
    baseUrl,
    identityMethods,
  )
  const view = userView(client)
  assert.deepEqual(await view.load(), {
    kind: "detail",
    user: {
      status: "enabled",
      mfa: { ...available, value: { enabled: true, activatedAt: "2024-03-12T01:23:45.000Z" } },
      keyCount: { ...available, value: "9007199254740993" },
      groups: { ...available, value: ["a,b"] },
      policies: { ...available, value: [directoryName] },
    },
  })
  assert.deepEqual(await view.load(), {
    kind: "detail",
    user: {
      status: "enabled",
      mfa: { ...available, value: { enabled: false, activatedAt: undefined } },
      keyCount: partial.keyStatus,
      groups: partial.groupStatus,
      policies: partial.policyStatus,
    },
  })
  assert.deepEqual(await view.load(), {
    kind: "detail",
    user: {
      status: "enabled",
      mfa: { state: "PERMISSION_DENIED" },
      keyCount: { ...available, value: "0" },
      groups: { ...available, value: [] },
      policies: { ...available, value: [] },
    },
  })
  assert.deepEqual(view.calls, [])
  assert.deepEqual(requests, [probe, userDetailUrl, userDetailUrl, userDetailUrl])
})

test("legacy, BASIC-only, missing or unselected DETAIL never issue retired profile, MFA or service account reads", async () => {
  for (const [mode, methods, advertised, canReset] of [
    ["legacy", identityMethods, detailCapabilities, false],
    ["auto", "GetBucketQuota", detailCapabilities, false],
    ["auto", "ListIdentityProviders", detailCapabilities, false],
    ["auto", identityMethods, capabilities, false],
    ["auto", identityMethods, { ...detailCapabilities, supportedViews: undefined }, false],
    [
      "auto",
      identityMethods,
      { ...detailCapabilities, supportedViews: [{ method: "GetUser", views: ["BASIC"] }] },
      false,
    ],
  ] as const) {
    const { client, requests } = fixture([Response.json(advertised)], mode, baseUrl, methods)
    const view = userView(client, canReset)
    await assert.rejects(view.load(), /User details are unavailable/)
    assert.deepEqual(view.calls, [])
    assert.deepEqual(requests, mode === "auto" ? [probe] : [])
  }
})

test("an invalid or refused DETAIL never becomes a legacy profile, MFA or credentials request", async () => {
  const responses: Array<Response | Promise<Response>> = [Response.json(detailCapabilities)]
  const { client, requests, handled, session } = fixture(responses, "auto", baseUrl, identityMethods)
  const view = userView(client)
  const invalid = [
    { name: "users/other" },
    { accessKey: "other" },
    { status: "enabled" },
    { mfaStatus: undefined },
    { keyStatus: undefined },
    { groupStatus: undefined },
    { policyStatus: undefined },
    { mfa: { ...userDetail.mfa, name: "users/other/mfa" } },
    { mfa: { ...userDetail.mfa, enabled: false } },
    { mfa: { ...userDetail.mfa, activatedAt: "invalid" } },
    { mfa: undefined },
    { mfaStatus: { state: "PERMISSION_DENIED" } },
    { keyStatus: { state: "UNAVAILABLE" } },
    { policyStatus: { state: "UNSUPPORTED" } },
    { groupStatus: { state: "PERMISSION_DENIED" } },
    { groupNames: ["groups/a", "groups/a"] },
    { policies: ["groups/a"] },
    { groupNames: null },
    { policies: undefined },
    { serviceAccountCount: 0 },
    { serviceAccountCount: "01" },
    { serviceAccountCount: "-1" },
  ]
  for (const malformed of invalid) {
    responses.push(Response.json({ ...userDetail, ...malformed }))
    await assert.rejects(view.load())
  }
  for (const status of [401, 403, 404, 501]) {
    responses.push(new Response(null, { status }))
    await assert.rejects(view.load(), { status })
  }
  responses.push(Promise.reject(new DOMException("timeout", "TimeoutError")))
  await assert.rejects(view.load(), { name: "TimeoutError" })
  const late = Promise.withResolvers<Response>()
  responses.push(late.promise)
  const pending = view.load()
  await new Promise((resolve) => setImmediate(resolve))
  view.controller.abort()
  late.resolve(Response.json(userDetail))
  await assert.rejects(pending, { name: "AbortError" })
  session.abort()
  await assert.rejects(userView(client).load(), { name: "AbortError" })
  assert.deepEqual(handled, [401])
  assert.deepEqual(view.calls, [])
  assert.deepEqual(requests, [probe, ...Array(invalid.length + 6).fill(userDetailUrl)])
})

test("provider reads preserve type-qualified IDs, server filters, redacted settings and opaque cursors", async () => {
  const { client, requests } = fixture(
    [
      Response.json(detailCapabilities),
      Response.json({ identityProviders: [ldapProvider, oidcProvider], nextPageToken: "part +%/" }),
      Response.json({ identityProviders: [] }),
      Response.json({ identityProviders: [ldapProvider] }),
      Response.json(ldapProvider),
      Response.json({ ...oidcProvider, settings: { ...oidcProvider.settings, source: "PERSISTED" } }),
    ],
    "auto",
    baseUrl,
    identityMethods,
  )
  const first = await client.listIdentityProviders({ pageSize: 50 })
  assert.deepEqual(first, { identityProviders: [ldapProvider, oidcProvider], nextPageToken: "part +%/" })
  assert.deepEqual(
    (await client.listIdentityProviders({ pageSize: 2, pageToken: first.nextPageToken }))?.identityProviders,
    [],
  )
  assert.deepEqual((await client.listIdentityProviders({ pageSize: 50, providerType: "LDAP" }))?.identityProviders, [
    ldapProvider,
  ])
  assert.deepEqual(await client.getIdentityProvider("ldap:_"), ldapProvider)
  const oidc = await client.getIdentityProvider(oidcId)
  assert.ok(oidc?.providerType === "OIDC" && oidc.settings.source === "PERSISTED")
  assert.deepEqual(requests, [
    probe,
    ...[
      "?pageSize=50",
      "?pageSize=2&pageToken=part%20%2B%25%2F",
      "?pageSize=50&providerType=LDAP",
      "/ldap%3A_",
      "/" + encodeURIComponent(oidcId),
    ].map((suffix) => directoryBase + "identityProviders" + suffix),
  ])
})

test("provider methods are opt-in independently and never retry a denied or malformed page", async () => {
  for (const [methods, advertised] of [
    ["GetBucketQuota", detailCapabilities],
    [identityMethods, capabilities],
  ] as const) {
    const { client, requests } = fixture([Response.json(advertised)], "auto", baseUrl, methods)
    assert.equal(await client.listIdentityProviders({ pageSize: 50 }), undefined)
    assert.equal(await client.getIdentityProvider("ldap:_"), undefined)
    await assert.rejects(client.listIdentityProviders({ pageSize: 50, pageToken: "old" }), /capability changed/)
    assert.deepEqual(requests, [probe])
  }
  const responses = [Response.json(detailCapabilities)]
  const { client, requests } = fixture(responses, "auto", baseUrl, "ListIdentityProviders")
  assert.equal(await client.getIdentityProvider("ldap:_"), undefined)
  for (const identityProviders of [
    undefined,
    [oidcProvider],
    [ldapProvider, ldapProvider],
    [{ ...ldapProvider, credentialsConfigured: null }],
    [{ ...ldapProvider, settings: { lookupBindPassword: "not allowed" } }],
    [{ ...ldapProvider, name: "identityProviders/oidc:_" }],
  ]) {
    responses.push(Response.json({ identityProviders }))
    await assert.rejects(client.listIdentityProviders({ pageSize: 50, providerType: "LDAP" }))
  }
  responses.push(new Response(null, { status: 403 }))
  await assert.rejects(client.listIdentityProviders({ pageSize: 50 }), { status: 403 })
  assert.deepEqual(requests, [
    probe,
    ...Array(6).fill(directoryBase + "identityProviders?pageSize=50&providerType=LDAP"),
    directoryBase + "identityProviders?pageSize=50",
  ])
  const only = fixture(
    [
      Response.json(detailCapabilities),
      Response.json(ldapProvider),
      Response.json({ ...oidcProvider, settings: { ...oidcProvider.settings, clientId: "not allowed" } }),
      Response.json({ ...oidcProvider, settings: { ...oidcProvider.settings, displayName: undefined } }),
      new Response(null, { status: 403 }),
    ],
    "auto",
    baseUrl,
    "GetIdentityProvider",
  )
  assert.equal(await only.client.listIdentityProviders({ pageSize: 50 }), undefined)
  for (const id of ["", "oidc:", "ldap: ", "oidc:..", "ldap:/a", "ldap:a\\b", "oidc: a", "oidc:a\nb", "invalid:foo"])
    await assert.rejects(only.client.getIdentityProvider(id))
  for (let attempt = 0; attempt < 3; attempt++) await assert.rejects(only.client.getIdentityProvider(oidcId))
  await assert.rejects(only.client.getIdentityProvider(oidcId), { status: 403 })
  assert.deepEqual(only.requests, [
    probe,
    ...Array(4).fill(directoryBase + "identityProviders/" + encodeURIComponent(oidcId)),
  ])
})

const vectorScope = { vectorBucketName: "vector-data", indexName: "docs.v1" }
const vectorCheckUrl = directoryBase + "vectorBuckets/vector-data/indexes/docs.v1/vectors:checkKeys"
const vectorCapabilities = { ...capabilities, methods: ["CheckVectorKeys"] }

test("CheckVectorKeys requires discovery and respects rollout limits before issuing one bounded POST", async () => {
  for (const [mode, methods, discovery] of [
    ["legacy", "CheckVectorKeys", vectorCapabilities],
    ["auto", "GetBucketQuota", vectorCapabilities],
    ["auto", "GetUser", vectorCapabilities],
    ["auto", "CheckVectorKeys", capabilities],
  ] as const) {
    const { client, requests } = fixture([Response.json(discovery)], mode, baseUrl, methods)
    assert.equal(await client.checkVectorKeys(vectorScope, ["key"]), undefined)
    assert.deepEqual(requests, mode === "legacy" ? [] : [probe])
  }
  const responses = [Response.json(vectorCapabilities)]
  const { client, requests, options } = fixture(responses, "auto", baseUrl, "CheckVectorKeys")
  for (const size of [1, 100, 101, 500]) {
    const keys = Array.from({ length: size }, (_, i) => (i === 0 ? "🔑".repeat(1024) : String(i)))
    const present = keys.map((_, i) => i % 3 === 0)
    responses.push(Response.json({ present }))
    assert.deepEqual(await client.checkVectorKeys(vectorScope, keys), present)
    assert.equal(options.at(-1)?.method, "POST")
    assert.equal(options.at(-1)?.body, JSON.stringify({ keys }))
  }
  assert.deepEqual(requests, [probe, ...Array(4).fill(vectorCheckUrl)])
})

test("only valid vector paths and unique Unicode scalar keys reach the service", async () => {
  const { client, requests } = fixture([Response.json(vectorCapabilities)], "auto", baseUrl, "CheckVectorKeys")
  for (const keys of [
    [],
    [""],
    ["x", "x"],
    ["\uD800"],
    ["\uDC00"],
    ["🚵".repeat(1025)],
    Array.from({ length: 501 }, (_, i) => String(i)),
  ]) {
    await assert.rejects(client.checkVectorKeys(vectorScope, keys))
  }
  for (const patch of [
    { vectorBucketName: "one.two" },
    { vectorBucketName: "/abc" },
    { vectorBucketName: "a" },
    { indexName: "../other" },
    { indexName: "bad%2Fname" },
    { indexName: "a".repeat(64) },
  ]) {
    await assert.rejects(client.checkVectorKeys({ ...vectorScope, ...patch }, ["key"]))
  }
  assert.deepEqual(requests, [probe])
})

test("vector checks reject extra data, missing flags, stale sessions and post-discovery failures without retry", async () => {
  const responses: Array<Response | Promise<Response>> = [Response.json(vectorCapabilities)]
  const { client, requests, handled, session } = fixture(responses, "auto", baseUrl, "CheckVectorKeys")
  const run = () => client.checkVectorKeys(vectorScope, ["a", "b"])
  const invalid = [
    null,
    {},
    [true, false],
    { present: "00" },
    { present: [true] },
    { present: [false, true, false] },
    { present: [true, null] },
    { present: [1, false] },
    { present: [true, "false"] },
    { present: [true, false], vectors: [] },
  ]
  for (const result of invalid) {
    responses.push(Response.json(result))
    await assert.rejects(run(), /Invalid vector key check/)
  }
  for (const status of [401, 403, 404, 501, 503]) {
    responses.push(new Response(null, { status }))
    await assert.rejects(run(), { status })
  }
  responses.push(Promise.reject(new DOMException("timeout", "TimeoutError")))
  await assert.rejects(run(), { name: "TimeoutError" })
  session.abort()
  await assert.rejects(run(), { name: "AbortError" })
  assert.deepEqual(handled, [401])
  assert.deepEqual(requests, [probe, ...Array(invalid.length + 6).fill(vectorCheckUrl)])
})

const vectorQueryUrl = directoryBase + "vectorBuckets/vector-data/indexes/docs.v1/vectors:queryByKey"
const queryCapabilities = { ...capabilities, methods: ["QueryVectorsByKey"] }
const keyRequest = { key: "文档/ +%🗝", topK: 51 }
const keyPage = { matches: [{ key: "result", distance: "Infinity" }], distanceMetric: "euclidean" }

test("by-key and preview rollouts are independent and require a discovered method", async () => {
  for (const [mode, methods, available] of [
    ["legacy", "QueryVectorsByKey", queryCapabilities],
    ["auto", "GetBucketQuota", queryCapabilities],
    ["auto", "CheckVectorKeys", queryCapabilities],
    ["auto", "QueryVectorsByKey", vectorCapabilities],
  ] as const) {
    const { client, requests } = fixture([Response.json(available)], mode, baseUrl, methods)
    assert.equal(await client.queryVectorsByKey(vectorScope, keyRequest), undefined)
    assert.deepEqual(requests, mode === "legacy" ? [] : [probe])
  }
})

test("hybrid pages preserve the submitted query, index and scores while allowing page size changes", async () => {
  const token = "opaque +%/令牌"
  const match = { key: "first", distance: 0, metadata: { title: "hello" }, bm25: 0, fused: 0.25 }
  const { client, requests, options } = fixture(
    [
      Response.json(queryCapabilities),
      Response.json({ ...keyPage, matches: [match], nextPageToken: token }),
      Response.json(keyPage),
    ],
    "auto",
    baseUrl,
    "QueryVectorsByKey",
  )
  const index = { ...vectorScope }
  const input = {
    ...keyRequest,
    filter: { lang: { $eq: "zh" } },
    text: { metadataKey: "title", text: "文档" },
    returnMetadata: true,
  }
  const original = structuredClone(input)
  const query = await client.queryVectorsByKey(index, input)
  assert.ok(query)
  assert.deepEqual(requests, [probe])
  const first = await query.load(undefined, undefined, 1)
  assert.deepEqual(first, {
    items: [
      {
        key: "first",
        distance: 0,
        metadata: match.metadata,
        scores: { fused: 0.25, bm25Scores: [{ metadataKey: "title", score: 0 }] },
      },
    ],
    nextToken: token,
  })
  index.indexName = "different"
  input.key = "new"
  input.text.text = "changed"
  input.filter.lang.$eq = "en"
  const second = await query.load(first.nextToken, undefined, 100)
  assert.deepEqual(second.items, keyPage.matches)
  assert.equal(second.nextToken, undefined)
  assert.deepEqual(requests, [probe, vectorQueryUrl, vectorQueryUrl])
  assert.deepEqual(
    options.slice(1).map((o) => JSON.parse(o!.body as string)),
    [
      { ...original, pageSize: 1 },
      { ...original, pageSize: 100, pageToken: token },
    ],
  )
})

test("a by-key request rejects invalid selectors, text, pagination and bodies exceeding 1 MiB before dispatch", async () => {
  const { client, requests, options } = fixture(
    [Response.json(queryCapabilities), Response.json(keyPage)],
    "auto",
    baseUrl,
    "QueryVectorsByKey",
  )
  for (const patch of [
    { key: "" },
    { key: "\uD800" },
    { key: "🚀".repeat(1025) },
    { topK: 0 },
    { topK: 10001 },
    { topK: 0.5 },
    { filter: {} },
    { text: { metadataKey: "", text: "valid" } },
    { text: { metadataKey: "x", text: "  " } },
    { text: { metadataKey: "x".repeat(64), text: "x" } },
    { text: { metadataKey: "x", text: "x".repeat(1025) } },
    { queryVector: { float32: [1] } },
    { pageToken: "detached" },
  ])
    await assert.rejects(client.queryVectorsByKey(vectorScope, { ...keyRequest, ...patch }), /Invalid vector query/)
  const input = { ...keyRequest, filter: { title: "" } }
  input.filter.title = "x".repeat(1024 * 1024 - Buffer.byteLength(JSON.stringify(input)))
  const query = await client.queryVectorsByKey(vectorScope, input)
  assert.ok(query)
  for (const token of ["", "t".repeat(16385)]) await assert.rejects(query.load(token), /pagination/)
  for (const size of [-1, 0.1, 2 ** 32]) await assert.rejects(query.load(undefined, undefined, size), /pagination/)
  await assert.rejects(query.load("a"), /1 MiB/)
  await query.load()
  assert.equal(Buffer.byteLength(options[1]?.body as string), 1024 * 1024)
  assert.deepEqual(requests, [probe, vectorQueryUrl])
})

test("by-key results reject raw vectors, unsolicited metadata, invalid scores and repeated tokens", async () => {
  const responses = [Response.json(queryCapabilities)]
  const { client, requests } = fixture(responses, "auto", baseUrl, "QueryVectorsByKey")
  const query = await client.queryVectorsByKey(vectorScope, keyRequest)
  assert.ok(query)
  const invalid = [
    null,
    {},
    { ...keyPage, distanceMetric: "other" },
    { ...keyPage, queryVector: [1] },
    { ...keyPage, nextPageToken: "" },
    { ...keyPage, nextPageToken: "same" },
    { ...keyPage, matches: [{ key: "a" }, { key: "a" }] },
    ...[
      null,
      { key: "" },
      { key: "a", data: { float32: [1] } },
      { key: "a", metadata: {} },
      { key: "a", distance: "-Infinity" },
      { key: "a", distance: null },
      { key: "a", bm25: "Infinity" },
      { key: "a", fused: false },
    ].map((row) => ({ ...keyPage, matches: [row] })),
  ]
  for (const body of invalid) {
    responses.push(Response.json(body))
    await assert.rejects(query.load("same"), /Invalid vector/)
  }
  for (const distance of ["1e500", "Infinity"]) {
    responses.push(
      new Response('{"distanceMetric":"cosine","matches":[{"key":"x","distance":' + distance + "}]}", {
        headers: { "content-type": "application/json" },
      }),
    )
    await assert.rejects(query.load())
  }
  assert.deepEqual(requests, [probe, ...Array(invalid.length + 2).fill(vectorQueryUrl)])
})

test("failed and expired by-key pages never retry from the beginning or outlive their session", async () => {
  const responses = [Response.json(queryCapabilities)]
  const { client, requests, options, session } = fixture(responses, "auto", baseUrl, "QueryVectorsByKey")
  const query = await client.queryVectorsByKey(vectorScope, keyRequest)
  assert.ok(query)
  const statuses = [400, 401, 403, 404, 501, 503]
  for (const status of statuses) {
    responses.push(new Response(null, { status }))
    await assert.rejects(query.load("old"), { status })
    assert.equal(JSON.parse(options.at(-1)!.body as string).pageToken, "old")
  }
  await assert.rejects(query.load("old", AbortSignal.abort()), { name: "AbortError" })
  session.abort()
  await assert.rejects(query.load("old"), { name: "AbortError" })
  assert.deepEqual(requests, [probe, ...statuses.map(() => vectorQueryUrl)])
})

const poolMethods = "ListPools,GetPool,GetPoolMaintenance,ListDecommissions,GetRebalance"
const poolOffer = {
  ...capabilities,
  methods: poolMethods.split(","),
  supportedViews: [{ method: "ListPools", views: ["BASIC", "OPERATIONS"] }],
}
const pastPool = "pools/history-" + "1".repeat(64)
const stopRecord = {
  name: "rebalance",
  state: "STOPPING",
  poolBinding: "HISTORICAL",
  pendingTerminalReload: true,
  pools: [{ pool: pastPool, state: "STOPPING", movedBytes: "18446744073709551615" }],
  stopPropagation: { stopFailureCount: 0, terminalReloadFailureCount: 3 },
}
const retirement = {
  name: "decommissions/" + "b".repeat(64),
  pools: [poolName],
  etag: '"record"',
  progress: { state: "RUNNING", completed: "0", total: "9007199254740993" },
}
const poolBase = origin + "/rustfs/admin/v5"

async function fileFlow(first: unknown, ...rest: unknown[]) {
  const signal = new AbortController().signal
  const f = fixture(
    [fileOffer, first, ...rest].map((x) => (x instanceof Response ? x : Response.json(x))),
    "auto",
    baseUrl,
    fileMethods.join(","),
  )
  const reads = await f.client.selectPoolReads!("OPERATIONS", false)
  assert.ok(reads?.fileExpansion && reads.listPools)
  const page = await reads.listPools({ pageSize: 50 }, signal)
  const posts = () => f.options.filter((o) => o?.method === "POST").map((o) => JSON.parse(o!.body as string))
  return { ...f, page, signal, posts, file: reads.fileExpansion }
}

test("file expansion requires the whole method set and an OPERATIONS view before choosing a protocol", async () => {
  for (const omitted of fileMethods) {
    const methods = fileMethods.filter((name) => name !== omitted)
    for (const absent of ["offer", "opt-in"]) {
      const f = fixture(
        [Response.json({ ...fileOffer, methods: absent === "offer" ? methods : fileMethods })],
        "auto",
        baseUrl,
        (absent === "opt-in" ? methods : fileMethods).join(","),
      )
      const read = await f.client.selectPoolReads?.("OPERATIONS", false)
      assert.equal(read?.fileExpansion, undefined)
      assert.deepEqual(f.requests, [probe])
    }
  }
  const f = fixture([Response.json(fileOffer)], "auto", baseUrl, fileMethods.join(","))
  assert.equal((await f.client.selectPoolReads!("BASIC", false))?.fileExpansion, undefined)
})

test("enter uses all pool pages and the lock etag, abort cannot commit a topology", async () => {
  const other = "pools/" + "b".repeat(64)
  const first = { ...filePage(idle), nextPageToken: "2+/=" }
  const second = { ...filePage(idle), pools: [{ ...poolRow, name: other }] }
  const f = await fileFlow(first, first, second, { ...lock, pools: [poolName, other] })
  await assert.rejects(f.file.enter(f.page, " ", f.signal))
  assert.equal(await f.file.enter(f.page, "  add capacity ", f.signal), lock.maintenanceId)
  const [entry] = f.posts()
  assert.deepEqual(entry, {
    pools: [poolName, other],
    mode: "EXPAND",
    reason: "add capacity",
    etag: idle.etag,
    requestId: entry.requestId,
  })
  assert.match(entry.requestId, /^[a-f0-9-]{36}$/)
  assert.ok(f.requests.at(-2)?.includes("pageToken=2%2B%2F%3D"))
  assert.equal(f.requests.at(-1), poolBase + "/pools:enterMaintenance")
  for (const stale of [first, { ...second, snapshotEtag: '"moved"' }, filePage(lock)]) {
    const mixed = await fileFlow(first, first, stale)
    await assert.rejects(mixed.file.enter(mixed.page, "add capacity", mixed.signal))
    assert.deepEqual(mixed.posts(), [])
  }
  const abort = await fileFlow(filePage(lock), filePage(lock), idle)
  await abort.file.exit(abort.page, abort.signal)
  const [exit] = abort.posts()
  assert.deepEqual(exit, { maintenanceId: lock.maintenanceId, etag: lock.etag, requestId: exit.requestId })
  assert.equal(abort.requests.at(-1), poolBase + "/pools:exitMaintenance")
})

test("expansion verifies movement samples on later pages before entry and before applying a plan", async () => {
  const next = (window: typeof idle | typeof lock) => ({
    ...filePage(window),
    pools: [{ ...poolRow, name: "pools/" + "b".repeat(64) }],
    rebalanceStatus: { state: "UNAVAILABLE" },
  })
  const start = await fileFlow(filePage(idle), { ...filePage(idle), nextPageToken: "next" }, next(idle))
  await assert.rejects(start.file.enter(start.page, "add capacity", start.signal), /Cluster state changed/)
  assert.deepEqual(start.posts(), [])
  const apply = await fileFlow(
    filePage(lock),
    checkedFile,
    filePlan,
    { ...filePage(lock), nextPageToken: "next" },
    next(lock),
  )
  const report = await apply.file.check(apply.page, apply.signal)
  const plan = await apply.file.preflight(apply.page, report, apply.signal)
  await assert.rejects(apply.file.prepare(apply.page, plan, apply.signal), /Cluster state changed/)
  assert.equal(apply.posts().length, 2)
  assert.ok(apply.requests.at(-1)?.includes("pageToken=next"))
})

test("a missing movement sample does not strand a previously admitted reload", async () => {
  const active = { ...lock, pendingCommit: true, operation: reloadName, planId: "sealed", planEtag: '"before"' }
  const page = { ...filePage(active), rebalanceStatus: { state: "UNAVAILABLE" }, decommissionStatus: undefined }
  const f = await fileFlow(page, page, runningReload, completedReload)
  const operation = await f.file.recover(f.page, f.signal)
  assert.equal(await operation.status(f.signal), "pending")
  assert.equal(await operation.submit(f.signal), "succeeded")
  assert.deepEqual(f.posts(), [
    { maintenanceId: lock.maintenanceId, planId: active.planId, etag: active.planEtag, requestId: reloadId },
  ])
})

test("only a confirmed, unexpired and unchanged file plan can issue one reload", async (t) => {
  t.mock.method(crypto, "randomUUID", () => reloadId)
  const page = filePage(lock)
  const f = await fileFlow(
    page,
    checkedFile,
    filePlan,
    page,
    checkedFile,
    Response.json(runningReload, { status: 202 }),
    completedReload,
  )
  const report = await f.file.check(f.page, f.signal)
  const plan = await f.file.preflight(f.page, report, f.signal)
  const job = await f.file.prepare(f.page, plan, f.signal)
  assert.equal(job.name, reloadName)
  assert.deepEqual(f.posts(), [
    { config: { source: "FILE" } },
    { config: { source: "FILE" }, maintenanceId: lock.maintenanceId, etag: page.snapshotEtag },
    { config: { source: "FILE" } },
  ])
  assert.equal(await job.submit(f.signal), "pending")
  await assert.rejects(job.submit(f.signal))
  await assert.rejects(f.file.prepare(f.page, plan, f.signal))
  assert.equal(await job.status(f.signal), "succeeded")
  assert.equal(f.posts().length, 4)
  assert.deepEqual(f.posts().at(-1), {
    planId: filePlan.planId,
    etag: page.snapshotEtag,
    maintenanceId: lock.maintenanceId,
    requestId: reloadId,
  })
  assert.deepEqual(f.requests.slice(-3), [
    poolBase + "/pools:checkConfig",
    poolBase + "/pools:reload",
    poolBase + "/" + reloadName,
  ])
})

test("INLINE checks, preflight and recheck use the same pool geometry and volumes", async () => {
  const page = filePage(lock)
  const f = await fileFlow(page, checkedFile, filePlan, page, checkedFile)
  const volumes = ["first", "new"]
  const config = {
    source: "INLINE",
    pools: volumes.map((entry) => ({ endpoints: [entry], stripeWidth: 4, standardParity: 2, rrsParity: 1 })),
  }
  await assert.rejects(f.file.check(f.page, f.signal, []))
  const report = await f.file.check(f.page, f.signal, volumes)
  volumes[1] = "changed"
  await assert.rejects(f.file.preflight(f.page, { ...report }, f.signal))
  const plan = await f.file.preflight(f.page, report, f.signal)
  await f.file.prepare(f.page, plan, f.signal)
  assert.deepEqual(f.posts(), [
    { config },
    { config, etag: page.snapshotEtag, maintenanceId: lock.maintenanceId },
    { config },
  ])
})

test("a stale file, expired plan, mixed window or validation failure never sends a reload", async () => {
  const page = filePage(lock)
  for (const changed of [
    [{ ...filePlan, expireTime: "2000-01-01T00:00:00Z" }],
    [{ ...filePlan, candidateVolumes: ["other"] }],
    [filePlan, filePage({ ...lock, maintenanceId: "f".repeat(64) })],
    [filePlan, page, { ...checkedFile, candidateVolumes: ["other"] }],
    [filePlan, page, { ...checkedFile, changes: [{ field: "config", reason: "REMOVE_POOL" }] }],
    [new Response(null, { status: 403 })],
  ]) {
    const f = await fileFlow(page, checkedFile, ...changed)
    const report = await f.file.check(f.page, f.signal)
    await assert.rejects(async () => {
      const plan = await f.file.preflight(f.page, report, f.signal)
      await f.file.prepare(f.page, plan, f.signal)
    })
    assert.ok(f.requests.every((url) => url.startsWith(poolBase + "/") && !url.endsWith(":reload")))
  }
})

test("pending file reload resumes only the bound operation, using its original plan revision", async () => {
  const pending = {
    ...lock,
    pendingCommit: true,
    operation: reloadName,
    planId: "sealed",
    planEtag: '"previous-topology"',
  }
  const page = filePage(pending)
  const f = await fileFlow(page, page, new Response(null, { status: 503 }), runningReload, completedReload)
  const job = await f.file.recover(f.page, f.signal)
  await assert.rejects(job.status(f.signal), { status: 503 })
  assert.equal(await job.status(f.signal), "pending")
  assert.deepEqual(f.posts(), [])
  assert.equal(await job.submit(f.signal), "succeeded")
  assert.deepEqual(f.posts(), [
    { planId: "sealed", etag: pending.planEtag, maintenanceId: lock.maintenanceId, requestId: reloadId },
  ])
  for (const change of [
    { controlProtocol: "V3" },
    { controlProtocol: undefined },
    { operation: "operations/other-" + reloadId },
    { planEtag: undefined },
  ]) {
    const mismatch = await fileFlow(filePage({ ...pending, ...change }))
    await assert.rejects(mismatch.file.recover(mismatch.page, mismatch.signal))
    await assert.rejects(mismatch.file.exit(mismatch.page, mismatch.signal))
    assert.equal(mismatch.requests.length, 2)
  }
})

test("FILE plans cannot cross clients or survive missing methods, a new session or mixed operation metadata", async (t) => {
  const page = filePage(lock)
  const first = await fileFlow(page, checkedFile, filePlan, page, checkedFile)
  const peer = await fileFlow(page)
  const checked = await first.file.check(first.page, first.signal)
  const plan = await first.file.preflight(first.page, checked, first.signal)
  await assert.rejects(peer.file.prepare(peer.page, plan, peer.signal))
  assert.deepEqual(peer.posts(), [])
  const job = await first.file.prepare(first.page, plan, first.signal)
  first.session.abort()
  await assert.rejects(job.submit(first.signal), { name: "AbortError" })
  assert.equal(first.posts().length, 3)
  const missing = await fileFlow(page, { ...fileOffer, methods: fileMethods.filter((name) => name !== "ReloadPools") })
  const now = Date.now()
  t.mock.method(Date, "now", () => now + 61_000)
  await assert.rejects(missing.file.check(missing.page, missing.signal))
  assert.equal(missing.requests.at(-1), probe)
  assert.deepEqual(missing.posts(), [])
  const revision = {
    ...lock,
    pendingCommit: true,
    operation: reloadName,
    planId: "sealed",
    planEtag: page.snapshotEtag,
  }
  const pending = filePage(revision)
  const mixed = await fileFlow(
    pending,
    pending,
    { ...completedReload, name: "operations/other" },
    { ...completedReload, metadata: { target: "groups", state: "SUCCEEDED" } },
  )
  const recovered = await mixed.file.recover(mixed.page, mixed.signal)
  await assert.rejects(recovered.status(mixed.signal))
  await assert.rejects(recovered.status(mixed.signal))
  assert.deepEqual(mixed.posts(), [])
})

test("pool methods respect rollout limits and require the operations view before dispatch", async () => {
  const signal = new AbortController().signal
  for (const old of [
    fixture([], "legacy", baseUrl, poolMethods),
    fixture([Response.json(poolOffer)], "auto", baseUrl, "GetBucketQuota"),
    fixture([], "auto", baseUrl, ""),
  ]) {
    assert.equal(old.client.selectPoolReads, undefined)
    assert.equal(await old.client.getPoolMaintenance(signal), undefined)
    assert.ok(old.requests.every((request) => request === probe))
  }
  const { client, requests } = fixture(
    [Response.json({ ...poolOffer, supportedViews: undefined }), Response.json({ pools: [poolRow] })],
    "auto",
    baseUrl,
    "ListPools",
  )
  assert.equal(await client.selectPoolReads!("OPERATIONS", true), undefined)
  const basic = await client.selectPoolReads!("BASIC", false)
  assert.equal(basic?.getPool, undefined)
  assert.equal(basic?.listDecommissions, undefined)
  assert.equal(basic?.getRebalance, undefined)
  assert.equal(await client.getPoolMaintenance(signal), undefined)
  const page = await basic!.listPools!({ pageSize: 1, search: 'x "y"' }, signal)
  assert.equal(page.pools[0].totalBytes, undefined)
  assert.deepEqual(requests, [
    probe,
    poolBase + "/pools?pageSize=1&view=BASIC&filter=name%20%3A%20%22x%20%5C%22y%5C%22%22",
  ])
})

test("one operations page, stable pool details and independent maintenance, task and record reads", async () => {
  const signal = new AbortController().signal
  const { client, requests, options } = fixture(
    [
      poolOffer,
      { ...poolOverview, nextPageToken: "A+/=" },
      { ...poolRow, totalBytes: "9007199254740993", usedBytes: "0" },
      windowStatus,
      { decommissions: [retirement], nextPageToken: "B+/=" },
      { decommissions: [] },
      stopRecord,
      { ...poolOverview, pools: [] },
    ].map((value) => Response.json(value)),
    "auto",
    baseUrl,
    poolMethods,
  )
  const read = await client.selectPoolReads!("OPERATIONS", true)
  assert.deepEqual(requests, [probe])
  const page = await read!.listPools!({ pageSize: 50 }, signal)
  assert.equal(page.rebalance, undefined)
  assert.equal(page.maintenance?.pendingCommit, true)
  assert.equal(page.pools[0].usedBytes, undefined)
  assert.equal(requests.length, 2)
  const pool = await read!.getPool!(page.pools[0].name, signal)
  assert.equal(pool.totalBytes, "9007199254740993")
  assert.equal(pool.usedBytes, "0")
  assert.deepEqual(await client.getPoolMaintenance(signal), windowStatus)
  const first = await read!.listDecommissions!({ pageSize: 1, pool: poolName }, signal)
  assert.deepEqual(first.decommissions, [retirement])
  await read!.listDecommissions!({ pageSize: 1, pool: poolName, pageToken: first.nextPageToken }, signal)
  assert.deepEqual(await read!.getRebalance!(signal), stopRecord)
  await read!.listPools!({ pageSize: 25, pageToken: page.nextPageToken, snapshotEtag: page.snapshotEtag }, signal)
  const filter = "&pool=" + encodeURIComponent(poolName)
  assert.deepEqual(requests, [
    probe,
    ...[
      "/pools?pageSize=50&view=OPERATIONS",
      "/" + poolName,
      "/poolMaintenance",
      "/decommissions?pageSize=1" + filter,
      "/decommissions?pageSize=1&pageToken=B%2B%2F%3D" + filter,
      "/rebalance",
      "/pools?pageSize=25&pageToken=A%2B%2F%3D&view=OPERATIONS",
    ].map((path) => poolBase + path),
  ])
  assert.ok(options.every((init) => init?.method === "GET" && !init.body))
})

test("rebalance-only identities never need pool or maintenance access", async () => {
  for (const [view, methods] of [
    [undefined, poolMethods],
    ["OPERATIONS", "GetRebalance"],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(poolOffer), Response.json(stopRecord)],
      "auto",
      baseUrl,
      methods,
    )
    const read = await client.selectPoolReads!(view, true)
    assert.equal(read?.listPools, undefined)
    assert.equal(read?.getPool, undefined)
    assert.equal(read?.listDecommissions, undefined)
    assert.deepEqual(await read!.getRebalance!(new AbortController().signal), stopRecord)
    assert.deepEqual(requests, [probe, poolBase + "/rebalance"])
  }
})

test("unknown and historical IDs cannot address live pools; cursors require the exact topology", async () => {
  const { client, requests } = fixture(
    [
      Response.json(poolOffer),
      Response.json({ ...poolOverview, snapshotEtag: '"replaced"' }),
      Response.json({ ...poolRow, name: "pools/" + "0".repeat(64) }),
      Response.json({ decommissions: [{ ...retirement, pools: [] }] }),
    ],
    "auto",
    baseUrl,
    poolMethods,
  )
  const read = await client.selectPoolReads!("OPERATIONS", false)
  const signal = new AbortController().signal
  for (const name of ["pool-1", "1", "pools/0", poolName + "/..", pastPool, poolName.toUpperCase()]) {
    await assert.rejects(read!.getPool!(name, signal))
    await assert.rejects(read!.listDecommissions!({ pageSize: 1, pool: name }, signal))
  }
  await assert.rejects(read!.listPools!({ pageSize: 1, pageToken: "next" }, signal))
  assert.deepEqual(requests, [probe])
  await assert.rejects(
    read!.listPools!({ pageSize: 1, pageToken: "next", snapshotEtag: poolOverview.snapshotEtag }, signal),
  )
  await assert.rejects(read!.getPool!(poolName, signal))
  await assert.rejects(read!.listDecommissions!({ pageSize: 1, pool: poolName }, signal))
  assert.equal(requests.length, 4)
})

test("bad or rejected pool reads never switch endpoints, synthesize idle states or replay page one", async () => {
  const signal = new AbortController().signal
  for (const invalid of [
    { ...poolOverview, snapshotEtag: undefined },
    { ...poolOverview, maintenance: undefined },
    { ...poolOverview, maintenanceStatus: { state: "UNAVAILABLE" } },
    { ...poolOverview, maintenanceStatus: { ...availablePoolSection, etag: '"new"' } },
    { ...poolOverview, rebalance: stopRecord },
    { ...poolOverview, pools: [poolRow, poolRow] },
    { ...poolOverview, pools: [{ ...poolRow, totalBytes: "18446744073709551616" }] },
    { ...poolOverview, pools: [{ ...poolRow, stripeWidth: 0 }] },
    {
      ...poolOverview,
      pools: [{ ...poolRow, rebalanceProgress: stopRecord.pools[0] }],
      rebalanceStatus: availablePoolSection,
      rebalance: stopRecord,
    },
    {
      ...poolOverview,
      pools: [{ ...poolRow, decommission: retirement }],
      decommissionStatus: { state: "UNAVAILABLE" },
    },
    { ...poolOverview, nextPageToken: "cursor" },
  ]) {
    const { client, requests } = fixture(
      [Response.json(poolOffer), Response.json(invalid)],
      "auto",
      baseUrl,
      poolMethods,
    )
    const read = await client.selectPoolReads!("OPERATIONS", true)
    await assert.rejects(
      read!.listPools!({ pageSize: 50, pageToken: "cursor", snapshotEtag: poolOverview.snapshotEtag }, signal),
    )
    assert.equal(requests.length, 2)
  }
  for (const status of [400, 401, 403, 404, 503]) {
    const { client, requests } = fixture(
      [Response.json(poolOffer), ...Array.from({ length: 3 }, () => new Response(null, { status }))],
      "auto",
      baseUrl,
      poolMethods,
    )
    const read = await client.selectPoolReads!("OPERATIONS", true)
    await assert.rejects(read!.listPools!({ pageSize: 50 }, signal), { status })
    await assert.rejects(read!.getRebalance!(signal), { status })
    await assert.rejects(client.getPoolMaintenance(signal), { status })
    assert.equal(requests.length, 4)
    assert.ok(requests.every((request) => request.startsWith(poolBase)))
  }
})

test("pool readers abort with the session and reject malformed propagation counts or missing reload state", async () => {
  const signal = new AbortController().signal
  const bad = [
    { ...stopRecord, pendingTerminalReload: undefined },
    { ...stopRecord, stopPropagation: { stopFailureCount: 1 } },
    { ...stopRecord, poolBinding: "CURRENT" },
    { ...stopRecord, pools: [{ pool: pastPool, state: "RUNNING", movedBytes: 0 }] },
  ]
  const { client, requests, session } = fixture(
    [poolOffer, ...bad].map((value) => Response.json(value)),
    "auto",
    baseUrl,
    poolMethods,
  )
  const read = await client.selectPoolReads!("OPERATIONS", true)
  for (const [index] of bad.entries()) {
    await assert.rejects(read!.getRebalance!(signal), `invalid rebalance response ${index + 1}`)
  }
  session.abort()
  await assert.rejects(read!.getPool!(poolName, signal), { name: "AbortError" })
  await assert.rejects(read!.listPools!({ pageSize: 5 }, signal), { name: "AbortError" })
  assert.equal(requests.length, bad.length + 1)
})

test("service account pages and detail stay on their discovered read paths", async () => {
  const id = "svc +%2F"
  const summary = {
    name: `serviceAccounts/${id}`,
    accessKey: id,
    parent: "users/alice",
    enabled: false,
    impliedPolicy: true,
  }
  const view = { ...summary, etag: '"revision-1"' }
  const method = "ListServiceAccounts,GetServiceAccount"
  const discovered = {
    ...capabilities,
    methods: method.split(","),
    supportedViews: [{ method: "GetServiceAccount", views: ["BASIC"] }],
  }
  const { client, requests } = fixture(
    [
      Response.json(discovered),
      Response.json({ serviceAccounts: [summary], nextPageToken: "next" }),
      Response.json(view),
      new Response(null, { status: 403 }),
      new Response(null, { status: 403 }),
    ],
    "auto",
    baseUrl,
    method,
  )
  const listUrl = directoryBase + "serviceAccounts?pageSize=1"
  const detailUrl = directoryBase + "serviceAccounts/" + encodeURIComponent(id) + "?view=BASIC"
  const row = { accessKey: id, expiration: null, name: "", description: "", accountStatus: "off" }
  assert.deepEqual(await client.listServiceAccounts({ pageSize: 1 }), {
    rows: [row],
    nextPageToken: "next",
    server: true,
  })
  assert.deepEqual(await client.getServiceAccountForEdit(id), { ...row, impliedPolicy: true, policy: undefined })
  await assert.rejects(client.listServiceAccounts({ pageSize: 1, pageToken: "next" }), { status: 403 })
  await assert.rejects(client.getServiceAccountForEdit(id), { status: 403 })
  assert.deepEqual(requests, [probe, listUrl, detailUrl, listUrl + "&pageToken=next", detailUrl])

  const old = fixture([Response.json({ accounts: [row] })], "legacy", baseUrl, method)
  await assert.rejects(old.client.listServiceAccounts({ pageSize: 50 }))
  assert.equal(await old.client.getServiceAccountForEdit(id), undefined)
  assert.deepEqual(old.requests, [])
})

test("managed access keys bind v5 pages to the selected user", async () => {
  const user = "alice +%2F"
  const method = "ListServiceAccounts"
  const summary = {
    name: "serviceAccounts/managed-key",
    accessKey: "managed-key",
    parent: `users/${user}`,
    enabled: true,
    impliedPolicy: true,
  }
  const row = { accessKey: "managed-key", expiration: null, name: "", description: "", accountStatus: "on" }
  const { client, requests } = fixture(
    [
      Response.json({ ...capabilities, methods: [method] }),
      Response.json({ serviceAccounts: [summary], nextPageToken: "next" }),
      new Response(null, { status: 403 }),
      Response.json({ serviceAccounts: [{ ...summary, parent: "users/bob" }] }),
    ],
    "auto",
    baseUrl,
    method,
  )
  assert.deepEqual(await client.listUserServiceAccounts(user, { pageSize: 1 }), {
    rows: [row],
    nextPageToken: "next",
    server: true,
  })
  await assert.rejects(client.listUserServiceAccounts(user, { pageSize: 1, pageToken: "next" }), { status: 403 })
  await assert.rejects(client.listUserServiceAccounts(user, { pageSize: 1 }), /Mismatched service account parent/)
  assert.deepEqual(
    requests.slice(1).map((url) => {
      const { pathname, searchParams } = new URL(url)
      return [pathname, searchParams.get("parent"), searchParams.get("pageToken")]
    }),
    [
      ["/proxy/rustfs/admin/v5/serviceAccounts", `users/${user}`, null],
      ["/proxy/rustfs/admin/v5/serviceAccounts", `users/${user}`, "next"],
      ["/proxy/rustfs/admin/v5/serviceAccounts", `users/${user}`, null],
    ],
  )

  const old = fixture(
    [Response.json({ ...capabilities, methods: [] }), Response.json({ accounts: [row] })],
    "auto",
    baseUrl,
    method,
  )
  await assert.rejects(old.client.listUserServiceAccounts(user, { pageSize: 50 }))
  await assert.rejects(
    old.client.listUserServiceAccounts(user, { pageSize: 50, pageToken: "next" }),
    /capability changed/,
  )
  assert.deepEqual(old.requests, [probe])
})

test("key editors only use an advertised policy preview and bind it to the expected user", async () => {
  const method = "GetUser,GetServiceAccount"
  const discovered = {
    ...capabilities,
    methods: method.split(","),
    supportedViews: [
      { method: "GetUser", views: ["BASIC", "DETAIL", "ACCESS"] },
      { method: "GetServiceAccount", views: ["BASIC", "WITH_PARENT_POLICY"] },
    ],
  }
  const document = { Version: "2012-10-17", Statement: [] }
  const preview = { document, direct: [], inherited: [], revision: "a".repeat(64) }
  const available = { state: "AVAILABLE" }
  const denied = { state: "PERMISSION_DENIED" }
  const user = { name: "users/alice", accessKey: "alice", status: "ENABLED" }
  const key = {
    name: "serviceAccounts/key",
    accessKey: "key",
    parent: user.name,
    enabled: true,
    impliedPolicy: true,
    etag: '"rev"',
  }
  const { client, requests } = fixture(
    [
      Response.json(discovered),
      Response.json({ ...user, policyStatus: available, policyPreview: preview }),
      Response.json({ ...key, parentPolicyStatus: available, parentPolicy: preview }),
      Response.json({ ...user, policyStatus: denied }),
      Response.json({ ...key, parent: "users/bob", parentPolicyStatus: available, parentPolicy: preview }),
      Response.json({ ...key, parentPolicyStatus: denied, parentPolicy: preview }),
    ],
    "auto",
    baseUrl,
    method,
  )
  const signal = new AbortController().signal
  assert.deepEqual(await client.getUserPolicyPreview("alice", signal), document)
  assert.deepEqual((await client.getManagedServiceAccount("key", "alice", signal))?.parentPolicy, document)
  await assert.rejects(client.getUserPolicyPreview("alice", signal), /preview unavailable/)
  await assert.rejects(client.getManagedServiceAccount("key", "alice", signal), /Mismatched service account parent/)
  await assert.rejects(client.getManagedServiceAccount("key", "alice", signal), /Unexpected user section data/)
  assert.deepEqual(requests, [
    probe,
    directoryBase + "users/alice?view=ACCESS",
    directoryBase + "serviceAccounts/key?view=WITH_PARENT_POLICY",
    directoryBase + "users/alice?view=ACCESS",
    directoryBase + "serviceAccounts/key?view=WITH_PARENT_POLICY",
    directoryBase + "serviceAccounts/key?view=WITH_PARENT_POLICY",
  ])

  const old = fixture(
    [
      Response.json({
        ...discovered,
        supportedViews: [
          { method: "GetUser", views: ["BASIC", "DETAIL"] },
          { method: "GetServiceAccount", views: ["BASIC"] },
        ],
      }),
    ],
    "auto",
    baseUrl,
    method,
  )
  assert.equal(await old.client.getUserPolicyPreview("alice", signal), undefined)
  assert.equal(await old.client.getManagedServiceAccount("key", "alice", signal), undefined)
  assert.deepEqual(old.requests, [probe])
})

const accessKeyMethods = ["ListAccessKeys", "GetAccessKey", "SearchAccessKeys", "GetTemporaryAccount"]
const accessKeyCapabilities = { ...capabilities, methods: accessKeyMethods }
const accessKeyParent = "cn=Alice + Smith,ou=people/dc=example"
const accessKeyMetadata = {
  name: "accessKeys/service+%key",
  parent: accessKeyParent,
  provider: "ldap",
  kind: "SERVICE_ACCOUNT",
  expireTime: "2027-01-01T00:00:00Z",
} as const
const temporaryAccountMetadata = {
  name: "temporaryAccounts/session+key",
  parent: accessKeyParent,
  expireTime: accessKeyMetadata.expireTime,
}
const keySearch = { provider: "ldap", principals: [accessKeyParent], kind: "SERVICE_ACCOUNT", pageSize: 3 } as const

test("access key metadata operations use their advertised routes and the management signer", async () => {
  const request = { ...keySearch, principals: [...keySearch.principals], pageToken: "search+token" }
  const { client, requests, options } = fixture(
    [
      Response.json(accessKeyCapabilities),
      Response.json({ accessKeys: [accessKeyMetadata], nextPageToken: "next" }),
      Response.json({ ...accessKeyMetadata, secretKey: "never expose an out-of-contract field" }),
      Response.json({ accessKeys: [accessKeyMetadata] }),
      Response.json({ ...temporaryAccountMetadata, sessionToken: "never expose an out-of-contract field" }),
    ],
    "auto",
    baseUrl,
    accessKeyMethods.join(","),
  )
  assert.deepEqual(await client.listAccessKeys({ provider: "ldap", parent: accessKeyParent, pageSize: 1 }), {
    accessKeys: [accessKeyMetadata],
    nextPageToken: "next",
  })
  assert.deepEqual(await client.getAccessKey("service+%key"), accessKeyMetadata)
  assert.deepEqual(await client.searchAccessKeys(request), { accessKeys: [accessKeyMetadata] })
  assert.deepEqual(await client.getTemporaryAccount("session+key"), temporaryAccountMetadata)
  assert.deepEqual(requests, [
    probe,
    `${origin}/rustfs/admin/v5/accessKeys?pageSize=1&provider=ldap&parent=cn%3DAlice%20%2B%20Smith%2Cou%3Dpeople%2Fdc%3Dexample`,
    `${origin}/rustfs/admin/v5/accessKeys/service%2B%25key`,
    `${origin}/rustfs/admin/v5/accessKeys:search`,
    `${origin}/rustfs/admin/v5/temporaryAccounts/session%2Bkey`,
  ])
  assert.equal(options[3]?.method, "POST")
  assert.deepEqual(JSON.parse(String(options[3]?.body)), request)
  assert.equal(
    new Headers(options[3]?.headers).get("X-Amz-Content-Sha256"),
    createHash("sha256").update(String(options[3]?.body)).digest("hex"),
  )
})

test("unavailable access key metadata methods do not dispatch unversioned requests", async () => {
  const { client, requests } = fixture(
    [Response.json({ ...accessKeyCapabilities, methods: [] }), Response.json({ accounts: [] })],
    "auto",
    baseUrl,
    [...accessKeyMethods, "ListServiceAccounts"].join(","),
  )
  assert.equal(await client.listAccessKeys(), undefined)
  assert.equal(await client.getAccessKey("service-key"), undefined)
  assert.equal(await client.searchAccessKeys({ provider: "builtin", principals: [] }), undefined)
  assert.equal(await client.getTemporaryAccount("session-key"), undefined)
  await assert.rejects(client.listAccessKeys({ pageToken: "next" }), /capability changed/)
  await assert.rejects(
    client.searchAccessKeys({ provider: "builtin", principals: [], pageToken: "next" }),
    /capability changed/,
  )
  await assert.rejects(client.listServiceAccounts({ pageSize: 50 }))
  assert.deepEqual(requests, [probe])
})

test("access key metadata errors never trigger a legacy retry or a different resource read", async () => {
  const { client, requests } = fixture(
    [
      Response.json(accessKeyCapabilities),
      Response.json({}, { status: 403 }),
      Response.json({}, { status: 404 }),
      Response.json({ accessKeys: [{ ...accessKeyMetadata, parent: "another-parent" }] }),
      Response.json({ ...temporaryAccountMetadata, name: "temporaryAccounts/another-key" }),
    ],
    "auto",
    baseUrl,
    accessKeyMethods.join(","),
  )
  await assert.rejects(client.listAccessKeys(), { status: 403 })
  await assert.rejects(client.getAccessKey("service-key"), { status: 404 })
  await assert.rejects(
    client.searchAccessKeys({ ...keySearch, principals: [...keySearch.principals] }),
    /Unexpected access key page entry/,
  )
  await assert.rejects(client.getTemporaryAccount("session-key"), /Unexpected temporary account name/)
  assert.equal(requests.length, 5)
  assert.ok(requests.every((url) => url.includes("/rustfs/admin/v5/")))
})

const objectLockEditMethods = ["GetBucketSettings", "UpdateBucketSettings"]
const objectLockEditCapabilities = {
  ...capabilities,
  methods: objectLockEditMethods,
  features: ["BUCKET_SETTINGS_OBJECT_LOCK_WRITE"],
}
const objectLockRetention = { mode: "GOVERNANCE", days: 7 } as const
const objectLockWithoutRetention = {
  name: "buckets/photos/settings",
  sections: { objectLock: { state: "AVAILABLE", etag: '"before"' } },
  objectLock: { enabled: true },
}
const objectLockWithRetention = {
  ...objectLockWithoutRetention,
  sections: { objectLock: { state: "AVAILABLE", etag: '"saved"' } },
  objectLock: { enabled: true, defaultRetention: objectLockRetention },
}

test("sets and removes default retention through conditional PATCH", async () => {
  const { client, requests, options } = fixture(
    [
      Response.json(objectLockEditCapabilities),
      Response.json(objectLockWithoutRetention),
      Response.json(objectLockWithRetention),
      Response.json({
        ...objectLockWithoutRetention,
        sections: { objectLock: { state: "AVAILABLE", etag: '"removed"' } },
      }),
    ],
    "auto",
    baseUrl,
    objectLockEditMethods.join(","),
  )
  const settings = await client.getBucketSettings("photos", "all")
  assert.equal(settings?.view === "all" && settings.objectLockEtag, '"before"')
  const saved = await client.saveBucketObjectLock("photos", '"before"', objectLockRetention)
  assert.ok(saved.state === "AVAILABLE")
  assert.equal(saved.configuration.ObjectLockConfiguration.Rule?.DefaultRetention.Days, 7)
  const removed = await client.saveBucketObjectLock("photos", saved.etag, undefined)
  assert.ok(removed.state === "AVAILABLE")
  assert.equal(removed.configuration.ObjectLockConfiguration.ObjectLockEnabled, "Enabled")
  assert.equal(removed.configuration.ObjectLockConfiguration.Rule, undefined)
  assert.deepEqual(requests, [
    probe,
    tagSettingsUrl,
    tagSettingsUrl + "?updateMask=objectLock",
    tagSettingsUrl + "?updateMask=objectLock",
  ])
  assert.deepEqual(JSON.parse(String(options[2]?.body)), {
    name: objectLockWithoutRetention.name,
    etag: '"before"',
    objectLock: { enabled: true, defaultRetention: objectLockRetention },
  })
  assert.deepEqual(JSON.parse(String(options[3]?.body)), {
    name: objectLockWithoutRetention.name,
    etag: '"saved"',
    objectLock: { enabled: true },
  })
})

test("keeps Object Lock read-only without explicit write discovery", async () => {
  const { client, requests } = fixture(
    [Response.json(policyEditCapabilities), Response.json(objectLockWithRetention)],
    "auto",
    baseUrl,
    tagEditMethods.join(","),
  )
  const settings = await client.getBucketSettings("photos", "all")
  assert.ok(settings?.view === "all")
  assert.equal(settings.objectLock.status, "fulfilled")
  assert.equal(settings.objectLockEtag, undefined)
  await assert.rejects(client.saveBucketObjectLock("photos", '"saved"', objectLockRetention), /editing is unavailable/)
  assert.deepEqual(requests, [probe, tagSettingsUrl])
})

test("does not replay a conflicted or unconfirmed Object Lock write", async () => {
  for (const [response, error] of [
    [Response.json({ error: { code: "ABORTED", reason: "ETAG_MISMATCH" } }, { status: 409 }), { status: 409 }],
    [Response.json({}, { status: 502 }), { status: 502 }],
    [
      Response.json({ ...objectLockWithRetention, objectLock: { enabled: true } }),
      /Could not confirm saved Object Lock settings/,
    ],
    [
      Response.json({
        ...objectLockWithRetention,
        sections: { objectLock: { state: "UNKNOWN" } },
        objectLock: undefined,
      }),
      /Invalid object lock section/,
    ],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(objectLockEditCapabilities), response],
      "auto",
      baseUrl,
      objectLockEditMethods.join(","),
    )
    await assert.rejects(client.saveBucketObjectLock("photos", '"before"', objectLockRetention), error)
    assert.deepEqual(requests, [probe, tagSettingsUrl + "?updateMask=objectLock"])
  }
})

const versioningEditCapabilities = {
  ...objectLockEditCapabilities,
  features: ["BUCKET_SETTINGS_VERSIONING_WRITE"],
}
const versioningBefore = {
  name: "buckets/photos/settings",
  sections: { versioning: { state: "NOT_CONFIGURED", etag: '"before"' } },
}
const versioningEnabled = {
  ...versioningBefore,
  sections: { versioning: { state: "AVAILABLE", etag: '"enabled"' } },
  versioning: "ENABLED",
}

test("uses a conditional versioning PATCH and reads back only the selected section", async () => {
  const { client, requests, options } = fixture(
    [
      Response.json(versioningEditCapabilities),
      Response.json(versioningBefore),
      Response.json(versioningEnabled),
      Response.json(versioningEnabled),
    ],
    "auto",
    baseUrl,
    objectLockEditMethods.join(","),
  )
  const settings = await client.getBucketSettings("photos", "all")
  assert.equal(settings?.view === "all" && settings.versioningEtag, '"before"')
  const saved = await client.saveBucketVersioning("photos", '"before"', "ENABLED")
  assert.deepEqual(saved, { state: "AVAILABLE", etag: '"enabled"', versioning: { Status: "Enabled" } })
  assert.deepEqual(await client.getBucketVersioningSettings("photos"), saved)
  assert.deepEqual(JSON.parse(String(options[2]?.body)), {
    name: versioningBefore.name,
    etag: '"before"',
    versioning: "ENABLED",
  })
  assert.deepEqual(requests, [
    probe,
    tagSettingsUrl,
    tagSettingsUrl + "?updateMask=versioning",
    tagSettingsUrl + "?sections=versioning",
  ])
})

test("keeps versioning read-only when the server only advertises Object Lock writes", async () => {
  const { client, requests } = fixture(
    [Response.json(objectLockEditCapabilities), Response.json(versioningEnabled)],
    "auto",
    baseUrl,
    objectLockEditMethods.join(","),
  )
  const settings = await client.getBucketSettings("photos", "all")
  assert.ok(settings?.view === "all")
  assert.equal(settings.versioning.status, "fulfilled")
  assert.equal(settings.versioningEtag, undefined)
  await assert.rejects(client.saveBucketVersioning("photos", '"enabled"', "SUSPENDED"), /editing is unavailable/)
  assert.deepEqual(requests, [probe, tagSettingsUrl])
})

test("does not replay a versioning conflict or treat the wrong readback as saved", async () => {
  for (const [response, error] of [
    [Response.json({ error: { code: "ABORTED", reason: "ETAG_MISMATCH" } }, { status: 409 }), { status: 409 }],
    [Response.json(versioningEnabled), /Could not confirm saved versioning settings/],
  ] as const) {
    const { client, requests } = fixture(
      [Response.json(versioningEditCapabilities), response],
      "auto",
      baseUrl,
      objectLockEditMethods.join(","),
    )
    await assert.rejects(client.saveBucketVersioning("photos", '"before"', "SUSPENDED"), error)
    assert.deepEqual(requests, [probe, tagSettingsUrl + "?updateMask=versioning"])
  }
})

const lifecycleOffer = {
  ...capabilities,
  features: ["CANDIDATE_PAGING"],
  methods: ["GetBucketLifecycle", "ListTiers"],
  supportedViews: [{ method: "ListTiers", views: ["BASIC"] }],
}
const lifecycleRevision = "b2cc174c-2b76-409f-8e22-49099473daee"
const lifecycleResponse = {
  name: "buckets/photos/lifecycle",
  sections: {
    standard: { state: "AVAILABLE", etag: '"standard-1"' },
    hourly: { state: "NOT_CONFIGURED", etag: `"${lifecycleRevision}"` },
    versioning: { state: "AVAILABLE", etag: '"versioning-2"' },
    tiers: { state: "AVAILABLE" },
  },
  standardRules: [
    {
      id: "archive",
      status: "Enabled",
      filter: { and: { tags: [{ key: "owner", value: "team" }], objectSizeGreaterThan: "9007199254740993" } },
      transitions: [{ days: 30, storageClass: "archive-tier" }],
    },
  ],
  hourly: { version: 1, revision: lifecycleRevision, rules: [] },
  versioning: "ENABLED",
  tierChoices: [{ name: "quick-tier", provider: "s3" }],
  referencedTiers: [{ name: "archive-tier", provider: "rustfs" }],
  nextTierPageToken: "opaque/next",
}

test("lifecycle reads the page once and follows the same BASIC tier cursor on request", async () => {
  const next = { tiers: [{ name: "third-tier", provider: "s3" }] }
  const { client, requests } = fixture(
    [Response.json(lifecycleOffer), Response.json(lifecycleResponse), Response.json(next)],
    "auto",
    baseUrl,
    "GetBucketLifecycle,ListTiers",
  )
  const result = await client.getBucketLifecycle("photos")
  assert.ok(result?.nextTiers)
  assert.deepEqual(requests, [probe, `${origin}/rustfs/admin/v5/buckets/photos/lifecycle`])
  assert.equal(result.standardRules[0].Filter?.And?.ObjectSizeGreaterThan, "9007199254740993")
  assert.equal(result.standardRules[0].Transitions?.[0].StorageClass, "archive-tier")
  assert.equal(result.hourly?.revision, lifecycleRevision)
  assert.equal(result.versioning, "ENABLED")
  assert.deepEqual(result.referencedTiers, lifecycleResponse.referencedTiers)
  assert.deepEqual(await result.nextTiers(result.nextTierPageToken!), { ...next, nextPageToken: undefined })
  assert.equal(requests.at(-1), `${origin}/rustfs/admin/v5/tiers?view=BASIC&pageToken=opaque%2Fnext`)
})

test("lifecycle keeps forbidden sections separate and refuses an unexpected payload", async () => {
  const denied = {
    ...lifecycleResponse,
    sections: {
      ...lifecycleResponse.sections,
      hourly: { state: "PERMISSION_DENIED" },
      versioning: { state: "PERMISSION_DENIED" },
      tiers: { state: "PERMISSION_DENIED" },
    },
    hourly: undefined,
    versioning: undefined,
    tierChoices: undefined,
    referencedTiers: undefined,
    nextTierPageToken: undefined,
  }
  const { client, requests } = fixture(
    [
      Response.json(lifecycleOffer),
      Response.json({ ...denied, hourly: lifecycleResponse.hourly }),
      Response.json(denied),
    ],
    "auto",
    baseUrl,
    "GetBucketLifecycle,ListTiers",
  )
  await assert.rejects(client.getBucketLifecycle("photos"), /Invalid hourly lifecycle section/)
  const result = await client.getBucketLifecycle("photos")
  assert.equal(result?.sections.hourly.state, "PERMISSION_DENIED")
  assert.equal(result?.hourly, undefined)
  assert.equal(result?.standardRules.length, 1)
  assert.deepEqual(requests, [
    probe,
    `${origin}/rustfs/admin/v5/buckets/photos/lifecycle`,
    `${origin}/rustfs/admin/v5/buckets/photos/lifecycle`,
  ])
})

test("lifecycle discovery lets the page retain the native reads on an older server", async () => {
  const { client, requests } = fixture([Response.json(capabilities)], "auto", baseUrl, "GetBucketLifecycle,ListTiers")
  assert.equal(await client.getBucketLifecycle("photos"), undefined)
  assert.deepEqual(requests, [probe])
})

const lifecycleWrites = {
  ...lifecycleOffer,
  methods: [...lifecycleOffer.methods, "SaveBucketLifecycleRule", "RemoveBucketLifecycleRule"],
}
const lifecycleReadUrl = `${origin}/rustfs/admin/v5/buckets/photos/lifecycle`

test("lifecycle writes send one rule and use independent standard and hourly revisions", async () => {
  const saved = {
    ...lifecycleResponse,
    sections: { ...lifecycleResponse.sections, standard: { state: "AVAILABLE", editable: true, etag: '"standard-2"' } },
    standardRules: [...lifecycleResponse.standardRules, { status: "Enabled", ruleHandle: "anonymous-handle" }],
  }
  const { client, requests, options } = fixture(
    [Response.json(lifecycleWrites), Response.json(lifecycleResponse), Response.json(saved), Response.json(saved)],
    "auto",
    baseUrl,
    lifecycleWrites.methods.join(","),
  )
  const current = await client.getBucketLifecycle("photos")
  assert.ok(current?.canSaveRule && current.canRemoveRule)
  const save: SaveBucketLifecycleRuleRequest = {
    kind: "STANDARD",
    intent: "CREATE",
    etag: current.sections.standard.etag!,
    rule: newStandardAdminRule(
      buildNoncurrentVersionExpirationRule("new-archive", 14, buildLifecycleFilter("logs/", []), true),
    ),
  }
  const result = await client.saveBucketLifecycleRule("photos", save)
  assert.equal(result.sections.standard.etag, '"standard-2"')
  assert.equal(result.standardRules[1].ruleHandle, "anonymous-handle")
  const remove = { kind: "HOURLY", ruleId: "retention", etag: result.sections.hourly.etag! } as const
  await client.removeBucketLifecycleRule("photos", remove)

  assert.deepEqual(requests, [
    probe,
    lifecycleReadUrl,
    `${lifecycleReadUrl}:saveRule`,
    `${lifecycleReadUrl}:removeRule`,
  ])
  assert.equal(options[2]?.method, "POST")
  assert.deepEqual(JSON.parse(String(options[2]?.body)), {
    kind: "STANDARD",
    intent: "CREATE",
    etag: '"standard-1"',
    rule: {
      id: "new-archive",
      status: "Enabled",
      filter: { prefix: "logs/" },
      noncurrentVersionExpiration: { noncurrentDays: 14 },
      expiration: { expiredObjectDeleteMarker: true },
    },
  })
  assert.equal(options[3]?.method, "POST")
  assert.deepEqual(JSON.parse(String(options[3]?.body)), {
    kind: "HOURLY",
    ruleId: "retention",
    etag: `"${lifecycleRevision}"`,
  })
})

test("lifecycle writes preserve a conflict or denial without replaying or falling back", async () => {
  for (const [status, code, reason] of [
    [409, "ABORTED", "ETAG_MISMATCH"],
    [403, "PERMISSION_DENIED", "ACCESS_DENIED"],
  ] as const) {
    const { client, requests, handled } = fixture(
      [
        Response.json(lifecycleWrites),
        Response.json(
          {
            error: {
              status: code,
              details: [
                {
                  "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                  domain: "admin.rustfs.com",
                  reason,
                },
              ],
            },
          },
          { status },
        ),
      ],
      "auto",
      baseUrl,
      lifecycleWrites.methods.join(","),
    )
    await assert.rejects(
      client.removeBucketLifecycleRule("photos", {
        kind: "STANDARD",
        ruleId: "archive",
        etag: '"standard-1"',
      }),
      { status, reason },
    )
    assert.deepEqual(requests, [probe, `${lifecycleReadUrl}:removeRule`])
    assert.deepEqual(handled, [])
  }
})

test("a server with lifecycle reads only does not advertise native rule writes", async () => {
  const { client, requests } = fixture(
    [Response.json(lifecycleOffer), Response.json(lifecycleResponse)],
    "auto",
    baseUrl,
    lifecycleWrites.methods.join(","),
  )
  const current = await client.getBucketLifecycle("photos")
  assert.equal(current?.canSaveRule, false)
  assert.equal(current?.canRemoveRule, false)
  assert.deepEqual(requests, [probe, lifecycleReadUrl])
})

const tiersStatsOffer = {
  ...capabilities,
  methods: ["ListTiers"],
  supportedViews: [{ method: "ListTiers", views: ["BASIC", "WITH_STATS"] }],
}

test("tier management reads the selected page with exact counters and preserves missing samples", async () => {
  const status = {
    status: "accounted",
    sampleTime: "2026-12-24T15:00:00Z",
    nodesReporting: 1,
    nodesExpected: 2,
    activityComplete: false,
  }
  const first = {
    tiers: [
      {
        name: "ARCHIVE",
        provider: "s3",
        bucket: "cold",
        inventory: { totalSize: "9007199254740993", numObjects: "10", numVersions: "14" },
      },
      { name: "COLD", provider: "s3", bucket: "colder" },
    ],
    statsStatus: status,
    nextPageToken: "opaque/next",
  }
  const { client, requests } = fixture(
    [Response.json(tiersStatsOffer), Response.json(first), Response.json({ tiers: [], statsStatus: status })],
    "auto",
    baseUrl,
    "ListTiers",
  )
  const query = { pageSize: 2, search: "cold" }
  const page = await client.listTiersWithStats(query)
  assert.ok(page)
  assert.equal(page.rows[1].summary.bucket, "colder")
  assert.equal(page.metadata.inventory.updatedAt, "2026-12-24T15:00:00.000Z")
  assert.equal(page.metadata.tiersByName.ARCHIVE.inventory?.totalSize, 9007199254740993n)
  assert.equal(page.metadata.tiersByName.COLD.inventory, undefined)
  assert.equal(page.metadata.tiersByName.COLD.transitionsLast24h, undefined)
  assert.equal(page.metadata.activity?.status, "partial")
  await client.listTiersWithStats({ ...query, pageToken: page.nextPageToken })
  assert.equal(requests.length, 3)
  const next = new URL(requests[2])
  assert.equal(next.pathname, new URL(`${origin}/rustfs/admin/v5/tiers`).pathname)
  assert.equal(next.searchParams.get("view"), "WITH_STATS")
  assert.equal(next.searchParams.get("filter"), 'name : "cold"')
  assert.equal(next.searchParams.get("pageToken"), "opaque/next")
})

test("tier management falls back only before requesting the advertised statistics view", async () => {
  const old = fixture([Response.json(lifecycleOffer)], "auto", baseUrl, "ListTiers")
  const query = { pageSize: 50, search: "" }
  assert.equal(await old.client.listTiersWithStats(query), undefined)
  assert.deepEqual(old.requests, [probe])

  const denied = fixture(
    [Response.json(tiersStatsOffer), Response.json({}, { status: 403 })],
    "auto",
    baseUrl,
    "ListTiers",
  )
  await assert.rejects(denied.client.listTiersWithStats(query), { status: 403 })
  assert.deepEqual(denied.requests, [probe, `${origin}/rustfs/admin/v5/tiers?pageSize=50&view=WITH_STATS`])
})

test("standalone tier inventory preserves optional uint64 counters and never invents activity or versions", async () => {
  const offer = { ...capabilities, methods: ["GetTierStats"] }
  const path = `${origin}/rustfs/admin/v5/tierStats`
  const value = {
    name: "tierStats",
    sampleTime: "2026-12-25T15:00:00Z",
    entries: [
      { prefix: "Archive", sizeBytes: "9007199254740993", objects: "0" },
      { prefix: "Cold", objects: "7" },
    ],
  }
  const { client, requests } = fixture(
    [Response.json(offer), Response.json(value), Response.json({ name: "tierStats", entries: [] })],
    "auto",
    baseUrl,
    "GetTierStats",
  )
  const stats = await client.getTierStats()
  assert.ok(stats)
  assert.equal(stats.inventory.updatedAt, "2026-12-25T15:00:00.000Z")
  assert.equal(stats.tiersByName.ARCHIVE.inventory?.totalSize, 9007199254740993n)
  assert.equal(stats.tiersByName.ARCHIVE.inventory?.numObjects, 0n)
  assert.equal(stats.tiersByName.ARCHIVE.inventory?.numVersions, undefined)
  assert.equal(stats.tiersByName.COLD.inventory?.totalSize, undefined)
  assert.equal(stats.tiersByName.COLD.inventory?.numObjects, 7n)
  assert.equal(stats.activity, undefined)
  assert.equal((await client.getTierStats())?.inventory.status, "unknown")
  assert.deepEqual(requests, [probe, path, path])
})

test("standalone tier inventory only falls back before selection and rejects ambiguous or malformed snapshots", async () => {
  const offer = { ...capabilities, methods: ["GetTierStats"] }
  const old = fixture([Response.json(capabilities)], "auto", baseUrl, "GetTierStats")
  assert.equal(await old.client.getTierStats(), undefined)
  assert.deepEqual(old.requests, [probe])
  const off = fixture([], "legacy", baseUrl, "GetTierStats")
  assert.equal(await off.client.getTierStats(), undefined)
  assert.deepEqual(off.requests, [])
  const other = fixture([Response.json(offer)], "auto", baseUrl, "GetTierDeletionCheck")
  assert.equal(await other.client.getTierStats(), undefined)
  assert.deepEqual(other.requests, [probe])
  for (const raw of [
    { name: "tiers", entries: [] },
    { name: "tierStats", entries: [{ prefix: "A" }, { prefix: "a" }] },
    { name: "tierStats", entries: [{ prefix: "", objects: "1" }] },
    { name: "tierStats", entries: [{ prefix: "A", sizeBytes: "18446744073709551616" }] },
    { name: "tierStats", entries: [{ prefix: "A", objects: 23 }] },
    { name: "tierStats", entries: [], sampleTime: "bad" },
    Response.json({}, { status: 403 }),
    Response.json({}, { status: 503 }),
  ]) {
    const { client, requests } = fixture(
      [Response.json(offer), raw instanceof Response ? raw : Response.json(raw)],
      "auto",
      baseUrl,
      "GetTierStats",
    )
    await assert.rejects(client.getTierStats())
    assert.deepEqual(requests, [probe, `${origin}/rustfs/admin/v5/tierStats`])
  }
})

const transitionJobId = "01a2d34c-2e0b-4763-8529-dcb53bedbcf3"
const otherTransitionJobId = "2a7bd997-ef11-4439-b397-bab87c9e128b"
const transitionRoute = `${origin}/rustfs/admin/v5/transitionJobs/${transitionJobId}`
const transitionOffer = { ...capabilities, methods: ["GetTransitionJob"] }
const transitionActions = ["CreateTransitionJob", "GetTransitionJob", "CancelTransitionJob"]
const transitionActionOffer = { ...capabilities, methods: transitionActions }
const transitionCreate = transitionRoute.slice(0, transitionRoute.lastIndexOf("/"))
const transitionInput = { bucket: "photos", tier: "COLD", prefix: " 影像/+&%2F/", dryRun: true, maxObjects: 1000 }
const transitionJob = {
  name: "transitionJobs/" + transitionJobId,
  bucket: "photos",
  etag: '"' + "a".repeat(64) + '"',
  progress: { state: "SUCCEEDED", completed: "9007199254740993", total: "9007199254740993" },
}

const transitionRunning = { ...transitionJob, progress: { state: "RUNNING", completed: "8" } }
const transitionStopping = { ...transitionJob, progress: { state: "CANCELLING" } }

function transitionFixture(...responses: Response[]) {
  return fixture([Response.json(transitionActionOffer), ...responses], "auto", baseUrl, transitionActions.join(","))
}

test("transition job creation pins the async scan scope and cancellation uses the acknowledged revision", async () => {
  const f = transitionFixture(Response.json(transitionRunning, { status: 202 }), Response.json(transitionStopping))
  const job = await f.client.createTransitionJob(transitionInput)
  assert.equal(job?.job_id, transitionJobId)
  assert.equal(job?.dry_run, true)
  assert.equal(job?.tier, "COLD")
  assert.equal(job?.status, "running")
  const cancelled = await f.client.cancelTransitionJob(transitionJobId, job)
  assert.equal(cancelled?.cancel_requested, true)
  const saved = new URL(f.requests[1])
  const first = saved.searchParams.get("requestId")
  assert.match(first ?? "", /^[0-9a-f-]{14}4[0-9a-f-]{21}$/)
  assert.deepEqual(f.requests, [probe, transitionCreate + "?requestId=" + first, transitionRoute + ":cancel"])
  assert.deepEqual(
    f.options.slice(1).map((opts) => opts?.method),
    ["POST", "POST"],
  )
  assert.deepEqual(JSON.parse(String(f.options[1]?.body)), { ...transitionInput, mode: "ASYNC" })
  const stop = JSON.parse(String(f.options[2]?.body))
  assert.match(stop.requestId, /^[0-9a-f-]{14}4[0-9a-f-]{21}$/)
  assert.notEqual(stop.requestId, first)
  assert.deepEqual(stop, { etag: transitionJob.etag, requestId: stop.requestId })
})

test("transition job cancellation loads an unknown revision once, refuses mixed identities and leaves finished jobs alone", async () => {
  const running = transitionFixture(Response.json(transitionRunning), Response.json(transitionStopping))
  const stop = await running.client.cancelTransitionJob(transitionJobId)
  assert.equal(stop?.cancel_requested, true)
  assert.deepEqual(running.requests, [probe, transitionRoute, transitionRoute + ":cancel"])
  for (const view of [transitionJob, transitionStopping]) {
    const f = transitionFixture(Response.json(view))
    assert.ok(await f.client.cancelTransitionJob(transitionJobId))
    assert.deepEqual(f.requests, [probe, transitionRoute])
  }
  const mixed = transitionFixture(Response.json(transitionRunning))
  const current = await mixed.client.getTransitionJob(transitionJobId)
  await assert.rejects(mixed.client.cancelTransitionJob(otherTransitionJobId, current))
  assert.deepEqual(mixed.requests, [probe, transitionRoute])
  const noRead = fixture([Response.json(transitionActionOffer)], "auto", baseUrl, "CancelTransitionJob")
  await assert.rejects(noRead.client.cancelTransitionJob(transitionJobId))
  assert.deepEqual(noRead.requests, [probe])
})

test("transition job writes keep v3 selection before negotiation and never change protocol on failure", async () => {
  for (const f of [
    fixture([], "legacy"),
    fixture([Response.json(transitionOffer)], "auto", baseUrl, transitionActions.join(",")),
  ]) {
    assert.equal(await f.client.createTransitionJob(transitionInput), undefined)
    assert.equal(await f.client.cancelTransitionJob("legacy-id"), undefined)
    assert.ok(f.requests.every((r) => r === probe))
  }
  const invalid = transitionFixture()
  for (const maxObjects of [0, -1, 1.5, 100001, NaN]) {
    await assert.rejects(invalid.client.createTransitionJob({ ...transitionInput, maxObjects }))
  }
  await assert.rejects(invalid.client.createTransitionJob({ ...transitionInput, prefix: "界".repeat(342) }))
  assert.deepEqual(invalid.requests, [probe])
  for (const status of [400, 403, 404, 409]) {
    const f = transitionFixture(Response.json({ error: { message: "private diagnostic" } }, { status }))
    await assert.rejects(
      f.client.createTransitionJob(transitionInput),
      (error: Error) => !error.message.includes("private diagnostic") && !("retry" in error),
    )
    assert.equal(f.requests.length, 2)
  }
  for (const result of [
    Response.json({ ...transitionStopping, bucket: "other" }),
    Response.json({ ...transitionStopping, name: "transitionJobs/" + otherTransitionJobId }),
    Response.json(transitionRunning),
    Response.json({}, { status: 503 }),
    Response.json({}, { status: 409 }),
  ]) {
    const f = transitionFixture(Response.json(transitionRunning), result)
    await assert.rejects(f.client.cancelTransitionJob(transitionJobId))
    assert.deepEqual(f.requests, [probe, transitionRoute, transitionRoute + ":cancel"])
  }
})

test("transition job start confirmation reuses the original request and cannot cross sessions", async () => {
  for (const result of [
    Response.json({}, { status: 503 }),
    Response.json({ ...transitionJob, name: "operations/other" }),
    Response.json({ ...transitionJob, bucket: "another" }),
  ]) {
    const f = transitionFixture(result, Response.json(transitionJob))
    const input = { ...transitionInput }
    const failure = await f.client.createTransitionJob(input).catch((error: unknown) => error)
    assert.ok(failure instanceof Error && "retry" in failure && typeof failure.retry === "function")
    assert.equal(f.requests.length, 2)
    input.bucket = "another"
    assert.equal((await failure.retry()).job_id, transitionJobId)
    assert.equal(f.requests.length, 3)
    assert.equal(f.requests[1], f.requests[2])
    assert.equal(f.options[1]?.body, f.options[2]?.body)
    f.session.abort()
    await assert.rejects(failure.retry())
    assert.equal(f.requests.length, 3)
  }
})

test("transition job reads preserve exact progress, terminal state, cancellation and missing totals", async () => {
  const { client, requests } = fixture(
    [
      Response.json(transitionOffer),
      Response.json(transitionJob),
      Response.json({ ...transitionJob, progress: { state: "CANCELLING", completed: "0" } }),
      Response.json({
        ...transitionJob,
        progress: {
          state: "UNKNOWN",
          lastError: { field: "progress", reason: "TRANSITION_LEASE_LOST", message: "private diagnostics" },
        },
      }),
    ],
    "auto",
    baseUrl,
    "GetTransitionJob",
  )
  const result = await client.getTransitionJob(transitionJobId)
  assert.equal(result?.job_id, transitionJobId)
  assert.equal(result?.status, "completed")
  assert.equal(result?.bucket, "photos")
  assert.equal(result?.dry_run, undefined)
  assert.equal(result?.report, undefined)
  assert.deepEqual(result?.progress, { completed: "9007199254740993", total: "9007199254740993" })
  const cancelling = await client.getTransitionJob(transitionJobId)
  assert.equal(cancelling?.cancel_requested, true)
  assert.equal(cancelling?.progress?.completed, "0")
  assert.equal(cancelling?.progress?.total, undefined)
  const missing = await client.getTransitionJob(transitionJobId)
  assert.equal(missing?.status, "unknown")
  assert.equal(missing?.failure_reason, "TRANSITION_LEASE_LOST")
  assert.doesNotMatch(JSON.stringify(missing), /private diagnostics/)
  assert.deepEqual(requests, [probe, transitionRoute, transitionRoute, transitionRoute])
})

test("transition job reads distinguish partial, cancelled and failed work without fabricating totals", async () => {
  for (const state of ["RUNNING", "PARTIAL", "CANCELLED", "FAILED"]) {
    const { client, requests } = fixture(
      [Response.json(transitionOffer), Response.json({ ...transitionJob, progress: { state, completed: "12" } })],
      "auto",
      baseUrl,
      "GetTransitionJob",
    )
    const job = await client.getTransitionJob(transitionJobId)
    assert.equal(job?.status, state.toLowerCase())
    assert.equal(job?.cancel_requested, false)
    assert.equal(job?.progress?.completed, "12")
    assert.equal(job?.progress?.total, undefined)
    assert.deepEqual(requests, [probe, transitionRoute])
  }
})

test("transition job reads isolate unknown IDs and reject wrong jobs, state and inconsistent counts without replay", async () => {
  const old = fixture([Response.json(capabilities)], "auto", baseUrl, "GetTransitionJob")
  assert.equal(await old.client.getTransitionJob("legacy-job"), undefined)
  assert.deepEqual(old.requests, [probe])
  const off = fixture([], "legacy", baseUrl, "GetTransitionJob")
  assert.equal(await off.client.getTransitionJob(transitionJobId), undefined)
  assert.deepEqual(off.requests, [])
  const invalid = fixture([Response.json(transitionOffer)], "auto", baseUrl, "GetTransitionJob")
  for (const id of ["", "00000000-0000-0000-0000-000000000000", "../other", transitionJobId + "?bucket=other"]) {
    await assert.rejects(invalid.client.getTransitionJob(id))
  }
  assert.deepEqual(invalid.requests, [probe])
  for (const change of [
    { name: "transitionJobs/00000000-0000-0000-0000-000000000001" },
    { bucket: "buckets/other" },
    { etag: "" },
    { progress: { state: "CLOSED" } },
    { progress: { state: "RUNNING", completed: 10 } },
    { progress: { state: "RUNNING", completed: "12", total: "10" } },
    { progress: { state: "FAILED", lastError: { field: "progress", reason: "remote text" } } },
    { progress: { state: "PARTIAL", total: "18446744073709551616" } },
    Response.json({}, { status: 404 }),
    Response.json({}, { status: 403 }),
    Response.json({}, { status: 503 }),
  ]) {
    const { client, requests } = fixture(
      [
        Response.json(transitionOffer),
        change instanceof Response ? change : Response.json({ ...transitionJob, ...change }),
      ],
      "auto",
      baseUrl,
      "GetTransitionJob",
    )
    await assert.rejects(client.getTransitionJob(transitionJobId))
    assert.deepEqual(requests, [probe, transitionRoute])
  }
})

const tierChanges = ["CreateTier", "UpdateTier", "DeleteTier", "GetOperation"]
const tierOffer = { ...capabilities, methods: tierChanges }
const tierId = "67f3cc26-1ee6-452e-afe0-1674b0c526ea"
const tierEtag = '"' + "a".repeat(64) + '"'
const tierInput = {
  name: "COLD",
  endpoint: "https://s3.example.test",
  bucket: "cold-storage",
  prefix: "folder/+%2F",
  region: "west",
  storageClass: "STANDARD",
  accessKey: "test-access",
  secretKey: "test-private",
  creds: "test-json",
}
const tierSaved = {
  name: "tiers/COLD",
  source: {
    provider: "rustfs",
    endpoint: tierInput.endpoint,
    bucket: tierInput.bucket,
    prefix: tierInput.prefix,
    region: tierInput.region,
    options: { storageClass: "STANDARD" },
  },
  credentialsConfigured: true,
  state: "ACTIVE",
  etag: '"' + "b".repeat(64) + '"',
}
const tierDone = {
  name: "operations/tier-change-" + tierId,
  done: true,
  metadata: { target: "tiers", state: "SUCCEEDED" },
  response: {},
}

test("tier mutations split provider fields and credentials, keep S3 addresses and omit unrelated secrets", async (t) => {
  t.mock.method(crypto, "randomUUID", () => tierId)
  for (const provider of ["rustfs", "s3", "azure", "gcs", "aliyun", "minio", "r2"] as const) {
    const { client, requests, options } = fixture(
      [Response.json(tierOffer), Response.json({ ...tierSaved, source: { ...tierSaved.source, provider } })],
      "auto",
      baseUrl,
      "CreateTier",
    )
    assert.equal(await client.createTier(provider, tierInput), true)
    assert.deepEqual(requests, [probe, `${origin}/rustfs/admin/v5/tiers?tierId=COLD&requestId=${tierId}`])
    assert.equal(options[1]?.method, "POST")
    const body = JSON.parse(String(options[1]?.body))
    assert.deepEqual(
      body.credentials,
      provider === "gcs"
        ? { creds: tierInput.creds }
        : { accessKey: tierInput.accessKey, secretKey: tierInput.secretKey },
    )
    const { options: storage, ...source } = body.source
    assert.deepEqual({ ...source, options: { storageClass: "STANDARD" } }, { ...tierSaved.source, provider })
    if (["rustfs", "s3", "azure", "gcs"].includes(provider)) assert.deepEqual(storage, { storageClass: "STANDARD" })
    else assert.equal(storage, undefined)
  }
  const invalid = fixture([Response.json(tierOffer)], "auto", baseUrl, "CreateTier")
  await assert.rejects(invalid.client.createTier("minio", { ...tierInput, storageClass: "GLACIER" }), /storage class/)
  assert.deepEqual(invalid.requests, [probe])
})

test("tier mutations pin the listed revision while editing only credentials, including GCS and encoded names", async (t) => {
  t.mock.method(crypto, "randomUUID", () => tierId)
  for (const provider of ["rustfs", "gcs"]) {
    const name = "COLD+百分%2F!*"
    const resource = "tiers/COLD%2B%E7%99%BE%E5%88%86%252F%21%2A"
    const { client, requests, options } = fixture(
      [
        Response.json(tierOffer),
        Response.json({ ...tierSaved, name: resource, source: { ...tierSaved.source, provider } }),
      ],
      "auto",
      baseUrl,
      "UpdateTier",
    )
    const editor = await client.prepareTierUpdate(name, provider, tierEtag)
    assert.ok(editor)
    assert.equal(editor.json, provider === "gcs")
    const pair = { accessKey: "test-access", secretKey: "test-private" }
    const gcs = { creds: "test-json" }
    await assert.rejects(editor.save(editor.json ? pair : gcs))
    assert.deepEqual(requests, [probe])
    const credentials = editor.json ? gcs : pair
    const draft = { ...credentials, ...(editor.json ? pair : {}), endpoint: tierInput.endpoint }
    await editor.save(draft)
    assert.equal(requests.length, 2)
    const sent = new URL(requests[1])
    assert.equal(decodeURIComponent(sent.pathname), "/proxy/rustfs/admin/v5/tiers/" + name)
    assert.equal(sent.search, "?updateMask=credentials&requestId=" + tierId)
    assert.equal(options[1]?.method, "PATCH")
    assert.deepEqual(JSON.parse(String(options[1]?.body)), { name: resource, etag: tierEtag, credentials })
  }
})

test("tier mutations only allow legacy selection before a writable method is chosen", async () => {
  for (const { client, requests } of [
    fixture([Response.json(capabilities)], "auto", baseUrl, tierChanges.join(",")),
    fixture([], "legacy", baseUrl, tierChanges.join(",")),
  ]) {
    assert.equal(await client.createTier("rustfs", tierInput), undefined)
    assert.equal(await client.prepareTierUpdate("COLD", "rustfs"), undefined)
    assert.equal(await client.deleteTier("COLD"), undefined)
    assert.ok(requests.every((url) => url === probe))
  }
  const selected = fixture([Response.json(tierOffer)], "auto", baseUrl, tierChanges.join(","))
  for (const revision of [undefined, "", "not-quoted", '"old"', '"' + "A".repeat(64) + '"']) {
    await assert.rejects(selected.client.deleteTier("COLD", revision), /Configuration changed/)
    await assert.rejects(selected.client.prepareTierUpdate("COLD", "rustfs", revision), /Configuration changed/)
  }
  assert.deepEqual(selected.requests, [probe])
  const noRead = fixture(
    [Response.json({ ...capabilities, methods: ["DeleteTier"] })],
    "auto",
    baseUrl,
    tierChanges.join(","),
  )
  await assert.rejects(noRead.client.deleteTier("COLD", tierEtag))
  assert.deepEqual(noRead.requests, [probe])
})

test("tier mutations never retry a selected save or expose diagnostics from the credential request", async () => {
  for (const result of [
    Response.json({ ...tierSaved, name: "tiers/OTHER" }),
    Response.json({ ...tierSaved, state: "VALIDATED" }),
    Response.json({ ...tierSaved, credentialsConfigured: false }),
    Response.json({ error: { message: "test-private" } }, { status: 403 }),
    Response.json({ error: { message: "test-private" } }, { status: 500 }),
    Response.json({ error: { message: "test-private" } }, { status: 409 }),
  ]) {
    const { client, requests } = fixture([Response.json(tierOffer), result], "auto", baseUrl, "CreateTier")
    await assert.rejects(
      client.createTier("rustfs", tierInput),
      (error: Error) => !error.message.includes("test-private"),
    )
    assert.equal(requests.length, 2)
    assert.ok(requests[1].includes("/v5/tiers?"))
  }
})

test("tier mutations distinguish a stale editor, a duplicate name and a tier in use", async () => {
  const conflict = (reason: string) =>
    Response.json(
      {
        error: {
          details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "admin.rustfs.com", reason }],
        },
      },
      { status: 409 },
    )
  const { client, requests } = fixture(
    [Response.json(tierOffer), conflict("TIER_ALREADY_EXISTS"), conflict("ETAG_MISMATCH"), conflict("TIER_IN_USE")],
    "auto",
    baseUrl,
    tierChanges.join(","),
  )
  await assert.rejects(client.createTier("rustfs", tierInput), /already exists/)
  const editor = await client.prepareTierUpdate("COLD", "rustfs", tierEtag)
  assert.ok(editor)
  await assert.rejects(
    editor.save({ accessKey: tierInput.accessKey, secretKey: tierInput.secretKey }),
    /Configuration changed/,
  )
  await assert.rejects(client.deleteTier("COLD", tierEtag), { code: "TierDeletionBlocked" })
  assert.equal(requests.length, 4)
})

test("tier deletion queries only its own operation after a lost or pending receipt", async (t) => {
  t.mock.method(crypto, "randomUUID", () => tierId)
  for (const first of [
    Response.json({ error: { message: "unknown" } }, { status: 503 }),
    Response.json(
      { name: tierDone.name, done: false, metadata: { target: "tiers", state: "RUNNING" } },
      { status: 202 },
    ),
    Response.json({ ...tierDone, name: "operations/tier-change-unrelated" }),
    Response.json({ ...tierDone, response: { completed: "1" } }),
    Response.json({ ...tierDone, metadata: { state: "SUCCEEDED", target: "other" } }),
  ]) {
    const { client, requests, options } = fixture(
      [Response.json(tierOffer), first, Response.json({}, { status: 404 }), Response.json(tierDone)],
      "auto",
      baseUrl,
      tierChanges.join(","),
    )
    const pending = await client.deleteTier("COLD", tierEtag)
    assert.ok(pending && pending !== true)
    assert.equal(await pending.refresh(), true)
    const get = origin + "/rustfs/admin/v5/" + tierDone.name
    assert.deepEqual(requests, [
      probe,
      `${origin}/rustfs/admin/v5/tiers/COLD?etag=${encodeURIComponent(tierEtag)}&requestId=${tierId}`,
      get,
      get,
    ])
    assert.deepEqual(
      options.map((it) => it?.method),
      ["GET", "DELETE", "GET", "GET"],
    )
    assert.equal(options[1]?.body, undefined)
  }
})

test("tier deletion accepts only a successful empty operation and keeps explicit rejections on the selected route", async (t) => {
  t.mock.method(crypto, "randomUUID", () => tierId)
  const done = fixture([Response.json(tierOffer), Response.json(tierDone)], "auto", baseUrl, tierChanges.join(","))
  assert.equal(await done.client.deleteTier("COLD", tierEtag), true)
  assert.equal(done.requests.length, 2)
  for (const status of [400, 403, 404, 409, 412]) {
    const { client, requests } = fixture(
      [Response.json(tierOffer), Response.json({}, { status })],
      "auto",
      baseUrl,
      tierChanges.join(","),
    )
    await assert.rejects(client.deleteTier("COLD", tierEtag))
    assert.equal(requests.length, 2)
  }
})

const cleanupOffer = { ...capabilities, methods: ["GetTierDeletionCheck", "RetryTierCleanup", "GetOperation"] }
const cleanupMutationId = "ad850004-deea-44d0-bb7b-1071938cb94b"
const cleanupMutation = {
  name: "tiers/COLD%2B1/mutations/" + cleanupMutationId,
  etag: tierEtag,
  progress: { state: "ABORTED" },
}
const cleanupCheck = {
  tierName: "COLD+1",
  reasons: [{ kind: "CLEANUP_PENDING" }],
  proofComplete: false,
  scanStatus: "stopped_after_blocker",
  remote: { state: "not_checked" },
  cleanupMutation,
}
const cleanupDone = { ...tierDone, response: cleanupMutation }

function cleanupFixture(replies: Response[], check: unknown = cleanupCheck, offer = cleanupOffer) {
  return fixture(
    [Response.json(offer), Response.json(check), ...replies],
    "auto",
    baseUrl,
    cleanupOffer.methods.join(","),
  )
}

test("tier cleanup binds the failed proof and never deletes the tier or resubmits the same check", async (t) => {
  t.mock.method(crypto, "randomUUID", () => tierId)
  for (const state of ["ABORTED", "TIMED_OUT"]) {
    const proof = { ...cleanupMutation, progress: { state } }
    const { client, requests, options } = cleanupFixture([Response.json({ ...cleanupDone, response: proof })], {
      ...cleanupCheck,
      cleanupMutation: proof,
    })
    const check = await client.getTierDeletionCheck("COLD+1")
    assert.ok(check?.retryCleanup)
    assert.deepEqual(await Promise.all([check.retryCleanup(), check.retryCleanup()]), [true, true])
    assert.deepEqual(requests, [
      probe,
      origin + "/rustfs/admin/v5/tiers/COLD%2B1/deletionCheck",
      origin + "/rustfs/admin/v5/tiers/COLD%2B1:retryCleanup",
    ])
    assert.equal(options[2]?.method, "POST")
    assert.deepEqual(JSON.parse(String(options[2]?.body)), {
      mutationId: cleanupMutationId,
      etag: tierEtag,
      requestId: tierId,
    })
  }
})

test("tier cleanup requires a matching failed mutation and operation reads before offering the action", async () => {
  for (const proof of [
    undefined,
    null,
    { ...cleanupMutation, etag: "stale" },
    { ...cleanupMutation, name: "tiers/COLD/mutations/" + cleanupMutationId },
    { ...cleanupMutation, name: cleanupMutation.name + "/extra" },
    { ...cleanupMutation, name: "tiers/COLD%2B1/mutations/00000000-0000-0000-0000-000000000000" },
    { ...cleanupMutation, progress: { state: "CANCELLED" } },
    { ...cleanupMutation, progress: { state: "COMMITTED" } },
  ]) {
    const { client, requests } = cleanupFixture([], { ...cleanupCheck, cleanupMutation: proof })
    assert.equal((await client.getTierDeletionCheck("COLD+1"))?.retryCleanup, null)
    assert.equal(requests.length, 2)
  }
  const noRead = cleanupFixture([], cleanupCheck, { ...cleanupOffer, methods: cleanupOffer.methods.slice(0, 2) })
  assert.equal(await noRead.client.getTierDeletionCheck("COLD+1"), undefined)
  assert.deepEqual(noRead.requests, [probe])
  const old = cleanupFixture([], cleanupCheck, { ...cleanupOffer, methods: ["GetTierDeletionCheck"] })
  assert.equal((await old.client.getTierDeletionCheck("COLD+1"))?.retryCleanup, undefined)
})

test("tier cleanup confirms uncertain results by operation id and checks the proof rather than the tier alone", async (t) => {
  t.mock.method(crypto, "randomUUID", () => tierId)
  for (const first of [
    Response.json({}, { status: 503 }),
    Response.json({ ...cleanupDone, done: false }, { status: 202 }),
    Response.json(tierDone),
    Response.json({ ...cleanupDone, response: { ...cleanupMutation, etag: tierSaved.etag } }),
    Response.json({ ...cleanupDone, response: { ...cleanupMutation, progress: { state: "COMMITTED" } } }),
    Response.json({
      ...cleanupDone,
      response: { ...cleanupMutation, name: "tiers/other/mutations/" + cleanupMutationId },
    }),
  ]) {
    const { client, requests, options } = cleanupFixture([
      first,
      Response.json({}, { status: 404 }),
      Response.json(cleanupDone),
    ])
    const check = await client.getTierDeletionCheck("COLD+1")
    assert.ok(check?.retryCleanup)
    const pending = await check.retryCleanup()
    assert.notEqual(pending, true)
    assert.ok(pending !== true && (await pending.refresh()))
    assert.deepEqual(requests.slice(3), Array(2).fill(origin + "/rustfs/admin/v5/" + tierDone.name))
    assert.deepEqual(
      options.map((o) => o?.method),
      ["GET", "GET", "POST", "GET", "GET"],
    )
  }
})

test("tier cleanup never falls back or retries on explicit rejection", async () => {
  for (const status of [400, 403, 404, 409, 412]) {
    const { client, requests } = cleanupFixture([Response.json({}, { status })])
    const check = await client.getTierDeletionCheck("COLD+1")
    assert.ok(check?.retryCleanup)
    await assert.rejects(check.retryCleanup())
    await assert.rejects(check.retryCleanup())
    assert.equal(requests.length, 3)
  }
})

test("tier deletion checks use the advertised route and keep failures on that route", async () => {
  const offer = { ...tiersStatsOffer, methods: [...tiersStatsOffer.methods, "GetTierDeletionCheck"] }
  const check = {
    tierName: "COLD+2026",
    proofComplete: false,
    scanStatus: "stopped_after_blocker",
    reasons: [{ kind: "LIFECYCLE_REFERENCE" }],
    remote: { state: "not_checked" },
  }
  const path = `${origin}/rustfs/admin/v5/tiers/COLD%2B2026/deletionCheck`
  const { client, requests } = fixture(
    [Response.json(offer), Response.json(check), Response.json({}, { status: 403 })],
    "auto",
    baseUrl,
    "GetTierDeletionCheck",
  )

  assert.deepEqual(await client.getTierDeletionCheck(check.tierName), check)
  await assert.rejects(client.getTierDeletionCheck(check.tierName), { status: 403 })
  assert.deepEqual(requests, [probe, path, path])

  const old = fixture([Response.json(tiersStatsOffer)], "auto", baseUrl, "GetTierDeletionCheck")
  assert.equal(await old.client.getTierDeletionCheck(check.tierName), undefined)
  assert.deepEqual(old.requests, [probe])
})

test("replication reads one snapshot and continues a target page only on request", async () => {
  const options = "GetBucketReplication,ListReplicationTargets"
  const offer = {
    name: "apiCapabilities",
    apiVersion: "v5",
    methods: options.split(","),
    features: ["CANDIDATE_PAGING"],
  }
  const bucket = "photos"
  const path = `${origin}/rustfs/admin/v5/buckets/${bucket}/replication`
  const { client, requests } = fixture(
    [
      Response.json(offer),
      Response.json({
        name: `buckets/${bucket}/replication`,
        rules: { state: "NOT_CONFIGURED", etag: `"${"a".repeat(64)}"` },
        targets: { state: "AVAILABLE" },
        capabilities: { state: "PERMISSION_DENIED" },
        targetChoices: [],
        nextTargetPageToken: "opaque/next",
      }),
      Response.json({ replicationTargets: [] }),
    ],
    "auto",
    baseUrl,
    options,
  )
  const result = await client.getBucketReplicationSnapshot(bucket, new AbortController().signal)
  assert.ok(result?.nextTargets)
  assert.deepEqual(requests, [probe, path])
  assert.deepEqual(await result.nextTargets("opaque/next"), { targets: [], nextPageToken: undefined })
  assert.equal(requests.at(-1), `${path}Targets?pageToken=opaque%2Fnext`)
})

test("replication negotiates fallback before the first business request", async () => {
  const methods = "GetBucketReplication,ListReplicationTargets"
  const offer = { name: "apiCapabilities", apiVersion: "v5", methods: [] }
  const { client, requests } = fixture([Response.json(offer)], "auto", baseUrl, methods)
  assert.equal(await client.getBucketReplicationSnapshot("photos", new AbortController().signal), undefined)
  assert.deepEqual(requests, [probe])
})

test("replication removes only an editable rule at the revision read from the snapshot", async () => {
  const methods = ["GetBucketReplication", "RemoveBucketReplicationRule"]
  const offer = { name: "apiCapabilities", apiVersion: "v5", methods }
  const bucket = "photos"
  const path = `${origin}/rustfs/admin/v5/buckets/${bucket}/replication`
  const etag = `"${"a".repeat(64)}"`
  const snapshot = {
    name: `buckets/${bucket}/replication`,
    rules: { state: "AVAILABLE", etag, canEdit: true },
    targets: { state: "PERMISSION_DENIED" },
    capabilities: { state: "PERMISSION_DENIED" },
    ruleEntries: [
      { ruleId: "one", readOnly: false, rule: { status: "Enabled", destination: { bucket: "archive" } } },
      { ruleId: "site", readOnly: true, rule: { status: "Enabled", destination: { bucket: "site" } } },
    ],
  }
  const result = { state: "SUCCEEDED", steps: [{ step: "REMOVE_RULE", state: "SUCCEEDED" }], ruleId: "one" }
  const { client, requests, options } = fixture(
    [Response.json(offer), Response.json(snapshot), Response.json(result), Response.json({}, { status: 409 })],
    "auto",
    baseUrl,
    methods.join(","),
  )
  const read = await client.getBucketReplicationSnapshot(bucket, new AbortController().signal)
  assert.ok(read?.removeRule)
  await assert.rejects(read.removeRule("site"), /unavailable/)
  assert.deepEqual(await read.removeRule("one"), result)
  await assert.rejects(read.removeRule("one"), { status: 409 })
  assert.deepEqual(requests, [probe, path, `${path}:removeRule`, `${path}:removeRule`])
  assert.equal(options[2]?.method, "POST")
  assert.deepEqual(JSON.parse(String(options[2]?.body)), { ruleId: "one", etag })

  const disabled = fixture(
    [Response.json({ ...offer, methods: methods.slice(0, 1) }), Response.json(snapshot)],
    "auto",
    baseUrl,
    methods.join(","),
  )
  const withoutRemove = await disabled.client.getBucketReplicationSnapshot(bucket, new AbortController().signal)
  assert.equal(withoutRemove?.removeRule, undefined)
  assert.deepEqual(disabled.requests, [probe, path])
})

test("unused replication target deletion sends one bodyless conditional request without a fallback", async () => {
  const methods = ["GetBucketReplication", "DeleteReplicationTarget"]
  const offer = { name: "apiCapabilities", apiVersion: "v5", methods }
  const bucket = "photos"
  const arn = "arn:rustfs:replication::remote:archive"
  const path = `${origin}/rustfs/admin/v5/buckets/${bucket}/replication`
  const etag = `"${"a".repeat(64)}"`
  const snapshot = {
    name: `buckets/${bucket}/replication`,
    rules: { state: "NOT_CONFIGURED", etag },
    targets: { state: "AVAILABLE" },
    capabilities: { state: "PERMISSION_DENIED" },
    targetChoices: [
      {
        name: `buckets/${bucket}/replicationTargets/${arn}`,
        arn,
        source: { provider: "S3", bucket: "archive" },
        etag,
      },
    ],
  }
  const { client, requests, options } = fixture(
    [Response.json(offer), Response.json(snapshot), Response.json({}, { status: 409 })],
    "auto",
    baseUrl,
    methods.join(","),
  )
  const read = await client.getBucketReplicationSnapshot(bucket, new AbortController().signal)
  assert.ok(read?.deleteTarget)
  assert.equal(read.targets[0]?.etag, etag)
  await assert.rejects(read.deleteTarget(arn, etag), { status: 409 })
  assert.deepEqual(requests, [
    probe,
    path,
    `${path}Targets/${encodeURIComponent(arn)}?etag=${encodeURIComponent(etag)}`,
  ])
  assert.equal(options[2]?.method, "DELETE")
  assert.equal(options[2]?.body, undefined)

  const disabled = fixture(
    [Response.json({ ...offer, methods: methods.slice(0, 1) }), Response.json(snapshot)],
    "auto",
    baseUrl,
    methods.join(","),
  )
  assert.equal(
    (await disabled.client.getBucketReplicationSnapshot(bucket, new AbortController().signal))?.deleteTarget,
    undefined,
  )
  assert.deepEqual(disabled.requests, [probe, path])
})

test("management migration status reads once and preserves an authorization failure", async () => {
  const method = "GetBucketMigrationStatus"
  const offer = {
    name: "apiCapabilities",
    apiVersion: "v5",
    methods: [method],
    supportedViews: [{ method, views: ["BASIC", "MANAGEMENT"] }],
  }
  const path = `${origin}/rustfs/admin/v5/buckets/photos/migrationStatus?view=MANAGEMENT`
  const snapshot = { name: "buckets/photos/migrationStatus", configured: false }
  const { client, requests } = fixture(
    [
      Response.json(offer),
      Response.json(snapshot),
      Response.json({ error: { code: 403, status: "PERMISSION_DENIED" } }, { status: 403 }),
    ],
    "auto",
    baseUrl,
    method,
  )
  assert.deepEqual(await client.getBucketMigrationStatus("photos", "MANAGEMENT"), snapshot)
  await assert.rejects(client.getBucketMigrationStatus("photos", "MANAGEMENT"), { status: 403 })
  assert.deepEqual(requests, [probe, path, path])
})

test("management migration falls back before the business request when the view is unavailable", async () => {
  const method = "GetBucketMigrationStatus"
  const offer = {
    name: "apiCapabilities",
    apiVersion: "v5",
    methods: [method],
    supportedViews: [{ method, views: ["BASIC"] }],
  }
  const { client, requests } = fixture([Response.json(offer)], "auto", baseUrl, method)
  assert.equal(await client.getBucketMigrationStatus("photos", "MANAGEMENT"), undefined)
  assert.deepEqual(requests, [probe])
})

const migrationActions = ["UpdateBucketMigration", "ResetBucketMigration", "GetBucketBackfill", "StartBucketBackfill"]
const migrationOffer = { name: "apiCapabilities", apiVersion: "v5", methods: migrationActions }
const migrationRevision = {
  bucket: "photos",
  bucketIncarnationId: "1486894a-99ed-40dd-91a6-965e28de70e2",
  configEtag: '"config"',
  statusEtag: '"status"',
}
const migrationInput = buildOnDemandMigrationConfig({
  ...createOnDemandMigrationFormValues(),
  provider: "rustfs",
  endpoint: "https://origin.example.test:9000",
  bucket: "archive",
  pathStyle: "path",
  localPrefix: "影像/+&/",
  sourcePrefix: "copy/%2F/",
  accessKey: "input",
  secretKey: "write-only",
  sessionToken: "token",
})

test("migration probes omit the ID, then save and reset with the displayed configuration revision", async () => {
  const accepted = {
    name: "buckets/photos/migration",
    bucketIncarnationId: migrationRevision.bucketIncarnationId,
    configured: true,
    enabled: true,
    credentialsConfigured: true,
    etag: '"saved"',
  }
  const { client, requests, options } = fixture(
    [
      Response.json(migrationOffer),
      Response.json({ ...accepted, etag: migrationRevision.configEtag }),
      Response.json(accepted),
      Response.json({}),
    ],
    "auto",
    baseUrl,
    migrationActions.join(","),
  )
  await client.updateBucketMigration("photos", migrationInput, true, migrationRevision)
  await client.updateBucketMigration("photos", migrationInput, false, migrationRevision)
  await client.resetBucketMigration("photos", migrationRevision)
  assert.deepEqual(
    options.slice(1).map((o) => o?.method),
    ["PATCH", "PATCH", "POST"],
  )
  const [preview, saved, reset] = requests.slice(1).map((url) => new URL(url))
  assert.equal(preview.pathname, "/proxy/rustfs/admin/v5/buckets/photos/migration")
  assert.equal(preview.searchParams.get("updateMask"), "enabled,source,credentials,filter,policy")
  assert.equal(preview.searchParams.get("validateOnly"), "true")
  assert.equal(preview.searchParams.has("requestId"), false)
  assert.equal(saved.searchParams.has("validateOnly"), false)
  assert.match(saved.searchParams.get("requestId") ?? "", /^[a-f0-9-]{36}$/)
  const body = JSON.parse(String(options[1]?.body))
  assert.deepEqual(body, JSON.parse(String(options[2]?.body)))
  assert.equal(body.name, "buckets/photos/migration")
  assert.equal(body.etag, '"config"')
  assert.equal(body.source.provider, "RUSTFS")
  assert.equal(body.source.pathStyle, "PATH")
  assert.equal(body.source.credentials, undefined)
  assert.deepEqual(body.credentials, { accessKey: "input", secretKey: "write-only", sessionToken: "token" })
  assert.deepEqual(body.filter, migrationInput.filter)
  assert.deepEqual(body.policy, migrationInput.policy)
  assert.equal(reset.pathname, preview.pathname + ":reset")
  const clear = JSON.parse(String(options[3]?.body))
  assert.equal(clear.etag, '"config"')
  assert.notEqual(clear.requestId, saved.searchParams.get("requestId"))
})

test("migration changes reject mismatched receipts, missing credentials and stale previews", async () => {
  const accepted = {
    name: "buckets/photos/migration",
    bucketIncarnationId: migrationRevision.bucketIncarnationId,
    configured: true,
    enabled: true,
    credentialsConfigured: true,
    etag: migrationRevision.configEtag,
  }
  const mismatches = [
    { bucketIncarnationId: "replacement" },
    { name: "buckets/other/migration" },
    { credentialsConfigured: false },
    { enabled: false },
    { etag: '"new"' },
  ]
  const { client, requests } = fixture(
    [
      Response.json(migrationOffer),
      ...mismatches.map((value) => Response.json({ ...accepted, ...value })),
      Response.json(accepted),
    ],
    "auto",
    baseUrl,
    migrationActions.join(","),
  )
  for (let index = 0; index < mismatches.length; index++)
    await assert.rejects(
      client.updateBucketMigration("photos", migrationInput, true, migrationRevision),
      /migration configuration/,
    )
  await assert.rejects(client.resetBucketMigration("photos", migrationRevision), /reset response/)
  assert.equal(requests.length, 1 + mismatches.length + 1)
})

test("migration actions only fall back before dispatch and never repeat an uncertain write", async () => {
  const methods = migrationActions.join(",")
  for (const [f, count] of [
    [fixture([Response.json({ ...migrationOffer, methods: [] })], "auto", baseUrl, methods), 1],
    [fixture([], "legacy", baseUrl, methods), 0],
  ] as const) {
    assert.equal(await f.client.updateBucketMigration("photos", migrationInput, false, migrationRevision), undefined)
    assert.equal(await f.client.resetBucketMigration("photos", migrationRevision), undefined)
    assert.equal(await f.client.getBucketBackfill("photos", "run", migrationRevision.bucketIncarnationId), undefined)
    assert.equal(
      await f.client.startBucketBackfill("photos", { dry_run: true, skip_existing: "always" }, migrationRevision),
      undefined,
    )
    assert.equal(f.requests.length, count)
  }
  const queue: Array<Response | Promise<Response>> = [Response.json(migrationOffer)]
  const f = fixture(queue, "auto", baseUrl, methods)
  await assert.rejects(f.client.updateBucketMigration("copied", migrationInput, false, migrationRevision))
  await assert.rejects(f.client.resetBucketMigration("photos", { ...migrationRevision, configEtag: undefined }))
  assert.deepEqual(f.requests, [probe])
  queue.push(
    new Response(null, { status: 409 }),
    new Response(null, { status: 403 }),
    new Response(null, { status: 500 }),
  )
  await assert.rejects(f.client.updateBucketMigration("photos", migrationInput, false, migrationRevision), {
    status: 409,
  })
  await assert.rejects(f.client.resetBucketMigration("photos", migrationRevision), { status: 403 })
  await assert.rejects(
    f.client.startBucketBackfill("photos", { skip_existing: "always", dry_run: false }, migrationRevision),
    { status: 500 },
  )
  queue.push(Promise.reject(new TypeError("connection lost")))
  await assert.rejects(
    f.client.updateBucketMigration("photos", migrationInput, false, migrationRevision),
    /connection lost/,
  )
  assert.deepEqual(
    f.options.slice(1).map((o) => o?.method),
    ["PATCH", "POST", "POST", "PATCH"],
  )
})

test("migration backfill binds start to the status revision and every progress read to the same bucket and run", async () => {
  const runId = "75a6a76d-49a5-4876-b382-96ecc6be7996"
  const path = origin + "/rustfs/admin/v5/buckets/photos/backfill"
  const current = {
    name: "buckets/photos/backfill",
    bucketIncarnationId: migrationRevision.bucketIncarnationId,
    job: {
      runId,
      state: "running",
      dryRun: true,
      prefix: "影像/+&%2F/",
      listed: "5",
      enqueued: "0",
      pulled: "0",
      skippedExisting: "0",
      failed: "0",
      bytes: "0",
      startedAt: "2026-12-23T00:00:00Z",
      updatedAt: "2026-12-23T00:00:01Z",
      lastError: null,
    },
  }
  const ack = Promise.withResolvers<Response>()
  const queue: Array<Response | Promise<Response>> = [
    Response.json(migrationOffer),
    ack.promise,
    Response.json(current),
    Response.json({ ...current, bucketIncarnationId: "replacement" }),
    Response.json({ ...current, job: { ...current.job, runId: "other" } }),
    Response.json({ ...current, job: { ...current.job, state: "invented" } }),
    Response.json({ ...current, job: { ...current.job, listed: "001" } }),
    new Response(null, { status: 404 }),
  ]
  const { client, requests, options } = fixture(queue, "auto", baseUrl, migrationActions.join(","))
  const start = client.startBucketBackfill(
    "photos",
    { skip_existing: "etag_or_size", prefix: current.job.prefix, dry_run: true },
    migrationRevision,
  )
  await new Promise((resolve) => setImmediate(resolve))
  const input = JSON.parse(String(options[1]?.body))
  assert.deepEqual(input, {
    etag: '"status"',
    prefix: current.job.prefix,
    dryRun: true,
    skipExisting: false,
    requestId: input.requestId,
  })
  assert.match(input.requestId, /^[a-f0-9-]{36}$/)
  const receipt = {
    name: "operations/start-bucket-backfill-" + input.requestId,
    done: false,
    metadata: { state: "RUNNING", runId, target: current.name },
  }
  ack.resolve(Response.json(receipt, { status: 202 }))
  assert.equal(await start, runId)
  const poll = () => client.getBucketBackfill("photos", runId, migrationRevision.bucketIncarnationId)
  assert.equal((await poll())?.listed, 5)
  for (let i = 0; i < 4; i++) await assert.rejects(poll(), /migration/)
  await assert.rejects(poll(), { status: 404 })
  assert.deepEqual(requests, [probe, path + ":start", ...Array(6).fill(path)])
  queue.push(Response.json(receipt, { status: 202 }))
  await assert.rejects(client.startBucketBackfill("photos", { dry_run: false }, migrationRevision), /operation/)
  assert.equal(JSON.parse(String(options.at(-1)?.body)).skipExisting, true)
  for (const [state, jobState, success] of [
    ["SUCCEEDED", "completed", true],
    ["PARTIAL", "completed_with_failures", true],
    ["SUCCEEDED", "failed", false],
    ["RUNNING", "running", false],
  ] as const) {
    const waiter = Promise.withResolvers<Response>()
    queue.push(waiter.promise)
    const next = client.startBucketBackfill("photos", { dry_run: true }, migrationRevision)
    await new Promise((resolve) => setImmediate(resolve))
    const id = JSON.parse(String(options.at(-1)?.body)).requestId
    waiter.resolve(
      Response.json(
        {
          ...receipt,
          name: "operations/start-bucket-backfill-" + id,
          done: true,
          metadata: { ...receipt.metadata, state },
          response: { ...current, job: { ...current.job, state: jobState } },
        },
        { status: 202 },
      ),
    )
    if (success) assert.equal(await next, runId)
    else await assert.rejects(next, /migration backfill result/)
  }
})

test("backfill cancellation binds one run and preserves conflicts and permission errors", async () => {
  const method = "CancelBucketBackfill"
  const offer = { name: "apiCapabilities", apiVersion: "v5", methods: [method] }
  const path = `${origin}/rustfs/admin/v5/buckets/photos/backfill:cancel`
  const runId = "75a6a76d-49a5-4876-b382-96ecc6be7996"
  const response = {
    name: "buckets/photos/backfill",
    bucketIncarnationId: "1486894a-99ed-40dd-91a6-965e28de70e2",
    job: {
      runId,
      state: "cancelled",
      prefix: null,
      dryRun: true,
      listed: "3",
      enqueued: "0",
      pulled: "0",
      skippedExisting: "0",
      failed: "0",
      bytes: "0",
      lastError: null,
      startedAt: "2026-12-23T00:00:00Z",
      updatedAt: "2026-12-23T00:00:01Z",
    },
  }
  const { client, requests, options } = fixture(
    [
      Response.json(offer),
      Response.json(response),
      Response.json({ ...response, job: { ...response.job, runId: response.bucketIncarnationId } }),
      Response.json({ error: { code: 409, status: "ABORTED" } }, { status: 409 }),
      Response.json({ error: { code: 403, status: "PERMISSION_DENIED" } }, { status: 403 }),
    ],
    "auto",
    baseUrl,
    method,
  )
  assert.equal(await client.supportsBucketBackfillCancellation(), true)
  assert.deepEqual(requests, [probe])
  assert.equal((await client.cancelBucketBackfill("photos", runId))?.state, "cancelled")
  await assert.rejects(client.cancelBucketBackfill("photos", runId), /binding/)
  await assert.rejects(client.cancelBucketBackfill("photos", runId), { status: 409 })
  await assert.rejects(client.cancelBucketBackfill("photos", runId), { status: 403 })
  assert.deepEqual(requests, [probe, path, path, path, path])
  assert.equal(options[1]?.method, "POST")
  assert.deepEqual(JSON.parse(String(options[1]?.body)), { runId })

  const disabled = fixture([Response.json({ ...offer, methods: [] })], "auto", baseUrl, method)
  assert.equal(await disabled.client.supportsBucketBackfillCancellation(), false)
  assert.equal(await disabled.client.cancelBucketBackfill("photos", runId), undefined)
  assert.deepEqual(disabled.requests, [probe])
})

test("legacy and disabled backfill cancellation never target a bucket without a run ID", async () => {
  const runId = "75a6a76d-49a5-4876-b382-96ecc6be7996"
  const offer = { name: "apiCapabilities", apiVersion: "v5", methods: ["GetBucketBackfill", "CancelBucketBackfill"] }
  const legacy = fixture([], "legacy", baseUrl, offer.methods.join(","))
  const disabled = fixture([Response.json(offer)], "auto", baseUrl, "GetBucketBackfill")
  for (const { client } of [legacy, disabled]) {
    assert.equal(await client.supportsBucketBackfillCancellation(), false)
    assert.equal(await client.cancelBucketBackfill("photos", runId), undefined)
  }
  assert.deepEqual(legacy.requests, [])
  assert.deepEqual(disabled.requests, [probe])
  const denied = fixture([new Response(null, { status: 403 })], "auto", baseUrl, "CancelBucketBackfill")
  await assert.rejects(denied.client.supportsBucketBackfillCancellation(), { status: 403 })
  assert.deepEqual(denied.requests, [probe])
})

test("replication save accepts a 202 receipt and reads its signed operation separately", async () => {
  const requestId = "c8fe7ab0-27a0-4ff4-95be-2d99bd6422a4"
  const name = `operations/save-replication-rule-${requestId}`
  const arn = "arn:rustfs:replication::site:archive"
  const input = {
    intent: "CREATE" as const,
    requestId,
    etag: '"replication-revision"',
    rule: { status: "Enabled" as const },
    destination: { target: `buckets/photos/replicationTargets/${arn}` },
  }
  const methods = ["GetOperation", "SaveBucketReplicationRule"]
  const offer = { ...capabilities, methods }
  const pending = {
    name,
    done: false,
    metadata: {
      target: "buckets/photos/replication",
      state: "PENDING",
      createTime: "2026-12-24T00:00:00Z",
      resultsAvailable: false,
      cancelable: false,
    },
  }
  const terminal = {
    ...pending,
    done: true,
    metadata: { ...pending.metadata, state: "SUCCEEDED" },
    response: {
      state: "SUCCEEDED",
      ruleId: "rule-id",
      targetArn: arn,
      steps: [{ step: "SAVE_RULE", state: "SUCCEEDED" }],
    },
  }
  const savePath = `${origin}/rustfs/admin/v5/buckets/photos/replication:saveRule`
  const operationPath = `${origin}/rustfs/admin/v5/${name}`
  const { client, requests, options } = fixture(
    [
      Response.json(offer),
      Response.json(pending, { status: 202 }),
      Response.json(terminal),
      Response.json({ ...terminal, name: `${name}a` }),
      Response.json(pending),
      Response.json({ error: { code: 409, status: "ABORTED" } }, { status: 409 }),
    ],
    "auto",
    baseUrl,
    methods.join(","),
  )
  assert.deepEqual(await client.saveBucketReplicationRule("photos", input), pending)
  assert.deepEqual(await client.getOperation(name), terminal)
  await assert.rejects(client.getOperation(name), /operation binding/)
  await assert.rejects(client.getOperation(`${name}\/results`), /operation name/)
  await assert.rejects(client.saveBucketReplicationRule("photos", input), /Expected an Admin API JSON response/)
  await assert.rejects(client.saveBucketReplicationRule("photos", input), { status: 409 })
  assert.deepEqual(requests, [probe, savePath, operationPath, operationPath, savePath, savePath])
  assert.equal(options[1]?.method, "POST")
  assert.deepEqual(JSON.parse(String(options[1]?.body)), input)
  assert.equal(options[2]?.method, "GET")
  assert.equal(options[2]?.body, undefined)

  for (const [configured, advertised] of [
    [methods, ["SaveBucketReplicationRule"]],
    [["SaveBucketReplicationRule"], methods],
  ]) {
    const { client, requests } = fixture(
      [Response.json({ ...offer, methods: advertised })],
      "auto",
      baseUrl,
      configured.join(","),
    )
    assert.equal(await client.saveBucketReplicationRule("photos", input), undefined)
    assert.deepEqual(requests, [probe])
  }
})

test("replication form retries the same revision and request before reading its terminal receipt", async () => {
  const bucket = "photos"
  const arn = "arn:rustfs:replication::site:archive"
  const path = `${origin}/rustfs/admin/v5/buckets/${bucket}/replication`
  const etag = '"replication-revision"'
  const draft = {
    intent: "UPDATE" as const,
    ruleId: "current-rule",
    rule: replicationRuleInput({
      ID: "current-rule",
      Status: "Disabled",
      Filter: { And: { Prefix: "images/", Tags: [{ Key: "share", Value: "yes" }] } },
      DeleteReplication: { Status: "Enabled" },
    }),
    destination: { target: `buckets/${bucket}/replicationTargets/${arn}` },
  }
  const attempt = replicationSaveAttempt(draft)
  const retry = replicationSaveAttempt(draft, attempt)
  assert.equal(retry.id, attempt.id)
  assert.notEqual(replicationSaveAttempt({ ...draft, ruleId: "other-rule" }, attempt).id, attempt.id)

  const name = `operations/save-replication-rule-${attempt.id}`
  const pending = {
    name,
    done: false,
    metadata: { target: `buckets/${bucket}/replication`, state: "PENDING", resultsAvailable: false, cancelable: false },
  }
  const methods = ["GetBucketReplication", "GetOperation", "SaveBucketReplicationRule"]
  const { client, requests, options } = fixture(
    [
      Response.json({ ...capabilities, methods }),
      Response.json({
        name: `buckets/${bucket}/replication`,
        rules: { state: "NOT_CONFIGURED", etag },
        targets: { state: "PERMISSION_DENIED" },
        capabilities: { state: "PERMISSION_DENIED" },
      }),
      new Response(null, { status: 503 }),
      Response.json(pending, { status: 202 }),
      Response.json({
        ...pending,
        done: true,
        metadata: { ...pending.metadata, state: "PARTIAL" },
        response: {
          state: "PARTIAL",
          ruleId: draft.ruleId,
          targetArn: arn,
          steps: [{ step: "SAVE_RULE", state: "SUCCEEDED" }],
        },
      }),
    ],
    "auto",
    baseUrl,
    methods.join(","),
  )
  const snapshot = await client.getBucketReplicationSnapshot(bucket, new AbortController().signal)
  assert.ok(snapshot?.saveRule)
  await assert.rejects(snapshot.saveRule(draft, attempt.id), { status: 503 })
  assert.equal(await snapshot.saveRule(draft, retry.id), "PARTIAL")
  assert.deepEqual(requests, [probe, path, path + ":saveRule", path + ":saveRule", `${origin}/rustfs/admin/v5/${name}`])
  assert.equal(options[2]?.body, options[3]?.body)
  const request = JSON.parse(String(options[3]?.body))
  assert.equal(request.etag, etag)
  assert.deepEqual(request.rule.filter.and, { prefix: "images/", tags: [{ key: "share", value: "yes" }] })
  assert.equal(request.rule.deleteReplication.status, "Enabled")
})

test("replication forms choose legacy before reading rules when either save method is rolled back", async () => {
  const methods = ["GetBucketReplication", "SaveBucketReplicationRule", "GetOperation"]
  for (const disabled of methods.slice(1)) {
    const { client, requests } = fixture(
      [Response.json({ ...capabilities, methods: methods.filter((method) => method !== disabled) })],
      "auto",
      baseUrl,
      methods.join(","),
    )
    assert.equal(await client.getBucketReplicationSnapshot("photos", new AbortController().signal), undefined)
    assert.deepEqual(requests, [probe])
  }
})

const navigationOffer = {
  ...quotaEditCapabilities,
  methods: [...quotaEditCapabilities.methods, "GetBucketSettings"],
  features: ["BUCKET_SETTINGS_NAVIGATION"],
}
const navigationMethods = "GetBucketSettings," + quotaEditMethods
const deniedSections = Object.fromEntries(
  ["policy", "encryption", "cors", "tags", "versioning", "objectLock", "quota"].map((key) => [
    key,
    { state: "PERMISSION_DENIED" },
  ]),
)
const writerSettings = {
  name: "buckets/photos/settings",
  sections: deniedSections,
  allowedActions: ["admin:SetBucketQuota"],
  navigation: [],
}
test("the named bucket route requests only the negotiated navigation view, including quota-only access", async () => {
  const { client, requests, options } = fixture(
    [Response.json(navigationOffer), Response.json(writerSettings)],
    "auto",
    baseUrl,
    navigationMethods,
  )
  const result = await client.getBucketSettings("photos", "navigation")
  assert.ok(result?.view === "all")
  assert.deepEqual(result.navigation, [])
  assert.deepEqual(result.allowedActions, ["admin:SetBucketQuota"])
  assert.equal(result.quota.status, "rejected")
  assert.equal(result.versioningEtag, undefined)
  assert.deepEqual(requests, [probe, tagSettingsUrl + "?view=NAVIGATION"])
  assert.equal(options[1]?.method, "GET")
  assert.equal(options[1]?.aws?.signAllQueryValues, true)
})

test("no feature or disabled settings reader leaves the legacy route guard in charge without probing a bucket", async () => {
  for (const [methods, offer] of [
    [navigationMethods, { ...navigationOffer, features: [] }],
    [quotaEditMethods, navigationOffer],
    [navigationMethods, quotaEditCapabilities],
  ] as const) {
    const { client, requests } = fixture([Response.json(offer)], "auto", baseUrl, methods)
    assert.equal(await client.getBucketSettings("photos", "navigation"), undefined)
    assert.deepEqual(requests, [probe])
  }
  const { client, requests } = fixture([], "legacy")
  assert.equal(await client.getBucketSettings("photos", "navigation"), undefined)
  assert.deepEqual(requests, [])
})

test("a confirmed navigation read cannot retry, grant disabled quota edits or accept malformed controls", async () => {
  for (const [methods, reply] of [
    [navigationMethods, new Response(null, { status: 403 })],
    [navigationMethods, new Response(null, { status: 503 })],
    ["GetBucketSettings", Response.json(writerSettings)],
    [navigationMethods, Response.json({ ...writerSettings, allowedActions: [] })],
    [navigationMethods, Response.json({ ...writerSettings, navigation: undefined })],
    [navigationMethods, Response.json({ ...writerSettings, navigation: "OBJECTS" })],
    [navigationMethods, Response.json({ ...writerSettings, sections: {} })],
    [navigationMethods, Response.json({ ...writerSettings, name: "buckets/other/settings" })],
  ] as const) {
    const { client, requests } = fixture([Response.json(navigationOffer), reply], "auto", baseUrl, methods)
    await assert.rejects(client.getBucketSettings("photos", "navigation"))
    assert.deepEqual(requests, [probe, tagSettingsUrl + "?view=NAVIGATION"])
  }
})

test("the object reader requires the distributed list feature before dispatch and on the next page", async (t) => {
  const old = { ...listingCapabilities, features: ["ZIP_PREFIX_SELECTION"] }
  const legacy = fixture([Response.json(old)])
  assert.equal(await legacy.client.selectObjectEntries(), undefined)
  assert.deepEqual(legacy.requests, [probe])
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const current = fixture([Response.json(listingCapabilities), Response.json(old)])
  const read = await current.client.selectObjectEntries()
  assert.ok(read)
  now += 61000
  await assert.rejects(read({ ...directory, pageToken: "next", deletedView: "ONLY" }), /capability changed/)
  assert.deepEqual(current.requests, [probe, probe])
})

test("exact ZIP entries preserve their version and no selection is submitted after media support is revoked", async (t) => {
  t.mock.method(crypto, "randomUUID", () => zipId)
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const f = fixture(
    [
      Response.json(zipOffer),
      Response.json(zipTicket),
      Response.json({ ...zipOffer, features: ["OBJECT_MANAGEMENT_V2/CreateObjectZipDownload"] }),
    ],
    "auto",
    baseUrl,
    "CreateObjectZipDownload,ReadObjectDownload",
  )
  const create = await f.client.getObjectZipDownload(false)
  assert.ok(create)
  await assert.rejects(create(zipSelection), /selection changed/)
  await create({ ...zipSelection, rows: [zipSelection.rows[0]] })
  assert.deepEqual(JSON.parse(String(f.options[1]?.body)).objects, [
    { object: zipSelection.rows[0].Key, versionId: "null" },
  ])
  now += 61000
  assert.equal(await f.client.getObjectZipDownload(), undefined)
  await assert.rejects(create({ ...zipSelection, rows: [zipSelection.rows[0]] }), /capability changed/)
  assert.equal(f.requests.length, 3)
  assert.equal(f.requests[2], probe)
})

test("a server without candidate paging still returns its initial rules but no continuation actions", async () => {
  const methods = ["GetBucketReplication", "ListReplicationTargets"]
  const disabled = { features: ["SITE_DRIFT_PAGING"] }
  const f = fixture(
    [
      Response.json({ ...subscriptionCapabilities, ...disabled }),
      Response.json({ ...subscriptions, nextTargetPageToken: "next" }),
    ],
    "auto",
    baseUrl,
    subscriptionMethods,
  )
  const subscriptionsPage = await f.client.getBucketNotifications("photos")
  assert.equal(subscriptionsPage?.rules.data?.length, 3)
  assert.equal(subscriptionsPage?.nextTargets, undefined)
  const g = fixture(
    [Response.json({ ...lifecycleOffer, ...disabled }), Response.json(lifecycleResponse)],
    "auto",
    baseUrl,
    lifecycleOffer.methods.join(","),
  )
  const lifecycle = await g.client.getBucketLifecycle("photos")
  assert.ok(lifecycle)
  assert.equal(lifecycle.nextTiers, undefined)
  const h = fixture(
    [
      Response.json({ ...capabilities, ...disabled, methods }),
      Response.json({
        name: "buckets/photos/replication",
        rules: { state: "NOT_CONFIGURED", etag: '"r"' },
        targets: { state: "AVAILABLE" },
        capabilities: { state: "PERMISSION_DENIED" },
        targetChoices: [],
        nextTargetPageToken: "next",
      }),
    ],
    "auto",
    baseUrl,
    methods.join(","),
  )
  const replication = await h.client.getBucketReplicationSnapshot("photos", new AbortController().signal)
  assert.ok(replication)
  assert.equal(replication.nextTargets, undefined)
  for (const item of [f, g, h]) assert.equal(item.requests.length, 2)
})

test("a candidate cursor is not sent after its parent method or feature is withdrawn", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  for (const update of [{ features: [] }, { methods: ["ListTiers"] }]) {
    const f = fixture(
      [
        Response.json(lifecycleOffer),
        Response.json(lifecycleResponse),
        Response.json({ ...lifecycleOffer, ...update }),
      ],
      "auto",
      baseUrl,
      lifecycleOffer.methods.join(","),
    )
    const result = await f.client.getBucketLifecycle("photos")
    assert.ok(result?.nextTiers)
    now += 61000
    await assert.rejects(result.nextTiers(result.nextTierPageToken!), /capability changed/)
    assert.deepEqual(f.requests, [probe, directoryBase + "buckets/photos/lifecycle", probe])
  }
})

test("the existing site health summary remains readable without a drift paging contract", async (t) => {
  const old = { ...siteOffer, features: [] }
  const initial = fixture([Response.json(old), Response.json(siteOverview)], "auto", baseUrl, siteMethods)
  const overview = await initial.client.getSiteOverview()
  assert.ok(overview?.health)
  assert.equal(overview.details, undefined)
  assert.deepEqual(initial.requests, [probe, sitePath + "?view=HEALTH"])
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const f = fixture(
    [Response.json(siteOffer), Response.json(siteOverview), Response.json(old)],
    "auto",
    baseUrl,
    siteMethods,
  )
  const live = await f.client.getSiteOverview()
  assert.ok(live?.details)
  now += 61000
  await assert.rejects(live.details({ site: "east" }), /capability changed/)
  assert.deepEqual(f.requests, [probe, sitePath + "?view=HEALTH", probe])
})

test("replication target patches require shared target confirmation support even when the rule writer remains available", async (t) => {
  const methods = ["GetBucketReplication", "GetOperation", "SaveBucketReplicationRule"]
  const old = { ...capabilities, methods }
  const current = { ...old, features: ["SHARED_TARGET_CONFIRMATION"] }
  const read = {
    name: "buckets/photos/replication",
    rules: { state: "NOT_CONFIGURED", etag: '"rules"' },
    targets: { state: "PERMISSION_DENIED" },
    capabilities: { state: "PERMISSION_DENIED" },
  }
  const patch = {
    intent: "UPDATE" as const,
    ruleId: "archive",
    rule: { status: "Enabled" as const },
    destination: {
      target: "buckets/photos/replicationTargets/archive",
      targetEtag: '"revision"',
      targetPatch: { options: { adminEndpoint: "" } },
      confirmSharedChange: true,
    },
  }
  const f = fixture([Response.json(old), Response.json(read)], "auto", baseUrl, methods.join(","))
  const original = await f.client.getBucketReplicationSnapshot("photos", new AbortController().signal)
  assert.ok(original?.saveRule)
  assert.equal(original.canUpdateTarget, false)
  await assert.rejects(original.saveRule(patch, zipId), /capability changed/)
  assert.equal(f.requests.length, 2)
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const g = fixture(
    [Response.json(current), Response.json(read), new Response(null, { status: 409 }), Response.json(old)],
    "auto",
    baseUrl,
    methods.join(","),
  )
  const snapshot = await g.client.getBucketReplicationSnapshot("photos", new AbortController().signal)
  assert.ok(snapshot?.saveRule && snapshot.canUpdateTarget)
  await assert.rejects(snapshot.saveRule(patch, zipId), { status: 409 })
  assert.deepEqual(JSON.parse(String(g.options[2]?.body)).destination, patch.destination)
  now += 61000
  await assert.rejects(snapshot.saveRule(patch, zipId), /capability changed/)
  assert.deepEqual(g.requests, [
    probe,
    directoryBase + "buckets/photos/replication",
    directoryBase + "buckets/photos/replication:saveRule",
    probe,
  ])
})

const batchEtag = '"' + "d".repeat(64) + '"'
const usersToDelete = ["anna", "andy"].map((id) => ({ name: "users/" + id, etag: batchEtag }))
const failure = { code: 7, message: "Permission denied.", details: [] }

function iamFixture(method: string, ...replies: Response[]) {
  const methods = [method, "GetOperation"]
  return fixture([Response.json({ ...capabilities, methods }), ...replies], "auto", baseUrl, methods.join(","))
}

test("IAM batch lookup recovers the scoped request after a lost response and maps only terminal failures", async () => {
  const responses = [new Response(null, { status: 503 }), Response.json({})]
  const later = [Promise.withResolvers<Response>(), Promise.withResolvers<Response>()]
  const { client, options, requests } = fixture(
    [
      Response.json({ ...capabilities, methods: ["BatchDeleteUsers", "GetOperation"] }),
      ...responses,
      ...later.map((p) => p.promise),
    ],
    "auto",
    baseUrl,
    "BatchDeleteUsers,GetOperation",
  )
  const selection = structuredClone(usersToDelete)
  const submit = await client.prepareIamBatch("BatchDeleteUsers", selection)
  assert.ok(submit)
  selection.reverse()
  const receipt = await submit()
  const body = JSON.parse(String(options[1]?.body))
  assert.deepEqual(body.requests, usersToDelete)
  assert.equal(receipt.name, "operations/batch-delete-users-" + body.requestId)
  await assert.rejects(submit)
  await assert.rejects(receipt.check)
  const metadata = { ...pendingBatch.metadata, target: "users", totalCount: 2, succeededCount: 1 }
  later[0].resolve(Response.json({ name: receipt.name, done: false, metadata }))
  assert.deepEqual(await receipt.check(), { done: false })
  later[1].resolve(
    Response.json({
      name: receipt.name,
      done: true,
      response: {},
      metadata: { ...metadata, state: "PARTIAL", resultsAvailable: true, failedRequests: { "0": failure } },
    }),
  )
  assert.deepEqual(await receipt.check(), { done: true, failedIndices: [0], unconfirmed: false })
  assert.deepEqual(requests, [
    probe,
    directoryBase + "users:batchDelete",
    ...Array(3).fill(directoryBase + receipt.name),
  ])
  assert.deepEqual(
    options.map((r) => r?.method),
    ["GET", "POST", "GET", "GET", "GET"],
  )
})

test("IAM batches require discovery, the original revisions and unique targets before sending", async () => {
  const only = ["BatchDeleteUsers"]
  const unsupported = fixture([Response.json({ ...capabilities, methods: only })], "auto", baseUrl, only.join(","))
  assert.equal(await unsupported.client.prepareIamBatch("BatchDeleteUsers", usersToDelete), undefined)
  assert.deepEqual(unsupported.requests, [probe])
  const { client, requests } = iamFixture("BatchDeleteUsers", new Response(null, { status: 403 }))
  for (const invalid of [
    [],
    [usersToDelete[0], usersToDelete[0]],
    [{ name: "users/me", etag: "" }],
    [{ name: "serviceAccounts/anna", etag: batchEtag }],
    Array.from({ length: 101 }, (_, i) => ({ name: "users/u" + i, etag: batchEtag })),
  ]) {
    await assert.rejects(client.prepareIamBatch("BatchDeleteUsers", invalid))
  }
  const submit = await client.prepareIamBatch("BatchDeleteUsers", usersToDelete)
  assert.ok(submit)
  await assert.rejects(submit, { status: 403 })
  await assert.rejects(submit)
  assert.deepEqual(requests, [probe, directoryBase + "users:batchDelete"])
})

test("a single group binding replacement verifies the principal, policies and resulting revision", async () => {
  const input = { principal: "groups/team", policies: ["policies/B", "policies/A"], etag: batchEtag }
  const { client, requests, options } = iamFixture(
    "ReplacePolicyBindings",
    Response.json({ ...input, policies: [...input.policies].reverse() }),
    Response.json({ ...input, principal: "groups/other" }),
  )
  const submit = await client.preparePolicyReplacement(input)
  assert.ok(submit)
  await submit()
  await assert.rejects(submit)
  const next = await client.preparePolicyReplacement(input)
  assert.ok(next)
  await assert.rejects(next)
  const { requestId, ...body } = JSON.parse(String(options[1]?.body))
  assert.ok(requestId)
  assert.deepEqual(body, input)
  assert.deepEqual(requests, [probe, ...Array(2).fill(directoryBase + "policyBindings:replace")])
})

test("group deletion pins the empty list generation and never re-reads or retries a conflicting DELETE", async () => {
  const methods = ["GetGroup", "DeleteGroup"]
  const { client, options, requests } = fixture(
    [Response.json({ ...capabilities, methods }), new Response(null, { status: 409 })],
    "auto",
    baseUrl,
    methods.join(","),
  )
  const name = "group+%"
  const listed = { etag: batchEtag, memberCount: "0" }
  assert.equal((await client.prepareGroupDeletion(name, undefined, { ...listed, memberCount: "1" }))?.empty, false)
  await assert.rejects(client.prepareGroupDeletion(name, undefined, { ...listed, memberCount: "00" }))
  await assert.rejects(client.prepareGroupDeletion(name, undefined, { ...listed, etag: "invalid" }))
  const selection = await client.prepareGroupDeletion(name, undefined, listed)
  assert.ok(selection?.empty)
  await assert.rejects(selection.remove, { status: 409 })
  await assert.rejects(selection.remove)
  assert.equal(requests.length, 2)
  assert.equal(options[1]?.method, "DELETE")
  const url = new URL(requests[1])
  assert.equal(url.pathname, "/proxy/rustfs/admin/v5/groups/group%2B%25")
  assert.equal(url.searchParams.get("etag"), batchEtag)
  assert.ok(url.searchParams.get("requestId"))
})

test("group deletion can use the listed revision without inspecting membership", async () => {
  const methods = ["DeleteGroup"]
  const { client, options, requests } = fixture(
    [Response.json({ ...capabilities, methods }), new Response(null, { status: 412 }), Response.json({})],
    "auto",
    baseUrl,
    methods.join(","),
  )
  assert.equal(await client.prepareGroupDeletion("team"), undefined)
  await assert.rejects(client.prepareGroupDeletion("team", undefined, { etag: "invalid" }))
  const selection = await client.prepareGroupDeletion("team", undefined, { etag: batchEtag })
  assert.ok(selection && selection.empty === undefined)
  await assert.rejects(selection.remove, { status: 412 })
  await assert.rejects(selection.remove)
  const other = await client.prepareGroupDeletion("empty", undefined, { etag: batchEtag })
  assert.ok(other && other.empty === undefined)
  await other.remove()
  assert.deepEqual(
    options.map((request) => request?.method),
    ["GET", "DELETE", "DELETE"],
  )
  for (const url of requests.slice(1)) assert.equal(new URL(url).searchParams.get("etag"), batchEtag)
})

test("group deletion falls back to one authorized detail read only for older directory projections", async () => {
  const methods = ["GetGroup", "DeleteGroup"]
  const group = { name: "groups/team", members: [], memberCount: "0", policies: [], status: "ENABLED", etag: batchEtag }
  const { client, options, requests } = fixture(
    [
      Response.json({ ...capabilities, methods }),
      Response.json({ ...group, memberCount: "1", members: ["users/anna"] }),
      Response.json(group),
      Response.json({}),
    ],
    "auto",
    baseUrl,
    methods.join(","),
  )
  assert.deepEqual(await client.prepareGroupDeletion("team"), { empty: false })
  const selection = await client.prepareGroupDeletion("team")
  assert.ok(selection?.empty)
  await selection.remove()
  assert.deepEqual(
    options.map((r) => r?.method),
    ["GET", "GET", "GET", "DELETE"],
  )
  assert.equal(new URL(requests[3]).searchParams.get("etag"), batchEtag)
  assert.equal(await fixture([], "legacy").client.prepareGroupDeletion("team"), undefined)
})

test("IAM receipts reject a different operation, unknown item indices, and mismatched completion counts", async () => {
  const method = "BatchDeleteServiceAccounts"
  const replies = Array.from({ length: 6 }, () => Promise.withResolvers<Response>())
  const { client, requests } = fixture(
    [
      Response.json({ ...capabilities, methods: [method, "GetOperation"] }),
      new Response(null, { status: 503 }),
      ...replies.map((reply) => reply.promise),
    ],
    "auto",
    baseUrl,
    method + ",GetOperation",
  )
  const submit = await client.prepareIamBatch(method, [{ name: "serviceAccounts/key", etag: batchEtag }])
  assert.ok(submit)
  const operation = await submit()
  const metadata = {
    ...pendingBatch.metadata,
    target: "serviceAccounts",
    state: "FAILED",
    resultsAvailable: true,
    failedRequests: { "0": failure },
  }
  const done = { name: operation.name, done: true, error: failure, metadata }
  const wrong = [
    { ...done, name: batchName },
    { ...done, metadata: { ...metadata, target: "users" } },
    { ...done, metadata: { ...metadata, failedRequests: { "01": failure } } },
    { ...done, metadata: { ...metadata, failedRequests: { "1": failure } } },
    { ...done, metadata: { ...metadata, succeededCount: 1 } },
  ]
  for (const [i, item] of wrong.entries()) {
    replies[i].resolve(Response.json(item))
    await assert.rejects(operation.check)
  }
  replies[5].resolve(
    Response.json({ ...done, metadata: { ...metadata, failedRequests: { "0": { ...failure, code: 2 } } } }),
  )
  assert.deepEqual(await operation.check(), { done: true, failedIndices: [0], unconfirmed: true })
  assert.equal(requests[1], directoryBase + "serviceAccounts:batchDelete")
  assert.deepEqual(requests.slice(2), Array(6).fill(directoryBase + operation.name))
})

const poolWrites = [
  "StartRebalance",
  "GetOperation",
  "CancelOperation",
  "CreateDecommission",
  "CancelDecommission",
  "ClearDecommission",
]
const rebalanceName = "operations/rebalance-3d0c7604-ac7f-493f-ab9b-4a5c92c6176a"
const startedRun = {
  name: rebalanceName,
  done: false,
  metadata: {
    target: "rebalance",
    state: "RUNNING",
    pendingTerminalReload: false,
    pools: [],
    resultsAvailable: false,
    cancelable: true,
  },
}

async function movementFixture(replies: unknown[], methods = poolWrites, withPools = true) {
  const enabled = [...poolOffer.methods, ...methods]
  const f = fixture(
    [
      Response.json({ ...poolOffer, methods: enabled }),
      ...replies.map((r) => (r instanceof Response ? r : Response.json(r))),
    ],
    "auto",
    baseUrl,
    enabled.join(","),
  )
  const reads = await f.client.selectPoolReads?.(withPools ? "OPERATIONS" : undefined, true)
  assert.ok(reads)
  return { ...f, reads, signal: new AbortController().signal }
}

test("pool movement requires its whole method group and server offer", async () => {
  for (const omitted of poolWrites) {
    const { reads, requests } = await movementFixture(
      [],
      poolWrites.filter((op) => op !== omitted),
    )
    assert.equal(!!reads.rebalanceControls, omitted.includes("Decommission"))
    assert.equal(!!reads.decommissionControls, !omitted.includes("Decommission"))
    assert.deepEqual(requests, [probe])
  }
  const { reads } = await movementFixture([], poolWrites, false)
  assert.equal(reads.decommissionControls, undefined)
  assert.ok(reads.rebalanceControls)
})

test("rebalance tracks and cancels the original run only, including an inconclusive stop", async () => {
  const { reads, signal, requests, options } = await movementFixture(
    [
      startedRun,
      startedRun,
      new Response(null, { status: 503 }),
      { ...startedRun, name: rebalanceName.replace("3d0c", "4d0c") },
    ],
    poolWrites,
    false,
  )
  const control = reads.rebalanceControls!
  const name = await control.start(signal)
  assert.equal(name, rebalanceName)
  const active = await control.read(name, signal)
  assert.equal(active.operation, name)
  assert.equal(active.state, "RUNNING")
  await assert.rejects(control.cancel({ ...active, operation: undefined }, signal))
  await assert.rejects(control.cancel({ ...active, state: "STOPPING" }, signal))
  await assert.rejects(control.cancel(active, signal), { status: 503 })
  await assert.rejects(control.read(name, signal))
  assert.deepEqual(requests, [
    probe,
    poolBase + "/cluster:startRebalance",
    poolBase + "/" + name,
    poolBase + "/" + name + ":cancel",
    poolBase + "/" + name,
  ])
  assert.deepEqual(
    options.map((o) => o?.method),
    ["GET", "POST", "GET", "POST", "GET"],
  )
  assert.notEqual(JSON.parse(String(options[1]?.body)).requestId, JSON.parse(String(options[3]?.body)).requestId)
})

test("rebalance shows propagation from the same generation only", async () => {
  const stopping = {
    ...startedRun,
    metadata: { ...startedRun.metadata, state: "STOPPING", cancelable: false, pendingTerminalReload: true },
  }
  const view = { ...stopRecord, operation: rebalanceName }
  const { reads, signal } = await movementFixture([
    stopping,
    view,
    stopping,
    { ...view, operation: rebalanceName.replace("3d0c", "4d0c") },
  ])
  assert.deepEqual(await reads.rebalanceControls!.read(rebalanceName, signal), view)
  await assert.rejects(reads.rebalanceControls!.read(rebalanceName, signal))
})

test("decommission binds creation to the displayed inventory and control to each retirement generation", async (t) => {
  const second = { ...poolRow, name: "pools/" + "c".repeat(64) }
  const page = { ...filePage(idle), pools: [poolRow, second] }
  const withRecord = (record: typeof retirement) => ({ ...page, pools: [{ ...poolRow, decommission: record }, second] })
  const cancelled = { ...retirement, etag: '"cancelled"', progress: { ...retirement.progress, state: "CANCELLED" } }
  const { reads, signal, requests, options } = await movementFixture([
    page,
    retirement,
    withRecord(retirement),
    cancelled,
    withRecord(cancelled),
    {},
  ])
  const deadlines = t.mock.method(AbortSignal, "timeout")
  const controls = reads.decommissionControls!
  const list = () => reads.listPools!({ pageSize: 50 }, signal)
  const first = await list()
  await assert.rejects(
    controls.submit("create", { ...first, maintenance: { ...first.maintenance!, active: true } }, poolName, signal),
  )
  await assert.rejects(controls.submit("create", { ...first, pools: [first.pools[0]] }, poolName, signal))
  await controls.submit("create", first, poolName, signal)
  const running = await list()
  await assert.rejects(controls.submit("clear", running, poolName, signal))
  await controls.submit("cancel", running, poolName, signal)
  const final = await list()
  await assert.rejects(controls.submit("cancel", final, poolName, signal))
  await controls.submit("clear", final, poolName, signal)
  assert.deepEqual(
    deadlines.mock.calls.map(({ arguments: [ms] }) => ms),
    [10_000, 60_000, 10_000, 60_000, 10_000, 60_000],
  )
  assert.equal(requests.length, 7)
  const start = new URL(requests[2])
  assert.equal(start.pathname, "/proxy/rustfs/admin/v5/decommissions")
  assert.ok(start.searchParams.get("requestId"))
  assert.deepEqual(JSON.parse(String(options[2]?.body)), { pools: [poolName], etag: page.snapshotEtag })
  for (const [index, action, etag] of [
    [4, "cancel", retirement.etag],
    [6, "clear", cancelled.etag],
  ] as const) {
    assert.equal(requests[index], poolBase + "/" + retirement.name + ":" + action)
    const value = JSON.parse(String(options[index]?.body))
    assert.ok(value.requestId)
    assert.equal(value.etag, etag)
  }
})

test("default discovery uses native account, permissions, scanner and ZIP without a rollout list", async (t) => {
  t.mock.method(crypto, "randomUUID", () => zipId)
  const methods = [...accountCapabilities.methods, "GetScannerProgress", "CreateObjectZipDownload"]
  const f = fixture([
    Response.json({ ...accountCapabilities, methods, features: zipOffer.features }),
    Response.json(currentAccount),
    Response.json({ results: [{ id: "0", decision: "ALLOWED" }] }),
    Response.json({ enabled: true, state: "scanning", cycle: 7, objects: { scanned: 125 } }),
    Response.json(zipTicket),
  ])
  assert.equal((await f.client.getAccountSession!())?.profile.session_access_key, "alice")
  assert.equal(
    (await f.client.checkAccountPermissions!([{ id: "0", action: "admin:ServerInfo" }]))?.results[0].decision,
    "ALLOWED",
  )
  const progress = await f.client.getScannerProgress(f.session.signal)
  assert.equal(progress?.cycle, 7)
  assert.equal(progress?.objects.scanned, 125)
  const create = await f.client.getObjectZipDownload(true)
  assert.ok(create)
  assert.deepEqual(await create(zipSelection), {
    uri: zipTicket.artifact,
    expireTime: zipTicket.expireTime,
    contentType: "application/zip",
  })
  assert.deepEqual(f.requests, [
    probe,
    sessionUrl,
    accountUrl + ":checkPermissions",
    origin + "/rustfs/admin/v5/scanner/progress",
    origin + "/rustfs/admin/objectZipDownloads?requestId=" + zipId,
  ])
})

const scannerOffer = {
  ...capabilities,
  methods: ["GetApiCapabilities", "GetScannerProgress", "GetScannerConfig", "UpdateScannerConfig"],
}
const scannerConfigUrl = baseUrl + "/scanner/config"

test("scanner updates send only the supplied settings in one V5 PUT", async () => {
  const saved = { can_update: true, speed: { value: "fast", source: "config" } }
  const f = fixture([Response.json(scannerOffer), Response.json({ can_update: true }), Response.json(saved)])
  const signal = new AbortController().signal
  assert.equal((await f.client.getScannerConfig(signal))?.can_update, true)
  const update = { speed: "fast", max_concurrent_disk_scans: 0, disk_io_budget_iops: "off" } as const
  assert.deepEqual(await f.client.updateScannerConfig(update, signal), saved)
  assert.deepEqual(f.requests, [probe, scannerConfigUrl, scannerConfigUrl])
  assert.deepEqual(
    f.options.map((option) => option?.method),
    ["GET", "GET", "PUT"],
  )
  assert.deepEqual(JSON.parse(String(f.options[2]?.body)), update)
  assert.match(new Headers(f.options[2]?.headers).get("content-type") ?? "", /^application\/json/)
})

test("scanner reads and writes require independent V5 capabilities without a summary or legacy fallback", async () => {
  const readOnly = fixture([
    Response.json({ ...scannerOffer, methods: ["GetApiCapabilities", "GetScanner", "GetScannerConfig"] }),
    Response.json({ can_update: true }),
  ])
  const signal = new AbortController().signal
  assert.equal(await readOnly.client.getScannerProgress(signal), undefined)
  assert.equal((await readOnly.client.getScannerConfig(signal))?.can_update, false)
  await assert.rejects(readOnly.client.updateScannerConfig({ speed: "slow" }, signal))
  assert.deepEqual(readOnly.requests, [probe, scannerConfigUrl])

  const disabled = fixture([Response.json(scannerOffer)], "auto", baseUrl, "GetScannerProgress")
  assert.equal(await disabled.client.getScannerConfig(signal), undefined)
  await assert.rejects(disabled.client.updateScannerConfig({ speed: "fast" }, signal))
  assert.deepEqual(disabled.requests, [probe])
})

test("scanner saves cannot outlive a request or session and never retry after denial or lost response", async () => {
  for (const status of [403, 503]) {
    const f = fixture([Response.json(scannerOffer), new Response(null, { status })])
    await assert.rejects(f.client.updateScannerConfig({ speed: "fast" }, new AbortController().signal), { status })
    assert.deepEqual(f.requests, [probe, scannerConfigUrl])
    assert.deepEqual(f.handled, [])
  }
  for (const owner of ["request", "session"]) {
    const offer = Promise.withResolvers<Response>()
    const f = fixture([offer.promise])
    const request = new AbortController()
    const save = f.client.updateScannerConfig({ speed: "fast" }, request.signal)
    const controller = owner === "request" ? request : f.session
    controller.abort()
    offer.resolve(Response.json(scannerOffer))
    await assert.rejects(save, { name: "AbortError" })
    assert.deepEqual(f.requests, [probe])
  }
})

test("previously issued ZIP paths cannot be served as new media tickets", async (t) => {
  t.mock.method(crypto, "randomUUID", () => zipId)
  const artifact = "/rustfs/admin/v3/object-zip-downloads/" + zipId + ".zip?token=old.ticket"
  const f = fixture([Response.json(zipOffer), Response.json({ ...zipTicket, artifact })])
  const create = await f.client.getObjectZipDownload(true)
  assert.ok(create)
  await assert.rejects(create(zipSelection), /Invalid or expired ZIP/)
  assert.equal(f.requests.length, 2)
})

test("opening the migration editor reads the matching redacted native revision only", async () => {
  const config = { ...migrationInput, source: { ...migrationInput.source, credentials: null } }
  const response = {
    name: "buckets/photos/migration",
    configured: true,
    config,
    updatedAt: "2026-12-24T00:00:00Z",
    etag: migrationRevision.configEtag,
    bucketIncarnationId: migrationRevision.bucketIncarnationId,
  }
  const f = fixture([
    Response.json({ ...capabilities, methods: ["GetBucketMigration"] }),
    Response.json(response),
    Response.json({ ...response, etag: '"changed"' }),
    Response.json({ ...response, config: migrationInput }),
  ])
  assert.deepEqual(await f.client.getBucketMigration("photos", migrationRevision), {
    bucket: "photos",
    config,
    updated_at: response.updatedAt,
  })
  await assert.rejects(f.client.getBucketMigration("photos", migrationRevision), /Invalid migration/)
  await assert.rejects(f.client.getBucketMigration("photos", migrationRevision), /Invalid migration/)
  assert.deepEqual(f.requests, [probe, ...Array(3).fill(origin + "/rustfs/admin/v5/buckets/photos/migration")])
})

const bindingOffer = { ...capabilities, methods: ["GetCluster", "GetSiteAdminEndpoint", "RegisterSiteAdminEndpoint"] }
const bindingId = "11111111-1111-4111-8111-111111111111"
const bindingPath = origin + "/rustfs/admin/v5/siteReplication/adminEndpoint"
const bindingSite = {
  deploymentId: bindingId,
  name: "west",
  endpoint: "https://data.example.test",
  adminEndpoint: "https://admin.example.test",
  adminCaCertPem: "",
  caCertPem: "",
  accessKey: "test",
  secretKey: "fixture",
  skipTlsVerify: false,
}
const missingBinding = () =>
  Response.json(
    {
      error: {
        status: "NOT_FOUND",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            domain: "admin.rustfs.com",
            reason: "SITE_ADMIN_ENDPOINT_NOT_FOUND",
          },
        ],
      },
    },
    { status: 404 },
  )

test("a site registration uses one signed protocol for lookup, conditional write and verification", async () => {
  const binding = {
    deploymentId: bindingId,
    revision: 1,
    dataEndpoint: bindingSite.endpoint,
    adminEndpoint: bindingSite.adminEndpoint,
  }
  const f = fixture([
    Response.json(bindingOffer),
    Response.json({
      name: "cluster",
      deploymentId: bindingId,
      version: "1.1",
      state: "ONLINE",
      etag: '"rev"',
      nodes: [],
    }),
    missingBinding(),
    Response.json({ deploymentId: bindingId, revision: 1 }),
    Response.json(binding),
  ])
  const api = await f.client.selectSiteBindings()
  assert.equal(await localSiteDeployment(api), bindingId)
  assert.deepEqual(await registerSiteBindings(api, [bindingSite], null), [binding])
  const lookup = bindingPath + "?deploymentId=" + bindingId
  assert.deepEqual(f.requests, [probe, origin + "/rustfs/admin/v5/cluster", lookup, bindingPath, lookup])
  assert.equal(f.options[3]?.method, "PUT")
  const body = String(f.options[3]?.body)
  assert.equal(JSON.parse(body).expectedRevision, 0)
  assert.equal(
    new Headers(f.options[3]?.headers).get("X-Amz-Content-Sha256"),
    createHash("sha256").update(body).digest("hex"),
  )
})

test("only known missing site registrations permit creation and conflicts are never replayed", async () => {
  const f = fixture([
    Response.json(bindingOffer),
    Response.json({ error: { status: "NOT_FOUND" } }, { status: 404 }),
    missingBinding(),
    Response.json({ error: { status: "ABORTED" } }, { status: 409 }),
  ])
  const api = await f.client.selectSiteBindings()
  await assert.rejects(readSiteBinding(api, bindingId), { status: 404 })
  await assert.rejects(registerSiteBindings(api, [bindingSite], null), { status: 409 })
  assert.deepEqual(f.requests, [
    probe,
    bindingPath + "?deploymentId=" + bindingId,
    bindingPath + "?deploymentId=" + bindingId,
    bindingPath,
  ])
})

test("a stored site repair UUID resolves through its named V5 operation only", async () => {
  const id = "bfd32e9b-a9b2-43b5-a500-9a92200864ea"
  const name = "operations/repair-site-replication-" + id
  const f = fixture([
    Response.json({ ...capabilities, methods: ["GetOperation"] }),
    Response.json({ name, done: false, metadata: { target: "siteReplication/repairStatus", state: "RUNNING" } }),
    new Response(null, { status: 404 }),
  ])
  assert.equal((await f.client.getSiteRepairOperation(id, f.session.signal)).name, name)
  await assert.rejects(f.client.getSiteRepairOperation(id, f.session.signal), { status: 404 })
  assert.deepEqual(f.requests, [probe, ...Array(2).fill(origin + "/rustfs/admin/v5/" + name)])
})

const recoveredMethods = ["ListOperations", "GetOperation", "CancelOperation", "ListOperationResults"]
const recoveredOffer = { ...capabilities, methods: recoveredMethods }
test("object job history reopens a deletion without re-submitting it and reconciles stop through GET", async () => {
  const id = "object-deletion-5a79a671-cb15-4b5d-be0d-1c912488aee1"
  const name = "operations/" + id
  const metadata = { target: "buckets/photos", state: "RUNNING", resultsAvailable: false, cancelable: true }
  const running = { name, done: false, metadata }
  const cancelled = {
    name,
    done: true,
    metadata: { ...metadata, state: "CANCELLED", resultsAvailable: true, cancelable: false },
    error: { code: 1 },
  }
  const { client, requests, options } = fixture(
    [
      Response.json(recoveredOffer),
      Response.json({ operations: [running], nextPageToken: "next" }),
      Response.json(running),
      Response.json({}),
      Response.json(cancelled),
      Response.json({ results: [{ name: name + "/results/0", state: "SUCCEEDED", sequence: "1", inputIndex: 0 }] }),
      Response.json({ operations: [] }),
    ],
    "auto",
    baseUrl,
    recoveredMethods.join(","),
  )
  const page = await client.listObjectOperations("photos")
  assert.equal(page.nextPageToken, "next")
  const row = page.rows[0]
  assert.ok(row.kind === "job")
  const job = await row.open()
  assert.equal(job.state, "RUNNING")
  assert.ok(job.cancel)
  const result = await job.cancel()
  assert.equal(result.state, "CANCELLED")
  assert.equal((await result.results!()).items[0].state, "SUCCEEDED")
  await client.listObjectOperations("photos", page.nextPageToken)
  assert.equal(new URL(requests[1]).searchParams.get("target"), "buckets/photos")
  assert.equal(new URL(requests[6]).searchParams.get("pageToken"), "next")
  assert.ok(requests[3].endsWith("/operations/" + id + ":cancel"))
  assert.equal(options.filter((o) => o?.method === "POST").length, 1)
})
test("object history rejects unrelated names or targets before a detail request", async () => {
  const { client, requests } = fixture(
    [
      Response.json(recoveredOffer),
      Response.json({
        operations: [
          { name: "operations/object-upload-a", metadata: { target: "objectUploads/b", state: "CANCELLED" } },
        ],
      }),
    ],
    "auto",
    baseUrl,
    recoveredMethods.join(","),
  )
  await assert.rejects(client.listObjectOperations(), /Invalid object operation/)
  assert.equal(requests.length, 2)
})
test("cancel-only history keeps only the original upload and cancellation identifiers", async () => {
  const cancelRequestId = "2ef61b96-2800-47f2-9b70-0ce7bcb3e3f9"
  const { client, requests } = fixture(
    [
      Response.json(recoveredOffer),
      Response.json({
        operations: [
          {
            name: "operations/object-upload-a",
            done: false,
            metadata: {
              target: "objectUploads/a",
              state: "STOPPING",
              cancelRequestId,
              bucket: "secret",
              object: "hidden",
            },
          },
        ],
      }),
    ],
    "auto",
    baseUrl,
    recoveredMethods.join(","),
  )
  const { rows } = await client.listObjectOperations()
  assert.equal(new URL(requests[1]).searchParams.get("target"), "objectUploads")
  assert.deepEqual(rows, [{ kind: "upload", id: "a", state: "STOPPING", cancelRequestId }])
})

test("an explicit tag-only projection never fabricates denied metadata or forwards the section selection into a write", async () => {
  const f = fixture(
    [
      Response.json(objectTagOffer),
      Response.json({
        ...inspectedTags,
        metadata: { state: "PERMISSION_DENIED" },
        info: { sizeBytes: "11", userMetadata: { key: "hidden" } },
      }),
      Response.json(tagReceipt),
    ],
    "auto",
    baseUrl,
    objectTagMethods,
  )
  const result = await f.client.inspectObject("photos", { ...target, sections: ["tags", "metadata"] })
  assert.equal(result?.metadataState, "PERMISSION_DENIED")
  assert.equal(result?.metadata.Metadata, undefined)
  assert.ok(result?.tags.data?.modify)
  await result.tags.data.modify(tagChange)
  assert.deepEqual(JSON.parse(String(f.options[1]?.body)).sections, ["tags", "metadata"])
  assert.equal(Object.hasOwn(JSON.parse(String(f.options[2]?.body)), "sections"), false)
})
test("object browser requires management listing even when a legacy bucket listing would otherwise be available", async () => {
  const f = fixture([], "legacy")
  await assert.rejects(
    f.client.listBucketSummaries({ view: "FULL", pageSize: 30 }),
    /Bucket listing capability changed/,
  )
  assert.equal(f.requests.length, 0)
})

const managementOffer = {
  ...capabilities,
  methods: ["GetApiCapabilities", "ListBucketSummaries", "GetOperation", "ListOperationResults", "ListOperations"],
  features: ["OBJECT_MANAGEMENT_V2"],
}
test("distributed discovery enables the complete management object contract without local V5 object methods", async () => {
  const { client, requests, options } = fixture([
    Response.json(managementOffer),
    Response.json(summaryBody),
    Response.json(directoryBody),
    Response.json(inspectedTags),
    Response.json({ objectVersions: [] }),
  ])
  assert.deepEqual((await client.listBucketSummaries(listing))?.rows, [])
  const list = await client.selectObjectEntries()
  assert.ok(list)
  assert.deepEqual((await list({ ...directory, deletedView: "SHOW" })).Contents, [])
  assert.ok((await client.inspectObject("photos", target))?.tags.data?.modify)
  assert.deepEqual((await client.searchObjectVersions("photos", target))?.rows, [])
  assert.ok(await client.getObjectTransfer())
  assert.ok(await client.getObjectDeletion())
  assert.ok(await client.getObjectZipDownload(true))
  await assert.rejects(
    client.getKvEntryDeletion("photos", ["k"], undefined, new AbortController().signal),
    /KV deletion capability unavailable/,
  )
  assert.equal(requests.length, 5)
  for (const [i, path] of requests.entries()) {
    assert.ok(path.startsWith(origin + "/rustfs/admin/" + (i < 2 ? "v5/" : "buckets/")))
    if (i >= 2) assert.equal(new Headers(options[i]?.headers).get("X-RustFS-Admin-Contract"), "distributed-v2")
  }
})
test("a legacy V5 offer never selects new object operations, writes or media solely by method name", async () => {
  const { client, requests } = fixture([
    Response.json({
      ...managementOffer,
      methods: Object.keys(adminV5),
      features: ["OBJECT_DELETED_VIEW", "ZIP_PREFIX_SELECTION"],
    }),
  ])
  assert.equal(await client.selectObjectEntries(), undefined)
  assert.equal(await client.getObjectTransfer(), undefined)
  assert.equal(await client.getObjectDeletion(), undefined)
  assert.equal(await client.getObjectZipDownload(), undefined)
  assert.equal(await client.inspectObject("photos", target), undefined)
  await assert.rejects(client.objects.request("CreateObjectUpload", { bucket: "photos", body: "{}" }), /capability/)
  await assert.rejects(
    client.objects.read({ uri: "/rustfs/admin/media/objectDownloads/id", expireTime: "2099-01-01T00:00:00Z" }),
    /capability/,
  )
  assert.deepEqual(requests, [probe])
})
test("a partial object offer permits cancellation and one read without granting uploads or other methods", async () => {
  const { client, requests } = fixture([
    Response.json({
      ...managementOffer,
      methods: Object.keys(adminV5),
      features: [
        "OBJECT_MANAGEMENT_V2/GetObjectUpload",
        "OBJECT_MANAGEMENT_V2/DeleteObjectUpload",
        "OBJECT_MANAGEMENT_V2/ListObjectEntries",
      ],
    }),
    Response.json(directoryBody),
    Response.json({ etag: '"cancel"' }),
    Response.json({ state: "ABORTED" }),
  ])
  const list = await client.selectObjectEntries()
  assert.ok(list)
  assert.deepEqual((await list(directory)).Contents, [])
  assert.equal(await client.inspectObject("photos", target), undefined)
  assert.equal(await client.getObjectTransfer(), undefined)
  assert.equal(await client.getObjectDeletion(), undefined)
  await assert.rejects(client.objects.request("CreateObjectUpload", { bucket: "photos", body: "{}" }), /capability/)
  assert.equal(
    (
      await client.objects.request("GetObjectUpload", {
        upload: "up",
        feature: "UPLOAD_CANCEL_VIEW",
        query: new URLSearchParams({ view: "CANCEL_CONDITION" }),
      })
    ).etag,
    '"cancel"',
  )
  assert.equal(
    (
      await client.objects.request("DeleteObjectUpload", {
        upload: "up",
        feature: "UPLOAD_CANCEL_VIEW",
        query: new URLSearchParams({ etag: '"cancel"', requestId: zipId }),
      })
    ).state,
    "ABORTED",
  )
  assert.equal(requests.length, 4)
})

test("upload-only history discovery permits the exact paged target without enabling any other operations", async () => {
  const offer = { ...capabilities, features: ["OBJECT_UPLOAD_HISTORY"] }
  const completeRequestId = "94cd4161-5cc4-470f-a28f-a294186ff69c"
  const { client, requests } = fixture([
    Response.json(offer),
    Response.json({
      operations: [
        {
          name: "operations/object-upload-up",
          done: false,
          metadata: { target: "objectUploads/up", state: "UNKNOWN", completeRequestId },
        },
      ],
      nextPageToken: "cursor",
    }),
    Response.json({ operations: [] }),
  ])
  const page = await client.listObjectOperations()
  assert.deepEqual(page.rows, [{ kind: "upload", id: "up", state: "UNKNOWN", completeRequestId }])
  await client.listObjectOperations(undefined, page.nextPageToken)
  await assert.rejects(client.listObjectOperations("photos"), /history unavailable/)
  assert.equal(await client.getOperation("operations/object-upload-up"), undefined)
  await assert.rejects(client.objects.request("GetObjectUpload", { upload: "up" }), /capability/)
  await assert.rejects(client.objects.request("CompleteObjectUpload", { upload: "up", body: "{}" }), /capability/)
  assert.equal(requests.length, 3)
  for (const [index, url] of requests.slice(1).entries()) {
    const { pathname, searchParams } = new URL(url)
    assert.equal(pathname, "/proxy/rustfs/admin/v5/operations")
    assert.equal(searchParams.get("target"), "objectUploads")
    assert.equal(searchParams.get("pageToken"), index ? "cursor" : null)
  }
})
test("object history requires ListOperations locally and does not infer upload history from other feature names", async () => {
  for (const [methods, features] of [
    ["GetBucketQuota", ["OBJECT_UPLOAD_HISTORY"]],
    ["ListOperations", ["OBJECT_MANAGEMENT_V2", "OBJECT_MANAGEMENT_V2/GetObjectUpload"]],
    ["ListOperations", ["OBJECT_UPLOAD_HISTORY/extra"]],
  ] as const) {
    const { client, requests } = fixture([Response.json({ ...capabilities, features })], "auto", baseUrl, methods)
    await assert.rejects(client.listObjectOperations(), /history unavailable/)
    assert.deepEqual(requests, [probe])
  }
})
