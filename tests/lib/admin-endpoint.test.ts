import test from "node:test"
import assert from "node:assert/strict"
import { adminEndpoint } from "../../lib/admin-endpoint"
import { permissionEndpoint } from "../../lib/permission-endpoint"

test("adminEndpoint keeps reverse-proxy prefixes and replaces trailing API versions", () => {
  assert.equal(
    adminEndpoint("https://fixture.invalid/proxy/rustfs/admin/v3", "/v4/runtime/capabilities"),
    "https://fixture.invalid/proxy/rustfs/admin/v4/runtime/capabilities",
  )
  assert.equal(
    adminEndpoint("https://fixture.invalid/proxy/rustfs/admin/v3/", "/rustfs/admin/v4/cluster/snapshot?scope=cluster"),
    "https://fixture.invalid/proxy/rustfs/admin/v4/cluster/snapshot?scope=cluster",
  )
  assert.equal(
    permissionEndpoint("https://fixture.invalid/proxy/rustfs/admin/v3/"),
    adminEndpoint("https://fixture.invalid/proxy/rustfs/admin/v3/", "/v4/account/permissions"),
  )
})

test("adminEndpoint falls back to the canonical admin base when apiBase has no admin version", () => {
  assert.equal(
    adminEndpoint("https://fixture.invalid/api", "/v4/runtime/capabilities"),
    "https://fixture.invalid/rustfs/admin/v4/runtime/capabilities",
  )
})
