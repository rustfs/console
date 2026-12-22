import { hasConsoleActionPotential, type ConsolePolicy } from "../console-policy-parser"
import { hasExplicitDeny, hasResourceCandidate } from "../vector-policy"
import type { VectorAction } from "./client"
import { bucketArn, indexArn } from "./model"

// Account snapshots do not include grants from a vector bucket policy.
// These checks describe discoverable controls. RustFS authorizes each request.
export function vectorAccess(isOwner: boolean, policy: ConsolePolicy | null) {
  const can = (action: VectorAction, arn?: string) =>
    isOwner || hasConsoleActionPotential(policy, "s3vectors:" + action, arn)
  const canCreateBucket = (region: string) =>
    isOwner || hasResourceCandidate(policy, "s3vectors:CreateVectorBucket", bucketArn(region, ""))
  const canCreateIndex = (bucket: string) =>
    isOwner || hasResourceCandidate(policy, "s3vectors:CreateIndex", indexArn(bucket, ""))

  function index(arn: string, requestedTab?: string, detailsDenied = false) {
    const read = can("GetVectors", arn)
    const list = can("ListVectors", arn)
    const write = can("PutVectors", arn)
    const data = list || read || write
    const details = !detailsDenied && can("GetIndex", arn)
    const tags = can("ListTagsForResource", arn)
    const remove = can("DeleteIndex", arn)
    const settings = details || tags || remove
    // An explicit query link can be the only entry point for a bucket policy grant.
    const queryGrant = can("QueryVectors", arn)
    const directQuery =
      requestedTab === "query" && !queryGrant && !hasExplicitDeny(policy, "s3vectors:QueryVectors", arn)
    const query = queryGrant || directQuery
    return {
      read,
      list,
      write,
      data,
      query,
      settings,
      tags,
      remove,
      manualKey: requestedTab === "query" && !read && !hasExplicitDeny(policy, "s3vectors:GetVectors", arn),
      deleteVectors: can("DeleteVectors", arn),
      open: data || query || settings,
    }
  }
  return { can, canCreateBucket, canCreateIndex, index }
}

export type IndexAccess = ReturnType<ReturnType<typeof vectorAccess>["index"]>
