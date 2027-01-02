import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import test, { type TestContext } from "node:test"
import { configManager } from "../../lib/config"
import { getStsToken } from "../fixtures/legacy/sts"

async function listen(t: TestContext, requests: string[]) {
  const server = createServer((req, res) => {
    requests.push(`${req.method} http://${req.headers.host}${req.url}`)
    req.resume()
    res.setHeader("Content-Type", "application/xml")
    res.end(`<AssumeRoleResponse><AssumeRoleResult>
      <Credentials><AccessKeyId>fixture</AccessKeyId></Credentials>
    </AssumeRoleResult></AssumeRoleResponse>`)
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  return `http://127.0.0.1:${address.port}`
}

for (const { name, prefix, separate, path, inferred, hostPath = "", runtime = false } of [
  { name: "console endpoint", prefix: "/proxy", separate: false, path: "/proxy/" },
  { name: "same-origin runtime endpoint", prefix: "/proxy", separate: false, path: "/", runtime: true },
  { name: "separate S3 port", prefix: "/proxy", separate: true, path: "/" },
  { name: "prefixed admin URL", prefix: "/proxy", separate: false, path: "/proxy/", inferred: true },
  { name: "subpath console host", prefix: "/proxy", separate: false, path: "/tenant/proxy/", hostPath: "/tenant" },
  { name: "direct deployment", prefix: "", separate: false, path: "/" },
]) {
  test(`STS AssumeRole posts to the correct path for a ${name}`, async (t) => {
    const requests: string[] = []
    const consoleHost = await listen(t, requests)
    const stsHost = separate ? await listen(t, requests) : consoleHost
    const env = process.env
    t.after(() => {
      process.env = env
    })
    process.env = {
      ...env,
      NO_PROXY: "127.0.0.1",
      no_proxy: "127.0.0.1",
      NEXT_PUBLIC_SERVER_HOST: inferred ? "" : `${consoleHost}${hostPath}`,
      NEXT_PUBLIC_API_BASE_URL: inferred ? `${consoleHost}/proxy/rustfs/admin/v5/` : "",
      NEXT_PUBLIC_S3_ENDPOINT: separate ? stsHost : "",
      NEXT_PUBLIC_API_PREFIX: prefix,
    }
    const config = configManager.loadRuntimeConfig()
    assert.ok(config)
    if (runtime) config.runtimeStsEndpoint = true
    await getStsToken({ accessKeyId: "fixture", secretAccessKey: "fixture" }, "arn:aws:iam::*:role/Admin", config)
    assert.deepEqual(requests, [`POST ${stsHost}${path}`])
  })
}
