import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { createAdminClient } from "@/lib/admin-client"
import { policyWriteError, policyWriteMethods, policyWrites } from "@/lib/admin-policy-writes"
import { adminV5 } from "@/lib/admin-v5-contract"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"

const methods = ["GetPolicy", ...policyWriteMethods]
const base = "https://admin.example.test/proxy/rustfs/admin"
const id = "daily + %20 数据"
const name = "policies/" + id
const etag = '"' + "a".repeat(64) + '"'
const receipt = { name, etag: '"' + "b".repeat(64) + '"', builtIn: false }
const resource = { name, builtIn: false, etag, document: { Statement: [{ Effect: "Allow", Action: "s3:ListBucket" }] } }
const text = JSON.stringify({
  Statement: [{ Effect: "Allow", Action: ["s3:GetObject"], Resource: ["arn:aws:s3:::测试/*"] }],
})

function fixture(
  replies: Array<Response | Error>,
  offered: string[] = methods,
  configured: string[] = methods,
  mode: "legacy" | "auto" = "auto",
) {
  const requests: { url: URL; init: Parameters<ApiTransport["fetch"]>[1] }[] = []
  const session = new AbortController()
  const transport: ApiTransport = {
    async fetch(input, init) {
      const url = new URL(String(input))
      if (url.href === base + "/v5/apiCapabilities") {
        return Response.json({ name: "apiCapabilities", apiVersion: "v5", methods: offered })
      }
      requests.push({ url, init })
      const response = replies.shift()
      assert.ok(response, "Unexpected policy request")
      if (response instanceof Error) throw response
      return response
    },
  }
  const errorHandler = new ApiErrorHandler()
  const api = new ApiClient(transport, { baseUrl: base + "/v5", errorHandler })
  const admin = createAdminClient(api, transport, {
    methods: mode === "legacy" ? "" : configured.join(","),
    errorHandler,
    signal: session.signal,
    accessKeyId: "operator",
  })
  return { admin, requests, session }
}

test("policy creation, editing and removal bind independent request IDs and the original detail revision", async () => {
  const { admin, requests } = fixture([receipt, resource, receipt, resource, {}].map((value) => Response.json(value)))
  const create = await admin.getPolicyCreator()
  assert.ok(create)
  await create(id, text)
  const edit = await admin.getPolicyForEdit(id, true)
  assert.ok(edit)
  assert.deepEqual(edit.policy, resource.document)
  await assert.rejects(edit.save("different", text))
  await edit.save(id, text)
  const remove = await admin.preparePolicyDeletion(id, true)
  assert.ok(remove)
  assert.equal(requests.length, 4)
  await remove()
  await assert.rejects(remove())
  await assert.rejects(edit.save(id, text))
  await assert.rejects(create(id, text))
  const collection = "/proxy/rustfs/admin/v5/policies"
  const path = collection + "/" + encodeURIComponent(id)
  assert.deepEqual(
    requests.map(({ url, init }) => [init?.method, url.pathname]),
    [
      ["POST", collection],
      ["GET", path],
      ["PATCH", path],
      ["GET", path],
      ["DELETE", path],
    ],
  )
  const [post, , patch, , deletion] = requests
  const ids = [post, patch, deletion].map(({ url }) => url.searchParams.get("requestId"))
  for (const key of ids) assert.match(key!, /^[a-f0-9-]{36}$/i)
  assert.equal(new Set(ids).size, 3)
  assert.deepEqual(Object.fromEntries(post.url.searchParams), { policyId: id, requestId: ids[0] })
  assert.deepEqual(Object.fromEntries(patch.url.searchParams), { updateMask: "document", requestId: ids[1] })
  assert.deepEqual(Object.fromEntries(deletion.url.searchParams), { etag, requestId: ids[2] })
  assert.equal(deletion.init?.body, undefined)
  assert.deepEqual(JSON.parse(String(post.init?.body)), { document: JSON.parse(text) })
  assert.deepEqual(JSON.parse(String(patch.init?.body)), { document: JSON.parse(text), name, etag })
  for (const { init } of [post, patch]) {
    assert.equal(
      new Headers(init?.headers).get("X-Amz-Content-Sha256"),
      createHash("sha256").update(String(init?.body)).digest("hex"),
    )
    assert.equal(init?.redirect, "error")
  }
})

test("listing and deleting policies needs no permission to read the document when the list supplies a revision", async () => {
  const offers = ["ListPolicies", "DeletePolicy"]
  const { admin, requests } = fixture(
    [
      Response.json({
        policies: [
          { name, builtIn: false, etag },
          { name: "policies/readonly", builtIn: true },
        ],
      }),
      Response.json({}),
    ],
    offers,
    offers,
  )
  const { rows } = await admin.listPolicies({ pageSize: 50, search: "" })
  assert.deepEqual(rows, [
    { name: id, builtIn: false, etag },
    { name: "readonly", builtIn: true },
  ])
  const remove = await admin.preparePolicyDeletion(id, false, rows[0].etag)
  assert.ok(remove)
  assert.equal(requests.length, 1)
  await remove()
  await assert.rejects(remove())
  assert.deepEqual(
    requests.map(({ init }) => init?.method),
    ["GET", "DELETE"],
  )
  assert.equal(requests[1].url.pathname, "/proxy/rustfs/admin/v5/policies/" + encodeURIComponent(id))
  assert.equal(requests[1].url.searchParams.get("etag"), etag)
})

test("a listed revision never falls back to a newer detail, a reserved name or an unconditional delete", async () => {
  const { admin, requests } = fixture([Response.json({}, { status: 409 })])
  await assert.rejects(admin.preparePolicyDeletion("readonly", true, etag))
  await assert.rejects(admin.preparePolicyDeletion(id, true, "malformed"))
  assert.equal(requests.length, 0)
  const remove = await admin.preparePolicyDeletion(id, true, etag)
  assert.ok(remove)
  await assert.rejects(remove(), { status: 409 })
  await assert.rejects(remove())
  assert.deepEqual(
    requests.map(({ init }) => init?.method),
    ["DELETE"],
  )
  assert.equal(requests[0].url.searchParams.get("etag"), etag)
})

test("disabled, unsupported and legacy policy writes choose the original flow only before dispatch", async () => {
  for (const { admin, requests } of [
    fixture([], [], methods),
    fixture([], methods, []),
    fixture([], methods, methods, "legacy"),
  ]) {
    assert.equal(await admin.getPolicyCreator(), undefined)
    assert.equal(await admin.getPolicyForEdit(id, false), undefined)
    assert.equal(await admin.preparePolicyDeletion(id, false), undefined)
    assert.equal(requests.length, 0)
  }
  for (const { admin, requests } of [
    fixture([], [...policyWriteMethods]),
    fixture([], methods, [...policyWriteMethods]),
    fixture([]),
  ]) {
    await assert.rejects(admin.getPolicyForEdit(id, false), { status: 403 })
    await assert.rejects(admin.preparePolicyDeletion(id, false), { status: 403 })
    assert.equal(requests.length, 0)
  }
  for (const { admin, requests } of [
    fixture([], [...policyWriteMethods]),
    fixture([], methods, [...policyWriteMethods]),
  ]) {
    await assert.rejects(admin.getPolicyForEdit(id, true))
    await assert.rejects(admin.preparePolicyDeletion(id, true))
    assert.equal(requests.length, 0)
  }
})

test("policy mutations reject reserved names, invalid documents, mismatched resources and missing revisions", async () => {
  const { admin, requests } = fixture([])
  const create = await admin.getPolicyCreator()
  assert.ok(create)
  for (const invalid of [
    "consoleAdmin",
    "readonly",
    "KMSKeyUser",
    "bad,name",
    "x/y",
    "name__XLDIR__",
    "试".repeat(86),
  ]) {
    await assert.rejects(create(invalid, text))
    await assert.rejects(admin.getPolicyForEdit(invalid, true))
    await assert.rejects(admin.preparePolicyDeletion(invalid, true))
  }
  for (const invalid of ["{", "null", "[]", "1", JSON.stringify({ payload: "x".repeat(1024 * 1024) })])
    await assert.rejects(create(id, invalid))
  assert.equal(requests.length, 0)
  for (const bad of [
    { builtIn: true },
    { name: "policies/other" },
    { etag: undefined },
    { etag: '"short"' },
    { document: null },
    { document: { Statement: [null] } },
  ]) {
    const { admin, requests } = fixture([
      Response.json({ ...resource, ...bad }),
      Response.json({ ...resource, ...bad }),
    ])
    await assert.rejects(admin.getPolicyForEdit(id, true))
    await assert.rejects(admin.preparePolicyDeletion(id, true))
    assert.deepEqual(
      requests.map(({ init }) => init?.method),
      ["GET", "GET"],
    )
  }
})

test("the original policy JSON reaches validation with duplicate condition keys intact", async () => {
  const { admin, requests } = fixture([Response.json({}, { status: 400 })])
  const create = await admin.getPolicyCreator()
  assert.ok(create)
  const raw = '{"Statement":[{"Condition":{"StringEquals":{"s3:prefix":"a","s3:prefix":"b"}}}]}'
  await assert.rejects(create(id, raw), { status: 400 })
  assert.equal(requests[0].init?.body, '{"document":' + raw + "}")
})

test("a rejected, disconnected or malformed policy response never triggers a legacy write, replay or revision refresh", async () => {
  for (const failure of [403, 409, 412, 503, "disconnect", "malformed"]) {
    for (const operation of ["create", "update", "delete"]) {
      const response =
        typeof failure === "number"
          ? Response.json({}, { status: failure })
          : failure === "disconnect"
            ? new Error("Connection lost")
            : Response.json({ name: "policies/other" })
      const { admin, requests } = fixture(operation === "create" ? [response] : [Response.json(resource), response])
      const save =
        operation === "create"
          ? await admin.getPolicyCreator()
          : operation === "update"
            ? (await admin.getPolicyForEdit(id, true))?.save
            : await admin.preparePolicyDeletion(id, true)
      assert.ok(save)
      await assert.rejects(save(id, text))
      await assert.rejects(save(id, text))
      await assert.rejects(save(id, JSON.stringify(resource.document)))
      assert.deepEqual(
        requests.map(({ init }) => init?.method),
        operation === "create" ? ["POST"] : ["GET", operation === "update" ? "PATCH" : "DELETE"],
      )
    }
  }
  assert.equal(policyWriteError({ status: 403 }, "Save Failed"), "Access Denied")
  assert.equal(
    policyWriteError({ status: 409, reason: "ETAG_MISMATCH" }, "Save Failed"),
    "Configuration changed. Refresh and try again.",
  )
  assert.equal(
    policyWriteError({ status: 412, reason: "POLICY_IN_USE" }, "Delete Failed"),
    "Remove the policy assignments first.",
  )
  assert.equal(policyWriteError({ status: 412, reason: "POLICY_IN_USE" }, "Save Failed"), "Save Failed")
  assert.equal(policyWriteError({ status: 412, reason: "OTHER" }, "Delete Failed"), "Delete Failed")
  assert.equal(policyWriteError({ status: 409, reason: "POLICY_IN_USE" }, "Delete Failed"), "Delete Failed")
})

test("a changed session or revoked capability invalidates the prepared writer without consuming a new snapshot", async () => {
  const { admin, requests, session } = fixture([Response.json(resource)])
  const remove = await admin.preparePolicyDeletion(id, true)
  assert.ok(remove)
  session.abort()
  await assert.rejects(remove())
  assert.equal(requests.length, 1)
  let enabled = true
  const current = policyWrites(
    async () => enabled,
    async (route) => {
      assert.equal(route, adminV5.GetPolicy)
      return resource
    },
    new AbortController().signal,
  )
  const edit = await current.getPolicyForEdit(id, true)
  assert.ok(edit)
  enabled = false
  await assert.rejects(edit.save(id, text), /unavailable/)
})

test("an explicit 400 accepts only a corrected policy draft, with a fresh request ID and the original edit revision", async () => {
  const invalid = '{"Statement":[{}]}'
  for (const editing of [false, true]) {
    const replies = [Response.json({}, { status: 400 }), Response.json(receipt)]
    if (editing) replies.unshift(Response.json(resource))
    const { admin, requests } = fixture(replies)
    const save = editing ? (await admin.getPolicyForEdit(id, true))?.save : await admin.getPolicyCreator()
    assert.ok(save)
    await assert.rejects(save(id, invalid), { status: 400 })
    await assert.rejects(save(id, invalid), /unavailable/)
    await save(id, text)
    await assert.rejects(save(id, invalid), /unavailable/)
    const writes = requests.filter(({ init }) => init?.method !== "GET")
    assert.equal(writes.length, 2)
    assert.ok(writes.every(({ init }) => init?.method === (editing ? "PATCH" : "POST")))
    assert.notEqual(writes[0].url.searchParams.get("requestId"), writes[1].url.searchParams.get("requestId"))
    for (const [index, { init }] of writes.entries()) {
      const sent = JSON.parse(String(init?.body))
      assert.deepEqual(sent.document, JSON.parse(index ? text : invalid))
      assert.equal(sent.etag, editing ? etag : undefined)
    }
  }
})

test("fixing only an invalid new policy name is a new submission, not a replay", async () => {
  const { admin, requests } = fixture([Response.json({}, { status: 400 }), Response.json(receipt)])
  const create = await admin.getPolicyCreator()
  assert.ok(create)
  await assert.rejects(create("old-policy", text), { status: 400 })
  await create(id, text)
  assert.deepEqual(
    requests.map(({ url }) => url.searchParams.get("policyId")),
    ["old-policy", id],
  )
  assert.notEqual(requests[0].url.searchParams.get("requestId"), requests[1].url.searchParams.get("requestId"))
})
