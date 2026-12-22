import test from "node:test"
import assert from "node:assert/strict"
import {
  kvHref,
  kvRouteForKnownBucket,
  kvTabs,
  removeCacheBucket,
  validCacheBucket,
} from "../../lib/kv-cache/workspace"
import { readSetting, updateSetting, validPolicy, validTags } from "../../lib/kv-cache/settings"
import { capabilityCheckGroups, capabilityDecision } from "../../lib/permission-capabilities"
import { dashboardActions } from "../../lib/console-permissions"
import { MENU_CONTROLLED_DASHBOARD_ROUTES } from "../../lib/dashboard-route-meta"

const layout = { version: "123", hash: "rendezvous", replicas: 1, nodes: [{ node: "a", drives: 1 }], raw: "{}" }
const bucket = "kv-inference"

test("KV discovery has no list-all requirement and unknown permission does not authorize actions", () => {
  assert.ok(MENU_CONTROLLED_DASHBOARD_ROUTES.includes("/kv-cache"))
  assert.deepEqual(dashboardActions(kvHref(bucket)), ["s3:GetObject", "s3:CreateBucket"])
  assert.equal(
    capabilityDecision(capabilityCheckGroups("kv.discover"), () => ({ decision: "unknown", potential: true })),
    "unknown",
  )
})

test("only a confirmed cache name in a bucket workspace gets a dedicated destination", () => {
  const known = new Set([bucket])
  assert.equal(kvRouteForKnownBucket("/buckets/", bucket, known), "/kv-cache?bucket=kv-inference&tab=settings")
  for (const path of ["/browser", "/events", "/replication", "/on-demand-migration", "/lifecycle"]) {
    assert.equal(kvRouteForKnownBucket(path, bucket, known), kvHref(bucket))
    assert.equal(kvRouteForKnownBucket(path, "unverified", known), null)
  }
  assert.equal(kvRouteForKnownBucket("/table-catalog", bucket, known), null)
  for (const tab of kvTabs)
    assert.equal(new URL(kvHref(bucket, tab), "https://console.example").searchParams.get("tab") ?? "overview", tab)
})

test("reject invalid names before constructing an engine request", () => {
  for (const name of ["", "a", "a/../../b", "a?b", "a#b", "a..b", "xx-", "-xx", "127.0.0.1", " a.b ", "a".repeat(64)])
    assert.equal(validCacheBucket(name), false, name)
  assert.equal(validCacheBucket("a.b-c"), true)
})

test("force removal requires both permissions, an exact name and a fresh binding", async () => {
  const requests: string[] = []
  const client = {
    placement: async () => {
      requests.push("placement")
      return layout
    },
    remove: async (name: string, force?: boolean) => {
      requests.push(name + " " + force)
    },
  }
  const permit = async (action: string) => {
    requests.push(action)
    return true
  }
  assert.equal(await removeCacheBucket(client, bucket, true, bucket + " ", permit), false)
  assert.deepEqual(requests, [])
  for (const missing of ["s3:DeleteBucket", "s3:ForceDeleteBucket"]) {
    assert.equal(await removeCacheBucket(client, bucket, true, bucket, async (action) => action !== missing), false)
  }
  assert.deepEqual(requests, [])
  assert.equal(await removeCacheBucket(client, bucket, true, bucket, permit), true)
  assert.deepEqual(requests, ["s3:DeleteBucket", "s3:ForceDeleteBucket", "placement", bucket + " true"])
  requests.length = 0
  assert.equal(await removeCacheBucket(client, bucket, false, bucket, permit), true)
  assert.deepEqual(requests, ["s3:DeleteBucket", "placement", bucket + " false"])
})

test("a changed engine binding prevents ordinary and force deletion", async () => {
  for (const force of [false, true]) {
    let removed = false
    const client = {
      placement: async () => {
        throw new Error("unconfirmed")
      },
      remove: async () => {
        removed = true
      },
    }
    await assert.rejects(
      removeCacheBucket(client, bucket, force, bucket, async () => true),
      /unconfirmed/,
    )
    assert.equal(removed, false)
  }
})

test("only missing tag and policy codes mean that the setting is empty", async () => {
  assert.equal(
    await readSetting(
      "policy",
      async () => {
        throw { name: "NoSuchBucketPolicy" }
      },
      "",
    ),
    "",
  )
  assert.deepEqual(
    await readSetting(
      "tagging",
      async () => {
        throw { name: "NoSuchTagSet" }
      },
      [],
    ),
    [],
  )
  for (const name of ["AccessDenied", "NoSuchBucket", "NotFound", "SlowDown"]) {
    await assert.rejects(
      readSetting(
        "tagging",
        async () => {
          throw { name }
        },
        [],
      ),
      { name },
    )
  }
})

test("settings save refuses stale, denied and failed reads without overwriting current data", async () => {
  const client = { placement: async () => layout }
  let saved = 0
  const save = async () => {
    saved++
  }
  assert.equal(
    await updateSetting(
      client,
      bucket,
      async () => false,
      "old",
      async () => "old",
      save,
    ),
    "forbidden",
  )
  assert.equal(
    await updateSetting(
      client,
      bucket,
      async () => true,
      "old",
      async () => "new",
      save,
    ),
    "changed",
  )
  await assert.rejects(
    updateSetting(
      client,
      bucket,
      async () => true,
      "old",
      async () => {
        throw Error("AccessDenied")
      },
      save,
    ),
  )
  assert.equal(saved, 0)
  assert.equal(
    await updateSetting(
      client,
      bucket,
      async () => true,
      "old",
      async () => "old",
      save,
    ),
    "saved",
  )
  assert.equal(saved, 1)
})

test("leaving the current workspace during a preflight cancels pending bucket mutations", async () => {
  let writes = 0
  const leaveSettings = new AbortController()
  await assert.rejects(
    updateSetting(
      { placement: async () => layout },
      bucket,
      async () => true,
      "old",
      async () => {
        leaveSettings.abort()
        return "old"
      },
      async () => writes++,
      leaveSettings.signal,
    ),
    { name: "AbortError" },
  )
  const switchAccount = new AbortController()
  await assert.rejects(
    removeCacheBucket(
      {
        placement: async () => {
          switchAccount.abort()
          return layout
        },
        remove: async () => {
          writes++
        },
      },
      bucket,
      true,
      bucket,
      async () => true,
      switchAccount.signal,
    ),
    { name: "AbortError" },
  )
  assert.equal(writes, 0)
})

test("tag edits retain empty values and reject duplicate keys and oversized sets", () => {
  const tag = { Key: "region", Value: "" }
  assert.equal(validTags([tag]), true)
  assert.equal(validTags([tag, tag]), false)
  assert.equal(validTags([{ Key: " ", Value: "1" }]), false)
  assert.equal(validTags(Array.from({ length: 51 }, (_, i) => ({ Key: String(i), Value: "v" }))), false)
})
test("policy editor accepts statement objects and arrays but not scalar JSON", () => {
  assert.equal(validPolicy('{"Statement":{"Effect":"Deny"}}'), true)
  assert.equal(validPolicy('{"Statement":[{"Effect":"Allow"}]}'), true)
  for (const draft of ["[", "false", "{}", '{"Statement":[null]}']) assert.equal(validPolicy(draft), false)
})
