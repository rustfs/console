import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { ApiClient, type ApiTransport } from "../../lib/api-client"
import { createObjectClient } from "../../lib/admin-object-client"
import { objectRoutes } from "../../lib/admin-object-contract"

function fixture(...replies: Response[]) {
  const calls: Request[] = []
  const transport: ApiTransport = {
    async fetch(url, init) {
      calls.push(new Request(url, init))
      assert.ok(replies.length, "Unexpected additional request")
      return replies.shift()!
    },
  }
  const session = new AbortController()
  const api = new ApiClient(transport, { baseUrl: "https://admin.example.test/proxy/rustfs/admin/v5" })
  const objects = createObjectClient(
    api,
    transport,
    session.signal,
    async () => {},
    async (res) => Object.assign(new Error("rejected"), { status: res.status }),
  )
  return { objects, session, calls }
}
const object = "nested//湖 + %/#/"
const uri = "/rustfs/admin/media/objectDownloads/dl1"
const ticket = {
  name: "objectDownloads/dl1",
  uri,
  intent: "PREVIEW",
  object,
  revision: "g1",
  expireTime: "2099-01-01T00:00:00Z",
}
test("the SDK exposes only the 17 management object operations", () => {
  assert.equal(Object.keys(objectRoutes).length, 17)
  for (const { path } of Object.values(objectRoutes)) assert.match(path, /^\/rustfs\/admin\/(?!v\d+\/|media\/v\d+\/)/)
})
test("private reads preserve exact keys, install prefix, contract, ranges and session", async () => {
  const { objects, calls, session } = fixture(
    Response.json(ticket),
    new Response("ab", { status: 206, headers: { "Content-Range": "bytes 2-3/4" } }),
  )
  const media = await objects.download("photos", { object }, "PREVIEW")
  assert.equal(calls[0].url, "https://admin.example.test/proxy/rustfs/admin/buckets/photos/objectDownloads")
  const input = await calls[0].json()
  assert.equal(input.object, object)
  assert.equal(input.intent, "PREVIEW")
  assert.equal((await objects.read(media, { range: "bytes=2-3" })).status, 206)
  assert.equal(calls[1].url, "https://admin.example.test/proxy" + uri)
  assert.equal(calls[1].headers.get("Range"), "bytes=2-3")
  for (const call of calls) {
    assert.equal(call.headers.get("X-RustFS-Admin-Contract"), "distributed-v2")
    assert.equal(call.credentials, "omit")
    assert.equal(call.redirect, "error")
  }
  session.abort()
  await assert.rejects(objects.read(media))
  assert.equal(calls.length, 2)
})
test("a shared, redirected, cross-resource or expired ticket cannot become a private stream", async () => {
  for (const fields of [
    { intent: "SHARE" },
    { object: "nested/" },
    { uri: "https://files.example.test" + uri },
    { uri: uri + "?token=link" },
    { uri: uri + "2" },
    { expireTime: "2001-01-01T00:00:00Z" },
  ]) {
    const { objects, calls } = fixture(Response.json({ ...ticket, ...fields }))
    await assert.rejects(objects.download("photos", { object }, "PREVIEW"))
    assert.equal(calls.length, 1)
  }
})
test("upload parts carry the digest of the actual bytes through the same signed transport", async () => {
  const part = new Blob([new Uint8Array([0, 255, 23, 64])])
  const hash = createHash("sha256")
    .update(Buffer.from(await part.arrayBuffer()))
    .digest()
  const { objects, calls } = fixture(
    Response.json({ partNumber: 1, etag: '"p1"', sizeBytes: "4", sha256: hash.toString("hex") }),
  )
  await objects.writePart("up-1", 1, part)
  const request = calls[0]
  assert.equal(request.url, "https://admin.example.test/proxy/rustfs/admin/media/objectUploads/up-1/parts/1")
  assert.equal(request.headers.get("Content-Digest"), "sha-256=:" + hash.toString("base64") + ":")
  assert.equal(request.headers.get("X-Amz-Content-Sha256"), hash.toString("hex"))
  assert.equal(request.headers.get("Content-Type"), "application/octet-stream")
  assert.deepEqual(await request.arrayBuffer(), await part.arrayBuffer())
})

for (const method of ["UpdateObjectProtection", "RestoreObjectVersion"] as const) {
  test(
    method + " keeps the original request after a lost receipt and starts a new one only for a new intent",
    async () => {
      const ok = { object, revision: "head-v2" }
      const { objects, calls } = fixture(
        new Response(null, { status: 503 }),
        Response.json(ok),
        new Response(null, { status: 503 }),
        Response.json(ok),
      )
      const send = (changed = false) =>
        objects.update(
          "photos",
          method,
          method === "UpdateObjectProtection"
            ? { object, bindCurrent: true, change: { legalHoldEnabled: !changed } }
            : { object, versionId: changed ? "v2" : "v1", revision: "source" },
        )
      await assert.rejects(send())
      await send()
      await assert.rejects(send())
      await send(true)
      const [first, replayed, next, changed] = await Promise.all(calls.map((call) => call.json()))
      assert.deepEqual(first, replayed)
      assert.notEqual(replayed.requestId, next.requestId)
      assert.notEqual(next.requestId, changed.requestId)
    },
  )
}

test("a terminal create-only precondition failure retires the old request after the name becomes available", async () => {
  const { objects, calls } = fixture(
    new Response(null, { status: 412 }),
    Response.json({ object, sizeBytes: "0", revision: "new" }),
  )
  const create = () => objects.update("photos", "CreateEmptyObject", { object, kind: "FOLDER", ifNoneMatch: "*" })
  await assert.rejects(create(), { status: 412 })
  await create()
  const [failed, next] = await Promise.all(calls.map((call) => call.json()))
  assert.notEqual(failed.requestId, next.requestId)
})

test("a ranged read rejects an unexpected offset, total, length, or an unbounded reply before exposing the body", async () => {
  for (const range of ["bytes 1-2/4", "bytes 2-3/5", "bytes 2-2/4", ""]) {
    const { objects } = fixture(new Response("ab", { status: 206, headers: { "Content-Range": range } }))
    await assert.rejects(
      objects.read({ ...ticket, sizeBytes: "4" }, { range: "bytes=2-3" }),
      /Unexpected object stream/,
    )
  }
  const { objects } = fixture(
    new Response("cd", { status: 206, headers: { "Content-Range": "bytes 2-3/4", "Content-Length": "2" } }),
  )
  assert.equal(await (await objects.read({ ...ticket, sizeBytes: "4" }, { range: "bytes=-2" })).text(), "cd")
})
