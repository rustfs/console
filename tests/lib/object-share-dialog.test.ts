import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync, readdirSync } from "node:fs"
import { createObjectClient } from "../../lib/admin-object-client"
import { ApiClient } from "../../lib/api-client"

for (const path of [
  "hooks/use-object.ts",
  "app/(dashboard)/browser/content.tsx",
  "contexts/task-context.tsx",
  "components/tasks/history.tsx",
  "lib/object-media.ts",
  "public/object-media.js",
  "app/(dashboard)/browser/page.tsx",
  "lib/upload-task.ts",
  ...readdirSync("components/object")
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => "components/object/" + file),
]) {
  test(path + " has no external share, STS, presigner or data-endpoint escape hatch", () => {
    const source = readFileSync(path, "utf8")
    assert.doesNotMatch(
      source,
      /ObjectShareDialog|getSignedUrl|signedUrl|s3-request-presigner|prefixPresignedUrl|client-sts|useBucket\(|useS3\(|useS3Location|@aws-sdk\/client-s3|from ["']@\/lib\/sts["']|intent:\s*["']SHARE["']/,
    )
  })
}
test("unexpected SHARE and delegated responses never turn into a downloadable link", async () => {
  const calls: Request[] = []
  const transport = {
    async fetch(path: string | Request, init?: RequestInit) {
      calls.push(new Request(path, init))
      return Response.json({
        name: "objectDownloads/id",
        uri: "https://files.test/shared",
        intent: "SHARE",
        expireTime: "2099-01-01",
        object: "key",
      })
    },
  }
  const client = createObjectClient(
    new ApiClient(transport, { baseUrl: "https://admin.test/rustfs/admin/v5" }),
    transport,
    new AbortController().signal,
    () => {},
    async () => new Error("unexpected failure"),
  )
  await assert.rejects(client.download("photos", { object: "key" }, "DOWNLOAD"))
  assert.equal(calls.length, 1)
  assert.equal((await calls[0].json()).intent, "DOWNLOAD")
})
