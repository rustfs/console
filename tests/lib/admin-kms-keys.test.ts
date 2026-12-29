import assert from "node:assert/strict"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"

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
  const transport: ApiTransport = {
    async fetch(input, init) {
      const path = String(input)
      if (path === root + "apiCapabilities")
        return Response.json({ name: "apiCapabilities", apiVersion: "v5", methods: ["GetApiCapabilities", ...methods] })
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
  return { api, calls }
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
  assert.deepEqual(await api.reloadKms(revision), { success: true })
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
