import test from "node:test"
import assert from "node:assert/strict"
import { adminEndpoint } from "../../lib/admin-endpoint"
import { adminV5 } from "../../lib/admin-v5-contract"

test("management and media routes keep the selected prefix with or without a trailing slash", () => {
  const root = "https://fixture.invalid/proxy"
  for (const suffix of ["", "/"]) {
    const base = root + "/rustfs/admin/v5" + suffix
    for (const { path } of [adminV5.CheckAccountPermissions, adminV5.DownloadArtifact])
      assert.equal(adminEndpoint(base, path), root + path)
  }
})

test("invalid management bases and previous API versions fail closed", () => {
  for (const path of ["/api", "/rustfs/admin/v3", "/rustfs/admin/v4"])
    assert.throws(
      () => adminEndpoint("https://fixture.invalid" + path, adminV5.GetApiCapabilities.path),
      /Invalid management endpoint/,
    )
  assert.throws(
    () => adminEndpoint("https://fixture.invalid/rustfs/admin/v5", "/rustfs/admin/v4/runtime/capabilities"),
    /Invalid management endpoint/,
  )
})
