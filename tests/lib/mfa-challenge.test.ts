import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test, { type TestContext } from "node:test"
import { fetchMfaChallenge } from "@/lib/mfa-challenge"
import type { SiteConfig } from "@/types/config"

const management = "https://management.example.test/proxy/rustfs/admin"
const config: SiteConfig = {
  serverHost: "https://console.example.test",
  api: { baseURL: management + "/v5" },
  s3: { endpoint: "https://data.example.test", region: "us-east-1" },
}
const credentials = { accessKeyId: "login-user", secretAccessKey: "test-secret" }
const discovery = `GET ${management}/v5/apiCapabilities`
const native = `POST ${management}/v5/account:beginMfaChallenge`
const capabilities = { name: "apiCapabilities", apiVersion: "v5", methods: ["GetApiCapabilities"] }
const advertised = { ...capabilities, methods: [...capabilities.methods, "BeginMfaChallenge"] }

function fixture(t: TestContext, replies: Response[]) {
  const requests: Request[] = []
  t.after(() => {
    for (const request of requests) {
      assert.match(request.headers.get("Authorization") ?? "", /Credential=login-user\//)
      assert.equal(request.headers.has("X-Amz-Security-Token"), false)
      assert.equal(request.redirect, "error")
      assert.equal(request.body, null)
      if (request.method === "POST") {
        assert.equal(request.headers.get("X-Amz-Content-Sha256"), createHash("sha256").digest("hex"))
      }
    }
  })
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    return replies.shift() ?? assert.fail("Unexpected challenge request")
  })
  return () => requests.map((request) => `${request.method} ${request.url}`)
}

test("the login credentials sign a single native challenge on the configured management path", async (t) => {
  const expireTime = "2030-01-01T00:00:00Z"
  const requests = fixture(t, [
    Response.json(advertised),
    Response.json({ required: true, challenge: "token", expireTime }),
  ])
  assert.deepEqual(await fetchMfaChallenge(credentials, config), {
    required: true,
    challenge: "token",
    expires_at: expireTime,
  })
  assert.deepEqual(requests(), [discovery, native])
})

test("a native response can confirm that the account does not need a challenge", async (t) => {
  const requests = fixture(t, [Response.json(advertised), Response.json({ required: false })])
  assert.deepEqual(await fetchMfaChallenge(credentials, config), { required: false })
  assert.deepEqual(requests(), [discovery, native])
})

for (const [label, probe] of [
  ["method disabled on the server", Response.json(capabilities)],
  [
    "old signed route fingerprint",
    new Response('<?xml version="1.0"?><Error><Code>NotImplemented</Code></Error>', {
      status: 501,
      headers: { "Content-Type": "application/xml" },
    }),
  ],
] as const) {
  test(`${label} leaves MFA status unknown without a second request`, async (t) => {
    const requests = fixture(t, [probe])
    assert.equal(await fetchMfaChallenge(credentials, config), undefined)
    assert.deepEqual(requests(), [discovery])
  })
}

for (const [label, response] of [
  ["a proxy error", new Response("<html>NotImplemented</html>", { status: 501 })],
  ["an unclassified 404", new Response(null, { status: 404 })],
  ["denied credentials", new Response(null, { status: 403 })],
  ["an invalid capability document", Response.json({ ...capabilities, methods: [false] })],
] as const) {
  test(`${label} during discovery leaves the challenge unknown`, async (t) => {
    const requests = fixture(t, [response])
    assert.equal(await fetchMfaChallenge(credentials, config), undefined)
    assert.deepEqual(requests(), [discovery])
  })
}

for (const [label, response] of [
  ["rejection", new Response(null, { status: 403 })],
  ["a server without the advertised route", new Response(null, { status: 404 })],
  ["an invalid challenge", Response.json({ required: true, challenge: "" })],
] as const) {
  test(`${label} after the native request sends no second challenge`, async (t) => {
    const requests = fixture(t, [Response.json(advertised), response])
    assert.equal(await fetchMfaChallenge(credentials, config), undefined)
    assert.deepEqual(requests(), [discovery, native])
  })
}

test("login discovers native MFA by default without build flags", async (t) => {
  const requests = fixture(t, [Response.json(advertised), Response.json({ required: false })])
  delete process.env.NEXT_PUBLIC_ADMIN_API_MODE
  delete process.env.NEXT_PUBLIC_ADMIN_API_METHODS
  assert.deepEqual(await fetchMfaChallenge(credentials, config), { required: false })
  assert.deepEqual(requests(), [discovery, native])
})
