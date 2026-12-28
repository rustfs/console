import test from "node:test"
import assert from "node:assert/strict"
import {
  EffectivePermissionClient,
  permissionRequest,
  permissionCheckKey,
  type PermissionRequest,
} from "../../lib/effective-permissions"
import { capabilityCheckGroups, capabilityDecision, hasConsoleCapability } from "../../lib/permission-capabilities"
import { hasConsolePermission, hasConsoleScopes } from "../../lib/console-policy-parser"
import { permissionEndpoint } from "../../lib/permission-endpoint"

const check = { action: "s3:PutObject", context: { bucket: "alice-data", objectKey: "/private.txt" } }
const response = (requests: PermissionRequest[], decision = "allowed", potential?: boolean) => ({
  results: requests.map(({ id }) => ({ id, decision, ...(potential !== undefined && { potential }) })),
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test("permission endpoint URLs retain reverse-proxy prefixes and support trailing slashes", () => {
  for (const suffix of ["", "/"]) {
    assert.equal(
      permissionEndpoint(`https://fixture.invalid/proxy/rustfs/admin/v3${suffix}`),
      "https://fixture.invalid/proxy/rustfs/admin/v4/account/permissions",
    )
  }
})

test("permission requests retain exact object keys and omit irrelevant prefix metadata", () => {
  assert.deepEqual(permissionRequest({ ...check, context: { ...check.context, prefix: "unrelated/" } }, "one"), {
    id: "one",
    action: "s3:PutObject",
    bucket: "alice-data",
    object: "/private.txt",
    authType: "REST-HEADER",
  })
})

test("unknown copy and conditional headers are distinct from headers the SDK explicitly omits", () => {
  const absent = { ...check, context: { ...check.context, copySource: null, ifMatch: null, ifNoneMatch: null } }
  assert.notEqual(permissionCheckKey(check), permissionCheckKey(absent))
  const request = permissionRequest(absent, "absent")
  assert.equal(request.copySource, null)
  assert.equal(request.ifMatch, null)
  assert.equal(request.ifNoneMatch, null)
  assert.equal(Object.hasOwn(permissionRequest(check, "unknown"), "copySource"), false)
})

test("multipart stages never reuse an ordinary object creation decision", () => {
  const staged = { ...check, context: { ...check.context, operation: "CreateMultipartUpload" as const } }
  const complete = { ...check, context: { ...check.context, operation: "CompleteMultipartUpload" as const } }
  assert.notEqual(permissionCheckKey(staged), permissionCheckKey(complete))
  assert.equal(permissionRequest(staged, "stage").operation, "CreateMultipartUpload")
})

test("retention and legal-hold decisions are not reused for a different submitted value", () => {
  const first = {
    action: "s3:PutObjectRetention",
    context: { ...check.context, retainUntilDate: "2026-12-01T00:00:00Z", retentionMode: "GOVERNANCE" as const },
  }
  const second = { ...first, context: { ...first.context, retainUntilDate: "2027-12-01T00:00:00Z" } }
  assert.notEqual(permissionCheckKey(first), permissionCheckKey(second))
  assert.equal(permissionRequest(first, "retention").retainUntilDate, first.context.retainUntilDate)
  assert.notEqual(
    permissionCheckKey({ action: "s3:PutObjectLegalHold", context: { ...check.context, legalHoldStatus: "ON" } }),
    permissionCheckKey({ action: "s3:PutObjectLegalHold", context: { ...check.context, legalHoldStatus: "OFF" } }),
  )
})

test("tag decisions include the exact set and do not depend on object insertion order", () => {
  const first = { ...check, context: { ...check.context, requestTags: { owner: "alice", team: "storage" } } }
  const reordered = { ...check, context: { ...check.context, requestTags: { team: "storage", owner: "alice" } } }
  assert.equal(permissionCheckKey(first), permissionCheckKey(reordered))
  assert.notEqual(
    permissionCheckKey(first),
    permissionCheckKey({ ...check, context: { ...check.context, requestTags: {} } }),
  )
})

test("render queries share one request and use the returned decision", async () => {
  const calls: PermissionRequest[][] = []
  const client = new EffectivePermissionClient(
    async (requests) => {
      calls.push(requests)
      return response(requests)
    },
    () => {},
  )
  const first = client.load(check)
  const second = client.load(check)
  assert.equal(first, second)
  assert.equal((await first).decision, "allowed")
  await client.load(check)
  assert.equal(calls.length, 1)
})

test("large tables are queried in bounded batches without omitting rows", async () => {
  const sizes: number[] = []
  const client = new EffectivePermissionClient(
    async (requests) => {
      sizes.push(requests.length)
      return response(requests)
    },
    () => {},
  )
  const results = await Promise.all(
    Array.from({ length: 130 }, (_, i) =>
      client.load({ ...check, context: { ...check.context, objectKey: `${i}.txt` } }),
    ),
  )
  assert.deepEqual(sizes, [64, 64, 2])
  assert.equal(results.filter(({ decision }) => decision === "allowed").length, 130)
})

test("visible lists retain more decisions than the idle cache limit without re-querying each render", async () => {
  let count = 0
  const client = new EffectivePermissionClient(
    async (requests) => {
      count += requests.length
      return response(requests)
    },
    () => {},
  )
  const checks = Array.from({ length: 3001 }, (_, i) => ({
    ...check,
    context: { ...check.context, objectKey: `${i}.txt` },
  }))
  const release = client.pin(checks)
  await Promise.all(checks.map((entry) => client.load(entry)))
  await Promise.all(checks.map((entry) => client.load(entry)))
  assert.equal(count, checks.length)
  // A same-commit effect replacement must not temporarily evict visible decisions.
  release()
  const releaseNext = client.pin(checks)
  await Promise.resolve()
  await Promise.all(checks.map((entry) => client.load(entry)))
  assert.equal(count, checks.length)
  releaseNext()
  await Promise.resolve()
  assert.ok(checks.filter((entry) => client.peek(entry)).length <= 2048)
})

test("one consumer unmounting cannot evict another consumer's shared active checks", async () => {
  const client = new EffectivePermissionClient(
    async (requests) => response(requests),
    () => {},
  )
  const checks = Array.from({ length: 2200 }, (_, i) => ({
    ...check,
    context: { ...check.context, objectKey: `${i}.txt` },
  }))
  const first = client.pin(checks)
  const second = client.pin(checks)
  await Promise.all(checks.map((entry) => client.load(entry)))
  first()
  await Promise.resolve()
  assert.ok(checks.every((entry) => client.peek(entry)?.decision === "allowed"))
  second()
})

test("long UTF-8 object keys stay inside the server's body budget without losing checks", async () => {
  const batches: PermissionRequest[][] = []
  const client = new EffectivePermissionClient(
    async (requests) => {
      batches.push(requests)
      return response(requests)
    },
    () => {},
  )
  const results = await Promise.all(
    Array.from({ length: 64 }, (_, i) =>
      client.load({ ...check, context: { ...check.context, objectKey: `${"é".repeat(500)}${i}` } }),
    ),
  )
  assert.ok(batches.length > 1)
  assert.equal(results.filter(({ decision }) => decision === "allowed").length, 64)
  assert.ok(
    batches.every((requests) => new TextEncoder().encode(JSON.stringify({ checks: requests })).length <= 64 * 1024),
  )
})

test(
  "a check that exceeds the budget only after JSON framing cannot block later checks",
  { timeout: 1000 },
  async () => {
    const budget = 60 * 1024
    const baseBytes = new TextEncoder().encode(
      JSON.stringify(permissionRequest({ ...check, context: { ...check.context, objectKey: "" } }, "0")),
    ).length
    const oversized = { ...check, context: { ...check.context, objectKey: "x".repeat(budget - baseBytes) } }
    assert.equal(new TextEncoder().encode(JSON.stringify(permissionRequest(oversized, "0"))).length, budget)
    const requests: PermissionRequest[] = []
    const client = new EffectivePermissionClient(
      async (checks) => {
        requests.push(...checks)
        return response(checks)
      },
      () => {},
    )
    const results = await Promise.all([client.load(oversized), client.load(check)])
    assert.deepEqual(
      results.map((result) => result.decision),
      ["unknown", "allowed"],
    )
    assert.equal(requests.length, 1)
    assert.equal(client.hasPending(), false)
  },
)

test("submission queries do not reuse a pending render-time allowance", async () => {
  const renderResponse = deferred<unknown>()
  const submitResponse = deferred<unknown>()
  const requests: PermissionRequest[][] = []
  const client = new EffectivePermissionClient(
    (batch) => {
      requests.push(batch)
      return requests.length === 1 ? renderResponse.promise : submitResponse.promise
    },
    () => {},
  )
  const render = client.load(check)
  const submit = client.load(check, true)
  await Promise.resolve()
  renderResponse.resolve(response(requests[0]))
  await render
  await Promise.resolve()
  submitResponse.resolve(response(requests[1], "denied"))
  assert.equal((await submit).decision, "denied")
})

test("disposing an identity prevents its late response from populating another session", async () => {
  const pending = deferred<unknown>()
  let requests: PermissionRequest[] = []
  const client = new EffectivePermissionClient(
    (batch) => {
      requests = batch
      return pending.promise
    },
    () => {},
  )
  const result = client.load(check)
  await Promise.resolve()
  client.dispose()
  pending.resolve(response(requests))
  assert.equal((await result).decision, "unknown")
  assert.equal(client.peek(check), undefined)
})

test("a policy refresh invalidates an older response instead of restoring a stale grant", async () => {
  const pending = deferred<unknown>()
  let requests: PermissionRequest[] = []
  const client = new EffectivePermissionClient(
    (batch) => {
      requests = batch
      return pending.promise
    },
    () => {},
  )
  const result = client.load(check)
  await Promise.resolve()
  client.invalidate()
  pending.resolve(response(requests))
  assert.equal((await result).decision, "unknown")
  assert.equal(client.peek(check), undefined)
})

test("a Strict Mode replay cannot let an old response remove the replayed query", async () => {
  const firstResponse = deferred<unknown>()
  const replayResponse = deferred<unknown>()
  const requests: PermissionRequest[][] = []
  const client = new EffectivePermissionClient(
    (batch) => {
      requests.push(batch)
      return requests.length === 1 ? firstResponse.promise : replayResponse.promise
    },
    () => {},
  )
  const first = client.load(check)
  await Promise.resolve()
  client.dispose()
  client.activate()
  const replay = client.load(check)
  await Promise.resolve()
  firstResponse.resolve(response(requests[0]))
  await first
  assert.equal(client.hasPending(), true)
  replayResponse.resolve(response(requests[1], "denied"))
  assert.equal((await replay).decision, "denied")
})

for (const status of [401, 403, 500]) {
  test(`HTTP ${status} fails closed without selecting legacy policy fallback`, async () => {
    const client = new EffectivePermissionClient(
      async () => {
        throw Object.assign(new Error("unavailable"), { status })
      },
      () => {},
    )
    assert.equal((await client.load(check)).decision, "unknown")
    assert.equal(client.status, "unavailable")
  })
}

test("HTTP 426 selects legacy compatibility for older permission endpoints", async () => {
  const client = new EffectivePermissionClient(
    async () => {
      throw Object.assign(new Error("upgrade required"), { status: 426 })
    },
    () => {},
  )
  await client.load(check)
  assert.equal(client.status, "unsupported")
})

for (const protocol of ["v4", "v5"]) {
  for (const failure of [401, 403, 408, 504, "expired", "timeout"] as const) {
    test(`${protocol} permission ${failure} stays unknown across renders until explicit refresh`, async (t) => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const calls: string[] = []
      function reject(source: string): never {
        calls.push(source)
        if (failure === "timeout") throw new DOMException("timeout", "TimeoutError")
        if (failure === "expired") throw Object.assign(new Error("expired"), { status: 400, code: "ExpiredToken" })
        throw Object.assign(new Error("rejected"), { status: failure })
      }
      const client = new EffectivePermissionClient(
        async () => reject("v4"),
        () => {},
        {
          checkAccountPermissions: async () => (protocol === "v5" ? reject("v5") : undefined),
          getAccountSession: async () => reject("SESSION"),
        },
      )
      t.after(() => client.dispose())
      assert.equal((await client.load(check)).decision, "unknown")
      t.mock.timers.tick(30000)
      assert.equal((await client.load(check)).decision, "unknown")
      assert.equal(client.status, "unavailable")
      assert.deepEqual(calls, [protocol])
      client.invalidate()
      assert.equal((await client.load(check)).decision, "unknown")
      assert.deepEqual(calls, [protocol, protocol])
    })
  }
}

test("an absent endpoint selects explicit legacy compatibility", async () => {
  const client = new EffectivePermissionClient(
    async () => {
      throw Object.assign(new Error("missing"), { status: 404 })
    },
    () => {},
  )
  await client.load(check)
  assert.equal(client.status, "unsupported")
})

test("temporary transport failures recover after a bounded retry instead of permanently hiding controls", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let calls = 0
  const client = new EffectivePermissionClient(
    async (requests) => {
      if (++calls === 1) throw Object.assign(new Error("temporary"), { status: 503 })
      return response(requests)
    },
    () => {},
  )
  t.after(() => client.dispose())
  assert.equal((await client.load(check)).decision, "unknown")
  assert.equal((await client.load(check)).decision, "unknown")
  assert.equal(calls, 1)
  t.mock.timers.tick(1000)
  assert.equal((await client.load(check)).decision, "allowed")
  assert.equal(calls, 2)
})

test("a previously supported endpoint cannot fail open into legacy grants after a later 404", async () => {
  let calls = 0
  const client = new EffectivePermissionClient(
    async (requests) => {
      if (++calls > 1) throw Object.assign(new Error("temporary"), { status: 404 })
      return response(requests)
    },
    () => {},
  )
  await client.load(check)
  assert.equal((await client.load(check, true)).decision, "unknown")
  assert.equal(client.status, "unavailable")
  client.dispose()
})

test("a possible grant is discoverability only and cannot authorize an operation", async () => {
  const client = new EffectivePermissionClient(
    async (requests) => response(requests, "unknown", true),
    () => {},
  )
  const groups = capabilityCheckGroups("objects.upload", { bucket: "alice-data" })
  await Promise.all(groups.flatMap(({ checks }) => checks).map((entry) => client.load(entry)))
  assert.equal(
    capabilityDecision(groups, (entry) => client.peek(entry)),
    "unknown",
  )
})

for (const malformed of [
  { results: [] },
  {
    results: [
      { id: "0", decision: "allowed" },
      { id: "0", decision: "allowed" },
    ],
  },
  { results: [{ id: "0", decision: "allowed", potential: true }] },
  { results: [{ id: "0", decision: "unexpected" }] },
]) {
  test("malformed permission responses fail closed", async () => {
    const client = new EffectivePermissionClient(
      async () => malformed,
      () => {},
    )
    assert.equal((await client.load(check)).decision, "unknown")
    assert.equal(client.status, "unavailable")
  })
}

test("rename authorization targets the new key rather than its parent wildcard", () => {
  assert.deepEqual(
    capabilityCheckGroups("objects.rename", {
      bucket: "alice-data",
      objectKey: "source.txt",
      targetObjectKey: "/protected.txt",
    })
      .flatMap(({ checks }) => checks)
      .find(({ action }) => action === "s3:PutObject")?.context,
    {
      bucket: "alice-data",
      objectKey: "/protected.txt",
      authType: "REST-HEADER",
      operation: "CopyObject",
      ifMatch: null,
      ifNoneMatch: "*",
      copySource: { bucket: "alice-data", objectKey: "source.txt" },
    },
  )
})

test("an explicit null UUID copy source remains a versioned restore", () => {
  const groups = capabilityCheckGroups("objects.version.restore", {
    bucket: "alice-data",
    objectKey: "data.txt",
    versionId: "00000000-0000-0000-0000-000000000000",
  })
  assert.equal(groups[0].checks[0].action, "s3:GetObjectVersion")
  assert.deepEqual(groups[0].checks.find((check) => check.action === "s3:PutObject")?.context, {
    bucket: "alice-data",
    objectKey: "data.txt",
    authType: "REST-HEADER",
    operation: "CopyObject",
    ifMatch: null,
    ifNoneMatch: null,
    copySource: { bucket: "alice-data", objectKey: "data.txt", versionId: "00000000-0000-0000-0000-000000000000" },
  })
})

test("legacy null UUID preview and download use the current-object action omitted by the SDK", () => {
  const policy = {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow" as const, Action: ["s3:GetObject"], Resource: ["arn:aws:s3:::alice-data/file.txt"] }],
  }
  const context = { bucket: "alice-data", objectKey: "file.txt", versionId: "00000000-0000-0000-0000-000000000000" }
  assert.equal(hasConsoleCapability(policy, "objects.version.download", context), true)
  assert.equal(hasConsoleCapability(policy, "objects.version.preview", context), true)
  assert.equal(hasConsoleCapability(policy, "objects.version.restore", context), false)
})

test("table-scoped admin permissions do not grant other warehouses in legacy mode", () => {
  const policy = {
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow" as const, Action: ["admin:DeleteTable"], Resource: ["arn:aws:s3:::one/*"] }],
  }
  assert.equal(hasConsolePermission(policy, "admin:DeleteTable", "arn:aws:s3:::two/namespaces/a/tables/b"), false)
})

test("legacy conditional grants cannot authorize a concrete mutation", () => {
  const policy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow" as const,
        Action: ["s3:PutObject"],
        Resource: ["*"],
        Condition: { StringEquals: { "jwt:preferred_username": "alice" } },
      },
    ],
  }
  assert.equal(hasConsolePermission(policy, "s3:PutObject", "arn:aws:s3:::alice-data/file.txt"), false)
})

test("the user editor requires the action used by set-user-status rather than an unused disable action", () => {
  const policy = (action: string) => ({
    Version: "2012-10-17",
    Statement: [{ Effect: "Allow" as const, Action: ["admin:GetUser", action], Resource: ["*"] }],
  })
  assert.equal(hasConsoleCapability(policy("admin:DisableUser"), "users.edit"), false)
  assert.equal(hasConsoleCapability(policy("admin:EnableUser"), "users.edit"), true)
})

test("the corresponding narrow actions provide management page entry hints", () => {
  for (const [action, scope] of [
    ["admin:ListTier", "console:TieredStorage"],
    ["admin:GetBucketTarget", "console:EventDestinations"],
    ["admin:ExportIAM", "console:ImportExport"],
    ["kms:ListKeys", "console:SSESettings"],
    ["kms:Backup", "console:SSESettings"],
    ["kms:Restore", "console:SSESettings"],
    ["kms:UpdateKeyDescription", "console:SSESettings"],
    ["kms:TagResource", "console:SSESettings"],
    ["kms:UntagResource", "console:SSESettings"],
  ]) {
    const policy = {
      Version: "2012-10-17",
      Statement: [{ Effect: "Allow" as const, Action: [action], Resource: ["*"] }],
    }
    assert.equal(hasConsoleScopes(policy, [scope]), true, action)
  }
})

// Concrete S3/Admin actions accepted by RustFS 1.1.0+ `POST /rustfs/admin/v4/account/permissions`
// (`crates/policy/src/policy/action.rs`) for every ConsoleCapability in CAPABILITY_REQUIREMENTS.
const BACKEND_SUPPORTED_CAPABILITY_ACTIONS = new Set([
  "s3:CreateBucket",
  "s3:DeleteBucket",
  "s3:ForceDeleteBucket",
  "s3:ForceDeleteObject",
  "s3:DeleteBucketPolicy",
  "s3:DeleteBucketCors",
  "s3:DeleteObject",
  "s3:GetBucketLocation",
  "s3:GetBucketNotification",
  "s3:GetBucketPolicy",
  "s3:GetBucketCors",
  "s3:GetObject",
  "s3:ListAllMyBuckets",
  "s3:ListBucket",
  "s3:ListBucketVersions",
  "s3:PutBucketLifecycle",
  "s3:PutLifecycleConfiguration",
  "s3:GetBucketLifecycle",
  "s3:GetLifecycleConfiguration",
  "s3:PutBucketNotification",
  "s3:PutBucketPolicy",
  "s3:PutBucketCors",
  "s3:PutObject",
  "s3:DeleteObjectVersion",
  "s3:GetObjectVersion",
  "s3:PutObjectRetention",
  "s3:PutObjectLegalHold",
  "s3:GetBucketObjectLockConfiguration",
  "s3:PutBucketObjectLockConfiguration",
  "s3:GetBucketTagging",
  "s3:PutBucketTagging",
  "s3:GetObjectTagging",
  "s3:PutObjectTagging",
  "s3:DeleteObjectTagging",
  "s3:PutBucketEncryption",
  "s3:PutEncryptionConfiguration",
  "s3:GetBucketEncryption",
  "s3:GetEncryptionConfiguration",
  "s3:PutBucketVersioning",
  "s3:GetBucketVersioning",
  "s3:GetReplicationConfiguration",
  "s3:PutReplicationConfiguration",
  "admin:SetBucketQuota",
  "admin:GetBucketOnDemandMigration",
  "admin:SetBucketOnDemandMigration",
  "kms:DescribeKey",
  "admin:CreateServiceAccountForUser",
  "admin:CreateServiceAccount",
  "admin:UpdateServiceAccount",
  "admin:RemoveServiceAccount",
  "admin:CreateUser",
  "admin:GetUser",
  "admin:EnableUser",
  "admin:DeleteUser",
  "admin:AddUserToGroup",
  "admin:AttachUserOrGroupPolicy",
  "admin:CreatePolicy",
  "admin:DeletePolicy",
])

const ALL_CONSOLE_CAPABILITIES = [
  "bucket.create",
  "bucket.delete",
  "bucket.policy.put",
  "bucket.policy.delete",
  "bucket.policy.edit",
  "bucket.encryption.edit",
  "bucket.cors.edit",
  "bucket.tag.edit",
  "bucket.versioning.edit",
  "bucket.objectLock.edit",
  "bucket.quota.edit",
  "bucket.lifecycle.edit",
  "bucket.replication.edit",
  "bucket.events.edit",
  "bucket.onDemandMigration.view",
  "bucket.onDemandMigration.edit",
  "objects.upload",
  "objects.view",
  "objects.preview",
  "objects.download",
  "objects.rename",
  "objects.copy",
  "objects.move",
  "objects.transferDestination",
  "objects.delete",
  "objects.forceCleanup",
  "objects.bulkDelete",
  "objects.tag.view",
  "objects.tag.edit",
  "objects.legalHold.edit",
  "objects.retention.edit",
  "objects.version.view",
  "objects.version.list",
  "objects.version.preview",
  "objects.version.delete",
  "objects.version.download",
  "objects.version.restore",
  "objects.share",
  "kms.describe",
  "accessKeys.delegate",
  "accessKeys.create",
  "accessKeys.edit",
  "accessKeys.delete",
  "accessKeys.bulkDelete",
  "users.create",
  "users.edit",
  "users.delete",
  "users.bulkDelete",
  "users.assignGroups",
  "users.policy.edit",
  "policies.create",
  "policies.edit",
  "policies.delete",
] as const

test("every ConsoleCapability emits concrete actions accepted by the RustFS 1.1.0+ permissions validator", () => {
  const sampleContext = {
    bucket: "contract-bucket",
    objectKey: "folder/",
    targetObjectKey: "renamed/",
    versionId: "v1",
  }
  for (const capability of ALL_CONSOLE_CAPABILITIES) {
    const groups = capabilityCheckGroups(capability, sampleContext)
    assert.ok(groups.length > 0, `capability ${capability} must emit at least one check group`)
    for (const group of groups) {
      for (const item of group.checks) {
        const wire = permissionRequest(item, "0")
        assert.equal(
          BACKEND_SUPPORTED_CAPABILITY_ACTIONS.has(wire.action),
          true,
          `capability ${capability} emitted backend-incompatible action "${wire.action}"`,
        )
      }
    }
  }
})

test("Bucket Settings 8-check batch succeeds in a single POST against a strict 1.1.0 permissions validator (#10673)", async () => {
  const bucketSettingsCapabilities = [
    "bucket.policy.put",
    "bucket.policy.delete",
    "bucket.encryption.edit",
    "bucket.cors.edit",
    "bucket.tag.edit",
    "bucket.versioning.edit",
    "bucket.quota.edit",
    "bucket.objectLock.edit",
  ] as const
  const batches: PermissionRequest[][] = []
  const client = new EffectivePermissionClient(
    async (requests) => {
      batches.push(requests)
      for (const req of requests) {
        if (!BACKEND_SUPPORTED_CAPABILITY_ACTIONS.has(req.action)) {
          throw Object.assign(new Error("InvalidRequest: invalid permission action"), { status: 400 })
        }
      }
      return response(requests, "allowed")
    },
    () => {},
  )
  try {
    const context = { bucket: "settings-bucket" }
    const pending: Array<Promise<unknown>> = []
    for (const capability of bucketSettingsCapabilities) {
      for (const group of capabilityCheckGroups(capability, context)) {
        for (const item of group.checks) {
          pending.push(client.load(item))
        }
      }
    }
    await Promise.all(pending)
    assert.equal(batches.length, 1)
    assert.equal(batches[0].length, 8)
    assert.equal(batches[0].find((request) => request.action === "admin:SetBucketQuota")?.bucket, "settings-bucket")
    assert.equal(client.status, "supported")
    assert.equal(client.hasPending(), false)
    for (const capability of bucketSettingsCapabilities) {
      const groups = capabilityCheckGroups(capability, context)
      assert.equal(
        capabilityDecision(groups, (item) => client.peek(item)),
        "allowed",
        `Bucket Settings capability ${capability} must resolve to allowed`,
      )
    }
  } finally {
    client.dispose()
  }
})
