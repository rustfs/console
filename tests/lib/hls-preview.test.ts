import assert from "node:assert/strict"
import test from "node:test"
import { createHlsPreviewSource } from "../../lib/hls-preview"
import { createObjectClient } from "../../lib/admin-object-client"
import { ApiClient } from "../../lib/api-client"
import { AwsClient } from "../../lib/aws4fetch"

const origin = "https://management.test"
const ticket = { uri: "/rustfs/admin/media/objectDownloads/private", expireTime: "2099-01-01T00:00:00Z" }
function player() {
  const signer = new AwsClient({
    region: "us-east-1",
    service: "s3",
    accessKeyId: "test",
    secretAccessKey: "test",
    sessionToken: "session",
  })
  const session = new AbortController()
  const client = createObjectClient(
    new ApiClient(signer, { baseUrl: origin + "/proxy/rustfs/admin/v5" }),
    signer,
    session.signal,
    () => {},
    async () => new Error("failed"),
  )
  const source = createHlsPreviewSource(ticket, client, origin)
  return { source, session }
}
test("manifests, nested playlists and segments each use a new signed private read with opaque resource", async () => {
  const { source } = player()
  assert.equal(source.url, origin + ticket.uri)
  for (const suffix of ["", "?resource=segment%2B%2F%3D", "?resource=sub-playlist"]) {
    const request = await source.request(source.url + suffix, {})
    assert.equal(request.url, origin + "/proxy" + ticket.uri + suffix)
    assert.equal(request.redirect, "error")
    assert.equal(request.credentials, "omit")
    assert.equal(request.headers.get("X-RustFS-Admin-Contract"), "distributed-v2")
    assert.ok(request.headers.get("Authorization")?.includes("x-rustfs-admin-contract"))
    assert.equal(request.headers.get("X-Amz-Security-Token"), "session")
  }
})
test("HLS range and cancelation stay bound to the player session", async () => {
  const { source, session } = player()
  const controller = new AbortController()
  const req = await source.request(ticket.uri + "?resource=abc", {
    signal: controller.signal,
    headers: { Range: "bytes=20-39" },
  })
  assert.equal(req.headers.get("Range"), "bytes=20-39")
  assert.ok(req.headers.get("Authorization")?.includes("range"))
  controller.abort()
  assert.ok(req.signal.aborted)
  await assert.rejects(source.request(source.url, { signal: controller.signal }), { name: "AbortError" })
  session.abort()
  await assert.rejects(source.request(source.url, {}), { name: "AbortError" })
})
for (const url of [
  "https://files.test" + ticket.uri,
  "//management.test" + ticket.uri,
  "../private",
  "seg.ts",
  ticket.uri + "/../private",
  ticket.uri + "2",
  ticket.uri + "#x",
  ticket.uri + "?resource=",
  ticket.uri + "?token=bad",
  ticket.uri + "?resource=x&resource=y",
  ticket.uri + "?resource=x&other=y",
]) {
  test("refuse playlist references outside the original private media resource " + url, async () => {
    const { source } = player()
    await assert.rejects(source.request(url, {}), /Invalid private playlist/)
  })
}
