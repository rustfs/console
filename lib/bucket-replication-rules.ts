interface Rule {
  ID?: string
  Destination?: { Bucket?: string }
}

export interface TargetChoice {
  arn: string
  ruleId?: string
  endpoint?: string
  targetbucket?: string
}

// Match the reconciler's id and deployment ARN together. The prefix alone is not reserved.
export function isSiteReplicationRule(rule: Rule): boolean {
  const peer = rule.Destination?.Bucket?.match(/^arn:(?:rustfs|minio):replication:[^:]*:([^:]+):[^:]*$/)?.[1]
  return Boolean(peer && rule.ID === `site-repl-${peer}`)
}

// Callers with only GetReplicationConfiguration may still reuse a destination
// already referenced by an operator rule, without fetching remote credentials.
export function replicationTargetChoices(
  rules: Rule[],
  targets: { arn?: string; endpoint?: string; targetbucket?: string }[],
): TargetChoice[] {
  const choices = new Map<string, TargetChoice>()
  const managed = new Set(rules.filter(isSiteReplicationRule).map((rule) => rule.Destination?.Bucket))
  const eligible = (arn?: string): arn is string =>
    Boolean(arn && /^arn:(?:rustfs|minio):replication:[^:]*:[^:]+:[^:]+$/.test(arn) && !managed.has(arn))
  for (const { arn, endpoint, targetbucket } of targets) {
    if (eligible(arn)) choices.set(arn, { arn, endpoint, targetbucket })
  }
  for (const rule of rules) {
    const arn = rule.Destination?.Bucket
    if (eligible(arn) && !choices.has(arn)) choices.set(arn, { arn, ruleId: rule.ID })
  }
  return Array.from(choices.values())
}

export function replicationFilter(prefix: string, fields: { key: string; value: string }[]) {
  const tags = fields.filter(({ key }) => key !== "").map(({ key, value }) => ({ Key: key, Value: value }))
  if (tags.length > 1 || (prefix && tags.length)) {
    return { And: { ...(prefix ? { Prefix: prefix } : {}), Tags: tags } }
  }
  if (tags.length) return { Tag: tags[0] }
  return prefix ? { Prefix: prefix } : undefined
}

// Detect edits to the selected rule before replacing the full configuration.
// JSON equality by itself would be insufficient for a duplicated id.
export function unchangedRuleIndex<T extends Rule>(rules: T[], selected: T): number {
  const matches = rules.filter((rule) =>
    selected.ID ? rule.ID === selected.ID : JSON.stringify(rule) === JSON.stringify(selected),
  )
  if (matches.length !== 1 || JSON.stringify(matches[0]) !== JSON.stringify(selected)) return -1
  return rules.indexOf(matches[0])
}

// Runtime discovery requires admin:ServerInfo. A denial from that endpoint
// says nothing about S3 rule or remote target rights. Other discovery failures
// (including invalid credentials and unknown versions) stay fail-closed.
export function replicationDiscoveryDenied(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("status" in error) || error.status !== 403) return false
  return "code" in error && (error.code === "AccessDenied" || error.code === "AdminAccessDenied")
}
