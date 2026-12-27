import test from "node:test"
import assert from "node:assert/strict"
import { HeadObjectCommand, GetObjectCommand, S3Client } from "@aws-sdk/client-s3"
import { getSignedUrl } from "@aws-sdk/s3-request-presigner"
import { resolveAwsEndpoint } from "../../lib/api-prefix"
import { addApiPrefixMiddleware, addApiPrefixToPath, prefixPresignedUrl } from "../../lib/api-prefix-middleware"

// Minimal mock of the AWS SDK middlewareStack contract: capture each
// addRelativeTo() call so the test can inspect the registered middleware
// and the relation/toMiddleware metadata.
type MwOpts = { name: string; relation: "before" | "after"; toMiddleware: string; override?: boolean }

function makeFakeClient() {
  const calls: Array<{ mw: unknown; opts: MwOpts }> = []
  const client = {
    middlewareStack: {
      addRelativeTo(mw: unknown, opts: MwOpts) {
        calls.push({ mw, opts })
      },
    },
  }
  return { client, calls }
}

const host = "https://app.example.com"
const PREFIX_ENV = "NEXT_PUBLIC_API_PREFIX"

function withEnv<T>(value: string | undefined, fn: () => T): T {
  const prev = process.env[PREFIX_ENV]
  if (value === undefined) delete process.env[PREFIX_ENV]
  else process.env[PREFIX_ENV] = value
  try {
    return fn()
  } finally {
    if (prev === undefined) delete process.env[PREFIX_ENV]
    else process.env[PREFIX_ENV] = prev
  }
}

test("addApiPrefixMiddleware: no-op when NEXT_PUBLIC_API_PREFIX is empty", () => {
  withEnv("", () => {
    const { client, calls } = makeFakeClient()
    addApiPrefixMiddleware(client, resolveAwsEndpoint(host, host))
    assert.equal(calls.length, 0)
  })
})

test("addApiPrefixMiddleware: registers a finalizeRequest-after-auth middleware when prefix is set", () => {
  withEnv("/rustfs/api", () => {
    const { client, calls } = makeFakeClient()
    addApiPrefixMiddleware(client, resolveAwsEndpoint(host, host))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].opts.name, "addRustfsApiPrefix")
    assert.equal(calls[0].opts.relation, "after")
    assert.equal(calls[0].opts.toMiddleware, "awsAuthMiddleware")
  })
})

type RequestArgs = { request: { path: string } }
type Handler = (args: RequestArgs) => Promise<unknown>
type Middleware = (next: Handler) => Handler

test("addApiPrefixMiddleware: prepends the prefix to request.path", async () => {
  await withEnv("/rustfs/api", async () => {
    const { client, calls } = makeFakeClient()
    addApiPrefixMiddleware(client, resolveAwsEndpoint(host, host))
    const mw = calls[0].mw as Middleware
    const handler = mw(async (args) => args)
    const args = { request: { path: "/foo/bar" } }
    await handler(args)
    assert.equal(args.request.path, "/rustfs/api/foo/bar")
  })
})

test("addApiPrefixMiddleware: normalizes a root path '/' to keep a single slash", async () => {
  await withEnv("/rustfs/api", async () => {
    const { client, calls } = makeFakeClient()
    addApiPrefixMiddleware(client, resolveAwsEndpoint(host, host))
    const mw = calls[0].mw as Middleware
    const handler = mw(async (args) => args)
    const args = { request: { path: "/" } }
    await handler(args)
    assert.equal(args.request.path, "/rustfs/api/")
  })
})

test("addApiPrefixMiddleware: idempotent (does not double-apply the prefix)", async () => {
  await withEnv("/rustfs/api", async () => {
    const { client, calls } = makeFakeClient()
    addApiPrefixMiddleware(client, resolveAwsEndpoint(host, host))
    const mw = calls[0].mw as Middleware
    const handler = mw(async (args) => args)
    const args = { request: { path: "/rustfs/api/foo" } }
    await handler(args)
    assert.equal(args.request.path, "/rustfs/api/foo")
  })
})

test("addApiPrefixToPath: only treats a slash-delimited prefix as already applied", () => {
  assert.equal(addApiPrefixToPath("/rustfs/aping/foo", "/rustfs/api"), "/rustfs/api/rustfs/aping/foo")
  assert.equal(addApiPrefixToPath("/rustfs/api/foo", "/rustfs/api"), "/rustfs/api/foo")
  assert.equal(addApiPrefixToPath("/foo", ""), "/foo")
})

test("prefixPresignedUrl: adds the prefix to the path without changing the signature query", () => {
  const signed =
    "https://app.example.com/rustfs/bucket/a%20b%2Fc?X-Amz-Credential=AK%2F20261222%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=abc"
  withEnv("/rustfs/api", () => {
    const { client } = makeFakeClient()
    addApiPrefixMiddleware(client, resolveAwsEndpoint(host, host))
    const external = signed.replace(host, "https://data.example.test")
    assert.equal(prefixPresignedUrl(client, external), external)
    assert.equal(
      prefixPresignedUrl(client, signed),
      "https://app.example.com/rustfs/api/rustfs/bucket/a%20b%2Fc?X-Amz-Credential=AK%2F20261222%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=abc",
    )
    assert.equal(
      prefixPresignedUrl(client, "https://app.example.com/rustfs/api/rustfs/bucket/key?x=1"),
      "https://app.example.com/rustfs/api/rustfs/bucket/key?x=1",
    )
  })
  withEnv("", () => {
    const { client } = makeFakeClient()
    addApiPrefixMiddleware(client, resolveAwsEndpoint(host, host))
    assert.equal(prefixPresignedUrl(client, signed), signed)
  })
})

test("SDK requests and presigned URLs share the Console route and preserve independent endpoints", async (t) => {
  for (const [server, endpoint, expected, bucket = "photos", runtime = false] of [
    [host, host, "/proxy/photos/a%20b.jpg"],
    [host, host, "/photos/a%20b.jpg", "photos", true],
    [host + "/proxy", host + "/proxy", "/proxy/photos/a%20b.jpg"],
    [host, host, "/proxy/proxy/a%20b.jpg", "proxy"],
    [host + "/cluster/proxy", host + "/cluster/proxy", "/cluster/proxy/photos/a%20b.jpg"],
    [host + "/tenant", host + "/tenant", "/tenant/proxy/photos/a%20b.jpg"],
    [host + "/tenant", host + "/tenant/proxy", "/tenant/proxy/photos/a%20b.jpg"],
    [host + "/tenant", host + "/s3", "/s3/photos/a%20b.jpg"],
    [host, host + ":9000", "/photos/a%20b.jpg"],
    [host, "https://data.example.test/s3", "/s3/photos/a%20b.jpg"],
    [host, host + "/s3", "/s3/photos/a%20b.jpg"],
  ] as const) {
    const input = { Bucket: bucket, Key: "a b.jpg" }
    const route = withEnv("/proxy", () => resolveAwsEndpoint(server, endpoint, runtime))
    const requests: string[] = []
    const client = new S3Client({
      endpoint: route.endpoint,
      region: "us-east-1",
      forcePathStyle: true,
      credentials: { accessKeyId: "fixture", secretAccessKey: "fixture" },
      requestHandler: {
        async handle(request: { path: string }) {
          requests.push(request.path)
          return { response: { statusCode: 200, headers: {} } }
        },
      },
    })
    t.after(() => client.destroy())
    addApiPrefixMiddleware(client, route)
    await client.send(new HeadObjectCommand(input))
    assert.deepEqual(requests, [expected], endpoint)
    const signed = await getSignedUrl(client, new GetObjectCommand(input))
    const url = new URL(prefixPresignedUrl(client, signed, input.Bucket))
    assert.equal(url.origin, new URL(endpoint).origin)
    assert.equal(url.pathname, expected)
    assert.equal(url.search, new URL(signed).search)
    if (route.prefix) assert.equal(new URL(signed).pathname, `/${bucket}/a%20b.jpg`)
    else assert.equal(url.href, signed)
  }
})
