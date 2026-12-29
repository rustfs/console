import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"
import { isTargetSecret } from "@/lib/target-form"

const base = "https://admin.test/prefix/rustfs/admin/"
const permissions = { canRead: true, canManageAction: true }
const provider = "webhook"
const fields = [
  { key: "endpoint", value: "https://notify.test" },
  { key: "auth_token", value: "private-fixture" },
]
const resources = [
  { list: "listAuditTargets", prefix: "auditTargets", kind: "AuditTarget" },
  { list: "listNotificationTargets", prefix: "notificationTargets", kind: "NotificationTarget" },
] as const
for (const { list, prefix, kind } of resources) {
  const id = "webhook:main"
  const row = {
    name: prefix + "/" + id,
    state: "UNKNOWN",
    enabled: true,
    source: "CONFIG",
    kind: provider,
    settings: {},
    etag: '"v1"',
    ...(list === "listNotificationTargets" ? { arn: "arn:rustfs:sqs:us-east-1:main:webhook" } : {}),
  }
  const changed = { ...row, enabled: false, state: "DISABLED", etag: '"v2"' }
  const page = { [prefix]: [row], moduleStatus: { state: "AVAILABLE" }, moduleEnabled: true }
  const methods = ["List" + kind + "s", "Create" + kind, "Update" + kind, "Delete" + kind]
  function fixture(responses: Response[], offered = methods, configured = methods, mode: "auto" | "legacy" = "auto") {
    const requests: Array<{ url: URL; init: Parameters<ApiTransport["fetch"]>[1] }> = []
    const transport: ApiTransport = {
      async fetch(input, init) {
        const url = new URL(String(input))
        requests.push({ url, init })
        if (url.href === base + "v5/apiCapabilities")
          return Response.json({ name: "apiCapabilities", apiVersion: "v5", methods: offered })
        const next = responses.shift()
        assert.ok(next, "Unexpected retry or legacy request")
        return next
      },
    }
    const errorHandler = new ApiErrorHandler({ onUnauthorized: async () => {}, onForbidden: async () => {} })
    const api = new ApiClient(transport, { baseUrl: base + "v5", errorHandler })
    const admin = createAdminClient(api, transport, {
      methods: mode === "legacy" ? "" : configured.join(","),
      signal: new AbortController().signal,
      errorHandler,
    })
    return { requests, load: () => admin[list]({ pageSize: 50 }, undefined, permissions) }
  }
  test(kind + " makes one signed write per intent and binds each to its exact revision", async () => {
    const { load, requests } = fixture([page, row, changed, {}].map((value) => Response.json(value)))
    const result = await load()
    assert.ok(result)
    const edit = result.metadata.changes
    assert.ok(edit?.create && edit.update && edit.remove)
    assert.equal(result.rows[0].etag, row.etag)
    await edit.create("webhook", "main", fields)
    await edit.update(result.rows[0], [{ key: "auth_token", value: "" }], false)
    await edit.remove(result.rows[0])
    assert.deepEqual(
      requests.map((r) => r.init?.method),
      ["GET", "GET", "POST", "PATCH", "DELETE"],
    )
    const [post, update, del] = requests.slice(2)
    assert.equal(post.url.href.split("?")[0], base + "v5/" + prefix)
    assert.equal(post.url.searchParams.get("targetId"), id)
    assert.deepEqual(JSON.parse(String(post.init?.body)), {
      kind: provider,
      settings: { endpoint: fields[0].value },
      credentials: [fields[1]],
    })
    assert.equal(update.url.pathname.split("/").at(-1), encodeURIComponent(id))
    assert.equal(update.url.searchParams.get("updateMask"), "credentials,enabled")
    assert.deepEqual(JSON.parse(String(update.init?.body)), {
      name: row.name,
      etag: row.etag,
      credentials: [{ key: "auth_token", value: "" }],
      enabled: false,
    })
    assert.equal(del.url.searchParams.get("etag"), row.etag)
    assert.equal(del.init?.body, undefined)
    for (const r of [post, update, del]) {
      assert.match(r.url.searchParams.get("requestId") ?? "", /^[a-f0-9-]{36}$/i)
      assert.ok(!r.url.href.includes("private-fixture"))
      assert.equal(r.init?.redirect, "error")
      if (r.init?.body)
        assert.equal(
          new Headers(r.init.headers).get("X-Amz-Content-Sha256"),
          createHash("sha256").update(String(r.init.body)).digest("hex"),
        )
    }
  })
  test(kind + " does not downgrade or replay rejected and uncertain writes", async () => {
    for (const reply of [
      new Response(null, { status: 403 }),
      new Response(null, { status: 409 }),
      new Response(null, { status: 503 }),
      Response.json({ ...row, name: "other" }),
      Response.json({ ...row, settings: { auth_token: "private-fixture" } }),
      Response.json({ ...row, etag: undefined }),
    ]) {
      const { load, requests } = fixture([Response.json(page), reply])
      const result = await load()
      assert.ok(result?.metadata.changes?.create)
      await assert.rejects(result.metadata.changes.create(provider, "main", fields))
      assert.equal(requests.length, 3)
      assert.ok(requests.every((r) => r.url.href.startsWith(base + "v5/")))
    }
  })
  test(kind + " checks rollout, per-method availability, module state and source before dispatch", async () => {
    for (const mode of ["legacy", "auto"] as const) {
      const { load, requests } = fixture([], methods, mode === "legacy" ? methods : methods.slice(0, 1), mode)
      assert.equal(await load(), undefined)
      assert.ok(requests.length <= 1)
    }
    const where = fixture(
      [Response.json(page)],
      methods.filter((m) => !m.startsWith("Delete")),
    )
    const selected = await where.load()
    assert.ok(selected?.metadata.changes?.create && selected.metadata.changes.update)
    assert.equal(selected.metadata.changes.remove, undefined)
    for (const disabled of [
      { ...page, moduleStatus: { ...page.moduleStatus, stale: true } },
      { ...page, moduleEnabled: false },
      { [prefix]: [row], moduleStatus: { state: "UNAVAILABLE" } },
      { [prefix]: [row], moduleStatus: { state: "PERMISSION_DENIED" } },
    ]) {
      const { load, requests } = fixture([Response.json(disabled)])
      assert.equal((await load())?.metadata.changes, undefined)
      assert.equal(requests.length, 2)
    }
    for (const invalid of [
      { ...row, etag: undefined },
      { ...row, source: "MIXED" },
      { ...row, source: "ENV" },
    ]) {
      const { load, requests } = fixture([Response.json({ ...page, [prefix]: [invalid] })])
      const loaded = await load()
      assert.ok(loaded?.metadata.changes?.remove)
      await assert.rejects(loaded.metadata.changes.remove(loaded.rows[0]))
      assert.equal(requests.length, 2)
    }
  })

  test(kind + " never substitutes legacy when a selected writer loses its list or is revoked", async () => {
    const partial = fixture([], methods, methods.slice(1))
    await assert.rejects(partial.load())
    assert.ok(partial.requests.every((r) => r.url.pathname.endsWith("/apiCapabilities")))
    const absent = fixture([], methods.slice(1))
    await assert.rejects(absent.load())
    assert.equal(absent.requests.length, 1)
    for (const action of [1, 2, 3]) {
      const response = fixture(
        [Response.json(page)],
        methods.filter((_, index) => index !== action),
      )
      const loaded = await response.load()
      assert.ok(loaded?.metadata.changes)
      const { create, update, remove } = loaded.metadata.changes
      assert.deepEqual(
        [!!create, !!update, !!remove],
        [1, 2, 3].map((index) => index !== action),
      )
      assert.equal(response.requests.length, 2)
    }
  })

  test(kind + " untouched fields, disabled state and stale rows never cause a full replacement", async () => {
    const { load, requests } = fixture([Response.json(page), Response.json(changed)])
    const loaded = await load()
    assert.ok(loaded?.metadata.changes?.update)
    const update = loaded.metadata.changes.update
    await assert.rejects(update({ ...loaded.rows[0] }, [], false))
    await assert.rejects(update(loaded.rows[0], [{ key: "auth_token", value: "***redacted***" }]))
    await assert.rejects(update(loaded.rows[0], []))
    await update(loaded.rows[0], [], false)
    assert.deepEqual(JSON.parse(String(requests[2].init?.body)), { name: row.name, etag: row.etag, enabled: false })
    assert.equal(requests[2].url.searchParams.get("updateMask"), "enabled")
    assert.equal(requests.length, 3)
  })
}
test("target forms distinguish provider credentials from ordinary settings", () => {
  for (const key of [
    "sasl_password",
    "password",
    "token",
    "credentials_file",
    "tls_client_key",
    "tls_client_cert",
    "client_key",
    "client_cert",
    "auth_token",
  ])
    assert.equal(isTargetSecret(key), true)
  for (const key of ["endpoint", "tls_ca", "topic", "qos", "username", "comment"])
    assert.equal(isTargetSecret(key), false)
})
