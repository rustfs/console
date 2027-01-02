import assert from "node:assert/strict"
import test from "node:test"
import { GetBucketPolicyCommand, S3Client } from "@aws-sdk/client-s3"
import {
  createBucketOnce,
  deleteBucketOnce,
  deleteBucketPolicy,
  putBucketPolicy,
} from "../fixtures/legacy/bucket-write"
import { addS3ErrorMiddleware } from "../../lib/s3-error-middleware"

test("a failed policy save or delete sends one signed request and leaves read retries intact", async (t) => {
  const methods: string[] = []
  const client = new S3Client({
    region: "us-east-1",
    endpoint: "https://data.example.test",
    forcePathStyle: true,
    credentials: { accessKeyId: "test-access", secretAccessKey: "test-secret" },
    maxAttempts: 3,
    requestChecksumCalculation: "WHEN_REQUIRED",
    requestHandler: {
      async handle(request: {
        method: string
        hostname: string
        path: string
        headers: Record<string, string>
        query: Record<string, unknown>
      }) {
        methods.push(request.method)
        assert.equal(request.hostname, "data.example.test")
        assert.equal(request.path, "/test-bucket/")
        assert.ok(request.headers.authorization)
        assert.ok("policy" in request.query)
        return {
          response: {
            statusCode: 500,
            headers: { "content-type": "application/xml" },
            body: new TextEncoder().encode("<Error><Code>InternalError</Code><Message>Try again</Message></Error>"),
          },
        }
      },
    },
  })
  t.after(() => client.destroy())
  addS3ErrorMiddleware(client, () => {})

  await assert.rejects(putBucketPolicy(client, "test-bucket", "{}"), { name: "InternalError" })
  await assert.rejects(deleteBucketPolicy(client, "test-bucket"), { name: "InternalError" })
  await assert.rejects(client.send(new GetBucketPolicyCommand({ Bucket: "test-bucket" })), { name: "InternalError" })
  assert.deepEqual(methods, ["PUT", "DELETE", "GET", "GET", "GET"])
})

test("lost bucket receipts never replay creation or deletion and retain the object lock header", async (t) => {
  const requests: string[] = []
  const client = new S3Client({
    region: "us-east-1",
    endpoint: "https://data.example.test",
    forcePathStyle: true,
    credentials: { accessKeyId: "test-access", secretAccessKey: "test-secret" },
    maxAttempts: 3,
    requestHandler: {
      async handle(request: { method: string; path: string; headers: Record<string, string> }) {
        requests.push(request.method + " " + request.path)
        assert.ok(request.headers.authorization)
        if (request.method === "PUT") assert.equal(request.headers["x-amz-bucket-object-lock-enabled"], "true")
        throw Object.assign(new Error("lost response"), { name: "TimeoutError" })
      },
    },
  })
  t.after(() => client.destroy())
  addS3ErrorMiddleware(client, () => {})
  await assert.rejects(createBucketOnce(client, { Bucket: "test-bucket", ObjectLockEnabledForBucket: true }), {
    name: "TimeoutError",
  })
  await assert.rejects(deleteBucketOnce(client, "test-bucket"), { name: "TimeoutError" })
  assert.deepEqual(requests, ["PUT /test-bucket/", "DELETE /test-bucket/"])
})
