import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { fetchMfaChallenge } from "@/lib/mfa-challenge"
import type { SiteConfig } from "@/types/config"

const management = "https://management.example.test/proxy/rustfs/admin"
const config: SiteConfig = {
  serverHost: "https://console.example.test",
  api: { baseURL: management + "/v3" },
  s3: { endpoint: "https://data.example.test", region: "us-east-1" },
}
const credentials = { accessKeyId: "login-user", secretAccessKey: "test-secret" }
const discovery = `GET ${management}/v5/apiCapabilities`
const native = `POST ${management}/v5/account:beginMfaChallenge`
const legacy = `GET ${management}/v3/mfa/challenge`
const capabilities = { name: "apiCapabilities", apiVersion: "v5", methods: ["GetApiCapabilities"] }
const advertised = { ...capabilities, methods: [...capabilities.methods, "BeginMfaChallenge"] }

function fixture(t: TestContext, replies: Response[], mode = "auto", methods = "BeginMfaChallenge") {
  const previousMode = process.env.NEXT_PUBLIC_ADMIN_API_MODE
  const previousMethods = process.env.NEXT_PUBLIC_ADMIN_API_METHODS
  process.env.NEXT_PUBLIC_ADMIN_API_MODE = mode
  process.env.NEXT_PUBLIC_ADMIN_API_METHODS = methods
  t.after(() => {
    if (previousMode === undefined) delete process.env.NEXT_PUBLIC_ADMIN_API_MODE
    else process.env.NEXT_PUBLIC_ADMIN_API_MODE = previousMode
    if (previousMethods === undefined) delete process.env.NEXT_PUBLIC_ADMIN_API_METHODS
    else process.env.NEXT_PUBLIC_ADMIN_API_METHODS = previousMethods
  })
  const requests: Request[] = []
  t.after(() => {
    for (const request of requests) {
      assert.match(request.headers.get("Authorization") ?? "", /Credential=login-user\//)
      assert.equal(request.headers.has("X-Amz-Security-Token"), false)
      assert.equal(request.redirect, "error")
      assert.equal(request.body, null)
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

for (const [label, mode, methods] of [
  ["legacy mode", "legacy", "BeginMfaChallenge"],
  ["method absent from rollout", "auto", "GetAccount"],
]) {
  test(`${label} uses the legacy challenge directly`, async (t) => {
    const requests = fixture(t, [Response.json({ required: false })], mode, methods)
    assert.deepEqual(await fetchMfaChallenge(credentials, config), { required: false })
    assert.deepEqual(requests(), [legacy])
  })
}

for (const status of [404, 501]) {
  test(`a legacy server without the challenge endpoint (${status}) leaves it to STS`, async (t) => {
    const requests = fixture(t, [new Response(null, { status })], "legacy")
    assert.equal(await fetchMfaChallenge(credentials, config), undefined)
    assert.deepEqual(requests(), [legacy])
  })
}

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
  test(`${label} picks legacy before sending the challenge`, async (t) => {
    const requests = fixture(t, [probe, Response.json({ required: true, challenge: "legacy-token" })])
    assert.deepEqual(await fetchMfaChallenge(credentials, config), { required: true, challenge: "legacy-token" })
    assert.deepEqual(requests(), [discovery, legacy])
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
