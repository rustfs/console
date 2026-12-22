import type { ConsolePolicy, ConsoleStatement } from "./console-permissions"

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

// RustFS limits NotAction grants to the named service. A bare "*" spans services only on denies and exclusions.
function coversAction(s: ConsoleStatement, action: string) {
  if (!s.Resource?.length && !s.NotResource?.length) return false
  const allow = s.Effect === "Allow"
  if (s.NotAction?.some((pattern) => matches(pattern, action))) return false
  if (s.Action?.length) return s.Action.some((pattern) => (!allow || pattern !== "*") && matches(pattern, action))
  return !!s.NotAction?.some((pattern) => !allow || pattern.startsWith("s3vectors:"))
}

function matchingRules(statements: ConsoleStatement[], action: string, potential: boolean) {
  // RustFS resolves conditions. Hints include conditional grants, strict checks retain conditional denials.
  return statements.filter(
    (s) => coversAction(s, action) && (!s.Condition || s.Effect === (potential ? "Allow" : "Deny")),
  )
}

function coversResource(s: ConsoleStatement, resource: string) {
  const match = (pattern: string) => matches(pattern, resource)
  return (!s.Resource?.length || s.Resource.some(match)) && !s.NotResource?.some(match)
}

function allows(rules: ConsoleStatement[], resource: string) {
  let allowed = false
  for (const rule of rules) {
    if (!coversResource(rule, resource)) continue
    if (rule.Effect === "Deny") return false
    allowed = true
  }
  return allowed
}

function validNamePattern(name: string, index: boolean) {
  if (!index && name.includes(".")) return false
  if (!/^[a-z0-9?*][a-z0-9?*.-]*$/.test(name) || /[.-]$/.test(name)) return false
  const length = name.replaceAll("*", "").length
  return length <= 63 && (length >= 3 || name.includes("*"))
}

function* candidatePatterns(pattern: string, action: string, parent: string) {
  if (pattern === "*") {
    yield parent + "*"
    return
  }
  const arn = /^(arn:aws:s3vectors:[a-z0-9?*-]+::bucket\/)([a-z0-9?*./-]+)$/.exec(pattern)
  if (!arn) return
  const [, prefix, names] = arn
  const bucketOnly = action.includes("VectorBucket") || action === "s3vectors:ListIndexes"
  if (
    (bucketOnly || action.endsWith("Resource")) &&
    validNamePattern(names, false) &&
    (!parent || matches(prefix, parent))
  )
    yield (parent || prefix) + names
  if (bucketOnly) return

  // RustFS matches the whole path. A star covering part of /index/ can also consume either adjacent name.
  const separator = "/index/"
  const path = names.replace(/\*+/g, "*")
  if (path.replaceAll("*", "").length > 63 + separator.length + 63) return
  for (let start = 0; start < path.length; start++) {
    if (!"/?*".includes(path[start])) continue
    const bucket = path.slice(0, path[start] === "*" ? start + 1 : start)
    if (!validNamePattern(bucket, false)) continue
    const scope = prefix + bucket + separator
    if (parent && !matches(scope, parent)) continue
    // After collapsing stars, at most one star fits between each pair of separator characters.
    for (let end = start; end < path.length && end <= start + 2 * separator.length; end++) {
      if (!"/?*".includes(path[end]) || !matches(path.slice(start, end + 1), separator)) continue
      const index = path.slice(path[end] === "*" ? end : end + 1)
      if (validNamePattern(index, true)) yield (parent || scope) + index
    }
  }
}

// Exact grants and Deny/NotResource exceptions identify real candidates. For open patterns,
// reject fully excluded ranges and let RustFS resolve partial overlaps once the name is known.
function hasCandidate(rules: ConsoleStatement[], action: string, parent = "") {
  const denies = rules.filter((rule) => rule.Effect === "Deny")
  const blocked = denies.flatMap((rule) => rule.Resource ?? [])
  function possible(pattern: string, excluded: string[] = []) {
    const exclusions = [...blocked, ...excluded]
    for (const candidate of candidatePatterns(pattern, action, parent)) {
      const wildcard = candidate.search(/[?*]/)
      if (wildcard === -1) {
        if (allows(rules, candidate)) return true
        continue
      }
      const covered = exclusions.some((deny) => {
        if (deny === pattern || deny === candidate) return true
        // Without '?', only a deny's '*' can match a wildcard in the candidate, covering all its expansions.
        if (!deny.includes("?")) return matches(deny, candidate)
        return deny.endsWith("*") && matches(deny, candidate.slice(0, wildcard))
      })
      if (!covered) return true
    }
    return false
  }
  return (
    rules.some(
      (rule) =>
        rule.Effect === "Allow" &&
        (rule.Resource?.length ? rule.Resource : ["*"]).some((p) => possible(p, rule.NotResource)),
    ) && denies.every((rule) => !rule.NotResource?.length || rule.NotResource.some((p) => possible(p)))
  )
}

export function hasResourceCandidate(policy: ConsolePolicy | null, action: string, parent: string) {
  if (!policy || !action.startsWith("s3vectors:") || !parent.endsWith("/")) return false
  return hasCandidate(matchingRules(policy.Statement, action, true), action, parent)
}

export function hasExplicitDeny(policy: ConsolePolicy | null, action: string, resource: string) {
  if (!policy || !action.startsWith("s3vectors:")) return false
  if (action === "s3vectors:ListVectorBuckets") resource = "*"
  return policy.Statement.some(
    (s) => s.Effect === "Deny" && !s.Condition && coversAction(s, action) && coversResource(s, resource),
  )
}

export function hasVectorPermission(
  statements: ConsoleStatement[],
  action: string,
  resource: string | undefined,
  potential: boolean,
) {
  const rules = matchingRules(statements, action, potential)
  if (action === "s3vectors:ListVectorBuckets") resource = "*"
  return resource === undefined ? hasCandidate(rules, action) : allows(rules, resource)
}
