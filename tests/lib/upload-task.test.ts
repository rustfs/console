import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import {
  recoverUpload,
  cancelRemoteUpload,
  createUploadTaskHelpers,
  type UploadTaskConfig,
} from "../../lib/upload-task"
import { createObjectClient } from "../../lib/admin-object-client"
import { ApiClient, type ApiTransport } from "../../lib/api-client"
import { TaskManager } from "../../lib/task-manager"

const bucket = "photos"
const key = "nested//湖 + %2F"
const session = {
  name: "objectUploads/up",
  bucket,
  object: key,
  sizeBytes: "4",
  partSizeBytes: "2",
  partCount: 2,
  receivedBytes: "0",
  state: "OPEN",
  etag: '"session"',
  expireTime: "2099-01-01T00:00:00Z",
}
const done = { object: key, sizeBytes: "4", revision: "revision" }
const receipt = (partNumber: number, data: string) => ({
  partNumber,
  sizeBytes: String(data.length),
  sha256: createHash("sha256").update(data).digest("hex"),
  etag: '"p' + partNumber + '"',
})
const parts = [receipt(1, "ab"), receipt(2, "cd")]
type Reply = object | Error | Response | Promise<Response>
function setup(replies: Reply[], opts: UploadTaskConfig = {}, data = "abcd") {
  const calls: Request[] = []
  const transport: ApiTransport = {
    async fetch(input, init) {
      const request = new Request(input, init)
      calls.push(request)
      assert.match(request.url, /^https:\/\/console\.test\/rustfs\/admin\/(?!v\d+\/)/)
      assert.equal(request.headers.get("X-RustFS-Admin-Contract"), "distributed-v2")
      assert.equal(request.redirect, "error")
      const next = await replies.shift()
      assert.ok(next, "unexpected request")
      if (next instanceof Error) throw next
      return next instanceof Response ? next : Response.json(next)
    },
  }
  const sessionScope = new AbortController()
  const client = createObjectClient(
    new ApiClient(transport, { baseUrl: "https://console.test/rustfs/admin/v5" }),
    transport,
    sessionScope.signal,
    () => {},
    async (res) => Object.assign(new Error("denied"), { status: res.status }),
  )
  const { handler, createTasks } = createUploadTaskHelpers(client, { chunkSize: 2 / 1024 ** 2, ...opts })
  const [task] = createTasks([{ file: new File([data], "file.txt"), key }], bucket)
  return { task, calls, handler, createTasks, sessionScope, client }
}

for (const size of [0, 1, 4]) {
  test("only the completion receipt publishes " + size + " bytes, including empty files", async () => {
    const content = "abcd".slice(0, size)
    const count = Math.ceil(size / 2)
    const phases: string[] = []
    const { task, calls, handler } = setup(
      [
        { ...session, sizeBytes: String(size), partCount: count },
        ...Array.from({ length: count }, (_, i) => receipt(i + 1, content.slice(i * 2, i * 2 + 2))),
        { ...done, sizeBytes: String(size) },
      ],
      {
        checkCapability: async (cap, context) => {
          assert.equal(cap, "objects.upload")
          assert.deepEqual(context, {
            bucket,
            objectKey: key,
            authType: "REST-HEADER",
            operation: context.operation,
            requestTags: {},
            copySource: null,
            ifMatch: null,
            ifNoneMatch: null,
          })
          phases.push(context.operation!)
          return true
        },
      },
      content,
    )
    await handler.perform(task)
    assert.equal(task.progress, 100)
    assert.deepEqual(
      phases,
      count > 1
        ? ["CreateMultipartUpload", "UploadPart", "UploadPart", "CompleteMultipartUpload"]
        : new Array(count + 2).fill("PutObject"),
    )
    const create = await calls[0].json()
    assert.equal(create.file.object, key)
    assert.equal(create.file.sizeBytes, String(size))
    assert.equal(create.file.writePolicy, "OVERWRITE")
    assert.match(create.requestId, /^[a-f0-9-]{36}$/)
    assert.equal(calls.length, count + 2)
    for (let i = 0; i < count; i++) {
      const part = calls[i + 1]
      assert.equal(part.method, "PUT")
      assert.equal(new URL(part.url).pathname, "/rustfs/admin/media/objectUploads/up/parts/" + (i + 1))
      const bytes = await part.text()
      assert.equal(bytes, content.slice(i * 2, i * 2 + 2))
      assert.equal(
        part.headers.get("Content-Digest"),
        "sha-256=:" + createHash("sha256").update(bytes).digest("base64") + ":",
      )
    }
    assert.deepEqual(await calls.at(-1)!.json(), { etag: session.etag, requestId: task.completeRequestId })
    assert.notEqual(task.completeRequestId, task.createRequestId)
  })
}

for (const [stage, index] of ["CreateMultipartUpload", "UploadPart", "CompleteMultipartUpload"].map(
  (value, i) => [value, [0, 1, 3][i]] as const,
)) {
  test("a revoked " + stage + " cannot send the next write or trigger an unauthorized cleanup", async () => {
    const { handler, task, calls } = setup([session, ...parts], {
      checkCapability: async (_, ctx) => ctx.operation !== stage,
    })
    await assert.rejects(handler.perform(task), /Access Denied/)
    assert.equal(calls.length, index)
    assert.ok(calls.every((request) => request.method !== "DELETE"))
    assert.ok(task.progress < 100)
  })
}
for (const stage of ["CreateMultipartUpload", "UploadPart"]) {
  test("pausing a pending " + stage + " check prevents the write", async () => {
    const permission = Promise.withResolvers<boolean>()
    const checking = Promise.withResolvers<void>()
    const { handler, task, calls } = setup([session], {
      checkCapability: async (_, ctx) => {
        if (ctx.operation !== stage) return true
        checking.resolve()
        return permission.promise
      },
    })
    const pending = handler.perform(task)
    await checking.promise
    task.abortController!.abort()
    permission.resolve(true)
    await assert.rejects(pending, { name: "AbortError" })
    assert.equal(calls.length, stage === "UploadPart" ? 1 : 0)
  })
}

test("a lost create reply reuses the exact frozen request; a lost completion rechecks the original receipt only", async () => {
  const { handler, task, calls } = setup([new Error("offline"), session, ...parts, new TypeError("disconnected"), done])
  await assert.rejects(handler.perform(task), /offline/)
  await assert.rejects(handler.perform(task), /disconnected/)
  assert.equal(task.progress, 99)
  await handler.perform(task)
  assert.equal(task.progress, 100)
  assert.equal(calls.length, 6)
  assert.equal(await calls[0].text(), await calls[1].text())
  assert.equal(await calls[4].text(), await calls[5].text())
  assert.ok(calls.every((call) => call.method !== "DELETE"))
})
for (const received of [1, 2]) {
  test(
    "resume confirms original part hashes and sends only missing bytes after " + received + " receipts",
    async () => {
      const snapshot = { ...session, partsRevision: "frozen", receivedBytes: String(received * 2) }
      const pages =
        received === 2
          ? [
              { ...snapshot, parts: [parts[0]], nextPageToken: "token +%" },
              { ...snapshot, parts: [parts[1]] },
            ]
          : [{ ...snapshot, parts: [parts[0]] }]
      const { handler, task, calls } = setup([session, new Error("offline"), ...pages, ...parts.slice(received), done])
      await assert.rejects(handler.perform(task), /offline/)
      await handler.perform(task)
      assert.equal(calls[2].method, "GET")
      if (received === 2) {
        const query = new URL(calls[3].url).searchParams
        assert.equal(query.get("partsRevision"), "frozen")
        assert.equal(query.get("pageToken"), "token +%")
      }
      assert.equal(calls.slice(2).filter((call) => call.method === "PUT").length, 2 - received)
      assert.equal(task.progress, 100)
    },
  )
}
for (const [index, change] of [
  { bucket: "other" },
  { etag: '"other"' },
  { state: "RECONCILING" },
  { parts: [receipt(1, "xy")] },
  { parts: [parts[0], parts[0]] },
  { receivedBytes: "4" },
].entries()) {
  test("changed or unconfirmed upload sessions cannot resume " + index, async () => {
    const { handler, task, calls } = setup([
      session,
      new Error("offline"),
      { ...session, receivedBytes: "2", partsRevision: "rev", parts: [parts[0]], ...change },
    ])
    await assert.rejects(handler.perform(task), /offline/)
    await assert.rejects(handler.perform(task))
    assert.equal(calls.length, 3)
    assert.ok(task.progress < 100)
  })
}
test("a denial before obtaining a cancellation condition permits resuming the original session", async () => {
  const { handler, task, calls } = setup([
    session,
    new Error("offline"),
    new Response(null, { status: 403 }),
    { ...session, partsRevision: "1", parts: [] },
    ...parts,
    done,
  ])
  await assert.rejects(handler.perform(task), /offline/)
  await assert.rejects(handler.cancel!(task), { status: 403 })
  assert.equal(task.cancelDenied, true)
  assert.equal(task.upload?.id, "up")
  assert.equal(task.cancelRequestId, undefined)
  assert.equal(calls[2].method, "GET")
  assert.equal(new URL(calls[2].url).searchParams.get("view"), "CANCEL_CONDITION")
  await handler.perform(task)
  assert.equal(task.progress, 100)
  assert.equal(new URL(calls[3].url).searchParams.get("view"), "SESSION")
  assert.ok(!calls.some((call) => call.method === "DELETE"))
})
test("a 403 after dispatch retains the exact cancellation and checks its result after reauthorization", async () => {
  const name = session.name
  const { handler, task, calls } = setup([
    session,
    new Error("offline"),
    { name, etag: '"original"' },
    new Response(null, { status: 403 }),
    new Response(null, { status: 403 }),
    { name, state: "ABORTED" },
  ])
  await assert.rejects(handler.perform(task), /offline/)
  await assert.rejects(handler.cancel!(task), { status: 403 })
  assert.deepEqual(
    calls.map((call) => call.method),
    ["POST", "PUT", "GET", "DELETE"],
  )
  const requestId = new URL(calls[3].url).searchParams.get("requestId")
  assert.ok(requestId)
  assert.equal(task.cancelRequestId, requestId)
  assert.equal(task.cancelEtag, '"original"')
  assert.ok(!task.cancelDenied)
  await assert.rejects(handler.perform(task), /cancellation unconfirmed/i)
  assert.equal(calls.length, 4)
  await assert.rejects(handler.cancel!(task), { status: 403 })
  assert.equal(task.cancelRequestId, requestId)
  assert.equal(task.cancelEtag, '"original"')
  assert.ok(!task.cancelDenied)
  await handler.cancel!(task)
  assert.equal(calls.length, 6)
  for (const call of calls.slice(4)) {
    assert.equal(call.method, "GET")
    assert.equal(new URL(call.url).search, "?view=CANCEL_RESULT&cancelRequestId=" + requestId)
    assert.equal(call.headers.get("X-RustFS-Admin-Features"), "UPLOAD_CANCEL_VIEW")
  }
})
test("only an ABORTED receipt settles cancellation, with minimum views and original identity after disconnect", async () => {
  const name = session.name
  const { handler, task, calls } = setup([
    session,
    new Error("offline"),
    { name, etag: '"cancel"' },
    new TypeError("lost"),
    { name, state: "CLEANUP_PENDING", retryAfterSeconds: 1 },
    { name, state: "ABORTED" },
  ])
  await assert.rejects(handler.perform(task), /offline/)
  await handler.cancel!(task)
  assert.equal(calls[3].method, "DELETE")
  const query = new URL(calls[3].url).searchParams
  assert.equal(query.get("etag"), '"cancel"')
  assert.equal(query.get("requestId"), task.cancelRequestId)
  for (const view of calls.slice(4)) {
    assert.equal(new URL(view.url).searchParams.get("view"), "CANCEL_RESULT")
    assert.equal(new URL(view.url).searchParams.get("cancelRequestId"), task.cancelRequestId)
  }
  assert.equal(calls.length, 6)
  for (const call of calls.slice(2)) assert.equal(call.headers.get("X-RustFS-Admin-Features"), "UPLOAD_CANCEL_VIEW")
})
test("the queue keeps a paused allocation and only shows cancellation when the server confirms it", async () => {
  const pending = Promise.withResolvers<Response>()
  const condition = Promise.withResolvers<Response>()
  const { handler, task, calls } = setup([
    pending.promise,
    { name: session.name, etag: session.etag },
    condition.promise,
  ])
  const manager = new TaskManager<typeof task>({ handlers: { upload: handler } })
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(check())
  }
  try {
    manager.enqueue([task])
    await until(() => calls.length === 1)
    assert.ok(manager.pauseTask(task.id))
    assert.equal(task.status, "paused")
    pending.resolve(Response.json(session))
    await until(() => !task.abortController)
    assert.equal(calls.length, 1)
    assert.ok(manager.cancelTask(task.id))
    await until(() => calls.length === 3)
    assert.equal(task.status, "canceling")
    condition.resolve(Response.json({ name: session.name, state: "ABORTED" }))
    await until(() => task.status === "canceled")
  } finally {
    manager.dispose()
  }
})
test("authorization failures stop automatic retries while throttling can retry", () => {
  const { handler, task } = setup([])
  for (const [status, retry] of [
    [403, false],
    [412, false],
    [429, true],
    [503, true],
  ] as const)
    assert.equal(handler.shouldRetry?.(task, { status }), retry)
})

test("reopening an accepted cancellation reads only CANCEL_RESULT, without an upload session or a second DELETE", async () => {
  const { client, calls } = setup([{ name: "objectUploads/up", state: "ABORTED" }])
  const cancelRequestId = "2ef61b96-2800-47f2-9b70-0ce7bcb3e3f9"
  await cancelRemoteUpload(client, "up", { cancelRequestId })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, "GET")
  assert.equal(calls[0].headers.get("X-RustFS-Admin-Features"), "UPLOAD_CANCEL_VIEW")
  assert.equal(new URL(calls[0].url).search, "?view=CANCEL_RESULT&cancelRequestId=" + cancelRequestId)
})
test("a file exceeding the local part limit fails before allocating a session", async () => {
  const { task, handler, calls } = setup([])
  Object.defineProperty(task.file, "size", { value: 128 * 1024 ** 2 * 10000 + 1 })
  await assert.rejects(handler.perform(task), /File too large/)
  assert.equal(calls.length, 0)
})
test("resume from management history rechecks the session and original confirmed bytes before sending only missing parts", async () => {
  const { client, calls, handler, createTasks, task, sessionScope } = setup([
    session,
    { ...session, parts: [parts[0]], partsRevision: "1", receivedBytes: "2" },
    parts[1],
    done,
  ])
  const plan = await recoverUpload(client, "up", sessionScope.signal)
  assert.ok(plan)
  const [restored] = createTasks([{ file: task.file, key: plan.key, upload: plan.upload }], plan.bucket)
  await handler.perform(restored)
  assert.deepEqual(
    calls.map((r) => r.method),
    ["GET", "GET", "PUT", "POST"],
  )
  assert.ok(calls[2].url.endsWith("/parts/2"))
  assert.equal(restored.progress, 100)
})
test("a previously admitted completion is reconciled by original ID without allocating a fresh upload", async () => {
  const completeRequestId = "94cd4161-5cc4-470f-a28f-a294186ff69c"
  const { client, calls, sessionScope } = setup([{ ...session, state: "RECONCILING" }, done])
  assert.equal(await recoverUpload(client, "up", sessionScope.signal, completeRequestId), undefined)
  assert.deepEqual(await calls[1].json(), { etag: session.etag, requestId: completeRequestId })
  assert.equal(calls.length, 2)
})

for (const state of ["RESERVED", "PREPARED", "INSTALLING"]) {
  test(
    "an interrupted " + state + " allocation replays the same create condition and ID before sending any bytes",
    async () => {
      const { handler, task, calls } = setup([{ ...session, state, retryAfterSeconds: 5 }, session, ...parts, done])
      task.bucketEtag = '"first"'
      await assert.rejects(handler.perform(task), new RegExp("unconfirmed.*" + state, "i"))
      assert.equal(task.upload, undefined)
      assert.equal(calls.length, 1)
      task.bucketEtag = '"changed"'
      await handler.perform(task)
      const original = await calls[0].json()
      assert.equal(original.requestId, task.createRequestId)
      assert.equal(original.bucketEtag, '"first"')
      assert.deepEqual(await calls[1].json(), original)
      assert.equal(task.progress, 100)
      assert.deepEqual(
        calls.map((r) => r.method),
        ["POST", "POST", "PUT", "PUT", "POST"],
      )
    },
  )
}
test("history displays an unconfirmed installation with its authorized recovery reason without guessing a creation body", async () => {
  const recoveryReason = "MANUAL_REVIEW_INSTALLATION_UNCONFIRMED"
  const { client, calls, sessionScope } = setup([{ ...session, state: "INSTALLING", recoveryReason }])
  await assert.rejects(recoverUpload(client, "up", sessionScope.signal), {
    name: "UploadUnconfirmed",
    reason: recoveryReason,
  })
  assert.equal(calls[0].headers.get("X-RustFS-Admin-Features"), "RECOVERY_DETAILS,UPLOAD_RECOVERY_REASON")
  assert.equal(calls.length, 1)
})
test("an expired session is distinguished from a recoverable allocation", async () => {
  const { client, calls, sessionScope } = setup([{ ...session, state: "EXPIRED" }])
  await assert.rejects(recoverUpload(client, "up", sessionScope.signal), /expired/i)
  assert.equal(calls.length, 1)
})
for (const delayed of [false, true]) {
  test(
    "a DELETE lost before admission replays its original condition and ID after a missing cancellation result, delayed=" +
      delayed,
    async () => {
      const name = session.name
      const missing = Object.assign(new Error("NoSuchUpload"), { status: 404, reason: "NOT_FOUND" })
      const { client, calls, task } = setup([
        { name, etag: '"condition"' },
        new TypeError("offline"),
        ...(delayed ? [new TypeError("still offline")] : []),
        missing,
        { name, state: "ABORTED" },
      ])
      if (delayed) await assert.rejects(cancelRemoteUpload(client, "up", task), /still offline/)
      await cancelRemoteUpload(client, "up", task)
      const writes = calls.filter((r) => r.method === "DELETE")
      assert.equal(writes.length, 2)
      assert.equal(writes[0].url, writes[1].url)
      const query = new URL(writes[1].url).searchParams
      assert.equal(query.get("etag"), '"condition"')
      assert.equal(query.get("requestId"), task.cancelRequestId)
      assert.equal(calls.filter((r) => new URL(r.url).searchParams.get("view") === "CANCEL_CONDITION").length, 1)
    },
  )
}
test("a cancellation recovered only by request ID cannot recreate a missing command", async () => {
  const { client, calls } = setup([Object.assign(new Error("NoSuchUpload"), { status: 404, reason: "NOT_FOUND" })])
  await assert.rejects(cancelRemoteUpload(client, "up", { cancelRequestId: "2ef61b96-2800-47f2-9b70-0ce7bcb3e3f9" }), {
    status: 404,
  })
  assert.deepEqual(
    calls.map((r) => r.method),
    ["GET"],
  )
})

test("a pending publication reports the authorized reason if replaying the original completion is still unavailable", async () => {
  const completeRequestId = "94cd4161-5cc4-470f-a28f-a294186ff69c"
  const recoveryReason = "MANUAL_REVIEW_PUBLICATION_UNCONFIRMED"
  const { client, calls, sessionScope } = setup([
    { ...session, state: "RECONCILING", recoveryReason },
    new Response(null, { status: 503 }),
  ])
  await assert.rejects(recoverUpload(client, "up", sessionScope.signal, completeRequestId), {
    name: "UploadUnconfirmed",
    reason: recoveryReason,
  })
  assert.deepEqual(await calls[1].json(), { etag: session.etag, requestId: completeRequestId })
  assert.equal(calls.length, 2)
})

test("a failed recheck without a management NoSuchUpload reason never resends a cancellation", async () => {
  const { client, calls, task } = setup([
    { name: session.name, etag: '"condition"' },
    new TypeError("offline"),
    new Response(null, { status: 404 }),
  ])
  await assert.rejects(cancelRemoteUpload(client, "up", task), { status: 404 })
  assert.deepEqual(
    calls.map((r) => r.method),
    ["GET", "DELETE", "GET"],
  )
  assert.ok(task.cancelRequestId)
  assert.equal(task.cancelEtag, '"condition"')
})

test("a completed SESSION receipt settles a reconciling history row without another completion request", async () => {
  const completeRequestId = "94cd4161-5cc4-470f-a28f-a294186ff69c"
  const { client, calls, sessionScope } = setup([{ ...session, state: "COMPLETED", result: done }])
  assert.equal(await recoverUpload(client, "up", sessionScope.signal, completeRequestId), undefined)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].method, "GET")
  assert.equal(new URL(calls[0].url).searchParams.get("view"), "SESSION")
})

for (const [i, result] of [
  undefined,
  { ...done, object: "another" },
  { ...done, sizeBytes: "5" },
  { ...done, sizeBytes: undefined },
  { ...done, revision: undefined },
  { ...done, revision: "  " },
  { ...done, revision: true },
].entries()) {
  test("an incomplete or mismatched completed SESSION result never triggers publication " + i, async () => {
    const { client, calls, sessionScope } = setup([{ ...session, state: "COMPLETED", result }, done])
    await assert.rejects(
      recoverUpload(client, "up", sessionScope.signal, "94cd4161-5cc4-470f-a28f-a294186ff69c"),
      /completion unconfirmed/i,
    )
    assert.equal(calls.length, 1)
  })
}

test("a completed receipt cannot confirm an upload when both byte counts are missing", async () => {
  const { client, calls, sessionScope } = setup([
    { ...session, sizeBytes: undefined, state: "COMPLETED", result: { ...done, sizeBytes: undefined } },
    { ...done, sizeBytes: undefined },
  ])
  await assert.rejects(recoverUpload(client, "up", sessionScope.signal, "94cd4161-5cc4-470f-a28f-a294186ff69c"))
  assert.equal(calls.length, 1)
})

async function waitUntil(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(check())
}

for (const status of [403, 412]) {
  test("definite " + status + " rejection on CreateObjectUpload cancels cleanly without remote probes", async () => {
    const pending = Promise.withResolvers<Response>()
    const { handler, task, calls } = setup([pending.promise], { maxRetries: 0 })
    const manager = new TaskManager<typeof task>({ handlers: { upload: handler }, maxRetries: 0 })
    try {
      manager.enqueue([task])
      await waitUntil(() => calls.length === 1)
      assert.ok(manager.cancelTask(task.id))
      assert.equal(task.status, "canceling")
      pending.resolve(new Response(null, { status }))
      await waitUntil(() => task.status === "canceled")
      assert.equal(task.creating, undefined)
      assert.equal(task.createMayExist, false)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].method, "POST")
    } finally {
      manager.dispose()
    }
  })

  test(
    "canceling a failed upload after definite " + status + " CreateObjectUpload makes zero remote calls",
    async () => {
      const { handler, task, calls } = setup([new Response(null, { status })], { maxRetries: 0 })
      const manager = new TaskManager<typeof task>({ handlers: { upload: handler }, maxRetries: 0 })
      try {
        manager.enqueue([task])
        await waitUntil(() => task.status === "failed")
        assert.equal(task.creating, undefined)
        assert.equal(task.createMayExist, false)
        assert.ok(manager.cancelTask(task.id))
        await waitUntil(() => task.status === "canceled")
        assert.equal(calls.length, 1)
      } finally {
        manager.dispose()
      }
    },
  )
}

test("timed-out CreateObjectUpload that succeeded server-side probes CANCEL_CONDITION and deletes it on cancel", async () => {
  const replies: Reply[] = [new TypeError("network timeout")]
  const { handler, task, calls } = setup(replies, { maxRetries: 0 })
  const name = "objectUploads/" + task.createRequestId
  replies.push({ name, etag: '"created"' }, { name, state: "ABORTED" })
  const manager = new TaskManager<typeof task>({ handlers: { upload: handler }, maxRetries: 0 })
  try {
    manager.enqueue([task])
    await waitUntil(() => task.status === "failed")
    assert.equal(task.creating, undefined)
    assert.equal(task.createMayExist, true)
    assert.ok(manager.cancelTask(task.id))
    await waitUntil(() => task.status === "canceled")
    assert.equal(task.createMayExist, false)
    assert.deepEqual(
      calls.map((call) => call.method),
      ["POST", "GET", "DELETE"],
    )
    assert.equal(new URL(calls[1].url).pathname, "/rustfs/admin/objectUploads/" + task.createRequestId)
    assert.equal(new URL(calls[1].url).searchParams.get("view"), "CANCEL_CONDITION")
    assert.equal(new URL(calls[2].url).pathname, "/rustfs/admin/objectUploads/" + task.createRequestId)
    assert.equal(new URL(calls[2].url).searchParams.get("etag"), '"created"')
  } finally {
    manager.dispose()
  }
})

for (const reason of ["NOT_FOUND", "NO_SUCH_UPLOAD"] as const) {
  test(
    "timed-out CreateObjectUpload that never existed (" + reason + ") clears createMayExist and settles canceled",
    async () => {
      const pending = Promise.withResolvers<Response>()
      const replies: Reply[] = [pending.promise, Object.assign(new Error("NoSuchUpload"), { status: 404, reason })]
      const { handler, task, calls } = setup(replies, { maxRetries: 0 })
      const manager = new TaskManager<typeof task>({ handlers: { upload: handler }, maxRetries: 0 })
      try {
        manager.enqueue([task])
        await waitUntil(() => calls.length === 1)
        assert.ok(manager.cancelTask(task.id))
        assert.equal(task.status, "canceling")
        pending.reject(new TypeError("connection dropped"))
        await waitUntil(() => task.status === "canceled")
        assert.equal(task.creating, undefined)
        assert.equal(task.createMayExist, false)
        assert.deepEqual(
          calls.map((call) => call.method),
          ["POST", "GET"],
        )
        assert.equal(new URL(calls[1].url).pathname, "/rustfs/admin/objectUploads/" + task.createRequestId)
        assert.equal(new URL(calls[1].url).searchParams.get("view"), "CANCEL_CONDITION")
      } finally {
        manager.dispose()
      }
    },
  )
}

for (const status of [409, 503]) {
  test(
    "ambiguous CreateObjectUpload with " + status + " on CANCEL_CONDITION remains failed, not canceled",
    async () => {
      const replies: Reply[] = [new TypeError("network timeout"), new Response(null, { status })]
      const { handler, task, calls } = setup(replies, { maxRetries: 0 })
      const name = "objectUploads/" + task.createRequestId
      const manager = new TaskManager<typeof task>({ handlers: { upload: handler }, maxRetries: 0 })
      try {
        manager.enqueue([task])
        await waitUntil(() => task.status === "failed")
        assert.equal(task.createMayExist, true)
        assert.ok(manager.cancelTask(task.id))
        await waitUntil(() => calls.length === 2 && task.status === "failed")
        assert.equal(task.createMayExist, true)
        // Subsequent cancel retry still succeeds once server answers CANCEL_CONDITION.
        replies.push({ name, etag: '"recovered"' }, { name, state: "ABORTED" })
        assert.ok(manager.cancelTask(task.id))
        await waitUntil(() => task.status === "canceled")
        assert.equal(task.createMayExist, false)
      } finally {
        manager.dispose()
      }
    },
  )
}

test("unconfirmed CreateObjectUpload captures server upload id and cancels that id", async () => {
  const replies: Reply[] = [
    { ...session, name: "objectUploads/server-assigned", state: "RESERVED" },
    { name: "objectUploads/server-assigned", etag: '"res"' },
    { name: "objectUploads/server-assigned", state: "ABORTED" },
  ]
  const { handler, task, calls } = setup(replies, { maxRetries: 0 })
  const manager = new TaskManager<typeof task>({ handlers: { upload: handler }, maxRetries: 0 })
  try {
    manager.enqueue([task])
    await waitUntil(() => task.status === "failed")
    assert.equal(task.createMayExist, true)
    assert.equal(task.unconfirmedUploadId, "server-assigned")
    assert.ok(manager.cancelTask(task.id))
    await waitUntil(() => task.status === "canceled")
    assert.equal(task.createMayExist, false)
    assert.equal(task.unconfirmedUploadId, undefined)
    assert.equal(new URL(calls[1].url).pathname, "/rustfs/admin/objectUploads/server-assigned")
    assert.equal(new URL(calls[2].url).pathname, "/rustfs/admin/objectUploads/server-assigned")
  } finally {
    manager.dispose()
  }
})

test("a 403 after a prior ambiguous CreateObjectUpload keeps createMayExist true", async () => {
  const replies: Reply[] = [new TypeError("network timeout"), new Response(null, { status: 403 })]
  const { handler, task } = setup(replies, { maxRetries: 0 })
  await assert.rejects(handler.perform(task), /network timeout/)
  assert.equal(task.createMayExist, true)
  await assert.rejects(handler.perform(task), { status: 403 })
  assert.equal(task.createMayExist, true)
})
