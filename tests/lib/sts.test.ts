import assert from "node:assert/strict"
import test from "node:test"
import { STSClient } from "@aws-sdk/client-sts"
import { getStsToken } from "@/lib/sts"
import { StsEndpointUnavailableError } from "@/lib/sts-error"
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
