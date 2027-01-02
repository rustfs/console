import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"

const bucketPages = ["components/buckets/list.tsx", "app/(dashboard)/browser/page.tsx"]

for (const file of bucketPages) {
  test(`${file} keeps the legacy accountinfo statistics source behind the shared page reader`, async () => {
    const source = await readFile(file, "utf8")

    assert.match(source, /getAccountBucketDisplayUsage\(userInfo\)/)
    const hook = await readFile("hooks/use-bucket-page.ts", "utf8")
    const historical = await readFile("tests/fixtures/legacy/usage-page.ts", "utf8")
    assert.match(historical, /if\s*\(force && !sessionIdentity\)\s*await fetchUserPolicy\(\)/)
    assert.match(hook, /scope\.listBucketSummaries\(/)
    assert.doesNotMatch(hook, /\.listBuckets\(|getBucketPolicyStatus|fetchUserPolicy/)
    assert.match(source, /useBucketPage\(\{\s*view:\s*"FULL"/)
    if (file.includes("app/(dashboard)/browser/page.tsx")) {
      assert.doesNotMatch(source, /listBuckets\(/)
      assert.match(hook, /if\s*\(!scope.ready\)\s*return/)
    }
    assert.doesNotMatch(source, /getDataUsageInfo/)
  })
}
