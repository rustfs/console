import assert from "node:assert/strict"
import test from "node:test"
import { createConsoleSession } from "@/lib/console-session"
import { isMfaRequiredError } from "@/lib/mfa"
import { SessionEndpointUnavailableError } from "@/lib/session-error"
import type { SiteConfig } from "@/types/config"

const config: SiteConfig = {
  serverHost: "https://console.example.test",
  api: { baseURL: "https://management.example.test/proxy/rustfs/admin/v5" },
  s3: { endpoint: "https://data.example.test", region: "us-east-1", runtimeEndpoint: true },
  stsEndpoint: "https://sts.example.test",
  runtimeStsEndpoint: true,
}
const caller = { accessKeyId: "login", secretAccessKey: "fixture" }
const expiresAt = Math.floor(Date.now() / 1000) + 900
const issued = { accessKeyId: "temporary", secretAccessKey: "new", sessionToken: "token" }
test("login signs only the management session URL, binds MFA and never sends long-term credentials in JSON", async (t) => {
  const seen: Request[] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    seen.push(request)
    return Response.json({ state: "AUTHENTICATED", ...issued, expiresAt })
  })
  const factor = { challenge: "challenge", code: "123456" }
  const result = await createConsoleSession(caller, config, factor)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, "https://management.example.test/proxy/rustfs/admin/consoleSessions")
  assert.equal(seen[0].method, "POST")
  assert.equal(seen[0].redirect, "error")
  assert.equal(seen[0].credentials, "omit")
  assert.equal(seen[0].cache, "no-store")
  assert.match(seen[0].headers.get("authorization") || "", /us-east-1\/s3\/aws4_request/)
  assert.equal(seen[0].headers.get("x-rustfs-admin-contract"), "distributed-v2")
  assert.deepEqual(await seen[0].json(), { durationSeconds: 43200, ...factor })
  assert.equal(result.AccessKeyId, issued.accessKeyId)
  assert.equal(result.SessionToken, issued.sessionToken)
  assert.equal(result.Expiration.getTime(), expiresAt * 1000)
})
test("temporary credentials can be validated but never exchanged for a longer session", async (t) => {
  const mock = t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(request.headers.get("x-amz-security-token"), issued.sessionToken)
    return Response.json({ state: "CURRENT", expiresAt })
  })
  assert.equal((await createConsoleSession(issued, config)).AccessKeyId, issued.accessKeyId)
  mock.mock.mockImplementation(async () => Response.json({ state: "AUTHENTICATED", ...issued, expiresAt }))
  await assert.rejects(createConsoleSession(issued, config), /Invalid console session/)
})
test("MFA, access denial, missing session capability, transport errors and malformed sessions never fall back to STS", async (t) => {
  const cases = [
    () => Response.json({ state: "MFA_REQUIRED" }),
    () => Response.json({}, { status: 403 }),
    () => new Response("", { status: 404 }),
    () => new Response("", { status: 501 }),
    () => Response.json({ state: "CURRENT", expiresAt }),
    () => Response.json({ state: "AUTHENTICATED", ...issued, expiresAt: 1 }),
    () => {
      throw new TypeError("Failed to fetch")
    },
  ]
  let index = 0
  const mock = t.mock.method(globalThis, "fetch", async (request: Request) => {
    assert.equal(new URL(request.url).hostname, "management.example.test")
    return cases[index]()
  })
  for (; index < cases.length; index++) {
    await assert.rejects(createConsoleSession(caller, config), (error: unknown) => {
      assert.equal(isMfaRequiredError(error), index === 0)
      assert.equal(error instanceof SessionEndpointUnavailableError, index === 6)
      return true
    })
    assert.equal(mock.mock.calls.length, index + 1)
  }
})
