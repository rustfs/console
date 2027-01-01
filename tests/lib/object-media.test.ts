import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import vm from "node:vm"
import { Window } from "happy-dom"
import { openMedia, saveMedia } from "../../lib/object-media"
import type { ObjectClient, ObjectMedia } from "../../lib/admin-object-client"

const swSource = readFileSync(new URL("../../public/object-media.js", import.meta.url), "utf8")

type PortHandler = ((event: { data: unknown; ports: MockPort[] }) => void) | null

class MockPort {
  onmessage: PortHandler = null
  onmessageerror: (() => void) | null = null
  closed = false
  peer!: MockPort
  private queue: Array<{ data: unknown; ports: MockPort[] }> = []
  private readonly onPost: (data: unknown, transfer?: unknown[]) => void
  private readonly onClose: (port: MockPort) => void

  constructor(onPost: (data: unknown, transfer?: unknown[]) => void, onClose: (port: MockPort) => void) {
    this.onPost = onPost
    this.onClose = onClose
  }

  postMessage(data: unknown, transfer?: unknown[]) {
    this.onPost(data, transfer)
    if (this.closed || this.peer.closed) return
    const ports = (transfer ?? []).filter((item): item is MockPort => item instanceof MockPort)
    const msg = { data, ports }
    queueMicrotask(() => {
      if (this.peer.closed) return
      if (this.peer.onmessage) {
        this.peer.onmessage(msg)
      } else {
        this.peer.queue.push(msg)
      }
    })
  }

  flush() {
    if (this.closed || !this.onmessage || !this.queue.length) return
    const pending = this.queue.splice(0)
    for (const msg of pending) {
      if (this.closed || !this.onmessage) break
      this.onmessage(msg)
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.queue.length = 0
    this.onClose(this)
  }
}

function containsStream(value: unknown, transfer?: unknown[]): boolean {
  if (value instanceof ReadableStream) return true
  if (transfer?.some((item) => item instanceof ReadableStream)) return true
  if (value && typeof value === "object" && "body" in value) {
    return (value as { body?: unknown }).body instanceof ReadableStream
  }
  return false
}

function createChannelClass(options: { allowStreamTransfer: boolean; failMediaTransfer?: boolean }) {
  const openPorts = new Set<MockPort>()
  const transferredBuffers: ArrayBuffer[] = []

  class FakeMessageChannel {
    port1: MockPort
    port2: MockPort

    constructor() {
      const validate = (data: unknown, transfer?: unknown[]) => {
        if (!options.allowStreamTransfer && containsStream(data, transfer)) {
          throw new DOMException("ReadableStream could not be cloned", "DataCloneError")
        }
        if (
          options.failMediaTransfer &&
          data &&
          typeof data === "object" &&
          "body" in data &&
          (data as { body?: unknown }).body instanceof ReadableStream
        ) {
          throw new DOMException("Transfer failed", "DataCloneError")
        }
        for (const item of transfer ?? []) {
          if (item instanceof ArrayBuffer) transferredBuffers.push(item)
        }
      }
      const onClose = (port: MockPort) => {
        openPorts.delete(port)
      }
      const p1 = new MockPort(validate, onClose)
      const p2 = new MockPort(validate, onClose)
      p1.peer = p2
      p2.peer = p1
      // Flush queued messages whenever onmessage is attached (matches MessagePort semantics).
      for (const port of [p1, p2]) {
        let handler: PortHandler = null
        Object.defineProperty(port, "onmessage", {
          get: () => handler,
          set: (fn: PortHandler) => {
            handler = fn
            if (fn) queueMicrotask(() => port.flush())
          },
          configurable: true,
        })
        openPorts.add(port)
      }
      this.port1 = p1
      this.port2 = p2
    }
  }

  return {
    Channel: FakeMessageChannel as unknown as typeof MessageChannel,
    openPorts,
    transferredBuffers,
  }
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => queueMicrotask(resolve))
  }
}

function makeTicket(expireOffsetMs = 60_000): ObjectMedia {
  return {
    uri: "/rustfs/admin/media/objectDownloads/dl-1",
    expireTime: new Date(Date.now() + expireOffsetMs).toISOString(),
  }
}

function setupEnv(
  t: TestContext,
  options: {
    allowStreamTransfer?: boolean
    failMediaTransfer?: boolean
    legacySw?: boolean
    unresponsiveSw?: boolean
    onSwResponse?: (response: Response) => void
  } = {},
) {
  const allowStreamTransfer = options.allowStreamTransfer ?? true
  const win = new Window({ url: "https://console.test/browser" })
  const { Channel, openPorts, transferredBuffers } = createChannelClass({
    allowStreamTransfer,
    failMediaTransfer: options.failMediaTransfer,
  })

  const swListeners = new Map<string, Array<(event: unknown) => void>>()
  let skipWaitingCalled = 0
  let claimCalled = 0

  const pageListeners = new Set<(event: MessageEvent) => void>()
  const clientId = "tab-client-1"
  const scriptURL = "https://console.test/object-media.js"

  const controller = {
    scriptURL,
    postMessage(data: unknown, transfer?: unknown[]) {
      const ports = (transfer ?? []).filter((item): item is MockPort => item instanceof MockPort)
      if (options.legacySw) {
        if (data === "object-media-owner") {
          ports[0]?.postMessage(clientId)
        }
        return
      }
      for (const listener of swListeners.get("message") ?? []) {
        listener({ data, ports, source: { id: clientId } })
      }
    },
  }

  const pageClient = {
    id: clientId,
    postMessage(data: unknown, transfer?: unknown[]) {
      const ports = (transfer ?? []).filter((item): item is MockPort => item instanceof MockPort)
      queueMicrotask(() => {
        for (const listener of [...pageListeners]) {
          listener({ source: controller, data, ports } as unknown as MessageEvent)
        }
      })
    },
  }

  if (!options.legacySw) {
    const swSelf = {
      registration: { scope: "https://console.test/" },
      clients: {
        claim: () => {
          claimCalled += 1
          return Promise.resolve()
        },
        get: async (id: string) => (id === clientId ? pageClient : undefined),
      },
      skipWaiting: () => {
        skipWaitingCalled += 1
        return Promise.resolve()
      },
      addEventListener: (type: string, listener: (event: unknown) => void) => {
        const list = swListeners.get(type) ?? []
        list.push(listener)
        swListeners.set(type, list)
      },
    }
    const sandbox = {
      self: swSelf,
      MessageChannel: Channel,
      ReadableStream,
      Response,
      URL,
      Uint8Array,
      Error,
      setTimeout,
      clearTimeout,
    }
    vm.runInNewContext(swSource, sandbox)
  }

  const fetchViaSw = async (path: string, headers: Record<string, string> = {}): Promise<Response> => {
    const request = new Request(new URL(path, "https://console.test/"), { headers })
    let responsePromise: Promise<Response> | undefined
    for (const listener of swListeners.get("fetch") ?? []) {
      listener({
        request,
        clientId,
        respondWith(promise: Promise<Response>) {
          responsePromise = promise
        },
      })
    }
    assert.ok(responsePromise, "SW did not intercept private-media request")
    return responsePromise
  }

  const serviceWorker = {
    controller,
    register: async () => ({}),
    ready: Promise.resolve({}),
    addEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === "message") pageListeners.add(listener)
    },
    removeEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === "message") pageListeners.delete(listener)
    },
  }

  const createdBlobs: string[] = []
  const revokedBlobs: string[] = []
  let blobSeq = 0
  const origCreateObjectURL = URL.createObjectURL
  const origRevokeObjectURL = URL.revokeObjectURL
  URL.createObjectURL = () => {
    const url = `blob:https://console.test/${++blobSeq}`
    createdBlobs.push(url)
    return url
  }
  URL.revokeObjectURL = (url: string) => {
    revokedBlobs.push(url)
  }

  // Intercept iframe insertion in document.body to trigger SW fetch just like a real browser navigation.
  const origAppendChild = win.document.body.appendChild.bind(win.document.body)
  win.document.body.appendChild = ((node: Parameters<typeof origAppendChild>[0]) => {
    const inserted = origAppendChild(node)
    const el = node as unknown as { tagName?: string; src?: string }
    if (!options.unresponsiveSw && !options.legacySw && el.tagName === "IFRAME" && el.src) {
      if (el.src.includes("/private-media/")) {
        void fetchViaSw(el.src).then((res) => options.onSwResponse?.(res))
      }
    }
    return inserted
  }) as typeof win.document.body.appendChild

  const saved = {
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    location: Object.getOwnPropertyDescriptor(globalThis, "location"),
    navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
    MessageChannel: Object.getOwnPropertyDescriptor(globalThis, "MessageChannel"),
  }

  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true })
  Object.defineProperty(globalThis, "document", { value: win.document, configurable: true, writable: true })
  Object.defineProperty(globalThis, "location", { value: win.location, configurable: true, writable: true })
  Object.defineProperty(globalThis, "navigator", { value: { serviceWorker }, configurable: true, writable: true })
  Object.defineProperty(globalThis, "MessageChannel", { value: Channel, configurable: true, writable: true })

  t.after(() => {
    URL.createObjectURL = origCreateObjectURL
    URL.revokeObjectURL = origRevokeObjectURL
    for (const [key, desc] of Object.entries(saved)) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else Reflect.deleteProperty(globalThis, key)
    }
    void win.happyDOM.close()
  })

  return {
    win,
    openPorts,
    transferredBuffers,
    pageListeners,
    swListeners,
    createdBlobs,
    revokedBlobs,
    fetchViaSw,
    getSkipWaitingCalled: () => skipWaitingCalled,
    getClaimCalled: () => claimCalled,
  }
}

test("public/object-media.js calls skipWaiting on install and advertises chunked capability", async (t) => {
  const env = setupEnv(t, { allowStreamTransfer: true })
  for (const listener of env.swListeners.get("install") ?? []) {
    listener({})
  }
  assert.equal(env.getSkipWaitingCalled(), 1)

  const { port1, port2 } = new MessageChannel()
  const reply = new Promise<unknown>((resolve) => {
    port1.onmessage = ({ data }) => {
      port1.close()
      resolve(data)
    }
  })
  navigator.serviceWorker.controller!.postMessage("object-media-owner", [port2])
  const received = (await reply) as { id?: string; chunked?: boolean }
  assert.equal(received.id, "tab-client-1")
  assert.equal(received.chunked, true)
  assert.equal(env.openPorts.size, 0)
})

test("openMedia relays chunked streams across MessagePort when ReadableStream transfer throws DataCloneError", async (t) => {
  const env = setupEnv(t, { allowStreamTransfer: false })
  const shared = new Uint8Array([0, 1, 65, 66, 67, 9, 9]) // "ABC" lives at offset 2..5
  const chunks = [shared.subarray(2, 5), new TextEncoder().encode("-hello")]
  let pulls = 0

  const client = {
    read: async (_ticket: ObjectMedia, opts?: { range?: string }) => {
      assert.equal(opts?.range, "bytes=0-8")
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          const next = chunks[pulls++]
          if (next) controller.enqueue(next)
          else controller.close()
        },
      })
      return new Response(stream, {
        status: 206,
        headers: {
          "Content-Type": "text/plain",
          "Content-Range": "bytes 0-8/9",
          "Content-Length": "9",
        },
      })
    },
  } as unknown as ObjectClient

  const handle = await openMedia(client, makeTicket())
  try {
    assert.match(handle.url, /^\/private-media\/tab-client-1\//)
    const response = await env.fetchViaSw(handle.url, { Range: "bytes=0-8" })
    assert.equal(response.status, 206)
    assert.equal(response.headers.get("Content-Type"), "text/plain")
    assert.equal(response.headers.get("Content-Range"), "bytes 0-8/9")
    assert.equal(response.headers.get("Cache-Control"), "no-store")
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff")
    assert.equal(await response.text(), "ABC-hello")
    // Subarray chunk must be sliced before transfer so only its exact 3 bytes are transferred.
    assert.deepEqual(
      env.transferredBuffers.map((buf) => buf.byteLength),
      [3, 6],
    )
    await flushMicrotasks()
    assert.equal(env.openPorts.size, 0)
  } finally {
    handle.close()
  }
})

test("chunked relay cancels upstream reader on consumer cancel and fails cleanly on media.close() abort", async (t) => {
  const env = setupEnv(t, { allowStreamTransfer: false })
  let cancelCount = 0
  let callIndex = 0
  const client = {
    read: async () => {
      const idx = callIndex++
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (idx === 0) {
            controller.enqueue(new Uint8Array([1, 2, 3]))
          } else {
            // Second request stalls until aborted via handle.close()
            return new Promise(() => {})
          }
        },
        cancel() {
          cancelCount += 1
        },
      })
      return new Response(stream, { status: 200 })
    },
  } as unknown as ObjectClient

  const handle = await openMedia(client, makeTicket())
  try {
    const res1 = await env.fetchViaSw(handle.url)
    const reader1 = res1.body!.getReader()
    const first = await reader1.read()
    assert.equal(first.done, false)
    await reader1.cancel()
    await flushMicrotasks()
    assert.equal(cancelCount, 1)

    const res2 = await env.fetchViaSw(handle.url)
    const reader2 = res2.body!.getReader()
    const pendingRead = reader2.read()
    await flushMicrotasks()
    handle.close()
    await assert.rejects(pendingRead, /interrupted/i)
    await flushMicrotasks()
    assert.equal(cancelCount, 2)
    assert.equal(env.openPorts.size, 0)
  } finally {
    handle.close()
  }
})

test("saveMedia streams chunked download when ReadableStream transfer throws DataCloneError", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.after(() => t.mock.timers.reset())

  let swResponse: Response | undefined
  const env = setupEnv(t, {
    allowStreamTransfer: false,
    onSwResponse: (res) => {
      swResponse = res
    },
  })
  const client = {
    read: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("chunk-1-"))
            controller.enqueue(new TextEncoder().encode("chunk-2"))
            controller.close()
          },
        }),
        { status: 200, headers: { "Content-Type": "application/octet-stream" } },
      ),
  } as unknown as ObjectClient

  await saveMedia(client, makeTicket(), "report.bin")
  await flushMicrotasks()
  assert.ok(swResponse, "SW should have resolved a Response")
  assert.match(swResponse.headers.get("Content-Disposition") ?? "", /attachment;.*report\.bin/)
  assert.equal(await swResponse.text(), "chunk-1-chunk-2")
  assert.equal(env.win.document.querySelectorAll("iframe").length, 1)
  t.mock.timers.tick(60_000)
  assert.equal(env.win.document.querySelectorAll("iframe").length, 0)
  assert.equal(env.openPorts.size, 0)
})

test("stale legacy service worker degrades safely to blob fallback when streams are non-transferable", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.after(() => t.mock.timers.reset())

  const env = setupEnv(t, { allowStreamTransfer: false, legacySw: true })
  const client = {
    read: async () => new Response("legacy-body", { status: 200 }),
  } as unknown as ObjectClient

  const handle = await openMedia(client, makeTicket())
  assert.ok(handle.url.startsWith("blob:"))
  assert.equal(env.createdBlobs.length, 1)
  handle.close()
  assert.equal(env.revokedBlobs.length, 1)

  await saveMedia(client, makeTicket(), "legacy.txt")
  assert.equal(env.createdBlobs.length, 2)
  assert.equal(env.win.document.querySelectorAll("iframe").length, 0)
  t.mock.timers.tick(60_000)
  assert.equal(env.revokedBlobs.length, 2)
})

test("response.body.cancel() is called on stream transfer failure and saveMedia rejects cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.after(() => t.mock.timers.reset())

  let swResponse: Response | undefined
  const env = setupEnv(t, {
    allowStreamTransfer: true,
    failMediaTransfer: true,
    onSwResponse: (res) => {
      swResponse = res
    },
  })
  let canceled = false
  const body = new ReadableStream<Uint8Array>({
    pull() {
      return new Promise(() => {})
    },
    cancel() {
      canceled = true
    },
  })
  const client = {
    read: async () => new Response(body, { status: 200 }),
  } as unknown as ObjectClient

  await assert.rejects(saveMedia(client, makeTicket(), "broken.bin"), { name: "DataCloneError" })
  await flushMicrotasks()
  assert.equal(canceled, true)
  assert.equal(swResponse?.type, "error")
  assert.equal(env.win.document.querySelectorAll("iframe").length, 0)
  assert.equal(env.pageListeners.size, 0)
  assert.equal(env.openPorts.size, 0)
})

for (const status of [403, 500]) {
  test("saveMedia rejects with backend " + status + " error and cleans up iframe and listener", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] })
    t.after(() => t.mock.timers.reset())

    let swResponse: Response | undefined
    const env = setupEnv(t, {
      allowStreamTransfer: true,
      onSwResponse: (res) => {
        swResponse = res
      },
    })
    const failure = Object.assign(new Error("HTTP " + status), { status })
    const client = {
      read: async () => {
        throw failure
      },
    } as unknown as ObjectClient

    await assert.rejects(saveMedia(client, makeTicket(), "secret.bin"), (err) => err === failure)
    await flushMicrotasks()
    assert.equal(swResponse?.type, "error")
    assert.equal(env.win.document.querySelectorAll("iframe").length, 0)
    assert.equal(env.pageListeners.size, 0)
    assert.equal(env.openPorts.size, 0)
  })
}

test("saveMedia rejects on unresponsive SW handshake timeout and cleans up iframe and listener", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.after(() => t.mock.timers.reset())

  const env = setupEnv(t, { allowStreamTransfer: true, unresponsiveSw: true })
  const client = {
    read: async () => {
      throw new Error("should not be called")
    },
  } as unknown as ObjectClient

  const pending = saveMedia(client, makeTicket(), "stuck.bin")
  await flushMicrotasks()
  assert.equal(env.win.document.querySelectorAll("iframe").length, 1)
  t.mock.timers.tick(10_000)
  await assert.rejects(pending, /timed out/i)
  assert.equal(env.win.document.querySelectorAll("iframe").length, 0)
  assert.equal(env.pageListeners.size, 0)
  assert.equal(env.openPorts.size, 0)
})

test("saveMedia clears handshake timeout on SW request and resolves only after slow TTFB handoff", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  t.after(() => t.mock.timers.reset())

  const env = setupEnv(t, { allowStreamTransfer: false })
  const deferred = Promise.withResolvers<Response>()
  let readStarted = false
  const client = {
    read: async () => {
      readStarted = true
      return deferred.promise
    },
  } as unknown as ObjectClient

  let resolved = false
  let rejected: unknown
  // Far-future expireTime also exercises clamping to 0x7fffffff without premature removal.
  const ticket: ObjectMedia = {
    uri: "/rustfs/admin/media/objectDownloads/dl-slow",
    expireTime: "2099-01-01T00:00:00Z",
  }
  const pending = saveMedia(client, ticket, "slow.bin").then(
    () => {
      resolved = true
    },
    (err) => {
      rejected = err
    },
  )

  await flushMicrotasks()
  assert.equal(readStarted, true)
  assert.equal(resolved, false)
  assert.equal(rejected, undefined)

  // Advance well past the 10s handshake timeout while backend TTFB is still pending.
  t.mock.timers.tick(25_000)
  await flushMicrotasks()
  assert.equal(resolved, false)
  assert.equal(rejected, undefined)
  assert.equal(env.win.document.querySelectorAll("iframe").length, 1)

  deferred.resolve(new Response(new TextEncoder().encode("ready"), { status: 200 }))
  await pending
  assert.equal(resolved, true)
  assert.equal(rejected, undefined)
  // Iframe stays attached until the clamped expiry timer elapses so browser doesn't abort download handoff.
  assert.equal(env.win.document.querySelectorAll("iframe").length, 1)
})
