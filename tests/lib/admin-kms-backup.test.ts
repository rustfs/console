import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { KmsRestoreUnconfirmed } from "@/lib/admin-kms-backup"
import { createAdminClient } from "@/lib/admin-client"
import { ApiClient, type ApiTransport } from "@/lib/api-client"
import { ApiErrorHandler } from "@/lib/api-error-handler"

const base = "https://admin.example.test/proxy/rustfs/admin/"
const allMethods = [
  "GetKmsBackupStatus",
  "CreateKmsBackup",
  "ValidateKmsRestore",
  "CreateKmsRestore",
  "AbortKmsRestore",
  "CreateUpload",
  "WriteUpload",
  "DownloadArtifact",
  "GetOperation",
]
const archiveBytes = new Uint8Array(4096).map((_, i) => (i * 13 + 7) % 256)
const archiveFile = new File([archiveBytes], "kms-backup.zip", { type: "application/zip" })
const archiveSha256 = createHash("sha256").update(archiveBytes).digest("hex")
const manifestDigest = "b".repeat(64)
const planId = "c".repeat(64)
const revisionA = '"' + "a".repeat(64) + '"'
const revisionB = '"' + "d".repeat(64) + '"'
const expireTime = "2099-01-01T00:00:00Z"

function fixture(
  options: {
    advertised?: string[]
    configured?: string[]
    backupState?: "NOT_CONFIGURED" | "UNSUPPORTED" | "UNAVAILABLE" | "READY"
    validateResult?: Record<string, unknown>
    restoreState?: "SUCCEEDED" | "PARTIAL" | "FAILED" | "CANCELLED" | "UNKNOWN"
    lostRestore?: boolean
    lookupError?: { status: number; code: string; reason: string }
    failRoute?: { route: string; status: number; message?: string }
    corrupt?:
      | "backup-name"
      | "artifact-name"
      | "artifact-digest"
      | "artifact-cached"
      | "upload-name"
      | "upload-digest"
      | "restore-op"
      | "abort-state"
      | "abort-stale-etag"
  } = {},
) {
  const requests: Array<{ method?: string; path: string; query?: string; body?: unknown }> = []
  const ids = new Set<string>()
  const controller = new AbortController()
  let lastUpload = ""
  let lastRestoreId = ""
  let lastArtifactId = ""

  const transport: ApiTransport = {
    async fetch(input, init) {
      const url = String(input)
      assert.ok(url.startsWith(base), `unexpected url ${url}`)
      const [path, query] = url.slice(base.length).split("?")
      if (path === "v5/apiCapabilities") {
        return Response.json({
          name: "apiCapabilities",
          apiVersion: "v5",
          methods: ["GetApiCapabilities", ...(options.advertised ?? allMethods)],
        })
      }
      const headers = new Headers(init?.headers)
      assert.equal(init?.cache, "no-store")
      assert.equal(init?.redirect, "error")
      assert.equal(init?.credentials, "omit")
      const route = `${init?.method} ${path}`
      const parsedBody = typeof init?.body === "string" && init.body.length > 0 ? JSON.parse(init.body) : undefined
      requests.push({ method: init?.method, path, query, body: parsedBody })

      if (options.failRoute && route === options.failRoute.route) {
        return Response.json(
          { error: { message: options.failRoute.message ?? "rejected" } },
          { status: options.failRoute.status },
        )
      }

      if (path === "v5/kms/backupStatus") {
        assert.equal(init?.method, "GET")
        assert.equal(query, undefined)
        return Response.json({ name: "kms/backupStatus", state: options.backupState ?? "READY" })
      }

      if (path === "v5/kmsBackups") {
        assert.equal(init?.method, "POST")
        const requestId = new URLSearchParams(query).get("requestId")
        assert.match(requestId ?? "", /^[0-9a-f-]{36}$/)
        assert.ok(requestId && !ids.has(requestId))
        ids.add(requestId)
        lastArtifactId = "kms-backup-" + requestId
        const requestedId = (parsedBody as { backupId?: string })?.backupId
        return Response.json({
          name: "operations/create-kms-backup-" + requestId,
          done: true,
          metadata: {
            target: "kmsBackups",
            state: "SUCCEEDED",
            cancelable: false,
            resultsAvailable: false,
          },
          response: {
            name:
              options.corrupt === "backup-name"
                ? "kmsBackups/wrong-id"
                : `kmsBackups/${requestedId ?? "generated-backup"}`,
            snapshotGeneration: "42",
            deploymentIdentity: "deployment-a",
            manifestDigest,
            artifactCount: 3,
            artifact: {
              name: options.corrupt === "artifact-name" ? `artifacts/${requestId}` : `artifacts/${lastArtifactId}`,
              mediaType: "application/zip",
              sizeBytes: String(archiveBytes.length),
              sha256: options.corrupt === "artifact-digest" ? "f".repeat(64) : archiveSha256,
              expireTime,
            },
          },
        })
      }

      if (path === "media/v5/artifacts/" + lastArtifactId) {
        assert.equal(init?.method, "GET")
        assert.equal(headers.get("Accept"), "application/zip")
        return new Response(archiveBytes, {
          headers: {
            "content-type": "application/zip",
            "content-length": String(archiveBytes.length),
            "cache-control": options.corrupt === "artifact-cached" ? "public" : "no-store",
          },
        })
      }

      if (path === "v5/uploads") {
        assert.equal(init?.method, "POST")
        const requestId = new URLSearchParams(query).get("requestId")
        assert.match(requestId ?? "", /^[0-9a-f-]{36}$/)
        assert.deepEqual(parsedBody, {
          purpose: "KMS_RESTORE",
          target: "kmsRestores",
          sizeBytes: String(archiveBytes.length),
          sha256: archiveSha256,
        })
        lastUpload = options.corrupt === "upload-name" ? `uploads/${requestId}` : `uploads/kms-restore-${requestId}`
        return Response.json({
          name: lastUpload,
          purpose: "KMS_RESTORE",
          target: "kmsRestores",
          sizeBytes: String(archiveBytes.length),
          sha256: archiveSha256,
          state: "PENDING",
          expireTime,
          etag: revisionA,
        })
      }

      if (path === "media/v5/" + lastUpload) {
        assert.equal(init?.method, "PUT")
        assert.equal(headers.get("Content-Type"), "application/octet-stream")
        assert.equal(headers.get("X-Amz-Content-Sha256"), archiveSha256)
        assert.ok(init?.body instanceof ArrayBuffer)
        assert.deepEqual(new Uint8Array(init.body), archiveBytes)
        return Response.json({
          name: lastUpload,
          sizeBytes: String(archiveBytes.length),
          sha256: options.corrupt === "upload-digest" ? "f".repeat(64) : archiveSha256,
          state: "READY",
        })
      }

      if (path === "v5/kmsRestores:validate") {
        assert.equal(init?.method, "POST")
        assert.equal(query, undefined)
        const body = parsedBody as { upload: string; observedGeneration?: string }
        assert.equal(body.upload, lastUpload)
        if (options.validateResult) return Response.json(options.validateResult)
        return Response.json({
          valid: true,
          issues: [],
          planId,
          expireTime,
          changes: [
            { field: "confirmBackupId", reason: "BACKUP_ID", message: "backup-1" },
            {
              field: "observedGeneration",
              reason: "OBSERVED_GENERATION",
              message: body.observedGeneration ?? "42",
            },
            {
              field: "confirmConflictPolicy",
              reason: "CONFLICT_POLICY",
              message: "RESTORE_INTO_EMPTY_TARGET",
            },
          ],
        })
      }

      if (path === "v5/kmsRestores") {
        assert.equal(init?.method, "POST")
        const requestId = new URLSearchParams(query).get("requestId")
        assert.match(requestId ?? "", /^[0-9a-f-]{36}$/)
        lastRestoreId = requestId!
        if (options.lostRestore) return new Response(null, { status: 503 })
        const state = options.restoreState ?? "SUCCEEDED"
        return Response.json(restoreOperationPayload(lastRestoreId, state, options.corrupt === "restore-op"))
      }

      if (path.startsWith("v5/operations/create-kms-restore-")) {
        assert.equal(init?.method, "GET")
        if (options.lookupError) {
          const { status, code, reason } = options.lookupError
          return Response.json(
            {
              error: {
                status: code,
                message: "lookup failed",
                details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", domain: "admin.rustfs.com", reason }],
              },
            },
            { status },
          )
        }
        const id = path.slice("v5/operations/create-kms-restore-".length)
        const state = options.restoreState ?? "SUCCEEDED"
        return Response.json(restoreOperationPayload(id, state, options.corrupt === "restore-op"))
      }

      if (path.startsWith("v5/kmsRestores/") && path.endsWith(":abort")) {
        assert.equal(init?.method, "POST")
        const id = path.slice("v5/kmsRestores/".length, -":abort".length)
        return Response.json({
          name: `kmsRestores/${id}`,
          progress: { state: options.corrupt === "abort-state" ? "INCOMPLETE" : "CANCELED" },
          etag: options.corrupt === "abort-stale-etag" ? revisionA : revisionB,
        })
      }

      throw new Error(`Unexpected request: ${route}`)
    },
  }

  const errorHandler = new ApiErrorHandler({})
  const legacy = new ApiClient(transport, { baseUrl: base + "v5", errorHandler })
  const admin = createAdminClient(legacy, transport, {
    accessKeyId: "admin",
    methods: (options.configured ?? allMethods).join(","),
    signal: controller.signal,
    errorHandler,
  })
  return { admin, requests, controller }
}

function restoreOperationPayload(
  restoreId: string,
  state: "SUCCEEDED" | "PARTIAL" | "FAILED" | "CANCELLED" | "UNKNOWN",
  corrupt = false,
) {
  const name = corrupt ? "operations/other" : `operations/create-kms-restore-${restoreId}`
  const target = `kmsRestores/${restoreId}`
  const done = state !== "UNKNOWN"
  return {
    name,
    done,
    metadata: { target, state, cancelable: false, resultsAvailable: false },
    ...(state === "SUCCEEDED"
      ? { response: { name: target, progress: { state: "COMPLETED" }, etag: revisionA } }
      : state === "PARTIAL"
        ? { response: { name: target, progress: { state: "INCOMPLETE" }, etag: revisionA } }
        : state === "FAILED"
          ? { error: { code: 13, message: "operation failed", details: [] } }
          : state === "CANCELLED"
            ? { error: { code: 1, message: "operation cancelled", details: [] } }
            : {}),
  }
}

test("GetKmsBackupStatus validates V5 readiness states and gates on capability", async () => {
  for (const state of ["READY", "UNAVAILABLE", "UNSUPPORTED", "NOT_CONFIGURED"] as const) {
    const { admin, requests } = fixture({ backupState: state })
    assert.deepEqual(await admin.getKmsBackupStatus(), { state })
    assert.deepEqual(
      requests.map((r) => `${r.method} ${r.path}`),
      ["GET v5/kms/backupStatus"],
    )
  }
  const disabled = fixture({ advertised: [] })
  assert.equal(await disabled.admin.getKmsBackupStatus(), undefined)
  assert.deepEqual(disabled.requests, [])
})

test("CreateKmsBackup creates a backup operation and downloads the verified ZIP artifact", async () => {
  const { admin, requests } = fixture()
  const result = await admin.createKmsBackup("backup-1")
  assert.ok(result)
  assert.equal(result.backup_id, "backup-1")
  assert.equal(result.snapshot_generation, "42")
  assert.equal(result.deployment_identity, "deployment-a")
  assert.equal(result.artifact_count, 3)
  assert.equal(result.manifest_digest, manifestDigest)
  assert.equal(result.artifact.size_bytes, archiveBytes.length)
  assert.equal(result.artifact.sha256, archiveSha256)
  assert.deepEqual(new Uint8Array(await result.archive.arrayBuffer()), archiveBytes)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].path, "v5/kmsBackups")
  assert.deepEqual(requests[0].body, { backupId: "backup-1" })
  assert.match(requests[1].path, /^media\/v5\/artifacts\/kms-backup-[0-9a-f-]{36}$/)

  for (const corrupt of ["backup-name", "artifact-name", "artifact-digest", "artifact-cached"] as const) {
    const broken = fixture({ corrupt })
    await assert.rejects(broken.admin.createKmsBackup("backup-1"), /Invalid KMS backup response/)
  }

  const withoutDownload = fixture({ advertised: ["CreateKmsBackup", "GetOperation"] })
  assert.equal(await withoutDownload.admin.createKmsBackup("backup-1"), undefined)
  assert.deepEqual(withoutDownload.requests, [])
})

test("ValidateKmsRestore stages KMS_RESTORE upload with kms-restore- prefix and validates plan", async () => {
  const { admin, requests } = fixture()
  const result = await admin.validateKmsRestore(archiveFile, "18446744073709551615")
  assert.ok(result && result.valid)
  assert.equal(result.backup_id, "backup-1")
  assert.equal(result.observed_generation, "18446744073709551615")
  assert.equal(result.conflict_policy, "RESTORE_INTO_EMPTY_TARGET")
  assert.equal(result.plan_id, planId)
  assert.match(result.upload, /^uploads\/kms-restore-[0-9a-f-]{36}$/)
  assert.deepEqual(
    requests.map((r) => `${r.method} ${r.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/, ":id")}`),
    ["POST v5/uploads", "PUT media/v5/uploads/kms-restore-:id", "POST v5/kmsRestores:validate"],
  )
  assert.deepEqual(requests[2].body, {
    upload: result.upload,
    observedGeneration: "18446744073709551615",
  })

  const rejected = fixture({
    validateResult: {
      valid: false,
      issues: [{ field: "upload", reason: "KMS_RESTORE_NOT_READY" }],
    },
  })
  const invalid = await rejected.admin.validateKmsRestore(archiveFile)
  assert.ok(invalid && !invalid.valid)
  assert.deepEqual(invalid.issues, [{ field: "upload", reason: "KMS_RESTORE_NOT_READY" }])

  for (const corrupt of ["upload-name", "upload-digest"] as const) {
    const broken = fixture({ corrupt })
    await assert.rejects(broken.admin.validateKmsRestore(archiveFile), /Invalid KMS backup response/)
  }
})

test("CreateKmsRestore handles terminal states, lost responses via GetOperation, and AbortKmsRestore", async () => {
  const { admin, requests } = fixture({ restoreState: "PARTIAL" })
  const validation = await admin.validateKmsRestore(archiveFile)
  assert.ok(validation && validation.valid)
  const partial = await admin.createKmsRestore({
    upload: validation.upload,
    plan_id: validation.plan_id,
    expire_time: validation.expire_time,
    observed_generation: validation.observed_generation,
    confirm_backup_id: validation.backup_id,
    confirm_conflict_policy: validation.conflict_policy,
  })
  assert.ok(partial)
  assert.equal(partial.state, "PARTIAL")
  assert.equal(partial.progress_state, "INCOMPLETE")
  assert.equal(partial.etag, revisionA)

  const aborted = await admin.abortKmsRestore(partial.restore_id, "/srv/kms-keys", partial.etag!)
  assert.deepEqual(aborted, {
    restore_id: partial.restore_id,
    target_key_dir: "/srv/kms-keys",
    state: "CANCELED",
    etag: revisionB,
    aborted: true,
  })
  const abortCall = requests.at(-1)
  assert.equal(abortCall?.method, "POST")
  assert.equal(abortCall?.path, `v5/kmsRestores/${partial.restore_id}:abort`)
  assert.equal((abortCall?.body as { confirmTargetKeyDir: string }).confirmTargetKeyDir, "/srv/kms-keys")
  assert.equal((abortCall?.body as { etag: string }).etag, revisionA)
  assert.match(String((abortCall?.body as { requestId: string }).requestId), /^[0-9a-f-]{36}$/)

  const lost = fixture({ lostRestore: true, restoreState: "SUCCEEDED" })
  const lostVal = await lost.admin.validateKmsRestore(archiveFile)
  assert.ok(lostVal && lostVal.valid)
  let unconfirmed: KmsRestoreUnconfirmed | undefined
  await assert.rejects(
    lost.admin.createKmsRestore({
      upload: lostVal.upload,
      plan_id: lostVal.plan_id,
      expire_time: lostVal.expire_time,
      observed_generation: lostVal.observed_generation,
      confirm_backup_id: lostVal.backup_id,
      confirm_conflict_policy: lostVal.conflict_policy,
    }),
    (error) => {
      assert.ok(error instanceof KmsRestoreUnconfirmed)
      unconfirmed = error
      return true
    },
  )
  assert.ok(unconfirmed)
  const recovered = await unconfirmed.check()
  assert.ok(recovered)
  assert.equal(recovered.state, "SUCCEEDED")
  assert.equal(recovered.operation, unconfirmed.operation)

  const conflict = fixture({ failRoute: { route: "POST v5/kmsRestores", status: 409, message: "etag mismatch" } })
  const conflictVal = await conflict.admin.validateKmsRestore(archiveFile)
  assert.ok(conflictVal && conflictVal.valid)
  await assert.rejects(
    conflict.admin.createKmsRestore({
      upload: conflictVal.upload,
      plan_id: conflictVal.plan_id,
      expire_time: conflictVal.expire_time,
      observed_generation: conflictVal.observed_generation,
      confirm_backup_id: conflictVal.backup_id,
      confirm_conflict_policy: conflictVal.conflict_policy,
    }),
    (error) => !(error instanceof KmsRestoreUnconfirmed) && (error as { status?: number }).status === 409,
  )

  const corruptAbort = fixture({ corrupt: "abort-state" })
  await assert.rejects(
    corruptAbort.admin.abortKmsRestore(partial.restore_id, "/srv/kms-keys", revisionA),
    /Invalid KMS backup response/,
  )
})

test("A malformed restore receipt preserves the submitted ID for read-only verification", async () => {
  const corruptRestore = fixture({ corrupt: "restore-op" })
  const corruptVal = await corruptRestore.admin.validateKmsRestore(archiveFile)
  assert.ok(corruptVal && corruptVal.valid)
  let pending: KmsRestoreUnconfirmed | undefined
  await assert.rejects(
    corruptRestore.admin.createKmsRestore({
      upload: corruptVal.upload,
      plan_id: corruptVal.plan_id,
      expire_time: corruptVal.expire_time,
      observed_generation: corruptVal.observed_generation,
      confirm_backup_id: corruptVal.backup_id,
      confirm_conflict_policy: corruptVal.conflict_policy,
    }),
    (error) => {
      assert.ok(error instanceof KmsRestoreUnconfirmed)
      pending = error
      return true
    },
  )
  assert.ok(pending)
  const submitted = corruptRestore.requests.at(-1)
  const id = new URLSearchParams(submitted?.query).get("requestId")
  assert.ok(id)
  assert.equal(pending.restoreId, id)
  assert.equal(pending.operation, `operations/create-kms-restore-${id}`)
  await assert.rejects(pending.check(), /Invalid KMS backup response/)
  assert.deepEqual(
    corruptRestore.requests.slice(-2).map(({ method, path }) => [method, path]),
    [
      ["POST", "v5/kmsRestores"],
      ["GET", `v5/operations/create-kms-restore-${id}`],
    ],
  )
  assert.equal(corruptRestore.requests.filter(({ path }) => path === "v5/kmsRestores").length, 1)
})

test("AbortKmsRestore rejects a CANCELED receipt that repeats the incomplete revision", async () => {
  const { admin, requests } = fixture({ corrupt: "abort-stale-etag" })
  const id = "e19a414e-18f2-402d-9bc0-db291da1462c"
  await assert.rejects(admin.abortKmsRestore(id, "/srv/kms-keys", revisionA), /Invalid KMS backup response/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].path, `v5/kmsRestores/${id}:abort`)
  assert.equal((requests[0].body as { etag: string }).etag, revisionA)
})

test("getKmsBackupCapabilities reports per-workflow availability including error-state abort-only", async () => {
  const abortOnly = fixture({ advertised: ["AbortKmsRestore", "GetOperation"] })
  assert.deepEqual(await abortOnly.admin.getKmsBackupCapabilities(), {
    status: false,
    backup: false,
    validateRestore: false,
    restore: false,
    abortRestore: true,
  })
  const full = fixture()
  assert.deepEqual(await full.admin.getKmsBackupCapabilities(), {
    status: true,
    backup: true,
    validateRestore: true,
    restore: true,
    abortRestore: true,
  })
})

test("only an explicit missing operation response distinguishes a missing restore receipt after a lost reply", async () => {
  const options = { lostRestore: true, lookupError: { status: 404, code: "NOT_FOUND", reason: "NOT_FOUND" } }
  const { admin, requests } = fixture(options)
  const plan = await admin.validateKmsRestore(archiveFile)
  assert.ok(plan?.valid)
  const pending = await admin
    .createKmsRestore({
      upload: plan.upload,
      plan_id: plan.plan_id,
      expire_time: plan.expire_time,
      observed_generation: plan.observed_generation,
      confirm_backup_id: plan.backup_id,
      confirm_conflict_policy: plan.conflict_policy,
    })
    .catch((error: unknown) => error)
  assert.ok(pending instanceof KmsRestoreUnconfirmed)
  const before = requests.length
  assert.equal(await pending.check(), null)
  for (const mismatch of [{ status: 403 }, { status: 503 }, { code: "UNKNOWN" }, { reason: "METHOD_NOT_FOUND" }]) {
    options.lookupError = { status: 404, code: "NOT_FOUND", reason: "NOT_FOUND", ...mismatch }
    await assert.rejects(pending.check(), /lookup failed/)
  }
  assert.equal(requests.filter((req) => req.path === "v5/kmsRestores").length, 1)
  assert.deepEqual(
    requests.slice(before).map(({ method, path }) => [method, path]),
    Array.from({ length: 5 }, () => ["GET", "v5/" + pending.operation]),
  )
})
