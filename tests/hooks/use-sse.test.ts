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
type ApiCall = { method: string; path: string; body?: unknown; query?: string }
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
  const apiOptions: { method: string; path: string; options?: unknown }[] = []
  const api = {
    get: async (path: string, options?: unknown) => {
      calls.push({ method: "get", path })
      apiOptions.push({ method: "get", path, options })
      return {}
    },
    post: async (path: string, body?: unknown, options?: unknown) => {
      calls.push({ method: "post", path, body })
      apiOptions.push({ method: "post", path, options })
      if (postError) throw postError
      return { success: true }
    },
    delete: async (path: string, options?: { body?: unknown }) => {
      calls.push({ method: "delete", path, body: options?.body })
      apiOptions.push({ method: "delete", path, options })
      return { success: true }
    },
  }
  const enabled = new Set<string>()
  const admin = {
    ...kmsKeyClient(
      async (method) => enabled.has(method),
      async (route, { body, query }) => {
        calls.push({
          method: route.method,
          path: route.path,
          ...(body ? { body: JSON.parse(body) } : {}),
          ...(query ? { query: query.toString() } : {}),
        })
        if (postError) throw postError
        if (route === adminV5.StopKms) {
          return { ...running, state: "CONFIGURED", etag: '"' + "b".repeat(64) + '"' }
        }
        if (route === adminV5.GetKmsKey) {
          return {
            name: "kmsKeys/key-1",
            state: "ENABLED",
            etag: '"' + "a".repeat(64) + '"',
            impact: {
              completeness: "exact",
              coverage: { scanned: ["bucket-default-encryption"], notScanned: ["object-envelopes"] },
              references: [{ kind: "service-default-key", id: "key-1" }],
            },
          }
        }
        if (route === adminV5.UpdateKmsKey || route === adminV5.AddKmsKeyTags || route === adminV5.RemoveKmsKeyTags) {
          return { name: "kmsKeys/key-1", state: "ENABLED", etag: '"' + "b".repeat(64) + '"' }
        }
        throw new Error("Unexpected native KMS request")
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
  return { sse: sse as Sse, calls, apiOptions, enabled }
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

test("StopKms requires the displayed service revision and a forced restart keeps its distinct legacy route", async (t) => {
  const { sse, calls, enabled } = await mountSse(t)
  enabled.add("StopKms")
  enabled.add("StartKms")
  const shown = await sse.getKMSStatus()
  assert.equal(shown.service_etag, running.etag)
  await assert.rejects(sse.stopKMS(), /Invalid KMS key or revision/)
  assert.deepEqual(await sse.stopKMS(shown.service_etag), { success: true })
  await sse.startKMS({ force: true })
  const { requestId } = calls[1].body as { requestId: string }
  assert.match(requestId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  assert.deepEqual(calls, [
    { method: "admin", path: "GetKms" },
    { method: "POST", path: "/rustfs/admin/v5/kms:stop", body: { etag: running.etag, requestId } },
    { method: "post", path: "/kms/start", body: { force: true } },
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

test("KMS metadata, impact, reload and backup routes use the legacy contract when native methods are unavailable", async (t) => {
  const { sse, calls, apiOptions } = await mountSse(t)
  await sse.getKeyDetails("alias/key", { impact: true })
  await sse.reloadKMS()
  await sse.updateKeyDescription("key-1", "description")
  await sse.addKeyTags("key-1", { label: "review" })
  await sse.removeKeyTags("key-1", ["label"])
  await sse.getKmsBackupStatus()
  await sse.createKmsBackup("backup-1")
  await sse.createKmsBackup()
  await sse.dryRunKmsRestore({ bundle: "backup-1", observed_generation: 42 })
  await sse.restoreKms({
    bundle: "backup-1",
    observed_generation: 42,
    confirm_backup_id: "backup-1",
    confirm_conflict_policy: "restore-into-empty-target",
  })
  await sse.abortKmsRestore("/keys")
  assert.deepEqual(calls, [
    { method: "get", path: "/kms/keys/alias%2Fkey?impact=true" },
    { method: "post", path: "/kms/reload", body: {} },
    { method: "post", path: "/kms/keys/update-description", body: { key_id: "key-1", description: "description" } },
    { method: "post", path: "/kms/keys/tag", body: { key_id: "key-1", tags: { label: "review" } } },
    { method: "post", path: "/kms/keys/untag", body: { key_id: "key-1", tag_keys: ["label"] } },
    { method: "get", path: "/kms/backup" },
    { method: "post", path: "/kms/backup", body: { backup_id: "backup-1" } },
    { method: "post", path: "/kms/backup", body: {} },
    { method: "post", path: "/kms/restore/dry-run", body: { bundle: "backup-1", observed_generation: 42 } },
    {
      method: "post",
      path: "/kms/restore",
      body: {
        bundle: "backup-1",
        observed_generation: 42,
        confirm_backup_id: "backup-1",
        confirm_conflict_policy: "restore-into-empty-target",
      },
    },
    { method: "post", path: "/kms/restore/abort", body: { confirm_target_key_dir: "/keys" } },
  ])
  assert.ok(
    apiOptions.every(
      ({ options }) => (options as { suppress403Redirect?: boolean } | undefined)?.suppress403Redirect === true,
    ),
  )
})

test("KMS restore-adjacent status reads opt out of GET coalescing", async (t) => {
  const { sse, apiOptions } = await mountSse(t)
  await sse.getKeyDetails("alias/key", { impact: true })
  await sse.getKmsBackupStatus()
  await sse.getRekeyStatus()
  assert.deepEqual(
    apiOptions.filter(({ method }) => method === "get"),
    [
      {
        method: "get",
        path: "/kms/keys/alias%2Fkey?impact=true",
        options: { dedupe: false, suppress403Redirect: true },
      },
      {
        method: "get",
        path: "/kms/backup",
        options: { dedupe: false, suppress403Redirect: true },
      },
      {
        method: "get",
        path: "/kms/keys/rekey/status",
        options: { dedupe: false, suppress403Redirect: true },
      },
    ],
  )
})

test("KMS metadata writes prefer the native revision when the server advertises it", async (t) => {
  const { sse, calls, enabled } = await mountSse(t)
  enabled.add("UpdateKmsKey")
  enabled.add("AddKmsKeyTags")
  enabled.add("RemoveKmsKeyTags")
  const revision = '"' + "a".repeat(64) + '"'
  await sse.updateKeyDescription("key-1", "description", revision)
  await sse.addKeyTags("key-1", { label: "review" }, revision)
  await sse.removeKeyTags("key-1", ["label"], revision)
  assert.deepEqual(
    calls.map(({ method, path }) => [method, path]),
    [
      ["PATCH", adminV5.UpdateKmsKey.path],
      ["POST", adminV5.AddKmsKeyTags.path],
      ["POST", adminV5.RemoveKmsKeyTags.path],
    ],
  )
  assert.equal(calls[0].body && (calls[0].body as Record<string, unknown>).description, "description")
  assert.deepEqual((calls[1].body as { tags: unknown }).tags, [{ key: "label", value: "review" }])
  assert.deepEqual((calls[2].body as { tagKeys: unknown }).tagKeys, ["label"])
})

test("KMS metadata writes fall back to legacy when the native method is unavailable even with a revision", async (t) => {
  const { sse, calls } = await mountSse(t)
  const revision = '"' + "a".repeat(64) + '"'
  await sse.updateKeyDescription("key-1", "description", revision)
  await sse.addKeyTags("key-1", { label: "review" }, revision)
  await sse.removeKeyTags("key-1", ["label"], revision)
  assert.deepEqual(calls, [
    { method: "post", path: "/kms/keys/update-description", body: { key_id: "key-1", description: "description" } },
    { method: "post", path: "/kms/keys/tag", body: { key_id: "key-1", tags: { label: "review" } } },
    { method: "post", path: "/kms/keys/untag", body: { key_id: "key-1", tag_keys: ["label"] } },
  ])
})

test("native KMS key details forward includeImpact and normalize the v5 report", async (t) => {
  const { sse, calls, enabled } = await mountSse(t)
  enabled.add("GetKmsKey")
  const detail = await sse.getKeyDetails("key-1", { impact: true })
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], {
    method: "GET",
    path: adminV5.GetKmsKey.path,
    query: "includeImpact=true",
  })
  assert.equal(detail.etag, '"' + "a".repeat(64) + '"')
  assert.deepEqual(detail.impact, {
    completeness: "exact",
    coverage: { scanned: ["bucket-default-encryption"], not_scanned: ["object-envelopes"] },
    references: [{ kind: "service-default-key", id: "key-1" }],
  })
})

test("native KMS metadata conflicts are not retried on the legacy route", async (t) => {
  const stale = Object.assign(new Error("stale key revision"), { status: 409 })
  const { sse, calls, enabled } = await mountSse(t, stale)
  enabled.add("UpdateKmsKey")
  enabled.add("AddKmsKeyTags")
  enabled.add("RemoveKmsKeyTags")
  const revision = '"' + "a".repeat(64) + '"'
  await assert.rejects(sse.updateKeyDescription("key-1", "description", revision), (error) => error === stale)
  await assert.rejects(sse.addKeyTags("key-1", { label: "review" }, revision), (error) => error === stale)
  await assert.rejects(sse.removeKeyTags("key-1", ["label"], revision), (error) => error === stale)
  assert.deepEqual(
    calls.map(({ method, path }) => [method, path]),
    [
      ["PATCH", adminV5.UpdateKmsKey.path],
      ["POST", adminV5.AddKmsKeyTags.path],
      ["POST", adminV5.RemoveKmsKeyTags.path],
    ],
  )
})

test("KMS metadata writes without a revision use the legacy route even when native writes are advertised", async (t) => {
  const { sse, calls, enabled } = await mountSse(t)
  enabled.add("UpdateKmsKey")
  enabled.add("AddKmsKeyTags")
  enabled.add("RemoveKmsKeyTags")
  await sse.updateKeyDescription("key-1", "description")
  await sse.addKeyTags("key-1", { label: "review" })
  await sse.removeKeyTags("key-1", ["label"])
  assert.deepEqual(calls, [
    { method: "post", path: "/kms/keys/update-description", body: { key_id: "key-1", description: "description" } },
    { method: "post", path: "/kms/keys/tag", body: { key_id: "key-1", tags: { label: "review" } } },
    { method: "post", path: "/kms/keys/untag", body: { key_id: "key-1", tag_keys: ["label"] } },
  ])
})
