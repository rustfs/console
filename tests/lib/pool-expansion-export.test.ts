import test from "node:test"
import assert from "node:assert/strict"
import { expansionConfig, showOfflineHint } from "../../lib/pool-expansion"
import { normalizePoolConfigCheckReport, normalizePoolPreflightReport } from "../../lib/pool-operations"

const active = ["http://p0n{1...2}:9000/disk{1...2}"]
const added = "http://p1n{1...2}:9000/disk{1...2}"
const checked = normalizePoolConfigCheckReport({
  valid: true,
  mode: "expand",
  transitionKind: "expand",
  candidateVolumes: [...active, added],
})

test("export contains the checked assignment in pool order for both file and inline sources", () => {
  for (const source of ["config_file", "inline_volumes_spec"]) {
    assert.equal(expansionConfig({ ...checked, source }, active), `RUSTFS_VOLUMES="${active[0]} ${added}"`)
  }
})

test("export rejects drafts, failed checks, changed active pools and unsafe environment values", () => {
  assert.equal(expansionConfig(null, active), null)
  assert.equal(expansionConfig({ ...checked, valid: false }, active), null)
  assert.equal(expansionConfig({ ...checked, errors: ["invalid"] }, active), null)
  assert.equal(expansionConfig(checked, [added]), null)
  assert.equal(expansionConfig(checked, []), null)
  assert.equal(expansionConfig(checked, checked.candidateVolumes), null)
  for (const value of ["", "/data\nOTHER=1", '/data"', "/$HOME", "/a b", "http://user@example.com/data", "/a\\b"]) {
    assert.equal(expansionConfig({ ...checked, candidateVolumes: [...active, value] }, active), null)
  }
})

test("offline guidance requires a checked expansion and a reachable configuration mismatch", () => {
  const node = { reachable: true, formatsReady: true, configMatches: false }
  const raw = { maintenanceActive: true, configCheck: checked, diskProbe: { ok: true }, nodes: [node] }
  assert.equal(showOfflineHint(normalizePoolPreflightReport(raw)), true)
  for (const change of [
    { readyForHotReload: true },
    { maintenanceActive: false },
    { diskProbe: { ok: false } },
    { diskProbe: { ok: true, errors: ["disk failed"] } },
    { configCheck: { valid: false } },
    { nodes: [] },
    { nodes: [{ ...node, configMatches: true }] },
    { nodes: [node, { reachable: false }] },
    { nodes: [{ ...node, formatsReady: false }] },
  ]) {
    assert.equal(showOfflineHint(normalizePoolPreflightReport({ ...raw, ...change })), false)
  }
})
