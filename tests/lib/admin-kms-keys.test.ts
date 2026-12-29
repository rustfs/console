import assert from "node:assert/strict"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { AwsClient, AwsV4Signer } from "@/lib/aws4fetch"

const root = "https://admin.example.test/proxy/rustfs/admin/v5/"
const key = { key_id: "alias/id +%2F!'*", status: "Active" }
const resource = "kmsKeys/alias%2Fid%20%2B%252F%21%27%2A"
const revision = '"' + "a".repeat(64) + '"'
const current = {
  name: resource,
  state: "ENABLED",
  keyUsage: "ENCRYPT_DECRYPT",
  etag: revision,
  tags: [{ key: "name", value: "data" }],
}
const updated = { name: resource, state: "DISABLED", etag: '"' + "b".repeat(64) + '"' }
const reads = ["ListKmsKeys", "GetKmsKey"]

function client(methods: string[], results: Array<unknown>, configured = methods) {
  const calls: Array<{ path: string; method?: string; body?: Record<string, unknown> }> = []
  let discoveries = 0
  const transport: ApiTransport = {
    async fetch(input, init) {
      const path = String(input)
      if (path === root + "apiCapabilities") {
        discoveries++
        return Response.json({ name: "apiCapabilities", apiVersion: "v5", methods: ["GetApiCapabilities", ...methods] })
      }
      assert.ok(path.startsWith(root))
      calls.push({
        path: path.slice(root.length),
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      })
      if (init?.body) assert.match(new Headers(init.headers).get("X-Amz-Content-Sha256") || "", /^[a-f0-9]{64}$/)
      const reply = results.shift()
      assert.notEqual(reply, undefined, "unexpected request")
      if (reply instanceof Error) throw reply
      if (typeof reply === "function") return Response.json(reply(calls.at(-1)?.body))
      return reply instanceof Response ? reply : Response.json(reply)
    },
  }
  const errorHandler = new ApiErrorHandler({})
  const old = new ApiClient(transport, { baseUrl: root, errorHandler })
  const api = createAdminClient(old, transport, {
    signal: new AbortController().signal,
    methods: configured.join(","),
    errorHandler,
  })
  return {
    api,
    calls,
    get discoveries() {
      return discoveries
    },
  }
}

test("KMS list preserves opaque paging and unreadable IDs without a detail request per row", async () => {
  const { api, calls } = client(reads, [
    { kmsKeys: [current], nextPageToken: "a+/=%", unreadableKeyIds: ["other"] },
    { kmsKeys: [] },
    current,
  ])
  const page = await api.listKmsKeys({ limit: 20 })
  assert.equal(page?.keys?.[0].key_id, key.key_id)
  assert.equal(page?.keys?.[0].tags?.name, "data")
  assert.deepEqual(page?.unreadable_key_ids, ["other"])
  assert.deepEqual(page?.next_marker, { pageToken: "a+/=%" })
  assert.equal(calls.length, 1)
  await api.listKmsKeys({ limit: 20, marker: page?.next_marker ?? undefined })
  const detail = await api.getKmsKey(key.key_id)
  assert.equal(detail?.key_metadata?.key_id, key.key_id)
  assert.equal(detail?.etag, revision)
  assert.deepEqual(
    calls.map((c) => c.path),
    ["kmsKeys?pageSize=20", "kmsKeys?pageSize=20&pageToken=a%2B%2F%3D%25", resource],
  )
})

test("simultaneous KMS page reads share only a matching in-flight request", async () => {
  const reply = { kmsKeys: [current] }
  const { api, calls } = client(reads, [reply, reply, { kmsKeys: [] }])
  const first = api.listKmsKeys({ limit: 20 })
  const duplicate = api.listKmsKeys({ limit: 20 })
  const other = api.listKmsKeys({ limit: 5 })
  const [a, b, c] = await Promise.all([first, duplicate, other])
  assert.deepEqual(a, b)
  assert.equal(c?.keys?.length, 1)
  assert.deepEqual(
    calls.map((call) => call.path),
    ["kmsKeys?pageSize=20", "kmsKeys?pageSize=5"],
  )
  assert.deepEqual((await api.listKmsKeys({ limit: 20 }))?.keys, [])
  assert.equal(calls.length, 3)
})

test("KMS actions bind the revision displayed before confirmation and never repeat a failed write", async () => {
  for (const failure of [
    new Response(null, { status: 403 }),
    new Response(null, { status: 409 }),
    new Response(null, { status: 503 }),
    new Error("disconnected"),
    { ...updated, name: "kmsKeys/other" },
    { ...updated, state: "ENABLED" },
  ]) {
    const { api, calls } = client([...reads, "DisableKmsKey"], [current, failure])
    const submit = await api.prepareKmsKeyAction("disable", key, 7)
    assert.ok(submit)
    assert.equal(calls.length, 1)
    await assert.rejects(submit())
    assert.deepEqual(
      calls.map((c) => c.path),
      [resource, resource + ":disable"],
    )
    assert.equal(calls[1].body?.etag, revision)
    assert.match(String(calls[1].body?.requestId), /^[a-f0-9-]{36}$/)
  }
})

test("a missing operation stays legacy, but a missing required read or a changed detail blocks the write", async () => {
  const deployed = [...reads, "DisableKmsKey"]
  for (const setup of [client(reads, [], deployed), client(deployed, [], reads)]) {
    assert.equal(await setup.api.prepareKmsKeyAction("disable", key, 7), undefined)
    assert.deepEqual(setup.calls, [])
  }
  const missing = client(["DisableKmsKey"], [], deployed)
  await assert.rejects(missing.api.prepareKmsKeyAction("disable", key, 7))
  await assert.rejects(missing.api.listKmsKeys({ marker: { pageToken: "old-page" } }))
  assert.equal(missing.calls.length, 0)
  for (const row of [
    updated,
    { ...current, name: "kmsKeys/other" },
    { ...current, etag: undefined },
    { ...current, etag: '"wrong"' },
    new Response(null, { status: 403 }),
  ]) {
    const { api, calls } = client(deployed, [row])
    await assert.rejects(api.prepareKmsKeyAction("disable", key, 7))
    assert.deepEqual(
      calls.map((c) => c.method),
      ["GET"],
    )
  }
})

test("KMS key reads reject invalid names and pages without issuing a legacy request", async () => {
  const { api, calls } = client(reads, [])
  for (const id of [".", "..", " \n", "a\u0000b", "a".repeat(2049)]) await assert.rejects(api.getKmsKey(id))
  assert.equal(calls.length, 0)
  for (const page of [
    { kmsKeys: [current, current] },
    { kmsKeys: [current], unreadableKeyIds: [key.key_id] },
    { kmsKeys: [{ ...current, name: "kmsKeys/a/b" }] },
    { kmsKeys: [{ ...current, status: "Enabled", state: "UNKNOWN" }] },
    { kmsKeys: [{ ...current, tags: [...current.tags, ...current.tags] }] },
    { kmsKeys: [], nextPageToken: "same" },
    { kmsKeys: [], nextPageToken: "" },
  ]) {
    const challenge = client(reads, [page])
    await assert.rejects(challenge.api.listKmsKeys({ marker: { pageToken: "same" } }))
    assert.equal(challenge.calls.length, 1)
  }
})

test("KMS lifecycle operations use the selected revision and the exact key state", async () => {
  const deadline = "2026-12-27T05:44:03.432Z"
  const scheduled = { ...updated, state: "PENDING_DELETION", deleteTime: deadline }
  for (const [action, method, suffix, prior, expected] of [
    ["enable", "EnableKmsKey", ":enable", "Disabled", "ENABLED"],
    ["disable", "DisableKmsKey", ":disable", "Enabled", "DISABLED"],
    ["scheduleDelete", "ScheduleKmsKeyDeletion", ":scheduleDeletion", "Enabled", "PENDING_DELETION"],
    ["cancelDeletion", "CancelKmsKeyDeletion", ":cancelDeletion", "PendingDeletion", "ENABLED"],
  ] as const) {
    const detail = { ...current, state: prior === "PendingDeletion" ? "PENDING_DELETION" : prior.toUpperCase() }
    const { api, calls } = client(
      [...reads, method],
      [detail, expected === "PENDING_DELETION" ? scheduled : { ...updated, state: expected }],
    )
    const submit = await api.prepareKmsKeyAction(action, { ...key, status: prior }, 7)
    assert.ok(submit)
    assert.deepEqual(await submit(), { state: "SUCCEEDED" })
    assert.deepEqual(
      calls.map((c) => [c.method, c.path]),
      [
        ["GET", resource],
        ["POST", resource + suffix],
      ],
    )
    const body = calls[1].body
    assert.deepEqual(body, {
      etag: revision,
      requestId: body?.requestId,
      ...(action === "scheduleDelete" ? { pendingWindowInDays: 7 } : {}),
    })
  }
  for (const days of [6, 31, 7.5]) {
    const { api, calls } = client([...reads, "ScheduleKmsKeyDeletion"], [current])
    await assert.rejects(api.prepareKmsKeyAction("scheduleDelete", key, days))
    assert.deepEqual(
      calls.map((c) => c.method),
      ["GET"],
    )
  }
  for (const raw of ["2026", "1800000000", "not a date"]) {
    const { api } = client(reads, [{ ...scheduled, deleteTime: raw }])
    await assert.rejects(api.getKmsKey(key.key_id))
  }
})

test("the rotation operation must refer to this request and key, and only a terminal receipt is success", async () => {
  for (const state of ["RUNNING", "UNKNOWN", "FAILED", "SUCCEEDED", "wrong-id", "wrong-key", "wrong-result"]) {
    const { api, calls } = client(
      [...reads, "RotateKmsKey"],
      [
        current,
        ({ requestId }: { requestId: string }) => ({
          name: "operations/rotate-kms-key-" + (state === "wrong-id" ? "other" : requestId),
          metadata: {
            state: state.startsWith("wrong") ? "SUCCEEDED" : state,
            target: state === "wrong-key" ? "kmsKeys/other" : resource,
          },
          done: !["RUNNING", "UNKNOWN"].includes(state),
          ...(state === "FAILED"
            ? { error: { code: 409, message: "conflict", details: [] } }
            : state === "RUNNING" || state === "UNKNOWN"
              ? {}
              : { response: state === "wrong-result" ? updated : current }),
        }),
      ],
    )
    const submit = await api.prepareKmsKeyAction("rotate", key, 7)
    assert.ok(submit)
    if (state.startsWith("wrong")) await assert.rejects(submit())
    else
      assert.deepEqual(
        await submit(),
        state === "SUCCEEDED"
          ? { state }
          : { state, operation: "operations/rotate-kms-key-" + calls[1].body?.requestId },
      )
    assert.deepEqual(
      calls.map((c) => c.path),
      [resource, resource + ":rotate"],
    )
  }
})

test("description and tags write only the chosen field, bind the canonical name, and reject reserved keys", async () => {
  const methods = ["UpdateKmsKey", "AddKmsKeyTags", "RemoveKmsKeyTags"]
  const { api, calls } = client(methods, [updated, updated, updated])
  const binding = { key_id: key.key_id, etag: revision }
  const tags = [{ key: "label", value: "review" }]
  const result = await api.updateKmsKey(binding, "")
  assert.deepEqual(result, { key_id: key.key_id, etag: updated.etag })
  await api.addKmsKeyTags(binding, tags)
  await api.removeKmsKeyTags(binding, ["label"])
  assert.match(calls[0].path.slice(resource.length), /^\?updateMask=description&requestId=[0-9a-f-]{36}$/)
  assert.equal(calls[0].method, "PATCH")
  assert.deepEqual(calls[0].body, { name: resource, etag: revision, description: "" })
  assert.deepEqual(
    calls.slice(1).map((c) => c.path),
    [resource + ":addTags", resource + ":removeTags"],
  )
  assert.deepEqual(calls[1].body, { etag: revision, tags, requestId: calls[1].body?.requestId })
  assert.deepEqual(calls[2].body, { etag: revision, tagKeys: ["label"], requestId: calls[2].body?.requestId })
  assert.notEqual(calls[1].body?.requestId, calls[2].body?.requestId)
  await assert.rejects(api.updateKmsKey(binding, "界".repeat(2731)))
  await assert.rejects(api.addKmsKeyTags(binding, [...tags, ...tags]))
  await assert.rejects(api.addKmsKeyTags(binding, [{ key: "name", value: "other" }]))
  await assert.rejects(api.removeKmsKeyTags(binding, ["name"]))
  await assert.rejects(api.removeKmsKeyTags(binding, []))
  assert.equal(calls.length, 3)
})

const running = { name: "kms", state: "RUNNING", provider: "local", etag: revision }
const stopped = { ...running, state: "CONFIGURED", etag: updated.etag }
const controls = ["StartKms", "StopKms", "ClearKmsCache"]

test("KMS controls bind the displayed service revision and keep cache permission independent", async () => {
  const { api, calls } = client(
    [...controls, "GetKms"],
    [running, stopped, running, { accepted: true, state: "CLEARED" }],
  )
  const status = await api.getKms()
  assert.equal(status.service_etag, revision)
  assert.deepEqual(await api.stopKms(status.service_etag), { success: true })
  assert.deepEqual(await api.startKms(), { success: true })
  assert.deepEqual(await api.clearKmsCache(), { success: true })
  assert.deepEqual(
    calls.map((call) => call.path),
    ["kms", "kms:stop", "kms:start", "kms:clearCache"],
  )
  const ids = new Set()
  for (const { path, method, body } of calls.slice(1)) {
    assert.equal(method, "POST")
    assert.match(String(body?.requestId), /^[a-f0-9-]{36}$/)
    ids.add(body?.requestId)
    assert.deepEqual(body, { ...(path === "kms:stop" && { etag: revision }), requestId: body?.requestId })
  }
  assert.equal(ids.size, 3)
  const cacheOnly = client(["ClearKmsCache"], [{ accepted: true, warnings: ["partial"] }])
  assert.deepEqual(await cacheOnly.api.clearKmsCache(), { success: false })
  assert.equal(cacheOnly.calls.length, 1)
})

test("only missing KMS control capabilities permit the legacy path", async () => {
  const legacy = client([], [], controls)
  assert.equal(await legacy.api.startKms(), undefined)
  assert.equal(await legacy.api.stopKms(), undefined)
  assert.equal(await legacy.api.clearKmsCache(), undefined)
  assert.deepEqual(legacy.calls, [])
  const noRevision = client(controls, [])
  for (const value of [undefined, "missing", '"config"']) await assert.rejects(noRevision.api.stopKms(value))
  assert.deepEqual(noRevision.calls, [])
  for (const error of [
    new Error("response lost"),
    Response.json({}, { status: 403 }),
    Response.json({}, { status: 409 }),
    {},
  ]) {
    const start = client(controls, [error])
    await assert.rejects(start.api.startKms())
    assert.equal(start.calls.length, 1)
    const stop = client(controls, [error instanceof Response ? Response.json({}, { status: error.status }) : error])
    await assert.rejects(stop.api.stopKms(revision))
    assert.equal(stop.calls.length, 1)
    const clear = client(controls, [error instanceof Response ? Response.json({}, { status: error.status }) : error])
    await assert.rejects(clear.api.clearKmsCache())
    assert.equal(clear.calls.length, 1)
  }
  await assert.rejects(client(controls, [stopped]).api.startKms())
  await assert.rejects(client(controls, [running]).api.stopKms(revision))
  await assert.rejects(client(controls, [{ accepted: true, state: "PENDING" }]).api.clearKmsCache())
})

test("immediate KMS deletion sends the exact typed ID and the pending revision once", async () => {
  const methods = ["GetKmsKey", "DestroyKmsKey"]
  const pending = { ...key, status: "PendingDeletion" }
  const detail = { ...current, state: "PENDING_DELETION", deleteTime: "2030-07-01T00:00:00Z" }
  const { api, calls } = client(methods, [detail, {}])
  const submit = await api.prepareKmsKeyAction("forceDelete", pending, 7)
  assert.ok(submit)
  assert.deepEqual(
    calls.map((call) => call.path),
    [resource],
  )
  await assert.rejects(submit())
  await assert.rejects(submit(key.key_id + " "))
  assert.equal(calls.length, 1)
  assert.deepEqual(await submit(key.key_id), { state: "SUCCEEDED" })
  assert.deepEqual(calls[1], {
    path: resource + ":destroy",
    method: "POST",
    body: { etag: revision, confirmKeyId: key.key_id },
  })
  await assert.rejects(submit(key.key_id))
  assert.equal(calls.length, 2)
  for (const result of [
    new Error("response lost"),
    Response.json({}, { status: 403 }),
    Response.json({}, { status: 409 }),
    { ok: true },
  ]) {
    const fixture = client(methods, [detail, result])
    const send = await fixture.api.prepareKmsKeyAction("forceDelete", pending, 7)
    assert.ok(send)
    await assert.rejects(send(key.key_id))
    await assert.rejects(send(key.key_id))
    assert.equal(fixture.calls.length, 2)
  }
  for (const row of [current, { ...detail, etag: undefined }, { ...detail, name: "kmsKeys/other" }]) {
    const fixture = client(methods, [row])
    await assert.rejects(fixture.api.prepareKmsKeyAction("forceDelete", pending, 7))
    assert.equal(fixture.calls.length, 1)
  }
  await assert.rejects(client(["DestroyKmsKey"], []).api.prepareKmsKeyAction("forceDelete", pending, 7))
  assert.equal(await client(["GetKmsKey"], [], methods).api.prepareKmsKeyAction("forceDelete", pending, 7), undefined)
})

test("KMS key detail impact is opt-in and validated", async () => {
  const impact = {
    completeness: "exact",
    coverage: { scanned: ["bucket-default-encryption"], notScanned: ["object-envelopes"] },
    references: [{ kind: "bucket-default-encryption", id: "bucket-a", detail: "uses this key" }],
  }
  const { api, calls } = client(reads, [
    current,
    { ...current, impact },
    { ...current, impact: { ...impact, completeness: "unknown" } },
  ])
  assert.equal((await api.getKmsKey(key.key_id))?.impact, undefined)
  const detail = await api.getKmsKey(key.key_id, { impact: true })
  assert.equal(calls[0].path, resource)
  assert.equal(calls[1].path, resource + "?includeImpact=true")
  assert.deepEqual(detail?.impact, {
    completeness: "exact",
    coverage: { scanned: ["bucket-default-encryption"], not_scanned: ["object-envelopes"] },
    references: [{ kind: "bucket-default-encryption", id: "bucket-a", detail: "uses this key" }],
  })
  await assert.rejects(api.getKmsKey(key.key_id, { impact: true }))
})

test("KMS metadata clients return undefined when their v5 methods are not advertised", async () => {
  const { api, calls } = client([], [])
  const binding = { key_id: key.key_id, etag: revision }
  assert.equal(await api.updateKmsKey(binding, "description"), undefined)
  assert.equal(await api.addKmsKeyTags(binding, [{ key: "label", value: "review" }]), undefined)
  assert.equal(await api.removeKmsKeyTags(binding, ["label"]), undefined)
  assert.equal(calls.length, 0)
})

test("KMS key detail impact rejects malformed reports and accepts explicit null", async () => {
  const valid = {
    completeness: "exact",
    coverage: { scanned: ["bucket-default-encryption"], notScanned: ["object-envelopes"] },
    references: [{ kind: "bucket-default-encryption", id: "bucket-a", detail: "uses this key" }],
  }
  const nullClient = client(reads, [{ ...current, impact: null }])
  assert.equal((await nullClient.api.getKmsKey(key.key_id, { impact: true }))?.impact, undefined)
  const malformed = [
    { ...valid, completeness: "unknown" },
    { ...valid, coverage: undefined },
    { ...valid, coverage: { scanned: ["unknown"], notScanned: [] } },
    { ...valid, coverage: { scanned: ["bucket-default-encryption"], notScanned: ["unknown"] } },
    { ...valid, references: "not-an-array" },
    { ...valid, references: [{ kind: "bucket-default-encryption" }] },
    { ...valid, references: [{ kind: "unexpected-kind", id: "x" }] },
    { ...valid, references: [{ kind: "bucket-default-encryption", id: "x", detail: 1 }] },
  ]
  for (const impact of malformed) {
    const { api } = client(reads, [{ ...current, impact }])
    await assert.rejects(api.getKmsKey(key.key_id, { impact: true }), Error, JSON.stringify(impact))
  }
})

test("KMS key details keep timestamps and key ownership fields from GetKmsKey", async () => {
  const createTime = "2026-12-20T10:20:30Z"
  const row = { ...current, createTime, origin: "AWS_KMS", keyManager: "CUSTOMER" }
  const { api } = client(reads, [row, { ...row, createTime: "1700000000" }, { ...row, keyManager: false }])
  const metadata = (await api.getKmsKey(key.key_id))?.key_metadata
  assert.equal(metadata?.creation_date, createTime)
  assert.equal(metadata?.origin, row.origin)
  assert.equal(metadata?.key_manager, row.keyManager)
  await assert.rejects(api.getKmsKey(key.key_id))
  await assert.rejects(api.getKmsKey(key.key_id))
})

test("KMS reload binds the displayed revision and distinguishes partial convergence from failure", async () => {
  const metadata = { target: "kms", resultsAvailable: false, cancelable: false }
  const reply = (state: string) => (body: { requestId: string }) => ({
    name: "operations/reload-kms-" + body.requestId + "-" + revision.slice(1, -1),
    done: true,
    metadata: { ...metadata, state },
    ...(state === "FAILED" ? { error: { code: 13, message: "Reload failed", details: [] } } : { response: running }),
  })
  const { api, calls } = client(["ReloadKms"], [reply("SUCCEEDED"), reply("PARTIAL"), reply("FAILED")])
  await assert.rejects(api.reloadKms())
  assert.deepEqual(await api.reloadKms(revision), { success: true, partial: false })
  assert.deepEqual(await api.reloadKms(revision), { success: true, partial: true })
  assert.deepEqual(await api.reloadKms(revision), { success: false, message: "Reload failed" })
  assert.equal(calls.length, 3)
  for (const { method, path, body } of calls) {
    assert.equal(method, "POST")
    assert.equal(path, "kms:reload")
    assert.equal(body?.etag, revision)
    assert.match(String(body?.requestId), /^[a-f0-9-]{36}$/)
  }
  for (const override of [
    { name: "operations/other" },
    { done: false },
    { metadata: { ...metadata, target: "other", state: "PARTIAL" } },
    { metadata: { ...metadata, state: "PARTIAL", cancelable: true } },
    { metadata: { ...metadata, state: "SUCCEEDED", resultsAvailable: true } },
    { metadata: { target: "kms", state: "SUCCEEDED" } },
    { metadata: { ...metadata, state: "RUNNING" } },
    { response: stopped },
    { response: { ...running, etag: undefined } },
    { error: { code: 7 } },
  ]) {
    const invalid = client(
      ["ReloadKms"],
      [(body: { requestId: string }) => ({ ...reply("PARTIAL")(body), ...override })],
    )
    await assert.rejects(invalid.api.reloadKms(revision))
    assert.equal(invalid.calls.length, 1)
  }
  for (const override of [{ response: running }, { error: { code: 9, message: "incomplete" } }]) {
    const invalid = client(
      ["ReloadKms"],
      [(body: { requestId: string }) => ({ ...reply("FAILED")(body), ...override })],
    )
    await assert.rejects(invalid.api.reloadKms(revision))
    assert.equal(invalid.calls.length, 1)
  }
  for (const state of ["SUCCEEDED", "PARTIAL"]) {
    const available = ["ReloadKms"]
    const refreshed = client(available, [reply(state), running], ["ReloadKms", "GetKms"])
    await refreshed.api.reloadKms(revision)
    available.push("GetKms")
    assert.equal((await refreshed.api.getKms()).status, "Running")
  }
})

test("ReloadKms binds the displayed service revision and distinguishes SUCCEEDED vs FAILED operations", async () => {
  const { api, calls } = client(
    ["ReloadKms"],
    [
      ({ requestId }: { requestId: string }) => ({
        name: `operations/reload-kms-${requestId}-${revision.slice(1, -1)}`,
        done: true,
        metadata: { target: "kms", state: "SUCCEEDED", resultsAvailable: false, cancelable: false },
        response: running,
      }),
      ({ requestId }: { requestId: string }) => ({
        name: `operations/reload-kms-${requestId}-${revision.slice(1, -1)}`,
        done: true,
        metadata: { target: "kms", state: "FAILED", resultsAvailable: false, cancelable: false },
        error: { code: 9, message: "KMS reload was not applied", details: [] },
      }),
    ],
  )
  assert.deepEqual(await api.reloadKms(revision), { success: true, partial: false })
  assert.deepEqual(await api.reloadKms(revision), { success: false, message: "KMS reload was not applied" })
  assert.deepEqual(
    calls.map((c) => [c.method, c.path]),
    [
      ["POST", "kms:reload"],
      ["POST", "kms:reload"],
    ],
  )
  assert.equal(calls[0].body?.etag, revision)
  assert.match(String(calls[0].body?.requestId), /^[a-f0-9-]{36}$/)
  assert.notEqual(calls[0].body?.requestId, calls[1].body?.requestId)

  const unsupported = client([], [], ["ReloadKms"])
  assert.equal(await unsupported.api.reloadKms(revision), undefined)
  assert.equal(unsupported.calls.length, 0)

  const missingRevision = client(["ReloadKms"], [])
  await assert.rejects(missingRevision.api.reloadKms(), /Invalid KMS key or revision/)
  assert.equal(missingRevision.calls.length, 0)

  const wrongName = client(
    ["ReloadKms"],
    [
      {
        name: "operations/reload-kms-wrong",
        done: true,
        metadata: { target: "kms", state: "SUCCEEDED", resultsAvailable: false, cancelable: false },
        response: running,
      },
    ],
  )
  await assert.rejects(wrongName.api.reloadKms(revision), /Invalid KMS key or revision/)
})

const localMethods = [
  "GetKmsLocalBackupStatus",
  "CreateKmsLocalBackup",
  "ValidateKmsLocalRestore",
  "CreateKmsLocalRestore",
  "AbortKmsLocalRestore",
]
const localBackup = {
  backupId: "backup-1",
  deploymentIdentity: "deployment-a",
  snapshotGeneration: "18446744073709551615",
  backupKekId: "kek-1",
  backupKekVersion: 1,
  sanitizedConfigIncluded: true,
  artifactCount: 3,
  manifestDigest: "a".repeat(64),
}
const report = {
  backupId: "backup-1",
  targetDeploymentIdentity: "deployment-a",
  blockers: [],
  conflicts: [],
  externalMismatches: [],
}
const planId = "b".repeat(64)
const restore = {
  bundle: "bundle-1",
  observed_generation: localBackup.snapshotGeneration,
  plan_id: planId,
  confirm_backup_id: report.backupId,
  confirm_conflict_policy: "restore-into-empty-target",
} as const

test("KMS local bundles use distinct signed V5 writes and restore exactly the confirmed plan", async () => {
  const config = {
    formatVersion: 1,
    backend: "local",
    defaultKeyId: null,
    allowInsecureDevDefaults: false,
    timeoutSecs: 30,
    retryAttempts: 3,
    enableCache: true,
    backendReference: { kind: "local", keyDir: "/keys", filePermissions: null, masterKeyConfigured: true },
  }
  const { api, calls } = client(localMethods, [
    {
      serviceStatus: "Configured",
      backend: "local",
      responsibility: "full-material",
      backupKekConfigured: true,
      exportSupported: true,
      deploymentIdentity: "deployment-a",
      backupRoot: "/bundles",
      targetKeyDir: "/keys",
      backupKekId: "kek-1",
      backupKekVersion: 1,
    },
    localBackup,
    localBackup,
    { report, planId, configComparison: { bundle: config, current: config, identical: true } },
    {
      backupId: "backup-1",
      snapshotGeneration: localBackup.snapshotGeneration,
      restoredKeyIds: ["key-1"],
      saltRestored: true,
      resumed: false,
    },
    { targetKeyDir: "/keys", aborted: true },
  ])
  assert.equal((await api.getKmsLocalBackupStatus()).target_key_dir, "/keys")
  assert.equal((await api.createKmsLocalBackup()).snapshot_generation, localBackup.snapshotGeneration)
  assert.equal((await api.createKmsLocalBackup("backup-1")).backup_id, "backup-1")
  const preview = await api.dryRunKmsLocalRestore(restore)
  assert.equal(preview.plan_id, planId)
  assert.equal(preview.report.backup_id, report.backupId)
  assert.equal(preview.config_comparison?.bundle.backend_reference.key_dir, "/keys")
  assert.deepEqual(await api.restoreLocalKms(restore), {
    backup_id: "backup-1",
    snapshot_generation: localBackup.snapshotGeneration,
    restored_key_ids: ["key-1"],
    salt_restored: true,
    resumed: false,
  })
  assert.deepEqual(await api.abortKmsLocalRestore("/keys"), { target_key_dir: "/keys", aborted: true })
  const ids = new Set()
  for (const i of [1, 2, 4, 5]) {
    assert.match(calls[i].path, /\?requestId=[0-9a-f-]{36}$/)
    ids.add(calls[i].path.split("?")[1])
  }
  assert.equal(ids.size, 4)
  assert.deepEqual(
    calls.map(({ method, path, body }) => [method, path.split("?")[0], body]),
    [
      ["GET", "kms/localBackupStatus", undefined],
      ["POST", "kmsLocalBackups", {}],
      ["POST", "kmsLocalBackups", { backupId: "backup-1" }],
      ["POST", "kmsLocalRestores:validate", { bundle: "bundle-1", observedGeneration: localBackup.snapshotGeneration }],
      [
        "POST",
        "kmsLocalRestores",
        {
          bundle: "bundle-1",
          observedGeneration: localBackup.snapshotGeneration,
          planId,
          confirmBackupId: "backup-1",
          confirmConflictPolicy: "restore-into-empty-target",
        },
      ],
      ["POST", "kmsLocalRestores:abort", { confirmTargetKeyDir: "/keys" }],
    ],
  )
  assert.equal(calls[0].path, "kms/localBackupStatus")
  assert.equal(calls[3].path, "kmsLocalRestores:validate")
})

test("KMS local restore fails closed on mismatched receipts, incomplete previews and unconfirmed writes", async () => {
  const blocked = { ...report, conflicts: [{ keyId: "key-1", kind: "key-already-exists", detail: "already present" }] }
  const { api, calls } = client(localMethods, [
    { report: blocked },
    { report },
    { report: { ...report, blockers: undefined }, planId },
    { targetKeyDir: "/other", aborted: true },
    { targetKeyDir: "/keys", aborted: false },
    localBackup,
    { backupId: "other", snapshotGeneration: "2", restoredKeyIds: [], saltRestored: true, resumed: false },
  ])
  await assert.rejects(api.restoreLocalKms({ ...restore, plan_id: "" }))
  await assert.rejects(api.restoreLocalKms({ ...restore, confirm_backup_id: "" }))
  await assert.rejects(api.restoreLocalKms({ ...restore, confirm_conflict_policy: undefined as never }))
  await assert.rejects(api.dryRunKmsLocalRestore({ ...restore, observed_generation: "18446744073709551616" }))
  await assert.rejects(api.createKmsLocalBackup("a/b"))
  await assert.rejects(api.abortKmsLocalRestore(""))
  assert.equal(calls.length, 0)
  const preview = await api.dryRunKmsLocalRestore({ bundle: "bundle-1", observed_generation: "0" })
  assert.equal(preview.report.conflicts[0].key_id, "key-1")
  assert.equal(preview.plan_id, undefined)
  assert.equal(calls[0].body?.observedGeneration, "0")
  await assert.rejects(api.dryRunKmsLocalRestore({ bundle: "bundle-1" }))
  await assert.rejects(api.dryRunKmsLocalRestore({ bundle: "bundle-1" }))
  await assert.rejects(api.abortKmsLocalRestore("/keys"))
  await assert.rejects(api.abortKmsLocalRestore("/keys"))
  await assert.rejects(api.createKmsLocalBackup("backup-2"))
  await assert.rejects(api.restoreLocalKms(restore))
  assert.equal(calls.length, 7)
})

test("KMS local writes never retry an operation on a denial, stale plan or lost receipt", async () => {
  for (const failure of [
    new Response(null, { status: 403 }),
    new Response(null, { status: 412 }),
    new TypeError("connection lost"),
  ]) {
    const { api, calls } = client(localMethods, [failure])
    await assert.rejects(api.restoreLocalKms(restore))
    assert.equal(calls.length, 1)
    assert.match(calls[0].path, /^kmsLocalRestores\?requestId=/)
  }
})

test("KMS local writes reuse only an unconfirmed request on an explicit retry", async () => {
  const restored = {
    backupId: report.backupId,
    snapshotGeneration: localBackup.snapshotGeneration,
    restoredKeyIds: [],
    saltRestored: true,
    resumed: false,
  }
  const aborted = { targetKeyDir: "/keys", aborted: true }
  const { api, calls } = client(localMethods, [
    new TypeError("connection lost"),
    localBackup,
    localBackup,
    new DOMException("deadline", "TimeoutError"),
    restored,
    restored,
    new Response(null, { status: 503 }),
    aborted,
    aborted,
  ])
  for (const write of [
    () => api.createKmsLocalBackup(),
    () => api.restoreLocalKms(restore),
    () => api.abortKmsLocalRestore("/keys"),
  ]) {
    const start = calls.length
    await assert.rejects(write())
    assert.equal(calls.length, start + 1)
    await write()
    assert.deepEqual(calls[start + 1], calls[start])
    await write()
    assert.notEqual(calls[start + 2].path, calls[start].path)
  }
  assert.equal(new Set(calls.map(({ path }) => path.split("?")[1])).size, 6)
})

test("KMS local retry IDs do not cross plans, explicit rejections, sessions or deployments", async () => {
  const lost = () => new TypeError("lost response")
  const inspect = (id: string) => ({ report: { ...report, targetDeploymentIdentity: id }, planId })
  const { api, calls } = client(localMethods, [
    inspect("a"),
    lost(),
    new Response(null, { status: 412 }),
    lost(),
    lost(),
    inspect("b"),
    lost(),
    lost(),
  ])
  await api.dryRunKmsLocalRestore(restore)
  await assert.rejects(api.restoreLocalKms(restore))
  await assert.rejects(api.restoreLocalKms(restore))
  assert.equal(calls[1].path, calls[2].path)
  await assert.rejects(api.restoreLocalKms(restore))
  assert.notEqual(calls[2].path, calls[3].path)
  const updatedPlan = { ...restore, plan_id: "c".repeat(64) }
  await assert.rejects(api.restoreLocalKms(updatedPlan))
  assert.notEqual(calls[3].path, calls[4].path)
  await api.dryRunKmsLocalRestore(restore)
  await assert.rejects(api.restoreLocalKms(updatedPlan))
  assert.notEqual(calls[4].path, calls[6].path)
  await assert.rejects(api.restoreLocalKms(updatedPlan))
  assert.equal(calls[6].path, calls[7].path)
  const other = client(localMethods, [inspect("b"), lost()])
  await other.api.dryRunKmsLocalRestore(restore)
  await assert.rejects(other.api.restoreLocalKms(updatedPlan))
  assert.notEqual(other.calls[1].path, calls[7].path)
})

test("KMS local writes retain the original ID for an unreadable receipt and clear it after a verified write", async () => {
  const { api, calls } = client(localMethods, [
    { ...localBackup, artifactCount: null },
    localBackup,
    new Response(null, { status: 403 }),
    localBackup,
  ])
  await assert.rejects(api.createKmsLocalBackup())
  await api.createKmsLocalBackup()
  assert.equal(calls[0].path, calls[1].path)
  await assert.rejects(api.createKmsLocalBackup())
  assert.notEqual(calls[1].path, calls[2].path)
  await api.createKmsLocalBackup()
  assert.notEqual(calls[2].path, calls[3].path)
})

test("KMS backup and abort use a fresh request ID after their input or deployment changes", async () => {
  const status = (deploymentIdentity: string) => ({
    serviceStatus: "Running",
    backupKekConfigured: true,
    exportSupported: true,
    targetKeyDir: "/keys",
    deploymentIdentity,
  })
  const timeout = () => new Response(null, { status: 408 })
  const { api, calls } = client(localMethods, [
    status("one"),
    timeout(),
    timeout(),
    timeout(),
    timeout(),
    status("two"),
    timeout(),
    timeout(),
  ])
  await api.getKmsLocalBackupStatus()
  await assert.rejects(api.createKmsLocalBackup())
  await assert.rejects(api.createKmsLocalBackup("named"))
  assert.notEqual(calls[1].path, calls[2].path)
  await assert.rejects(api.abortKmsLocalRestore("/keys"))
  await assert.rejects(api.abortKmsLocalRestore("/other"))
  assert.notEqual(calls[3].path, calls[4].path)
  await api.getKmsLocalBackupStatus()
  await assert.rejects(api.createKmsLocalBackup("named"))
  await assert.rejects(api.abortKmsLocalRestore("/other"))
  assert.notEqual(calls[2].path, calls[6].path)
  assert.notEqual(calls[4].path, calls[7].path)
})

test("KMS deletion-only revision reads are scoped to the exact key before confirmation", async () => {
  const pending = { ...current, state: "PENDING_DELETION", deleteTime: "2027-01-10T12:00:00Z" }
  for (const [action, method, suffix, prior, response] of [
    ["scheduleDelete", "ScheduleKmsKeyDeletion", ":scheduleDeletion", "Enabled", pending],
    ["cancelDeletion", "CancelKmsKeyDeletion", ":cancelDeletion", "PendingDeletion", current],
    ["forceDelete", "DestroyKmsKey", ":destroy", "PendingDeletion", {}],
  ] as const) {
    const row = {
      name: resource,
      state: prior === "Enabled" ? "ENABLED" : "PENDING_DELETION",
      keyUsage: "ENCRYPT_DECRYPT",
      etag: revision,
    }
    const { api, calls } = client(["ListKmsKeys", method], [{ kmsKeys: [row] }, response])
    const submit = await api.prepareKmsKeyAction(action, { ...key, status: prior }, 7, "deleteRevision")
    assert.ok(submit)
    assert.deepEqual(
      [...calls],
      [{ method: "GET", path: "kmsKeys?deleteRevisionFor=alias%2Fid%20%2B%252F%21%27*", body: undefined }],
    )
    if (action === "forceDelete") await assert.rejects(submit())
    assert.deepEqual(await submit(action === "forceDelete" ? key.key_id : undefined), { state: "SUCCEEDED" })
    assert.equal(calls.length, 2)
    assert.equal(calls[1].path, resource + suffix)
    assert.equal(calls[1].body?.etag, revision)
    if (action === "forceDelete") assert.equal(calls[1].body?.confirmKeyId, key.key_id)
    if (action === "scheduleDelete") assert.equal(calls[1].body?.pendingWindowInDays, 7)
  }
})

test("KMS deletion-only revisions reject wrong keys, nil or ambiguous rows and scope changes without retry", async () => {
  const methods = ["ListKmsKeys", "GetKmsKey", "ScheduleKmsKeyDeletion"]
  const row = { name: resource, state: "ENABLED", keyUsage: "ENCRYPT_DECRYPT", etag: revision }
  for (const response of [
    null,
    {},
    { kmsKeys: [] },
    { kmsKeys: [null] },
    { kmsKeys: [row, row] },
    { kmsKeys: [{ ...row, name: "kmsKeys/other" }] },
    { kmsKeys: [{ ...row, state: "DISABLED" }] },
    { kmsKeys: [{ ...row, etag: null }] },
    { kmsKeys: [{ ...row, etag: undefined }] },
    { kmsKeys: [{ ...row, etag: '"invalid"' }] },
    { kmsKeys: [{ ...row, etag: revision.toUpperCase() }] },
    { kmsKeys: [row], nextPageToken: "next" },
    { kmsKeys: [row], unreadableKeyIds: ["other"] },
    new Response(null, { status: 403 }),
  ]) {
    const { api, calls } = client(methods, [response])
    await assert.rejects(api.prepareKmsKeyAction("scheduleDelete", key, 7, "deleteRevision"))
    assert.equal(calls.length, 1)
    assert.match(calls[0].path, /^kmsKeys\?deleteRevisionFor=/)
  }
  for (const [action, method] of [
    ["enable", "EnableKmsKey"],
    ["disable", "DisableKmsKey"],
    ["rotate", "RotateKmsKey"],
  ] as const) {
    const { api, calls } = client([...methods, method], [])
    await assert.rejects(api.prepareKmsKeyAction(action, key, 7, "deleteRevision"))
    assert.deepEqual(calls, [])
  }
  const noList = client(["GetKmsKey", "ScheduleKmsKeyDeletion"], [])
  await assert.rejects(noList.api.prepareKmsKeyAction("scheduleDelete", key, 7, "deleteRevision"))
  assert.deepEqual(noList.calls, [])
  const denied = client(methods, [new Response(null, { status: 403 })])
  await assert.rejects(denied.api.prepareKmsKeyAction("scheduleDelete", key, 7))
  assert.deepEqual(
    denied.calls.map(({ path }) => path),
    [resource],
  )
})

test("KMS deletion revision reads never reuse a stale revision or fall back to a detail after rejection", async () => {
  const methods = ["ListKmsKeys", "GetKmsKey", "ScheduleKmsKeyDeletion"]
  for (const status of [403, 409]) {
    const { api, calls } = client(methods, [
      { kmsKeys: [{ name: resource, state: "ENABLED", keyUsage: "ENCRYPT_DECRYPT", etag: revision }] },
      new Response(null, { status }),
    ])
    const submit = await api.prepareKmsKeyAction("scheduleDelete", key, 7, "deleteRevision")
    assert.ok(submit)
    await assert.rejects(submit(), { status })
    assert.deepEqual(
      calls.map(({ method }) => method),
      ["GET", "POST"],
    )
    assert.equal(calls[1].body?.etag, revision)
  }
})

test("KMS capabilities refresh after a backend change without replacing the signed client", async () => {
  const methods = ["ConfigureKms", "ReconfigureKms", "StartKms"]
  const { api, calls } = client(
    methods,
    [stopped, running, localBackup, { ...running, provider: "aws" }],
    [...methods, "CreateKmsLocalBackup"],
  )
  await assert.rejects(api.createKmsLocalBackup())
  const local = { backend_type: "Local", key_dir: "/test/keys" } as const
  assert.deepEqual(await api.configureKms("ConfigureKms", local, revision), { success: true })
  methods.push("CreateKmsLocalBackup")
  assert.deepEqual(await api.startKms(), { success: true })
  assert.equal((await api.createKmsLocalBackup()).backup_id, localBackup.backupId)
  const remote = { backend_type: "AWS", region: "us-east-1" } as const
  assert.deepEqual(await api.configureKms("ReconfigureKms", remote, revision), { success: true })
  methods.pop()
  await assert.rejects(api.createKmsLocalBackup())
  assert.deepEqual(
    calls.map((call) => call.path.split("?")[0]),
    ["kms:configure", "kms:start", "kmsLocalBackups", "kms:reconfigure"],
  )
})

test("KMS local restore and abort invalidate cached capabilities without waiting for TTL expiry", async () => {
  const methods = ["AbortKmsLocalRestore"]
  const env = client(
    methods,
    [
      new Response(null, { status: 409 }),
      { targetKeyDir: "/keys", aborted: true },
      localBackup,
      new Response(null, { status: 412 }),
      {
        backupId: "backup-1",
        snapshotGeneration: localBackup.snapshotGeneration,
        restoredKeyIds: ["key-1"],
        saltRestored: true,
        resumed: false,
      },
      { kmsKeys: [current] },
    ],
    [...localMethods, "ListKmsKeys"],
  )
  const abortOnly = { status: false, backup: false, validateRestore: false, restore: false, abortRestore: true }
  const allLocal = { status: true, backup: true, validateRestore: true, restore: true, abortRestore: true }

  assert.deepEqual(await env.api.getKmsLocalBackupCapabilities(), abortOnly)
  assert.equal(env.discoveries, 1)
  assert.deepEqual(await env.api.getKmsLocalBackupCapabilities(), abortOnly)
  assert.equal(env.discoveries, 1)

  await assert.rejects(env.api.abortKmsLocalRestore("/keys"))
  assert.deepEqual(await env.api.getKmsLocalBackupCapabilities(), abortOnly)
  assert.equal(env.discoveries, 1)

  methods.splice(0, methods.length, ...localMethods)
  assert.deepEqual(await env.api.abortKmsLocalRestore("/keys"), { target_key_dir: "/keys", aborted: true })
  assert.deepEqual(await env.api.getKmsLocalBackupCapabilities(), allLocal)
  assert.equal(env.discoveries, 2)

  assert.equal((await env.api.createKmsLocalBackup()).backup_id, localBackup.backupId)
  assert.deepEqual(await env.api.getKmsLocalBackupCapabilities(), allLocal)
  assert.equal(env.discoveries, 2)

  await assert.rejects(env.api.restoreLocalKms(restore))
  assert.equal(await env.api.listKmsKeys(), undefined)
  assert.equal(env.discoveries, 2)

  methods.push("ListKmsKeys")
  assert.equal((await env.api.restoreLocalKms(restore)).backup_id, "backup-1")
  const page = await env.api.listKmsKeys()
  assert.equal(env.discoveries, 3)
  assert.equal(page?.keys?.[0].key_id, key.key_id)
})

const pathOffer = { name: "apiCapabilities", apiVersion: "v5", methods: ["GetKmsKey", "DisableKmsKey"] }
const strictOffer = { ...pathOffer, features: ["STRICT_PATH_SEGMENTS"] }

function keyClient(transport: ApiTransport, baseUrl = root) {
  return createAdminClient(new ApiClient(transport, { baseUrl, management: true }), transport, {
    signal: new AbortController().signal,
    errorHandler: new ApiErrorHandler(),
  })
}

test("V5 signs escaped key segments per session without changing the wire URL, query or S3 signing", async (t) => {
  const previous = process.env.NEXT_PUBLIC_API_PREFIX
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = previous
  })
  const credentials = { accessKeyId: "test", secretAccessKey: "secret", service: "s3", region: "us-east-1" }
  const requests: Request[] = []
  let offer: typeof pathOffer = strictOffer
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    const path = new URL(request.url).pathname
    if (path.endsWith("/apiCapabilities")) return Response.json(offer)
    const name = path.slice(path.indexOf("kmsKeys/")).replace(/:disable$/, "")
    return Response.json({ ...(request.method === "GET" ? current : updated), name })
  })

  async function checkSignature(request: Request, expected: string) {
    const upstream = new AwsV4Signer({
      ...credentials,
      url: request.url,
      method: request.method,
      datetime: request.headers.get("X-Amz-Date")!,
      headers: request.headers,
    })
    upstream.encodedPath = expected
    assert.ok(request.headers.get("Authorization") === (await upstream.authHeader()), expected)
  }

  for (const prefix of ["/proxy", ""]) {
    process.env.NEXT_PUBLIC_API_PREFIX = prefix
    const base = "https://admin.example.test" + prefix + "/rustfs/admin/v5/"
    const signer = new AwsClient(credentials)
    for (offer of [strictOffer, pathOffer]) {
      const admin = keyClient(signer, base)
      requests.length = 0
      for (const [id, segment, legacy] of [
        ["plain-key", "plain-key", "plain-key"],
        ["key/a", "key%2Fa", "key/a"],
        ["kmsKeys/archive%2Fkey", "kmsKeys%2Farchive%252Fkey", "kmsKeys/archive%252Fkey"],
        ["key +% 甲", "key%20%2B%25%20%E7%94%B2", "key%20%2B%25%20%E7%94%B2"],
      ]) {
        const expected = "/rustfs/admin/v5/kmsKeys/" + (offer === strictOffer ? segment : legacy)
        const key = { key_id: id, status: "Active" }
        const detail = await admin.getKmsKey(id, { impact: true })
        assert.equal(detail?.key_metadata?.key_id, id)
        assert.equal(requests.at(-1)?.url, base + "kmsKeys/" + segment + "?includeImpact=true")
        await checkSignature(requests.at(-1)!, expected)
        const submit = await admin.prepareKmsKeyAction("disable", key, 7)
        assert.ok(submit)
        await submit()
        assert.equal(requests.at(-1)?.url, base + "kmsKeys/" + segment + ":disable")
        await checkSignature(requests.at(-1)!, expected + "%3Adisable")
      }
      assert.equal(requests.filter((req) => req.url === base + "apiCapabilities").length, 1)
      assert.equal(requests.filter((req) => req.method === "POST").length, 4)
      assert.equal(requests.length, 13)
      await checkSignature(
        await signer.sign("https://admin.example.test" + prefix + "/bucket/key%2Fa"),
        "/bucket/key/a",
      )
    }
  }
})

test("expired capabilities must refresh before a prepared encoded-key write without guessing or replay", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  for (const failure of [
    new Response(null, { status: 503 }),
    Response.json(pathOffer, { status: 202 }),
    Response.json(pathOffer, { status: 206 }),
    Response.json({ ...pathOffer, features: [true] }),
    Response.json({ ...pathOffer, features: ["STRICT_PATH_SEGMENTS", "STRICT_PATH_SEGMENTS"] }),
    Response.json({ ...pathOffer, features: ["STRICT_PATH_SEGMENTS "] }),
    Response.json({ ...pathOffer, methods: [...pathOffer.methods, " GetKmsKey"] }),
  ]) {
    const replies = [
      Response.json(strictOffer),
      Response.json(current),
      failure,
      Response.json(pathOffer),
      Response.json(current),
    ]
    const calls: string[] = []
    const admin = keyClient({
      async fetch(input, init) {
        calls.push(init?.method + " " + String(input).slice(root.length))
        return replies.shift()!
      },
    })
    const submit = await admin.prepareKmsKeyAction("disable", key, 7)
    assert.ok(submit)
    now += 61_000
    await assert.rejects(submit())
    assert.deepEqual(calls, ["GET apiCapabilities", "GET " + resource, "GET apiCapabilities"])
    assert.equal((await admin.getKmsKey(key.key_id))?.key_metadata?.key_id, key.key_id)
    assert.deepEqual(calls.slice(3), ["GET apiCapabilities", "GET " + resource])
  }
})

test("a literal %2F in a key needs no extra discovery or retry when signing a prepared write", async (t) => {
  let now = Date.now()
  t.mock.method(Date, "now", () => now)
  const name = "kmsKeys/literal%252Fkey"
  const calls: string[] = []
  const admin = keyClient({
    async fetch(input) {
      const path = String(input).slice(root.length)
      calls.push(path)
      if (path === "apiCapabilities") return Response.json(strictOffer)
      if (path === name) return Response.json({ ...current, name })
      return new Response(null, { status: 403 })
    },
  })
  const submit = await admin.prepareKmsKeyAction("disable", { key_id: "literal%2Fkey", status: "Active" }, 7)
  assert.ok(submit)
  now += 61_000
  await assert.rejects(submit(), { status: 403 })
  assert.deepEqual(calls, ["apiCapabilities", name, name + ":disable"])
})
