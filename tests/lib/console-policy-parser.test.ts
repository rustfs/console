import test from "node:test"
import assert from "node:assert/strict"

import { hasExplicitDeny, hasResourceCandidate } from "../../lib/vector-policy"
import { CONSOLE_SCOPES } from "../../lib/console-permissions"
import { hasConsoleActionPotential, hasConsolePermission, type ConsolePolicy } from "../../lib/console-policy-parser"

const maintainerPolicy: ConsolePolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Action: ["s3:*"],
      Resource: ["arn:aws:s3:::*"],
    },
    {
      Effect: "Deny",
      Action: ["s3:DeleteObject"],
      Resource: ["arn:aws:s3:::*"],
    },
  ],
}

test("a denied browser capability does not hide the Browser page", () => {
  assert.equal(hasConsolePermission(maintainerPolicy, CONSOLE_SCOPES.VIEW_BROWSER), true)
})

test("a denied browser capability remains unavailable", () => {
  assert.equal(hasConsolePermission(maintainerPolicy, "s3:DeleteObject", "arn:aws:s3:::test/object.txt"), false)
})

test("an explicit Browser scope deny hides the Browser page", () => {
  const policy: ConsolePolicy = {
    ...maintainerPolicy,
    Statement: [
      ...maintainerPolicy.Statement,
      {
        Effect: "Deny",
        Action: [CONSOLE_SCOPES.VIEW_BROWSER],
        Resource: ["console"],
      },
    ],
  }

  assert.equal(hasConsolePermission(policy, CONSOLE_SCOPES.VIEW_BROWSER), false)
})

test("a Console scope wildcard deny hides the Browser page", () => {
  const policy: ConsolePolicy = {
    ...maintainerPolicy,
    Statement: [
      ...maintainerPolicy.Statement,
      {
        Effect: "Deny",
        Action: ["console:*"],
        Resource: ["console"],
      },
    ],
  }

  assert.equal(hasConsolePermission(policy, CONSOLE_SCOPES.VIEW_BROWSER), false)
})

test("a global S3 wildcard deny hides the Browser page", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3:*"],
        Resource: ["*"],
      },
      {
        Effect: "Deny",
        Action: ["s3:*"],
        Resource: ["arn:aws:s3:::*"],
      },
    ],
  }

  assert.equal(hasConsolePermission(policy, CONSOLE_SCOPES.VIEW_BROWSER), false)
})

test("a bucket-scoped S3 wildcard deny does not hide the Browser page", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3:*"],
        Resource: ["arn:aws:s3:::*"],
      },
      {
        Effect: "Deny",
        Action: ["s3:*"],
        Resource: ["arn:aws:s3:::restricted/*"],
      },
    ],
  }

  assert.equal(hasConsolePermission(policy, CONSOLE_SCOPES.VIEW_BROWSER), true)
})

test("an admin wildcard deny hides the Users page", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["admin:*"],
      },
      {
        Effect: "Deny",
        Action: ["admin:*"],
      },
    ],
  }

  assert.equal(hasConsolePermission(policy, CONSOLE_SCOPES.VIEW_USERS), false)
})

test("multiple denies that cover all Users capabilities hide the page", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["admin:*"],
      },
      {
        Effect: "Deny",
        Action: ["admin:ListUsers", "admin:CreateUser", "admin:GetUser"],
      },
      {
        Effect: "Deny",
        Action: ["admin:EnableUser", "admin:DisableUser", "admin:DeleteUser"],
      },
    ],
  }

  assert.equal(hasConsolePermission(policy, CONSOLE_SCOPES.VIEW_USERS), false)
})

test("a total deny for one service does not hide a mixed-service page", () => {
  const policy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["kms:*"],
      },
      {
        Effect: "Deny",
        Action: ["admin:*"],
      },
    ],
  }

  assert.equal(hasConsolePermission(policy, CONSOLE_SCOPES.VIEW_SSE_SETTINGS), true)
})

test("CORS action aliases match across AWS uppercase and RustFS mixed-case spellings (#10673)", () => {
  const awsPolicy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3:GetBucketCORS", "s3:PutBucketCORS", "s3:DeleteBucketCORS"],
        Resource: ["arn:aws:s3:::cors-bucket"],
      },
    ],
  }
  const rustfsPolicy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3:GetBucketCors", "s3:PutBucketCors", "s3:DeleteBucketCors"],
        Resource: ["arn:aws:s3:::cors-bucket"],
      },
    ],
  }

  for (const policy of [awsPolicy, rustfsPolicy]) {
    for (const action of [
      "s3:GetBucketCors",
      "s3:GetBucketCORS",
      "s3:PutBucketCors",
      "s3:PutBucketCORS",
      "s3:DeleteBucketCors",
      "s3:DeleteBucketCORS",
    ]) {
      assert.equal(hasConsolePermission(policy, action, "arn:aws:s3:::cors-bucket"), true, action)
    }
  }
})

test("S3 Express policies imply console:S3Express without granting general-purpose browser access, and match inventory/metrics aliases", () => {
  const expressScopedPolicy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3express:CreateSession", "s3express:GetInventoryConfiguration", "s3express:PutMetricsConfiguration"],
        Resource: ["arn:aws:s3express:us-east-1:123456789012:bucket/console-bucket--use1-az1--x-s3"],
      },
    ],
  }

  // Note: bucket name contains "console", proving isConsoleResource() excludes arn:aws:s3express:
  assert.equal(hasConsolePermission(expressScopedPolicy, CONSOLE_SCOPES.VIEW_S3_EXPRESS), true)
  assert.equal(hasConsolePermission(expressScopedPolicy, CONSOLE_SCOPES.VIEW_BROWSER), false)
  assert.equal(
    hasConsolePermission(
      expressScopedPolicy,
      "s3express:GetBucketInventoryConfiguration",
      "arn:aws:s3express:us-east-1:123456789012:bucket/console-bucket--use1-az1--x-s3",
    ),
    true,
  )
  assert.equal(
    hasConsolePermission(
      expressScopedPolicy,
      "s3express:GetInventoryConfiguration",
      "arn:aws:s3express:us-east-1:123456789012:bucket/console-bucket--use1-az1--x-s3",
    ),
    true,
  )
  assert.equal(
    hasConsolePermission(
      expressScopedPolicy,
      "s3express:PutBucketMetricsConfiguration",
      "arn:aws:s3express:us-east-1:123456789012:bucket/console-bucket--use1-az1--x-s3",
    ),
    true,
  )
  assert.equal(
    hasConsolePermission(
      expressScopedPolicy,
      "s3express:GetBucketInventoryConfiguration",
      "arn:aws:s3express:us-east-1:123456789012:bucket/other--use1-az1--x-s3",
    ),
    false,
  )

  const deniedExpressPolicy: ConsolePolicy = {
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Action: ["s3express:*"],
        Resource: ["*"],
      },
      {
        Effect: "Deny",
        Action: ["s3express:*"],
        Resource: ["arn:aws:s3express:*"],
      },
    ],
  }
  assert.equal(hasConsolePermission(deniedExpressPolicy, CONSOLE_SCOPES.VIEW_S3_EXPRESS), false)
})

const parent = "arn:aws:s3vectors:us-east-1::bucket/media/index/"
const createIndex = "s3vectors:CreateIndex"

function policy(...Statement: ConsolePolicy["Statement"]): ConsolePolicy {
  return { Version: "2012-10-17", Statement }
}

function grant(...resources: string[]): ConsolePolicy["Statement"][number] {
  return { Effect: "Allow", Action: [createIndex], Resource: resources }
}

test("both Vector page checks require an independently usable operation", () => {
  const page = CONSOLE_SCOPES.VIEW_VECTORS
  for (const operation of [
    "DeleteVectors",
    "TagResource",
    "UntagResource",
    "UpdateMetadataConfiguration",
    "PutVectorBucketPolicy",
    "DeleteVectorBucketPolicy",
  ]) {
    const action = "s3vectors:" + operation
    const p = policy({ Effect: "Allow", Action: [action], Resource: ["*"] })
    assert.equal(hasConsoleActionPotential(p, page), false, operation)
    assert.equal(hasConsolePermission(p, page), false, operation)
    assert.equal(hasConsoleActionPotential(p, action, parent + "docs"), true, operation)
  }
  const admin = policy({ Effect: "Allow", Action: ["admin:*"], Resource: ["*"] })
  assert.equal(hasConsoleActionPotential(admin, page), false)
  assert.equal(hasConsoleActionPotential(policy(grant(parent + "docs")), page), true)
})

test("a deny on the only granted name removes the create button and the page", () => {
  const docs = grant(parent + "docs")
  const p = policy(docs, { ...docs, Effect: "Deny" })
  assert.equal(hasResourceCandidate(p, createIndex, parent), false)
  assert.equal(hasConsolePermission(p, CONSOLE_SCOPES.VIEW_VECTORS), false)
  assert.equal(hasResourceCandidate(policy(...p.Statement, grant(parent + "more")), createIndex, parent), true)
})

test("a candidate must be a valid name in the selected region and bucket", () => {
  for (const pattern of ["?", "ab", "-bad", "bad-", "a".repeat(64), "nested/path"])
    assert.equal(hasResourceCandidate(policy(grant(parent + pattern)), createIndex, parent), false, pattern)
  const p = policy(grant(parent.replace("media", "med??") + "docs-??"))
  assert.equal(hasResourceCandidate(p, createIndex, parent), true)
  assert.equal(hasResourceCandidate(p, createIndex, parent.replace("media", "other")), false)
  assert.equal(hasResourceCandidate(p, createIndex, parent.replace("us-east-1", "us-west-2")), false)
  assert.equal(
    hasResourceCandidate(policy(grant(parent + "*"), { ...grant(parent + "?"), Effect: "Deny" }), createIndex, parent),
    true,
  )
  assert.equal(
    hasResourceCandidate(
      policy(grant(parent + "doc-*"), { ...grant(parent + "doc-*"), Effect: "Deny" }),
      createIndex,
      parent,
    ),
    false,
  )
})

test("wildcards spanning the index path keep matching indexes discoverable", () => {
  const prefix = "arn:aws:s3vectors:us-east-1::bucket/"
  for (const path of ["media/*", "*-v1", "*docs*", "media/i*/docs-??", "media?index?docs-v1"]) {
    const p = policy(grant(prefix + path))
    assert.equal(hasConsolePermission(p, createIndex, parent + "docs-v1"), true, path)
    assert.equal(hasConsolePermission(p, CONSOLE_SCOPES.VIEW_VECTORS), true, path)
    assert.equal(hasResourceCandidate(p, createIndex, parent), true, path)
    assert.equal(hasResourceCandidate(p, createIndex, parent.replace("us-east-1", "us-west-2")), false, path)
  }
})

test("a bucket subtree grant only exposes matching indexes and respects exclusions", () => {
  const subtree = "arn:aws:s3vectors:us-east-1::bucket/media/*"
  const other = parent.replace("media", "other")
  assert.equal(hasResourceCandidate(policy(grant(subtree)), createIndex, other), false)
  const buckets = policy({ ...grant(subtree), Action: ["s3vectors:ListIndexes"] })
  assert.equal(hasConsolePermission(buckets, CONSOLE_SCOPES.VIEW_VECTORS), false)
  const denied = policy(grant(subtree), { ...grant(parent + "*"), Effect: "Deny" })
  assert.equal(hasResourceCandidate(denied, createIndex, parent), false)
  assert.equal(hasConsolePermission(denied, CONSOLE_SCOPES.VIEW_VECTORS), false)
  const exception = policy(grant("*"), { Effect: "Deny", Action: [createIndex], NotResource: [subtree] })
  assert.equal(hasResourceCandidate(exception, createIndex, parent), true)
  assert.equal(hasResourceCandidate(exception, createIndex, other), false)
})

test("a deny covering every index excludes cross-path grants but a single-character deny does not", () => {
  const prefix = "arn:aws:s3vectors:us-east-1::bucket/"
  const allow = grant(prefix + "*-v1")
  const deny = { ...grant(prefix + "*/index/*"), Effect: "Deny" } as const
  assert.equal(hasConsolePermission(policy(allow, deny), CONSOLE_SCOPES.VIEW_VECTORS), false)
  const partial = policy(allow, { ...deny, Resource: [parent + "?-v1"] })
  assert.equal(hasResourceCandidate(partial, createIndex, parent), true)
  assert.equal(hasConsolePermission(partial, createIndex, parent + "a-v1"), false)
  assert.equal(hasConsolePermission(partial, createIndex, parent + "docs-v1"), true)
})

test("NotResource exceptions and conditional denies preserve eligible creation targets", () => {
  const docs = parent + "docs"
  const p = policy(grant("*"), { Effect: "Deny", Action: ["*"], NotResource: [docs] })
  assert.equal(hasResourceCandidate(p, createIndex, parent), true)
  assert.equal(hasResourceCandidate(p, createIndex, parent.replace("media", "other")), false)
  assert.equal(hasExplicitDeny(p, createIndex, docs), false)
  assert.equal(hasExplicitDeny(p, createIndex, parent + "more"), true)
  const conditional = policy(grant(docs), {
    ...grant(docs),
    Effect: "Deny",
    Condition: { StringEquals: { "aws:ResourceTag/team": "docs" } },
  })
  assert.equal(hasExplicitDeny(conditional, createIndex, docs), false)
  assert.equal(hasResourceCandidate(conditional, createIndex, parent), true)
  assert.equal(hasExplicitDeny(null, createIndex, docs), false)
})

test("a Vector statement with neither Resource nor NotResource cannot cover a resource", () => {
  const empty = policy(grant())
  assert.equal(hasConsolePermission(empty, createIndex, parent + "docs"), false)
  assert.equal(hasConsoleActionPotential(empty, CONSOLE_SCOPES.VIEW_VECTORS), false)
  assert.equal(hasExplicitDeny(policy({ ...grant(), Effect: "Deny" }), createIndex, parent + "docs"), false)
})

test("a nonempty NotResource still applies when Resource is serialized as an empty array", () => {
  const p = policy({ ...grant(), NotResource: [parent + "private-*"] })
  assert.equal(hasResourceCandidate(p, createIndex, parent), true)
  assert.equal(hasConsoleActionPotential(p, createIndex, parent + "docs"), true)
  assert.equal(hasConsoleActionPotential(p, createIndex, parent + "private-docs"), false)
  const excluded = policy({ ...grant(), NotResource: [parent + "*"] })
  assert.equal(hasResourceCandidate(excluded, createIndex, parent), false)
  assert.equal(hasResourceCandidate(excluded, createIndex, parent.replace("media", "other")), true)
})

test("Vector page candidates require an ARN matching the operation and legal resource names", () => {
  const bucket = "arn:aws:s3vectors:us-east-1::bucket/media"
  for (const [action, resource, expected] of [
    ["CreateIndex", parent + "?", false],
    ["GetIndex", bucket, false],
    ["ListIndexes", parent + "docs", false],
    ["GetVectorBucket", parent + "*", false],
    ["GetIndex", parent.replace("media", "me") + "*", false],
    ["GetIndex", parent + "docs.??", true],
    ["GetIndex", bucket.replace("media", "*"), true],
    ["ListTagsForResource", bucket, true],
    ["ListTagsForResource", parent + "docs", true],
  ] as const) {
    const p = policy({ Effect: "Allow", Action: ["s3vectors:" + action], Resource: [resource] })
    assert.equal(hasConsolePermission(p, CONSOLE_SCOPES.VIEW_VECTORS), expected, action + " " + resource)
  }
})
