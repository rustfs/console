import assert from "node:assert/strict"
import test from "node:test"
import { STSClient } from "@aws-sdk/client-sts"
import { getStsToken } from "../fixtures/legacy/sts"
import { StsEndpointUnavailableError } from "../fixtures/legacy/sts-error"
import type { SiteConfig } from "@/types/config"

const config: SiteConfig = {
  serverHost: "https://management.example.test",
  api: { baseURL: "https://management.example.test/rustfs/admin/v3" },
  s3: { endpoint: "https://data.example.test", region: "us-east-1" },
}
const credentials = { accessKeyId: "login-user", secretAccessKey: "test-secret" }
const role = "arn:aws:iam::*:role/Admin"

for (const [browser, message] of [
  ["Chromium", "Failed to fetch"],
  ["Firefox", "NetworkError when attempting to fetch resource."],
  ["Safari", "Load failed"],
]) {
  test(browser + " fetch failures give a data endpoint error", async (t) => {
    const failure = Object.assign(new TypeError(message), { $metadata: { attempts: 1 } })
    t.mock.method(STSClient.prototype, "send", async () => {
      throw failure
    })

    await assert.rejects(
      getStsToken(credentials, role, config),
      (error) => error instanceof StsEndpointUnavailableError && error.cause === failure,
    )
  })
}

test("an STS denial reaches the login flow unchanged", async (t) => {
  const denial = Object.assign(new Error("The MFA code is invalid"), {
    name: "AccessDenied",
    $metadata: { httpStatusCode: 403 },
  })
  t.mock.method(STSClient.prototype, "send", async () => {
    throw denial
  })

  const secondFactor = { challenge: "challenge", code: "111111" }
  await assert.rejects(getStsToken(credentials, role, config, secondFactor), (error) => error === denial)
})

test("a credential provider error is not a data endpoint error", async () => {
  const failure = new TypeError("Credential provider returned an invalid value")
  await assert.rejects(
    getStsToken(
      async () => {
        throw failure
      },
      role,
      config,
    ),
    (error) => error === failure,
  )
})

test("STS signs the runtime data path without adding the management proxy prefix", async (t) => {
  const saved = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/management"
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = saved
  })
  const sdk = new STSClient({ credentials, region: config.s3.region })
  t.after(() => sdk.destroy())
  const sent: string[] = []
  const stop = new Error("captured")
  t.mock.method(
    Object.getPrototypeOf(sdk.config.requestHandler),
    "handle",
    async (request: { hostname: string; path: string; headers: Record<string, string> }) => {
      sent.push(request.hostname + request.path)
      assert.match(request.headers.authorization, /us-east-1\/sts\/aws4_request/)
      throw stop
    },
  )
  const explicit = { ...config, stsEndpoint: "https://sts.example.test/sessions", runtimeStsEndpoint: true }
  await assert.rejects(getStsToken(credentials, role, explicit), (error) => error === stop)
  await assert.rejects(
    getStsToken(credentials, role, { ...config, stsEndpoint: config.serverHost }),
    (error) => error === stop,
  )
  assert.deepEqual(sent, ["sts.example.test/sessions/", "management.example.test/management/"])
})
