export interface ObjectTransferRequest {
  mode: "copy" | "move"
  sourceBucket: string
  sourceKey: string
  targetBucket: string
  targetKey: string
}

export function validateObjectTransfer(
  request: ObjectTransferRequest,
): { field: "bucket" | "key"; message: string } | null {
  if (!request.targetBucket || /[\s/]/.test(request.targetBucket)) {
    return { field: "bucket", message: "Enter a destination bucket name without spaces or slashes." }
  }
  if (!request.targetKey || request.targetKey.endsWith("/")) {
    return { field: "key", message: "Enter a destination path including the object name." }
  }
  if (new TextEncoder().encode(request.targetKey).length > 1024) {
    return { field: "key", message: "The object path must not exceed 1,024 UTF-8 bytes." }
  }
  if (request.sourceBucket === request.targetBucket && request.sourceKey === request.targetKey) {
    return { field: "key", message: "The destination must be different from the source." }
  }
  return null
}
