import {
  CreateBucketCommand,
  type CreateBucketCommandInput,
  DeleteBucketCommand,
  DeleteBucketPolicyCommand,
  PutBucketPolicyCommand,
  type S3Client,
} from "@aws-sdk/client-s3"

// A failed response can follow a committed change. Override the SDK retry step only on the write command.
const singleAttempt = { name: "retryMiddleware", step: "finalizeRequest", priority: "high", override: true } as const

export function createBucketOnce(client: S3Client, input: CreateBucketCommandInput) {
  const command = new CreateBucketCommand(input)
  command.middlewareStack.add((next) => next, singleAttempt)
  return client.send(command)
}

export function deleteBucketOnce(client: S3Client, bucket: string) {
  const command = new DeleteBucketCommand({ Bucket: bucket })
  command.middlewareStack.add((next) => next, singleAttempt)
  return client.send(command)
}

export function putBucketPolicy(client: S3Client, bucket: string, policy: string) {
  const command = new PutBucketPolicyCommand({ Bucket: bucket, Policy: policy })
  command.middlewareStack.add((next) => next, singleAttempt)
  return client.send(command)
}

export function deleteBucketPolicy(client: S3Client, bucket: string) {
  const command = new DeleteBucketPolicyCommand({ Bucket: bucket })
  command.middlewareStack.add((next) => next, singleAttempt)
  return client.send(command)
}
