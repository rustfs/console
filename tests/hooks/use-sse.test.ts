import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import { readKms } from "../../lib/admin-kms"
import { kmsKeyClient } from "../../lib/admin-kms-keys"
import { kmsRekeyClient, KmsRekeyUnconfirmed } from "../../lib/admin-kms-rekey"
import { adminV5 } from "../../lib/admin-v5-contract"
import type { useSSE as UseSSE } from "../../hooks/use-sse"

type Sse = ReturnType<typeof UseSSE>
type ApiCall = { method: string; path: string; body?: unknown }
const mocksKey = Symbol.for("console-use-sse")
const running = { name: "kms", state: "RUNNING", provider: "local", etag: '"' + "a".repeat(64) + '"' } as const

const source = ts.transpileModule(readFileSync(new URL("../../hooks/use-sse.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
}).outputText
const testSource = source.replace(/from "([^"]+)"/g, (match, specifier: string) => {
  const url =
    specifier === "@/contexts/api-context"
      ? `data:text/javascript,${encodeURIComponent(
          `export function useApi() { return globalThis[Symbol.for("console-use-sse")].api }
           export function useAdmin() { return globalThis[Symbol.for("console-use-sse")].admin }`,
        )}`
      : specifier.startsWith("@/")
        ? new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href
        : import.meta.resolve(specifier)
  return match.replace(`"${specifier}"`, `"${url}"`)
})
const { KmsKeyCreationUnconfirmed, useSSE } = (await import(
  `data:text/javascript,${encodeURIComponent(testSource)}`
)) as typeof import("../../hooks/use-sse")

async function mountSse(
  t: TestContext,
  postError?: Error,
  createKmsKey: () => Promise<unknown> = async () => undefined,
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const previousDescriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  }

  const calls: ApiCall[] = []
  const api = {
    get: async (path: string) => {
      calls.push({ method: "get", path })
      return {}
    },
    post: async (path: string, body?: unknown) => {
      calls.push({ method: "post", path, body })
      if (postError) throw postError
      return { success: true }
    },
    delete: async (path: string, options?: { body?: unknown }) => {
      calls.push({ method: "delete", path, body: options?.body })
      return { success: true }
    },
  }
  const enabled = new Set<string>()
  const admin = {
    ...kmsKeyClient(
      async (method) => enabled.has(method),
      async (route, { body }) => {
        assert.ok(body)
        calls.push({ method: route.method, path: route.path, body: JSON.parse(body) })
        if (postError) throw postError
        if (route === adminV5.StartKms || route === adminV5.ReconfigureKms) return running
        assert.ok(route === adminV5.StopKms || route === adminV5.ConfigureKms)
        return { ...running, state: "CONFIGURED", etag: '"' + "b".repeat(64) + '"' }
      },
    ),
    ...kmsRekeyClient(
      async (method) => enabled.has(method),
      async (route) => {
        calls.push({ method: route.method, path: route.path })
        throw postError ?? new Error("Unexpected request")
      },
    ),
    createKmsKey,
    listKmsKeys: async () => undefined,
    getKmsKey: async () => undefined,
    getKms: async () => {
      calls.push({ method: "admin", path: "GetKms" })
      return readKms(running)
    },
    getKmsStatus: async () => calls.push({ method: "admin", path: "GetKmsStatus" }),
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: { api, admin } })

  let sse: Sse | null = null
  function Harness() {
    sse = useSSE()
    return null
  }

  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  await act(async () => root.render(createElement(Harness)))
  t.after(async () => {
    await act(async () => root.unmount())
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of previousDescriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  assert.ok(sse)
  return { sse: sse as Sse, calls, enabled }
}

test("service and detailed reads negotiate independently while unsupported controls keep their legacy routes", async (t) => {
  const { sse, calls } = await mountSse(t)
  await sse.getKMSStatus()
  await sse.getDetailedStatus()
  await sse.stopKMS()
  await sse.startKMS()
  await sse.clearCache()
  assert.deepEqual(calls, [
    { method: "admin", path: "GetKms" },
    { method: "admin", path: "GetKmsStatus" },
    { method: "post", path: "/kms/stop", body: {} },
    { method: "post", path: "/kms/start", body: {} },
    { method: "post", path: "/kms/clear-cache", body: {} },
  ])
})

test("configuration writes use the displayed service revision and never retry a failed write", async (t) => {
  const { sse, calls, enabled } = await mountSse(t)
  const data = { backend_type: "Local", key_dir: "/test/keys" } as const
  await sse.configureKMS(data)
  enabled.add("ConfigureKms")
  enabled.add("ReconfigureKms")
  await assert.rejects(sse.configureKMS(data), /Invalid KMS key or revision/)
  assert.deepEqual(await sse.configureKMS(data, running.etag), { success: true })
  assert.deepEqual(await sse.reconfigureKMS(data, running.etag), { success: true })
  assert.deepEqual(
    calls.map((call) => call.path),
    ["/kms/configure", "/rustfs/admin/v5/kms:configure", "/rustfs/admin/v5/kms:reconfigure"],
  )
  for (const { body } of calls.slice(1)) {
    const { requestId } = body as { requestId: string }
    assert.match(requestId, /^[a-f0-9-]{36}$/)
    assert.deepEqual(body, { configuration: data, etag: running.etag, requestId })
  }
})

test("V5 accepts AWS and omits blank Vault options without switching transports", async (t) => {
  const { sse, calls, enabled } = await mountSse(t, new Error("offline"))
  enabled.add("ConfigureKms")
  const aws = { backend_type: "AWS", region: "eu-west-1" } as const
  await assert.rejects(sse.configureKMS(aws, running.etag), /offline/)
  const vault = {
    backend_type: "VaultKV2",
    address: "https://vault.example.test",
    mount_path: "transit",
    auth_method: { Token: { token: "" } },
  } as const
  await assert.rejects(
    sse.configureKMS({ ...vault, namespace: null, kv_mount: null, key_path_prefix: null }, running.etag),
    /offline/,
  )
  await assert.rejects(
    sse.configureKMS({ backend_type: "Static", key_id: "example", secret_key: "" }, running.etag),
    /Unsupported KMS backend/,
  )
  assert.deepEqual(
    calls.map(({ body }) => (body as { configuration: unknown }).configuration),
    [aws, vault],
  )
})

test("configuration conflicts stay on the selected API", async (t) => {
  const { sse, calls, enabled } = await mountSse(t, new Error("stale service"))
  enabled.add("ReconfigureKms")
  await assert.rejects(
    sse.reconfigureKMS({ backend_type: "Local", key_dir: "/test/keys" }, running.etag),
    /stale service/,
  )
  assert.deepEqual(
    calls.map((call) => call.path),
    ["/rustfs/admin/v5/kms:reconfigure"],
  )
})

test("stop and forced restart require the displayed service revision", async (t) => {
  const { sse, calls, enabled } = await mountSse(t)
  enabled.add("StopKms")
  enabled.add("StartKms")
  const shown = await sse.getKMSStatus()
  assert.equal(shown.service_etag, running.etag)
  await assert.rejects(sse.stopKMS(), /Invalid KMS key or revision/)
  assert.deepEqual(await sse.stopKMS(shown.service_etag), { success: true })
  await assert.rejects(sse.startKMS({ force: true }), /Invalid KMS key or revision/)
  await sse.startKMS({ force: true }, shown.service_etag)
  const restartId = (calls[2].body as { requestId: string }).requestId
  assert.match(restartId, /^[a-f0-9-]{36}$/)
  const { requestId } = calls[1].body as { requestId: string }
  assert.match(requestId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  assert.deepEqual(calls, [
    { method: "admin", path: "GetKms" },
    { method: "POST", path: "/rustfs/admin/v5/kms:stop", body: { etag: running.etag, requestId } },
    {
      method: "POST",
      path: "/rustfs/admin/v5/kms:start",
      body: { force: true, etag: running.etag, requestId: restartId },
    },
  ])
})

test("StopKms conflicts are not retried on the legacy route", async (t) => {
  const stale = Object.assign(new Error("stale service revision"), { status: 409 })
  const { sse, calls, enabled } = await mountSse(t, stale)
  enabled.add("StopKms")
  await assert.rejects(sse.stopKMS(running.etag), (error) => error === stale)
  assert.deepEqual(
    calls.map(({ path }) => path),
    ["/rustfs/admin/v5/kms:stop"],
  )
})

const sweep = {
  job_id: "550e8400-e29b-41d4-a716-446655440000",
  state: "running" as const,
  buckets: ["red"],
  current_bucket: "red",
  scanned: 2,
  rewrapped: 1,
  already_current: 0,
  not_applicable: 1,
  failed: 0,
}

test("unavailable FULL sweeps retain the legacy scope, status and cancellation contract", async (t) => {
  const { sse, calls } = await mountSse(t)
  await sse.startRekey({ prefix: "logs/" })
  await sse.getRekeyStatus()
  await sse.cancelRekey(sweep)
  assert.deepEqual(calls, [
    { method: "post", path: "/kms/keys/rekey", body: { prefix: "logs/" } },
    { method: "get", path: "/kms/keys/rekey/status" },
    { method: "post", path: "/kms/keys/rekey/cancel", body: {} },
  ])
})

test("a lost or unavailable native rekey job never falls through to the unnamed legacy controls", async (t) => {
  const { sse, calls, enabled } = await mountSse(t, new TypeError("lost response"))
  const current = { ...sweep, operation: "operations/kms-rekey-" + sweep.job_id }
  for (const method of ["RekeyKms", "GetKmsRekeyStatus", "GetOperation", "CancelOperation"]) enabled.add(method)
  await assert.rejects(sse.startRekey({ buckets: ["red"] }), KmsRekeyUnconfirmed)
  await assert.rejects(sse.cancelRekey(current), KmsRekeyUnconfirmed)
  enabled.clear()
  await assert.rejects(sse.getRekeyStatus(current))
  await assert.rejects(sse.cancelRekey(current))
  assert.deepEqual(calls, [
    { method: "POST", path: adminV5.RekeyKms.path },
    { method: "POST", path: adminV5.CancelOperation.path },
  ])
})

test("legacy KMS keeps legacy markers and encodes the original ID once", async (t) => {
  const { sse, calls } = await mountSse(t)
  await sse.getKeyList({ limit: 20, marker: "server+/=" })
  await sse.getKeyDetails("alias/key +%2F")
  await sse.cancelKeyDeletion("alias/key +%2F")
  assert.deepEqual(calls, [
    { method: "get", path: "/kms/keys?limit=20&marker=server%2B%2F%3D" },
    { method: "get", path: "/kms/keys/alias%2Fkey%20%2B%252F" },
    {
      method: "post",
      path: "/kms/keys/cancel-deletion?keyId=alias%2Fkey%20%2B%252F",
      body: { key_id: "alias/key +%2F" },
    },
  ])
})

test("a missing create receipt is uncertain and never triggers a second write", async (t) => {
  const lost = new TypeError("Failed to fetch")
  const { sse, calls } = await mountSse(t, lost)
  await assert.rejects(sse.createKey({}), (error) => error instanceof KmsKeyCreationUnconfirmed && error.cause === lost)
  assert.deepEqual(
    calls.map(({ method, path }) => [method, path]),
    [["post", "/kms/keys"]],
  )
})

test("an explicit KMS creation denial keeps the original status and detail", async (t) => {
  const denied = Object.assign(new Error("Access Denied"), { status: 403 })
  const { sse, calls } = await mountSse(t, denied)
  await assert.rejects(sse.createKey({}), (error) => error === denied)
  assert.equal(calls.length, 1)
})

test("a negotiated failure never falls through to legacy key creation", async (t) => {
  const conflict = Object.assign(new Error("stale default"), { status: 409 })
  const { sse, calls } = await mountSse(t, undefined, async () => {
    throw conflict
  })
  await assert.rejects(sse.createKey({}), (error) => error === conflict)
  assert.deepEqual(calls, [])
})

test("an unconfirmed create is returned to the operator without a legacy POST", async (t) => {
  const pending = { state: "UNCONFIRMED", check: async () => assert.fail("requires explicit confirmation") }
  const { sse, calls } = await mountSse(t, undefined, async () => pending)
  assert.equal(await sse.createKey({}), pending)
  assert.deepEqual(calls, [])
})

test("rotateKey posts the key id to the rotate endpoint", async (t) => {
  const { sse, calls } = await mountSse(t)
  await act(async () => {
    await sse.rotateKey("key-1")
  })
  assert.deepEqual(calls, [{ method: "post", path: "/kms/keys/rotate", body: { key_id: "key-1" } }])
})

test("enableKey posts the key id to the enable endpoint", async (t) => {
  const { sse, calls } = await mountSse(t)
  await act(async () => {
    await sse.enableKey("key-1")
  })
  assert.deepEqual(calls, [{ method: "post", path: "/kms/keys/enable", body: { key_id: "key-1" } }])
})

test("disableKey posts the key id to the disable endpoint", async (t) => {
  const { sse, calls } = await mountSse(t)
  await act(async () => {
    await sse.disableKey("key-1")
  })
  assert.deepEqual(calls, [{ method: "post", path: "/kms/keys/disable", body: { key_id: "key-1" } }])
})

test("a stale restart never replays on the previous service route", async (t) => {
  const stale = Object.assign(new Error("stale"), { status: 409 })
  const { sse, calls, enabled } = await mountSse(t, stale)
  enabled.add("StartKms")
  await assert.rejects(sse.startKMS({ force: true }, running.etag), (error) => error === stale)
  assert.deepEqual(
    calls.map((c) => c.path),
    ["/rustfs/admin/v5/kms:start"],
  )
})
