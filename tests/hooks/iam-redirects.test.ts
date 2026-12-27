import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ts from "typescript"
import { createAdminClient } from "../../lib/admin-client"
import { ApiClient } from "../../lib/api-client"
import { ApiErrorHandler } from "../../lib/api-error-handler"
import { AwsClient } from "../../lib/aws4fetch"
import { readOidcDirectory } from "../../lib/oidc-directory"

const context = Symbol.for("iam-redirect-test")

async function hook(file: string) {
  const source = ts.transpileModule(readFileSync(new URL("../../hooks/" + file + ".ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
  }).outputText
  const code = source.replace(/import (\{[^}]+\}) from "([^"]+)";/g, (_, bindings, path) =>
    path === "react"
      ? `import ${bindings} from "${import.meta.resolve("react")}";`
      : `const ${bindings} = globalThis[Symbol.for("iam-redirect-test")];`,
  )
  return import("data:text/javascript," + encodeURIComponent(code))
}

test("signed legacy identity management, archives and OIDC configuration never follow redirects", async (t) => {
  const calls: string[] = []
  let forwarded = 0
  const server = createServer((request, response) => {
    request.resume()
    if (request.url === "/redirected") {
      forwarded++
      response.writeHead(200, { "Content-Type": "application/json" }).end("{}")
      return
    }
    assert.ok(request.headers.authorization)
    calls.push(request.method + " " + request.url)
    response.writeHead(307, { Location: "/redirected" }).end()
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  t.after(() => {
    server.close()
    server.closeAllConnections()
    Reflect.deleteProperty(globalThis, context)
  })
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const accessKeyId = randomUUID()
  const transport = new AwsClient({ accessKeyId, secretAccessKey: randomUUID(), service: "s3", region: "us-east-1" })
  const api = new ApiClient(transport, {
    baseUrl: "http://127.0.0.1:" + address.port + "/rustfs/admin/v3",
    management: true,
  })
  const admin = createAdminClient(api, transport, {
    mode: "legacy",
    accessKeyId,
    signal: new AbortController().signal,
    errorHandler: new ApiErrorHandler({}),
  })
  Object.assign(globalThis, {
    [context]: {
      useApi: () => api,
      useApiOptional: () => api,
      useAdmin: () => admin,
      readOidcDirectory,
      useAdminOptional: () => admin,
      useTranslation: () => ({ t: (key: string) => key }),
      useMessage: () => ({ success: () => {}, error: () => {} }),
      readImportReport: () => null,
      exportFile: () => {},
    },
  })
  const { useOidcConfig } = await hook("use-oidc-config")
  const { useImportExport } = await hook("use-import-export")
  const { useUsers } = await hook("use-users")
  const { useGroups } = await hook("use-groups")
  const { usePolicies } = await hook("use-policies")
  let submit!: () => Promise<PromiseSettledResult<unknown>[]>
  function Probe() {
    const oidc = useOidcConfig()
    const iam = useImportExport(true)
    const users = useUsers()
    const groups = useGroups()
    const policies = usePolicies()
    submit = () =>
      Promise.allSettled([
        oidc.getOidcConfig(new AbortController().signal),
        oidc.saveOidcConfig("example", {}, null),
        oidc.validateOidcConfig({}),
        oidc.deleteOidcConfig({ provider_id: "example" }),
        iam.importIamConfig(new File(["fixture"], "iam.zip")),
        iam.exportIamConfig(),
        users.createUser({ accessKey: "example", status: "enabled" }),
        groups.updateGroupMembers({ group: "readers", members: ["example"], isRemove: false }),
        policies.addPolicy("example", { Statement: [] }),
      ])
    return null
  }
  renderToStaticMarkup(createElement(Probe))
  const outcomes = await submit()
  assert.deepEqual(
    calls.sort(),
    [
      "DELETE /oidc/config/example",
      "GET /export-iam",
      "GET /oidc/config",
      "POST /oidc/validate",
      "PUT /add-canned-policy?name=example",
      "PUT /add-user?accessKey=example",
      "PUT /import-iam",
      "PUT /oidc/config/example",
      "PUT /update-group-members",
    ].map((item) => item.replace(" /", " /rustfs/admin/v3/")),
  )
  assert.equal(forwarded, 0)
  // Only the export hook handles the error itself.
  assert.equal(outcomes.filter(({ status }) => status === "rejected").length, 8)
})
