import test from "node:test"
import assert from "node:assert/strict"

import { CONSOLE_SCOPES } from "../../lib/console-permissions"
import { hasConsolePermission, type ConsolePolicy } from "../../lib/console-policy-parser"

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
