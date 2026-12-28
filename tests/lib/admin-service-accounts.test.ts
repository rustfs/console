import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { serviceAccountDeletionBatch, serviceAccountDirectory } from "@/lib/admin-directory"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { serviceAccountPatch } from "@/lib/service-account"

const root = "https://admin.example.test/edge/rustfs/admin/v5/"
const methods = [
  "GetServiceAccount",
  "CreateServiceAccount",
  "IssueServiceAccount",
  "UpdateServiceAccount",
  "RotateServiceAccountSecret",
  "DeleteServiceAccount",
]
const id = "key+%:1"
const resource = "serviceAccounts/key%2B%25%3A1"
const record = {
  name: "serviceAccounts/" + id,
  accessKey: id,
  parent: "users/alice",
  enabled: true,
  impliedPolicy: true,
  etag: '"' + "a".repeat(64) + '"',
}
const secret = "temporary-test-only"
const supplied = { accessKey: id, secretKey: secret, displayName: "fixture", description: "note" }
const changed = { ...record, etag: '"' + "b".repeat(64) + '"' }
const denied = (status: number) => Response.json({ error: { message: secret } }, { status })

function client(results: unknown[], advertised = methods, configured = methods) {
  const calls: Array<{ route: string; verb?: string; query: Record<string, string>; body?: Record<string, unknown> }> =
    []
  const transport: ApiTransport = {
    async fetch(input, init) {
      const url = String(input)
      if (url === root + "apiCapabilities")
        return Response.json({
          name: "apiCapabilities",
          apiVersion: "v5",
          methods: ["GetApiCapabilities", ...advertised],
          supportedViews: advertised.includes("GetServiceAccount")
            ? [{ method: "GetServiceAccount", views: ["BASIC", "WITH_PARENT_POLICY"] }]
            : [],
        })
      assert.ok(url.startsWith(root))
      const [route, params] = url.slice(root.length).split("?")
      const body = init?.body ? String(init.body) : undefined
      calls.push({
        route,
        verb: init?.method,
        query: Object.fromEntries(new URLSearchParams(params)),
        body: body ? JSON.parse(body) : undefined,
      })
      assert.equal(init?.cache, "no-store")
      if (body)
        assert.equal(
          new Headers(init?.headers).get("x-amz-content-sha256"),
          createHash("sha256").update(body).digest("hex"),
        )
      const next = results.shift()
      const result = typeof next === "function" ? await next() : next
      if (result instanceof Error) throw result
      return result instanceof Response ? result : Response.json(result, { headers: { "cache-control": "no-store" } })
    },
  }
  const errorHandler = new ApiErrorHandler({})
  const old = new ApiClient(transport, { baseUrl: root.replace("/v5/", "/v3"), errorHandler })
  const api = createAdminClient(old, transport, {
    mode: "auto",
    accessKeyId: "alice",
    signal: new AbortController().signal,
    methods: configured.join(","),
    errorHandler,
  })
  return { api, calls }
}

test("create preserves supplied credentials locally and issuance sends neither credential nor replay ID", async () => {
  const { api, calls } = client([record, { serviceAccount: { ...record, parent: "users/bob" }, secretKey: secret }])
  const creator = await api.getServiceAccountCreator()
  assert.deepEqual(await creator?.create?.(supplied), { credentials: { accessKey: id, secretKey: secret } })
  assert.deepEqual(calls[0].body, { ...supplied, parent: "users/alice" })
  assert.equal(calls[0].route, "serviceAccounts")
  assert.match(calls[0].query.requestId, /^[0-9a-f-]{36}$/)
  const delegate = await api.getServiceAccountCreator("bob")
  assert.deepEqual(await delegate?.issue?.({ description: "note" }), {
    credentials: { accessKey: id, secretKey: secret },
  })
  assert.deepEqual(calls[1], {
    route: "serviceAccounts:issue",
    verb: "POST",
    query: {},
    body: { description: "note", parent: "users/bob" },
  })
  await assert.rejects(delegate!.issue!({}))
  assert.equal(calls.length, 2)
})

test("a failed, lost or unsafe issuance is never repeated or reflected in errors", async () => {
  for (const response of [
    new Error(secret),
    denied(403),
    denied(503),
    Response.json({ serviceAccount: record, secretKey: secret }),
    { serviceAccount: record, secretKey: "short" },
  ]) {
    const { api, calls } = client([response])
    const creator = await api.getServiceAccountCreator("alice")
    await assert.rejects(creator!.issue!({}), (error) => error instanceof Error && !error.message.includes(secret))
    await assert.rejects(creator!.issue!({}))
    assert.equal(calls.length, 1)
  }
})

test("edit and rotate use the exact read generation and never combine secret and metadata writes", async () => {
  const { api, calls } = client([record, { ...changed, enabled: false }, record, changed])
  const row = await api.getServiceAccountForEdit(id)
  await row!.changes!.update!({ enabled: false, description: "" })
  assert.equal(calls[1].verb, "PATCH")
  assert.equal(calls[1].route, resource)
  assert.deepEqual(calls[1].body, { name: record.name, etag: record.etag, enabled: false, description: "" })
  assert.deepEqual(calls[1].query.updateMask.split(",").sort(), ["description", "enabled"])
  await assert.rejects(row!.changes!.rotate!(secret))
  const again = await api.getServiceAccountForEdit(id)
  await again!.changes!.rotate!(secret)
  assert.deepEqual(calls[3], {
    route: resource + ":rotateSecret",
    verb: "POST",
    query: {},
    body: { etag: record.etag, newSecretKey: secret },
  })
  assert.equal(calls.length, 4)
})

test("conditional writes reject stale revisions, missing prerequisite views, changed owners and substitutions", async () => {
  for (const result of [denied(409), denied(403), { ...changed, parent: "users/bob" }]) {
    const { api, calls } = client([record, result])
    const row = await api.getServiceAccountForEdit(id)
    await assert.rejects(row!.changes!.rotate!(secret), (e) => e instanceof Error && !e.message.includes(secret))
    await assert.rejects(row!.changes!.rotate!(secret))
    assert.equal(calls.length, 2)
  }
  const isolated = client([], ["UpdateServiceAccount", "DeleteServiceAccount"])
  const mismatch = client([record])
  await assert.rejects(mismatch.api.getServiceAccountForEdit(id, "bob"))
  assert.deepEqual(
    mismatch.calls.map((c) => c.verb),
    ["GET"],
  )
  await assert.rejects(isolated.api.getServiceAccountForEdit(id))
  await assert.rejects(isolated.api.prepareServiceAccountDeletion([id]))
  assert.deepEqual(isolated.calls, [])
  const old = client([], [])
  assert.equal(await old.api.getServiceAccountCreator(), undefined)
  assert.equal(await old.api.getServiceAccountForEdit(id), undefined)
  assert.equal(await old.api.prepareServiceAccountDeletion([id]), undefined)
  assert.equal(old.calls.length, 0)
})

test("deletion binds all visible generations before confirmation and consumes the selection once", async () => {
  const two = { ...changed, name: "serviceAccounts/two", accessKey: "two" }
  const { api, calls } = client([record, two, {}, {}])
  const remove = await api.prepareServiceAccountDeletion([id, "two"], "alice")
  assert.deepEqual(
    calls.map((c) => [c.verb, c.query.view]),
    [
      ["GET", "BASIC"],
      ["GET", "BASIC"],
    ],
  )
  await remove!()
  await assert.rejects(remove!())
  assert.deepEqual(
    calls.slice(2).map((c) => [c.verb, c.route, c.query.etag, c.body]),
    [
      ["DELETE", resource, record.etag, undefined],
      ["DELETE", "serviceAccounts/two", two.etag, undefined],
    ],
  )
  for (const bad of [denied(403), { ...two, etag: undefined }, { ...two, parent: "users/bob" }, record]) {
    const probe = client([record, bad])
    await assert.rejects(probe.api.prepareServiceAccountDeletion([id, "two"], "alice"))
    assert.ok(probe.calls.every((c) => c.verb === "GET"))
  }
})

test("separate opt-ins do not turn manual creation into issuance or metadata editing into rotation", async () => {
  const { api, calls } = client([record, record], methods, [
    "CreateServiceAccount",
    "GetServiceAccount",
    "RotateServiceAccountSecret",
  ])
  const creator = await api.getServiceAccountCreator("alice")
  assert.equal(creator?.issue, undefined)
  await creator!.create!(supplied)
  const entry = await api.getServiceAccountForEdit(id)
  assert.equal(entry?.changes?.update, undefined)
  assert.equal(typeof entry?.changes?.rotate, "function")
  assert.deepEqual(
    calls.map((c) => c.verb),
    ["POST", "GET"],
  )
})

test("failed conditional update or delete cannot fall back or fetch a fresh generation", async () => {
  for (const method of ["PATCH", "DELETE"]) {
    const { api, calls } = client([record, denied(409)])
    const remove = method === "DELETE" ? await api.prepareServiceAccountDeletion([id], "alice") : undefined
    const entry = remove ? undefined : await api.getServiceAccountForEdit(id)
    const submit = remove ?? (() => entry!.changes!.update!({ description: "new" }))
    await assert.rejects(submit(), (error) => error instanceof Error && !error.message.includes(secret))
    await assert.rejects(submit())
    assert.deepEqual(
      calls.map((c) => c.verb),
      ["GET", method],
    )
  }
})

test("bulk deletion bounds reads and writes and never starts a write for an unreadable selection", async () => {
  const keys = Array.from({ length: 11 }, (_, i) => "svc" + i)
  let count = 0,
    peak = 0
  const delay = (value: unknown) => async () => {
    peak = Math.max(peak, ++count)
    await new Promise((resolve) => setImmediate(resolve))
    count--
    return value
  }
  const snapshots = keys.map((accessKey) => delay({ ...record, name: "serviceAccounts/" + accessKey, accessKey }))
  const bad = client([...snapshots.slice(0, -1), denied(403)])
  await assert.rejects(bad.api.prepareServiceAccountDeletion(keys))
  assert.equal(peak, 4)
  assert.equal(bad.calls.length, 11)
  assert.ok(bad.calls.every((c) => c.verb === "GET"))
  const good = client([...snapshots, ...keys.map(() => delay({}))])
  const remove = await good.api.prepareServiceAccountDeletion(keys)
  peak = 0
  await remove!()
  assert.equal(peak, 4)
  assert.equal(good.calls.filter((c) => c.verb === "DELETE").length, 11)
})

test("metadata editing does not widen an explicit policy or clear fields the operator left alone", () => {
  const before = { name: "key", description: "", expiry: "2030-01-01T00:00:00.000Z", status: "on" }
  assert.deepEqual(serviceAccountPatch(before, { ...before, description: "new" }), { description: "new" })
  assert.deepEqual(serviceAccountPatch(before, { ...before, expiry: null, status: "off" }), {
    expireTime: "1970-01-01T00:00:00Z",
    enabled: false,
  })
  assert.deepEqual(serviceAccountPatch(before, before, null), { policy: {} })
  assert.throws(() => serviceAccountPatch(before, before, "{}"))
  assert.deepEqual(serviceAccountPatch(before, before, '{"Statement":[{"Effect":"Deny"}]}'), {
    policy: { Statement: [{ Effect: "Deny" }] },
  })
})

test("service account batches bind selection order, owner and revisions to the listed page", () => {
  const second = { ...changed, name: "serviceAccounts/second", accessKey: "second" }
  const { rows } = serviceAccountDirectory.page({ serviceAccounts: [record, second] })
  const [firstRow, secondRow] = rows
  const request = serviceAccountDeletionBatch(rows, [secondRow, firstRow], "alice")
  assert.deepEqual(request, [
    { name: second.name, etag: second.etag },
    { name: record.name, etag: record.etag },
  ])
  assert.throws(() => serviceAccountDeletionBatch(rows, [secondRow, firstRow], "bob"))
  assert.throws(() => serviceAccountDeletionBatch(rows, rows, undefined))
  assert.throws(() => serviceAccountDeletionBatch(rows, [secondRow, secondRow], "alice"))
  assert.throws(() => serviceAccountDeletionBatch(rows, [firstRow, { ...secondRow }], "alice"))
  assert.deepEqual(serviceAccountDeletionBatch(rows, [firstRow], "alice"), [{ name: record.name, etag: record.etag }])
  assert.throws(() => serviceAccountDeletionBatch(rows, [], "alice"))
  for (const etag of [undefined, '"old"']) {
    const outdated = serviceAccountDirectory.page({ serviceAccounts: [record, { ...second, etag }] }).rows
    assert.throws(() => serviceAccountDeletionBatch(outdated, outdated, "alice"))
  }
  const mixed = serviceAccountDirectory.page({ serviceAccounts: [record, { ...second, parent: "users/bob" }] }).rows
  assert.throws(() => serviceAccountDeletionBatch(mixed, mixed, "alice"))
})

test("service account batch recovers its own mixed result by ID without another delete", async () => {
  const enabled = ["BatchDeleteServiceAccounts", "GetOperation"]
  const replies: unknown[] = [new Error("lost receipt")]
  const { api, calls } = client(replies, enabled, enabled)
  const requests = [
    { name: "serviceAccounts/second", etag: changed.etag },
    { name: record.name, etag: record.etag },
  ]
  const submit = await api.prepareIamBatch("BatchDeleteServiceAccounts", requests)
  assert.ok(submit)
  const receipt = await submit()
  const requestId = calls[0].body?.requestId
  assert.match(String(requestId), /^[a-f0-9-]{36}$/)
  assert.equal(receipt.name, "operations/batch-delete-service-accounts-" + requestId)
  assert.deepEqual(calls, [
    { route: "serviceAccounts:batchDelete", verb: "POST", query: {}, body: { requestId, requests } },
  ])
  replies.push({
    name: receipt.name,
    done: true,
    metadata: {
      target: "serviceAccounts",
      totalCount: 2,
      succeededCount: 1,
      cancelable: false,
      resultsAvailable: true,
      state: "PARTIAL",
      failedRequests: { "1": { code: 10, message: "Stale revision" } },
    },
    response: {},
  })
  assert.deepEqual(await receipt.check(), { done: true, failedIndices: [1], conflictIndices: [1], unconfirmed: false })
  await assert.rejects(submit())
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], { route: receipt.name, verb: "GET", query: {}, body: undefined })
})
