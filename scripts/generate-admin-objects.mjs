// Usage: node scripts/generate-admin-objects.mjs <rustfs/src/admin/openapi.objects.json> [--check]
import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { format, resolveConfig } from "prettier"

const api = JSON.parse(await readFile(process.argv[2], "utf8"))
const output = new URL("../lib/admin-object-contract.ts", import.meta.url)
const required = new Set([
  "ListObjectEntries",
  "SearchObjectVersions",
  "InspectObject",
  "ModifyObjectTags",
  "UpdateObjectProtection",
  "CreateEmptyObject",
  "RestoreObjectVersion",
  "CreateObjectDownload",
  "ReadObjectDownload",
  "CreateObjectZipDownload",
  "CreateObjectUpload",
  "GetObjectUpload",
  "WriteObjectUploadPart",
  "CompleteObjectUpload",
  "DeleteObjectUpload",
  "CreateObjectDeletion",
  "CreateObjectTransfer",
])
assert.equal(api.info.version, "distributed-v2")
const routes = {}
for (const [path, verbs] of Object.entries(api.paths)) {
  for (const [method, operation] of Object.entries(verbs)) {
    if (!required.has(operation.operationId)) continue
    assert.match(path, /^\/rustfs\/admin\/(?:buckets\/\{bucket\}\/objects?|(?:media\/)?object)[A-Za-z0-9{}:/]+$/)
    const contract = operation.parameters.find((parameter) => parameter.name === "X-RustFS-Admin-Contract")
    assert(contract?.required && contract.in === "header" && contract.schema.const === api.info.version)
    assert.match(method, /^(get|put|post|delete)$/)
    assert(!Object.hasOwn(routes, operation.operationId))
    routes[operation.operationId] = { method: method.toUpperCase(), path }
  }
}
assert.deepEqual(new Set(Object.keys(routes)), required)
const sorted = Object.fromEntries(Object.entries(routes).sort(([a], [b]) => a.localeCompare(b, "en")))
const source =
  "// Generated from rustfs/src/admin/openapi.objects.json by scripts/generate-admin-objects.mjs.\nexport const objectContract = " +
  JSON.stringify(api.info.version) +
  "\nexport const objectRoutes = " +
  JSON.stringify(sorted) +
  " as const\nexport type ObjectMethod = keyof typeof objectRoutes\n"
const text = await format(source, { ...(await resolveConfig(output)), parser: "typescript" })
if (process.argv.includes("--check")) assert.equal(await readFile(output, "utf8"), text, "Object SDK routes are stale")
else await writeFile(output, text)
