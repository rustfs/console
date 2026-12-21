import type { ConsolePolicy, ConsoleStatement } from "../console-policy-parser"
import type { VectorAction } from "./client"

type Can = (action: VectorAction, arn?: string) => boolean

// Vector ARNs support both IAM wildcards. Match without compiling policy text into a regular expression.
function matches(pattern: string, value: string) {
  let p = 0
  let i = 0
  let star = -1
  let start = 0
  while (i < value.length) {
    if (pattern[p] === "*") {
      star = p++
      start = i
    } else if (pattern[p] === "?" || pattern[p] === value[i]) {
      p++
      i++
    } else if (star >= 0) {
      p = star + 1
      i = ++start
    } else return false
  }
  while (pattern[p] === "*") p++
  return p === pattern.length
}

function matchesResource(pattern: string, resource: string | undefined, allow: boolean) {
  if (pattern === "*") return true
  if (resource === undefined) return allow
  if (resource === "*") return false
  // A create button has a known parent but no name yet. An exact deny only applies once a name is entered.
  if (allow && resource.endsWith("/*")) {
    if (!resource.includes("/index/") && pattern.includes("/index/")) return false
    const name = pattern.slice(pattern.lastIndexOf("/") + 1)
    return matches(pattern, resource.slice(0, -1) + name)
  }
  return matches(pattern, resource)
}

export function hasVectorPermission(
  statements: ConsoleStatement[],
  action: string,
  resource: string | undefined,
  potential: boolean,
) {
  if (action === "s3vectors:ListVectorBuckets") resource = "*"
  let allowed = false
  for (const s of statements) {
    const allow = s.Effect === "Allow"
    if (s.Condition && (potential ? !allow : allow)) continue
    if (s.NotAction?.some((a) => matches(a, action))) continue
    if (s.Action?.length) {
      if (!s.Action.some((a) => (!allow || a !== "*") && matches(a, action))) continue
    } else if (!s.NotAction?.length || (allow && !s.NotAction.some((a) => a.startsWith("s3vectors:")))) continue
    if (s.Resource?.length && !s.Resource.some((r) => matchesResource(r, resource, allow))) continue
    if (s.NotResource?.some((r) => matchesResource(r, resource, !allow))) continue
    if (!allow) return false
    allowed = true
  }
  return allowed
}

export function vectorAccess(isOwner: boolean, policy: ConsolePolicy | null): Can {
  return (action, arn) => isOwner || hasVectorPermission(policy?.Statement ?? [], "s3vectors:" + action, arn, true)
}

export function indexAccess(can: Can, arn: string) {
  const read = can("GetVectors", arn)
  const list = can("ListVectors", arn)
  const write = can("PutVectors", arn)
  const data = list || read || write
  const query = can("QueryVectors", arn)
  const settings = can("GetIndex", arn) || can("ListTagsForResource", arn) || can("DeleteIndex", arn)
  return { read, list, write, data, query, settings }
}
