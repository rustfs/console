import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import ts from "typescript"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { resolveAwsEndpoint } from "../../lib/api-prefix"
import { ApiClient } from "../../lib/api-client"
import { ApiErrorHandler } from "../../lib/api-error-handler"
import { AwsClient, AwsV4Signer } from "../../lib/aws4fetch"

const binding = Symbol.for("table-catalog-session")
const context = 'globalThis[Symbol.for("table-catalog-session")]'
const stub = "data:text/javascript," + encodeURIComponent("export const useApiReady = () => " + context)
const source = ts.transpileModule(readFileSync(new URL("../../hooks/use-table-catalog.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText
const code = source.replace(/from "([^"]+)"/g, (_, specifier: string) => {
  const url =
    specifier === "@/contexts/api-context"
      ? stub
      : specifier.startsWith("@/")
        ? new URL("../../" + specifier.slice(2) + ".ts", import.meta.url).href
        : import.meta.resolve(specifier)
  return 'from "' + url + '"'
})
const { normalizeTableBucket, normalizeTableRefs, useTableCatalog } = (await import(
  "data:text/javascript," + encodeURIComponent(code)
)) as typeof import("../../hooks/use-table-catalog")

test("a missing state or wrong warehouse cannot enable setup or mutation controls", () => {
  for (const malformed of [{}, { enabled: "false" }, { enabled: true, "table-bucket": "other" }])
    assert.throws(() => normalizeTableBucket(malformed, "warehouse"))
  assert.equal(normalizeTableBucket({ enabled: false }, "warehouse").enabled, false)
  assert.equal(normalizeTableBucket({ enabled: true }, "warehouse").disableSupported, false)
})

test("snapshot reference counts differentiate unavailable and explicitly empty responses", () => {
  const missing = normalizeTableRefs({ "protected-ref-count": -1, "user-defined-ref-count": 1.5, refs: [] })
  assert.equal(missing.protectedRefCount, undefined)
  assert.equal(missing.userDefinedRefCount, undefined)
  assert.equal(missing.refs, undefined)
  const empty = normalizeTableRefs({ "protected-ref-count": 0, "user-defined-ref-count": 0, refs: {} })
  assert.equal(empty.protectedRefCount, 0)
  assert.equal(empty.userDefinedRefCount, 0)
  assert.deepEqual(empty.refs, {})
})

function catalog(api: ApiClient, endpoint: string, prefix?: string) {
  let result!: ReturnType<typeof useTableCatalog>
  Reflect.set(globalThis, binding, { api, dataEndpoint: endpoint })
  function Probe() {
    result = useTableCatalog(prefix)
    return null
  }
  try {
    renderToStaticMarkup(createElement(Probe))
    return result
  } finally {
    Reflect.deleteProperty(globalThis, binding)
  }
}

test("the catalog hook signs bootstrap and every operation for the data listener, leaving Admin on its own port", async (t) => {
  const saved = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/edge/"
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = saved
  })
  const credentials = {
    accessKeyId: "example",
    secretAccessKey: "sample",
    sessionToken: "session",
    region: "us-east-1",
    service: "s3",
  }
  const signer = new AwsClient(credentials)
  const api = new ApiClient(signer, {
    baseUrl: "https://store.test:9001/edge/rustfs/admin/v3",
    headers: { "Content-Type": "application/json" },
  })
  const data = "https://store.test:9000/edge/tenant/"
  const requests: Request[] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    const url = new URL(request.url)
    if (url.pathname.endsWith("/config"))
      return Response.json({ overrides: { "rustfs.catalog-endpoint-prefix": "/_iceberg/v1" } })
    if (url.pathname.endsWith("/tables") && request.method === "GET" && !url.searchParams.has("pageToken")) {
      return Response.json({ "next-page-token": "next +%/" })
    }
    return Response.json({ enabled: true })
  })
  const bootstrap = catalog(api, data)
  const config = await bootstrap.getCatalogConfig()
  const reader = catalog(api, data, config.overrides["rustfs.catalog-endpoint-prefix"])
  const bucket = "warehouse",
    namespace = ["team", "sales"]
  await reader.getTableBucket(bucket)
  await reader.enableTableBucket(bucket)
  await reader.listNamespaces(bucket, [])
  await reader.listNamespaces(bucket, ["team.sales", "east"])
  const children = new URL(requests.at(-1)!.url)
  assert.equal(children.searchParams.get("parent"), "team.sales\u001feast")
  assert.equal(children.searchParams.get("pageSize"), "50")
  await reader.createNamespace(bucket, namespace)
  await reader.getNamespace(bucket, namespace)
  await reader.updateNamespaceProperties(bucket, namespace, {})
  const first = await reader.listTables(bucket, namespace)
  assert.equal(first.nextPageToken, "next +%/")
  assert.equal(requests.filter(({ url }) => url.includes("pageToken=")).length, 0)
  await reader.listTables(bucket, namespace, first.nextPageToken)
  await reader.createTable(bucket, namespace, { name: "events", schema: {} })
  await reader.loadTable(bucket, namespace, "events")
  await reader.commitTable(bucket, namespace, "events", { updates: [] })
  await reader.getTableRefs(bucket, namespace, "events")
  await reader.listViews(bucket, namespace)
  await reader.createView(bucket, namespace, { name: "recent", schema: {}, viewVersion: {} })
  await reader.loadView(bucket, namespace, "recent")
  await reader.replaceView(bucket, namespace, "recent", { updates: [] })
  await reader.dropView(bucket, namespace, "recent")
  await reader.dropTable(bucket, namespace, "events")
  await reader.dropNamespace(bucket, namespace)
  await reader.disableTableBucket(bucket)
  assert.equal(requests.length, 22)
  assert.equal(requests[0].url, data + "iceberg/v1/config")
  assert.ok(requests.slice(1).every(({ url }) => url.startsWith(data + "_iceberg/v1/")))
  assert.deepEqual(new Set(requests.map(({ method }) => method)), new Set(["GET", "POST", "PUT", "DELETE"]))
  assert.ok(
    requests.every(
      (request) => request.redirect === "error" && request.headers.get("X-Amz-Security-Token") === "session",
    ),
  )
  const page = requests.find(({ url }) => url.includes("pageToken="))!
  assert.equal(new URL(page.url).searchParams.get("pageToken"), "next +%/")
  assert.ok(page.url.includes("/team%1Fsales/tables?"))
  for (const request of [requests[0], page]) {
    const upstream = new AwsV4Signer({
      ...credentials,
      url: request.url.replace("/edge/", "/"),
      method: request.method,
      datetime: request.headers.get("X-Amz-Date")!,
      headers: { "Content-Type": "application/json" },
    })
    assert.equal(request.headers.get("Authorization"), await upstream.authHeader())
  }
  await api.get("/is-admin")
  assert.equal(requests.at(-1)?.url, "https://store.test:9001/edge/rustfs/admin/v3/is-admin")
})

test("same-host deployments keep the catalog route and existing session error handling", async () => {
  const seen: string[] = [],
    handled: number[] = []
  const api = new ApiClient(
    {
      async fetch(input) {
        seen.push(String(input))
        return Response.json({}, { status: seen.length === 1 ? 403 : 401 })
      },
    },
    {
      baseUrl: "https://same.test/rustfs/admin/v3",
      errorHandler: new ApiErrorHandler({
        onUnauthorized: async () => {
          handled.push(401)
        },
        onForbidden: async () => {
          handled.push(403)
        },
      }),
    },
  )
  const old = catalog(api, "https://same.test", "//other.test")
  await assert.rejects(old.getCatalogConfig(), { status: 403 })
  await assert.rejects(old.getTableBucket("warehouse"), { status: 401 })
  assert.deepEqual(handled, [401])
  assert.deepEqual(seen, ["https://same.test/iceberg/v1/config", "https://same.test/iceberg/v1/buckets/warehouse"])
})

test("catalog requests use the same mounted, separate and runtime endpoints as the SDK", async (t) => {
  const env = process.env
  const serverHost = "https://console.test/tenant"
  process.env = { ...env, NEXT_PUBLIC_API_PREFIX: "/edge", NEXT_PUBLIC_SERVER_HOST: serverHost }
  t.after(() => {
    process.env = env
  })
  const requests: Request[] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    return Response.json({})
  })
  const credentials = { accessKeyId: "fixture", secretAccessKey: "example", region: "us-east-1", service: "s3" }
  for (const [endpoint, runtime, expected] of [
    [serverHost, false, "https://console.test/tenant/edge"],
    ["https://console.test:9000/data", false, "https://console.test:9000/data"],
    [serverHost, true, serverHost],
    ["https://console.test:9000/tenant/edge", true, "https://console.test:9000/tenant/edge"],
  ] as const) {
    const route = resolveAwsEndpoint(serverHost, endpoint, runtime)
    const api = new ApiClient(new AwsClient(credentials), { directDataEndpoint: !route.prefix })
    await catalog(api, route.endpoint).getCatalogConfig()
    const request = requests.at(-1)!
    assert.equal(request.url, expected + "/iceberg/v1/config")
    const upstream = new AwsV4Signer({
      ...credentials,
      url: route.endpoint + "/iceberg/v1/config",
      method: request.method,
      datetime: request.headers.get("X-Amz-Date")!,
      apiPrefix: "",
    })
    assert.equal(request.headers.get("Authorization"), await upstream.authHeader())
  }
})

test("runtime catalog mounts use their complete signed path even when it overlaps the management prefix", async (t) => {
  const saved = process.env.NEXT_PUBLIC_API_PREFIX
  process.env.NEXT_PUBLIC_API_PREFIX = "/management"
  t.after(() => {
    if (saved === undefined) delete process.env.NEXT_PUBLIC_API_PREFIX
    else process.env.NEXT_PUBLIC_API_PREFIX = saved
  })
  const credentials = { accessKeyId: "fixture", secretAccessKey: "example", region: "us-east-1", service: "s3" }
  const api = new ApiClient(new AwsClient(credentials), {
    baseUrl: "https://console.test/management/rustfs/admin/v3",
    directDataEndpoint: true,
  })
  const requests: Request[] = []
  t.mock.method(globalThis, "fetch", async (request: Request) => {
    requests.push(request)
    return Response.json({})
  })
  for (const mount of ["/objects", "/management/buckets"]) {
    await catalog(api, "https://storage.test" + mount).getCatalogConfig()
  }
  await api.get("/is-admin")
  assert.deepEqual(
    requests.map((request) => request.url),
    [
      "https://storage.test/objects/iceberg/v1/config",
      "https://storage.test/management/buckets/iceberg/v1/config",
      "https://console.test/management/rustfs/admin/v3/is-admin",
    ],
  )

  delete process.env.NEXT_PUBLIC_API_PREFIX
  for (const request of requests) {
    const upstream = new AwsV4Signer({
      ...credentials,
      url: request.url.replace("console.test/management/", "console.test/"),
      datetime: request.headers.get("X-Amz-Date")!,
      method: "GET",
    })
    assert.equal(request.headers.get("Authorization"), await upstream.authHeader())
  }
})

test("catalog pages only admit children of the requested parent and never consume an unseen cursor", async () => {
  const seen: URL[] = []
  const api = new ApiClient(
    {
      async fetch(input) {
        const url = new URL(String(input))
        seen.push(url)
        if (url.pathname.endsWith("/namespaces"))
          return Response.json({ namespaces: [["team", "sales", "bad"]], "next-page-token": "hidden" })
        if (url.pathname.endsWith("/tables"))
          return Response.json({ identifiers: [{ namespace: ["team.sales"], name: "sibling" }] })
        return Response.json({
          identifiers: Array.from({ length: 51 }, (_, i) => ({ namespace: ["team", "sales"], name: String(i) })),
        })
      },
    },
    { baseUrl: "https://same.test/rustfs/admin/v3" },
  )
  const reader = catalog(api, "https://same.test")
  await assert.rejects(reader.listNamespaces("warehouse", ["team.sales"]), /Mismatched catalog namespace/)
  await assert.rejects(reader.listTables("warehouse", ["team", "sales"]), /Mismatched catalog namespace/)
  await assert.rejects(reader.listViews("warehouse", ["team", "sales"]), /Invalid catalog page size/)
  assert.equal(seen.length, 3)
  assert.ok(seen.every((url) => url.searchParams.get("pageSize") === "50" && !url.searchParams.has("pageToken")))
})
