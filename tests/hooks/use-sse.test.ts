import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { Window } from "happy-dom"
import ts from "typescript"
import { readKms } from "../../lib/admin-kms"
import { kmsKeyClient } from "../../lib/admin-kms-keys"
import { kmsLocalBackupClient } from "../../lib/admin-kms-local-backup"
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
const { useSSE } = (await import(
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
        if (route === adminV5.StartKms || route === adminV5.ReconfigureKms) return running
        if (route === adminV5.StopKms || route === adminV5.ConfigureKms) {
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
    ...kmsLocalBackupClient(
      async (method) => enabled.has(method),
      async (route) => {
        calls.push({ method: route.method, path: route.path })
        if (postError) throw postError
        if (route === adminV5.GetKmsLocalBackupStatus)
          return {
            serviceStatus: "Configured",
            backend: "local",
            responsibility: "full-material",
            backupKekConfigured: true,
            exportSupported: true,
            targetKeyDir: "/keys",
            backupKekId: "key",
            backupKekVersion: 1,
            deploymentIdentity: "deployment",
            backupRoot: "/bundles",
          }
        throw new Error("Unexpected backup request")
      },
    ),
    ...kmsRekeyClient(
      async (method) => enabled.has(method),
      async (route, { query }) => {
        calls.push({ method: route.method, path: route.path, ...(query && { query: query.toString() }) })
        if (!postError && route === adminV5.GetKmsRekeyStatus)
          return {
            name: "kms/rekeyStatus",
            operation: "operations/kms-rekey-" + sweep.job_id,
            progress: { state: "RUNNING", completed: "2" },
            details: { buckets: ["red"], rewrapped: "1", alreadyCurrent: "0", notApplicable: "1", failed: "0" },
          }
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

test("service and detailed reads negotiate independently while unsupported controls stay unavailable", async (t) => {
  const { sse, calls } = await mountSse(t)
  await sse.getKMSStatus()
  await sse.getDetailedStatus()
  await assert.rejects(sse.stopKMS())
  await assert.rejects(sse.startKMS())
  await assert.rejects(sse.clearCache())
  assert.deepEqual(calls, [
    { method: "admin", path: "GetKms" },
    { method: "admin", path: "GetKmsStatus" },
  ])
})

test("configuration writes use the displayed service revision and never retry a failed write", async (t) => {
  const { sse, calls, enabled } = await mountSse(t)
  const data = { backend_type: "Local", key_dir: "/test/keys" } as const
  await assert.rejects(sse.configureKMS(data))
  enabled.add("ConfigureKms")
  enabled.add("ReconfigureKms")
  await assert.rejects(sse.configureKMS(data), /Invalid KMS key or revision/)
  assert.deepEqual(await sse.configureKMS(data, running.etag), { success: true })
  assert.deepEqual(await sse.reconfigureKMS(data, running.etag), { success: true })
  assert.deepEqual(
    calls.map((call) => call.path),
    ["/rustfs/admin/v5/kms:configure", "/rustfs/admin/v5/kms:reconfigure"],
  )
  for (const { body } of calls) {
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

test("unavailable sweeps never dispatch unnamed operations", async (t) => {
  const { sse, calls } = await mountSse(t)
  await assert.rejects(sse.startRekey({ prefix: "logs/" }))
  await assert.rejects(sse.getRekeyStatus())
  await assert.rejects(sse.cancelRekey(sweep))
  assert.deepEqual(calls, [])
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

test("unsupported list, detail and create never submit legacy requests", async (t) => {
  const { sse, calls } = await mountSse(t)
  await assert.rejects(sse.getKeyList({ limit: 20, marker: "server+/=" }))
  await assert.rejects(sse.getKeyDetails("alias/key +%2F"))
  await assert.rejects(sse.createKey({}))
  assert.deepEqual(calls, [])
})

test("a creation denial retains the original error without replay", async (t) => {
  const denied = Object.assign(new Error("Access Denied"), { status: 403 })
  const create = t.mock.fn(async () => {
    throw denied
  })
  const { sse, calls } = await mountSse(t, undefined, create)
  await assert.rejects(sse.createKey({}), (error) => error === denied)
  assert.equal(create.mock.callCount(), 1)
  assert.deepEqual(calls, [])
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

test("Unavailable KMS operations never fall through to other transports", async (t) => {
  const { sse, calls, apiOptions } = await mountSse(t)
  await assert.rejects(sse.getKeyDetails("alias/key", { impact: true }), /unavailable/)
  await assert.rejects(sse.reloadKMS(running.etag), /unavailable/)
  await assert.rejects(sse.getKmsBackupStatus(), /unavailable/)
  await assert.rejects(sse.createKmsBackup("backup-1"), /unavailable/)
  await assert.rejects(sse.createKmsBackup(), /unavailable/)
  await assert.rejects(sse.dryRunKmsRestore({ bundle: "backup-1", observed_generation: "42" }), /unavailable/)
  await assert.rejects(
    sse.restoreKms({
      bundle: "backup-1",
      observed_generation: "42",
      plan_id: "a".repeat(64),
      confirm_backup_id: "backup-1",
      confirm_conflict_policy: "restore-into-empty-target",
    }),
    /unavailable/,
  )
  await assert.rejects(sse.abortKmsRestore("/keys"), /unavailable/)
  assert.deepEqual(calls, [])
  assert.deepEqual(apiOptions, [])
})

test("KMS restore-adjacent reads fetch fresh status and impact without GET coalescing", async (t) => {
  const { sse, enabled, calls, apiOptions } = await mountSse(t)
  enabled.add("GetKmsKey")
  enabled.add("GetKmsLocalBackupStatus")
  for (const method of ["RekeyKms", "GetKmsRekeyStatus", "CancelOperation", "GetOperation"]) enabled.add(method)
  await Promise.all([sse.getKeyDetails("key-1", { impact: true }), sse.getKeyDetails("key-1", { impact: true })])
  await Promise.all([sse.getKmsBackupStatus(), sse.getKmsBackupStatus()])
  await Promise.all([sse.getRekeyStatus(), sse.getRekeyStatus()])
  assert.deepEqual(calls, [
    { method: "GET", path: adminV5.GetKmsKey.path, query: "includeImpact=true" },
    { method: "GET", path: adminV5.GetKmsKey.path, query: "includeImpact=true" },
    { method: "GET", path: adminV5.GetKmsLocalBackupStatus.path },
    { method: "GET", path: adminV5.GetKmsLocalBackupStatus.path },
    { method: "GET", path: adminV5.GetKmsRekeyStatus.path, query: "view=FULL" },
    { method: "GET", path: adminV5.GetKmsRekeyStatus.path, query: "view=FULL" },
  ])
  assert.deepEqual(apiOptions, [])
})

test("KMS metadata writes bind the displayed revision on all three methods", async (t) => {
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

test("KMS metadata writes require the corresponding method even with a revision", async (t) => {
  const { sse, calls } = await mountSse(t)
  await assert.rejects(sse.updateKeyDescription("key-1", "description", running.etag), /unavailable/)
  await assert.rejects(sse.addKeyTags("key-1", { label: "review" }, running.etag), /unavailable/)
  await assert.rejects(sse.removeKeyTags("key-1", ["label"], running.etag), /unavailable/)
  assert.deepEqual(calls, [])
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

test("KMS metadata writes require a revision even when the server advertises each method", async (t) => {
  const { sse, calls, enabled } = await mountSse(t)
  enabled.add("UpdateKmsKey")
  enabled.add("AddKmsKeyTags")
  enabled.add("RemoveKmsKeyTags")
  await assert.rejects(sse.updateKeyDescription("key-1", "description"), /unavailable/)
  await assert.rejects(sse.addKeyTags("key-1", { label: "review" }), /unavailable/)
  await assert.rejects(sse.removeKeyTags("key-1", ["label"]), /unavailable/)
  assert.deepEqual(calls, [])
})
