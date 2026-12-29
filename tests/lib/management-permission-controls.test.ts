import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync } from "node:fs"
import * as React from "react"
import { createRoot } from "react-dom/client"
import { Window, type HTMLInputElement as TestInputElement } from "happy-dom"
import ts from "typescript"
import { createByteFormatter } from "../../lib/storage-units"
import type { GroupEditor } from "../../lib/admin-client"
import { IamImportLookup, type IamImportPreview } from "../../lib/admin-iam-archive"
import { KmsRestoreUnconfirmed } from "../../lib/admin-kms-backup"
import { groupMemberOperation } from "../../lib/admin-directory"
import { TierChangeError, tierWriteUnconfirmed } from "../../lib/admin-tier-changes"

type Context = { bucket?: string; objectKey?: string; keyId?: string }
type Check = { action: string; context?: Context }
type Props = {
  children?: React.ReactNode
  open?: boolean
  disabled?: boolean
  type?: "button" | "submit" | "reset"
  onClick?: () => void
  [key: string]: unknown
}
const mocksKey = Symbol.for("management-permission-controls")

function moduleUrl(path: string): string {
  const base = new URL(`../../${path}`, import.meta.url)
  const source = ts.transpileModule(readFileSync(base, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const rewritten = source
    .replace('import Link from "next/link";', "const Link = () => null;")
    .replace('import Image from "next/image";', "const Image = () => null;")
    .replace(/import\s+\{([^}]+)\}\s+from "([^"]+)"/g, (match, bindings: string, specifier: string) => {
      let url: string
      if (specifier === "@/hooks/use-iam-actions") {
        url = moduleUrl("hooks/use-iam-actions.ts")
      } else if (specifier === "@/components/iam-actions-error") {
        url = moduleUrl("components/iam-actions-error.tsx")
      } else if (
        specifier.startsWith("@/components/") ||
        (specifier.startsWith("@/hooks/") &&
          specifier !== "@/hooks/use-iam-batch" &&
          specifier !== "@/hooks/use-directory-options") ||
        specifier === "react-i18next" ||
        specifier === "@/contexts/storage-unit-context" ||
        specifier === "@/contexts/api-context" ||
        specifier === "@/lib/feedback/message" ||
        specifier === "@/lib/feedback/dialog" ||
        (specifier.startsWith(".") && specifier !== "./permission-context" && specifier !== "./use-resource")
      ) {
        const names = bindings
          .split(",")
          .map((name) => name.trim().split(/\s+as\s+/)[0])
          .filter(Boolean)
        const exports = names
          .map(
            (name) =>
              `export function ${name}(...args) { return globalThis[Symbol.for("management-permission-controls")].invoke(${JSON.stringify(specifier)}, ${JSON.stringify(name)}, ...args) }`,
          )
          .join("\n")
        url = `data:text/javascript,${encodeURIComponent(exports)}`
      } else if (specifier.startsWith("@/")) {
        const stem = new URL(`../../${specifier.slice(2)}`, import.meta.url)
        url = [".ts", ".tsx", ".js"]
          .map((extension) => `${stem.href}${extension}`)
          .find((value) => existsSync(new URL(value)))!
      } else if (specifier.startsWith(".")) {
        url = new URL(`${specifier}.ts`, base).href
      } else {
        url = import.meta.resolve(specifier)
      }
      return match.replace(`"${specifier}"`, `"${url}"`)
    })
    .replace(/from "(react(?:\/jsx-runtime)?)"/g, (_, specifier) => `from "${import.meta.resolve(specifier)}"`)
  return `data:text/javascript,${encodeURIComponent(rewritten)}`
}

const { UserGroupNewForm } = await import(moduleUrl("components/user-group/new-form.tsx"))
const { UserGroupEditForm } = await import(moduleUrl("components/user-group/edit-form.tsx"))
const { UserGroupMembers } = await import(moduleUrl("components/user-group/members.tsx"))
const { UserGroupPolicies } = await import(moduleUrl("components/user-group/policies.tsx"))
const { UserGroupSetPoliciesMultiple } = await import(moduleUrl("components/user-group/set-policies-multiple.tsx"))
const { IamBatchStatus } = await import(moduleUrl("components/iam-batch-status.tsx"))
const { TiersChangeKey } = await import(moduleUrl("components/tiers/change-key.tsx"))
const { TableDialog } = await import(moduleUrl("components/table-catalog/table-dialog.tsx"))
const { NamespaceDialog } = await import(moduleUrl("components/table-catalog/namespace-dialog.tsx"))
const { UserEditForm } = await import(moduleUrl("components/user/edit-form.tsx"))
const { UserDetails } = await import(moduleUrl("components/user/details.tsx"))
const { UserNewForm } = await import(moduleUrl("components/user/new-form.tsx"))
const { MfaSetupDialog } = await import(moduleUrl("components/account/mfa-setup-dialog.tsx"))
const { default: AccountSecurityPage } = await import(moduleUrl("app/(dashboard)/account/security/page.tsx"))
const { default: SsePage } = await import(moduleUrl("app/(dashboard)/sse/page.tsx"))
const { TableCommitDialog } = await import(moduleUrl("components/table-catalog/table-commit-dialog.tsx"))
const { ViewDialog } = await import(moduleUrl("components/table-catalog/view-dialog.tsx"))
const { RekeyCard } = await import(moduleUrl("components/sse/rekey-card.tsx"))
const { default: PoliciesPage } = await import(moduleUrl("app/(dashboard)/policies/page.tsx"))
const { default: UsersPage } = await import(moduleUrl("app/(dashboard)/users/page.tsx"))
const { KmsLocalBackupRestoreCard } = await import(moduleUrl("components/sse/local-backup-restore-card.tsx"))
const { KmsArchiveBackupRestoreCard } = await import(moduleUrl("components/sse/archive-backup-restore-card.tsx"))
const { KeyImpactReport } = await import(moduleUrl("components/sse/key-impact-report.tsx"))
const { default: UserGroupsPage } = await import(moduleUrl("app/(dashboard)/user-groups/page.tsx"))
const { default: ImportExportPage } = await import(moduleUrl("app/(dashboard)/import-export/page.tsx"))

async function mount(
  t: TestContext,
  component: React.ComponentType<Record<string, unknown>>,
  props: Record<string, unknown>,
  options: {
    allowed?: (action: string, context?: Context) => boolean
    freshAllowed?: (action: string, context?: Context) => boolean | Promise<boolean>
    capabilityState?: (capability: string, context?: Context) => "allowed" | "denied" | "unknown" | "pending"
    rekeyState?: "idle" | "running"
    importWait?: Promise<unknown>
    previewIamConfig?: (file: File) => Promise<IamImportPreview>
    canCapability?: (capability: string) => boolean
    iamMethods?: string[]
    iamFeatures?: string[]
    account?: { password: boolean; mfa: boolean; enrollment: boolean; loadError?: string }
    getIamActions?: () => Promise<((method: string) => boolean) & { hasFeature?: (feature: string) => boolean }>
    groupCreationError?: Error
    groupEditor?: GroupEditor
    groupPolicyMode?: "legacy" | "conditional"
    groupPolicyError?: Error
    groupOperationError?: number
    groupOperationConflict?: boolean
    groupDelete?: { etag?: string; unavailable?: boolean; populated?: boolean }
    policyPage?: "loading" | "failed"
    conditionalUser?: boolean
    userStatus?: "enabled" | "disabled"
    conditionalAccess?: "ready" | "policies-only" | "unavailable" | "lose-on-refresh"
    createUserV5?: boolean
    initialAccess?: boolean
    userDiscoveryError?: Error
    revokeSessions?: boolean
    loseResetOnRefresh?: boolean
    userWriteError?: Error
    mfaView?: "legacy" | "reset" | "read"
    translations?: Record<string, string>
    firstGroupReadError?: Error
    kmsStatusError?: Error
    kmsStatus?: Record<string, unknown>
    kmsDetailedStatus?: Record<string, unknown>
    kmsKeyList?: Record<string, unknown>
    kmsBackupCapabilities?:
      | Record<string, boolean>
      | Error
      | Promise<Record<string, boolean>>
      | (() => Record<string, boolean> | Error | Promise<Record<string, boolean>>)
    kmsBackupStatus?:
      | Record<string, unknown>
      | Error
      | Promise<Record<string, unknown>>
      | (() => Record<string, unknown> | Error | Promise<Record<string, unknown>>)
    kmsBackupCreate?:
      | Record<string, unknown>
      | Promise<Record<string, unknown>>
      | (() => Record<string, unknown> | Promise<Record<string, unknown>>)
    kmsDryRunError?: Error
    kmsRestoreDryRun?: Record<string, unknown> | Promise<Record<string, unknown>>
    kmsRestoreValidation?: Record<string, unknown> | Promise<Record<string, unknown>>
    kmsRestoreResult?: Record<string, unknown> | Promise<Record<string, unknown>>
    kmsRestoreOperation?: Record<string, unknown> | Promise<Record<string, unknown>>
    kmsRestoreLookupError?: Error
    kmsRestoreAbort?: Record<string, unknown> | Promise<Record<string, unknown>>
    kmsKeyDetail?:
      | Record<string, unknown>
      | ((keyId: string, options?: { impact?: boolean }) => Record<string, unknown> | Promise<Record<string, unknown>>)
    kmsBackupError?: Error
    kmsValidationError?: Error
    kmsRestoreError?: Error
    kmsAbortError?: Error
    kmsMetadataError?: Error
    kmsMetadataResult?: Record<string, unknown> | Promise<Record<string, unknown>>
    kmsReloadError?: Error
    kmsReloadResult?: Record<string, unknown>
    prepareKeyAction?: ReturnType<typeof import("../../hooks/use-sse").useSSE>["prepareKeyAction"]
    hasFetchedPolicy?: boolean
  } = {},
) {
  const browser = new Window()
  const globals = { window: browser, document: browser.document, IS_REACT_ACT_ENVIRONMENT: true }
  const descriptors = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value })
  const requests: { method: string; args: unknown[] }[] = []
  const checks: Check[] = []
  const reads: string[] = []
  const inputs = new Map<string, (event: { target: { value: string } }) => void>()
  let confirmGroupDelete: (() => Promise<void>) | undefined
  let alertDialogClose: ((open: boolean) => void) | undefined
  let selectUploadFile: ((file: File | null) => void) | undefined
  let selectMembers: ((members: string[]) => void) | undefined
  const errors: string[] = []
  let translate = (value: string) => options.translations?.[value] ?? value
  const warnings: string[] = []
  const feedback = {
    success: () => {},
    warning: (value: string) => warnings.push(value),
    error: (value: string) => errors.push(value),
  }
  const permissions = {
    userInfo: options.mfaView ? { account_name: "operator" } : undefined,
    loadAction: async () => {},
    hasFetchedPolicy: options.hasFetchedPolicy ?? true,
    mayCapability: () => false,
    canCapability: (capability: string) => options.canCapability?.(capability) ?? true,
    capabilityState: (capability: string, context?: Context) =>
      options.capabilityState?.(capability, context) ??
      (capability === "kms.describe" && !(options.allowed?.("kms:DescribeKey", context) ?? true)
        ? "denied"
        : "allowed"),
    canAction: (action: string, context?: Context) => options.allowed?.(action, context) ?? true,
    checkAction: async (action: string, context?: Context) => {
      checks.push({ action, context })
      return options.freshAllowed?.(action, context) ?? true
    },
  }
  const api = {
    getIamActions:
      options.getIamActions ??
      (async () =>
        Object.assign((method: string) => options.iamMethods?.includes(method) ?? true, {
          hasFeature: (feature: string) => options.iamFeatures?.includes(feature) ?? false,
        })),
    isLoading: false,
    previewIamConfig:
      options.previewIamConfig ??
      (async (...args: unknown[]) => {
        requests.push({ method: "previewIamConfig", args })
        await options.importWait
        return { name: "operations/preview", counts: { applied: 0, skipped: 0, failed: 0, unconfirmed: 0 } }
      }),
    exportIamConfig: async (...args: unknown[]) => {
      requests.push({ method: "exportIamConfig", args })
    },
    getRekeyStatus: async () => {
      reads.push("rekey")
      return { state: options.rekeyState ?? "idle", scanned: 0, updated: 0 }
    },
    startRekey: async (...args: unknown[]) => {
      requests.push({ method: "startRekey", args })
      return { state: "completed" }
    },
    cancelRekey: async (...args: unknown[]) => {
      requests.push({ method: "cancelRekey", args })
      return { state: "cancelled" }
    },
    loadTable: async () => ({
      metadata: { "table-uuid": "fixture-uuid" },
      metadataLocation: "s3://warehouse/metadata/v1.json",
    }),
    commitTable: async (...args: unknown[]) => {
      requests.push({ method: "commitTable", args })
      return {}
    },
    createView: async (...args: unknown[]) => {
      requests.push({ method: "createView", args })
      return {}
    },
    getKMSStatus: async () => {
      reads.push("status")
      if (options.kmsStatusError) throw options.kmsStatusError
      return (
        options.kmsStatus ?? {
          status: "Running",
          backend_type: "Local",
          healthy: true,
          service_etag: '"' + "a".repeat(64) + '"',
          config_summary: {
            backend_type: "Local",
            default_key_id: "default-key",
            backend_summary: { key_dir: "/fixture/keys", file_permissions: 384 },
          },
        }
      )
    },
    getDetailedStatus: async () =>
      options.kmsDetailedStatus ?? {
        backend_type: "Local",
        capabilities: { schedule_deletion: true, physical_delete: true },
      },
    getKeyList: async () => {
      reads.push("keys")
      return options.kmsKeyList ?? { keys: [{ key_id: "key-1", state: "Enabled" }] }
    },
    prepareKeyAction:
      options.prepareKeyAction ??
      (async (action: string, key: { key_id: string }) => async () => {
        const method =
          action === "scheduleDelete" ? "deleteKey" : action === "cancelDeletion" ? "cancelKeyDeletion" : action + "Key"
        requests.push({ method, args: [key.key_id] })
        return { state: "SUCCEEDED" as const }
      }),
    reloadKMS: async (...args: unknown[]) => {
      requests.push({ method: "reloadKMS", args })
      if (options.kmsReloadError) throw options.kmsReloadError
      return options.kmsReloadResult ?? { success: true }
    },
    getKeyDetails: async (keyId: string, detailOptions?: { impact?: boolean }) => {
      requests.push({ method: "getKeyDetails", args: [keyId, detailOptions] })
      const fallback = {
        key_metadata: {
          key_id: keyId,
          key_state: "Enabled",
          description: "fixture key",
          tags: { name: "key-1", owner: "ops" },
        },
        etag: "etag-1",
        ...(detailOptions?.impact
          ? {
              impact: {
                key_id: keyId,
                completeness: "exact",
                coverage: { scanned: ["bucket-default-encryption"], not_scanned: ["object-envelopes"] },
                references: [],
              },
            }
          : {}),
      }
      if (typeof options.kmsKeyDetail === "function") return options.kmsKeyDetail(keyId, detailOptions)
      return options.kmsKeyDetail ?? fallback
    },
    updateKeyDescription: async (...args: unknown[]) => {
      requests.push({ method: "updateKeyDescription", args })
      if (options.kmsMetadataError) throw options.kmsMetadataError
      return await (options.kmsMetadataResult ?? { success: true })
    },
    addKeyTags: async (...args: unknown[]) => {
      requests.push({ method: "addKeyTags", args })
      if (options.kmsMetadataError) throw options.kmsMetadataError
      return await (options.kmsMetadataResult ?? { success: true })
    },
    removeKeyTags: async (...args: unknown[]) => {
      requests.push({ method: "removeKeyTags", args })
      if (options.kmsMetadataError) throw options.kmsMetadataError
      return await (options.kmsMetadataResult ?? { success: true })
    },
    getKmsLocalBackupCapabilities: async () => {
      const configured =
        typeof options.kmsBackupCapabilities === "function"
          ? await options.kmsBackupCapabilities()
          : await options.kmsBackupCapabilities
      if (configured instanceof Error) throw configured
      return (
        configured ?? {
          status: true,
          backup: true,
          validateRestore: true,
          restore: true,
          abortRestore: true,
        }
      )
    },
    getKmsLocalBackupStatus: async () => {
      requests.push({ method: "getKmsLocalBackupStatus", args: [] })
      const configuredStatus =
        typeof options.kmsBackupStatus === "function" ? await options.kmsBackupStatus() : await options.kmsBackupStatus
      if (configuredStatus instanceof Error) throw configuredStatus
      return (
        configuredStatus ?? {
          service_status: "Running",
          backend: "local",
          responsibility: "full-material",
          export_supported: true,
          deployment_identity: "deployment-a",
          backup_root: "/backup",
          backup_kek_configured: true,
          backup_kek_id: "kek-1",
          backup_kek_version: 1,
          target_key_dir: "/keys",
          unavailable_reason: null,
        }
      )
    },
    createKmsLocalBackup: async (...args: unknown[]) => {
      requests.push({ method: "createKmsLocalBackup", args })
      if (options.kmsBackupError) throw options.kmsBackupError
      return await (options.kmsBackupCreate ?? {
        backup_id: "backup-1",
        snapshot_generation: 42,
        deployment_identity: "deployment-a",
        artifact_count: 3,
        manifest_digest: "abc123",
        backup_kek_id: "kek-1",
        backup_kek_version: 1,
        sanitized_config_included: true,
      })
    },
    dryRunKmsLocalRestore: async (...args: unknown[]) => {
      requests.push({ method: "dryRunKmsLocalRestore", args })
      if (options.kmsDryRunError) throw options.kmsDryRunError
      return (
        options.kmsRestoreDryRun ?? {
          plan_id: "a".repeat(64),
          report: {
            backup_id: "backup-1",
            target_deployment_identity: "deployment-a",
            blockers: [],
            conflicts: [],
            external_mismatches: [],
          },
          config_comparison: {
            bundle: {
              format_version: 1,
              backend: "local",
              default_key_id: "key-1",
              allow_insecure_dev_defaults: false,
              timeout_secs: 30,
              retry_attempts: 3,
              enable_cache: true,
              backend_reference: {},
            },
            current: {
              format_version: 1,
              backend: "local",
              default_key_id: "key-1",
              allow_insecure_dev_defaults: false,
              timeout_secs: 30,
              retry_attempts: 3,
              enable_cache: true,
              backend_reference: {},
            },
            identical: true,
          },
        }
      )
    },
    restoreLocalKms: async (...args: unknown[]) => {
      requests.push({ method: "restoreLocalKms", args })
      if (options.kmsRestoreError) throw options.kmsRestoreError
      return (
        options.kmsRestoreResult ?? {
          backup_id: "backup-1",
          snapshot_generation: 42,
          restored_key_ids: ["key-1"],
          salt_restored: true,
          resumed: false,
        }
      )
    },
    abortKmsLocalRestore: async (...args: unknown[]) => {
      requests.push({ method: "abortKmsLocalRestore", args })
      if (options.kmsAbortError) throw options.kmsAbortError
      return await (options.kmsRestoreAbort ?? { target_key_dir: "/keys", aborted: true })
    },
    getKmsBackupCapabilities: async () => {
      const configured =
        typeof options.kmsBackupCapabilities === "function"
          ? await options.kmsBackupCapabilities()
          : await options.kmsBackupCapabilities
      if (configured instanceof Error) throw configured
      return (
        configured ?? {
          status: true,
          backup: true,
          validateRestore: true,
          restore: true,
          abortRestore: true,
        }
      )
    },
    getKmsBackupStatus: async () => {
      requests.push({ method: "getKmsBackupStatus", args: [] })
      const configuredStatus =
        typeof options.kmsBackupStatus === "function" ? await options.kmsBackupStatus() : await options.kmsBackupStatus
      if (configuredStatus instanceof Error) throw configuredStatus
      return configuredStatus ?? { state: "READY" }
    },
    createKmsBackup: async (...args: unknown[]) => {
      requests.push({ method: "createKmsBackup", args })
      if (options.kmsBackupError) throw options.kmsBackupError
      const configured =
        typeof options.kmsBackupCreate === "function" ? options.kmsBackupCreate() : options.kmsBackupCreate
      return await (configured ?? {
        backup_id: "backup-1",
        snapshot_generation: "42",
        deployment_identity: "deployment-a",
        artifact_count: 3,
        manifest_digest: "a".repeat(64),
        operation: "operations/create-kms-backup-550e8400-e29b-41d4-a716-446655440000",
        artifact: {
          name: "artifacts/kms-backup-550e8400-e29b-41d4-a716-446655440000",
          size_bytes: 512,
          sha256: "b".repeat(64),
          expire_time: "2099-01-01T00:00:00Z",
        },
        archive: new Blob([new Uint8Array([1, 2, 3])], { type: "application/zip" }),
      })
    },
    validateKmsRestore: async (...args: unknown[]) => {
      requests.push({ method: "validateKmsRestore", args })
      if (options.kmsValidationError) throw options.kmsValidationError
      return await (options.kmsRestoreValidation ?? {
        valid: true,
        upload: "uploads/kms-restore-550e8400-e29b-41d4-a716-446655440000",
        plan_id: "c".repeat(64),
        expire_time: "2099-01-01T00:00:00Z",
        backup_id: "backup-1",
        observed_generation: "42",
        conflict_policy: "RESTORE_INTO_EMPTY_TARGET",
        issues: [],
      })
    },
    restoreKms: async (...args: unknown[]) => {
      requests.push({ method: "restoreKms", args })
      if (options.kmsRestoreError) throw options.kmsRestoreError
      return await (options.kmsRestoreResult ?? {
        restore_id: "550e8400-e29b-41d4-a716-446655440000",
        operation: "operations/create-kms-restore-550e8400-e29b-41d4-a716-446655440000",
        state: "SUCCEEDED",
        progress_state: "COMPLETED",
        etag: '"' + "a".repeat(64) + '"',
      })
    },
    getKmsRestoreOperation: async (...args: unknown[]) => {
      requests.push({ method: "getKmsRestoreOperation", args })
      if (options.kmsRestoreLookupError) throw options.kmsRestoreLookupError
      return await (options.kmsRestoreOperation ?? {
        restore_id: "550e8400-e29b-41d4-a716-446655440000",
        operation: "operations/create-kms-restore-550e8400-e29b-41d4-a716-446655440000",
        state: "PARTIAL",
        progress_state: "INCOMPLETE",
        etag: '"' + "a".repeat(64) + '"',
      })
    },
    abortKmsRestore: async (...args: unknown[]) => {
      requests.push({ method: "abortKmsRestore", args })
      if (options.kmsAbortError) throw options.kmsAbortError
      return await (options.kmsRestoreAbort ?? {
        restore_id: "550e8400-e29b-41d4-a716-446655440000",
        target_key_dir: "/keys",
        state: "CANCELED",
        etag: '"' + "b".repeat(64) + '"',
        aborted: true,
      })
    },
    getUserCreator: async () => {
      if (options.userDiscoveryError) throw options.userDiscoveryError
      if (!options.createUserV5) return undefined
      return {
        initialAccess: options.initialAccess,
        create: async (name: string, _secret: string, access?: unknown) => {
          requests.push({ method: "CreateUser", args: access ? [name, access] : [name] })
          if (options.userWriteError) throw options.userWriteError
        },
      }
    },
    createUser: async ({ accessKey, status }: { accessKey: string; status: string }) => {
      requests.push({ method: "add-user", args: [accessKey, status] })
    },
    getUserForView: async (name: string, _signal: AbortSignal, forReset: boolean) => {
      if (options.mfaView === "legacy") return undefined
      const hidden = { state: "PERMISSION_DENIED" }
      return {
        status: "enabled",
        policies: hidden,
        groups: hidden,
        keyCount: hidden,
        mfa: { state: "AVAILABLE", value: { enabled: true } },
        resetMfa:
          options.mfaView === "reset" && forReset
            ? async (reason: string) => {
                requests.push({ method: "ResetUserMfa", args: [name, reason] })
                if (options.userWriteError) throw options.userWriteError
              }
            : undefined,
      }
    },
    getUserMfa: async (name: string) => ({ enabled: true, access_key: name }),
    listAllUserServiceAccounts: async () => ({ accounts: [] }),
    resetUserMfa: async (name: string) => {
      requests.push({ method: "legacyReset", args: [name] })
    },
    getUser: async (name: string) => ({
      accessKey: name,
      memberOf: [],
      policyName: "",
      status: "enabled",
    }),
    getUserForEdit: async (name: string, pinned: boolean) => {
      reads.push(name + ":" + pinned)
      if (!options.conditionalUser) return undefined
      if (options.conditionalAccess === "policies-only" && pinned && !requests.length) {
        throw new Error("Editing capabilities must not reload the user")
      }
      return {
        user: { status: options.userStatus ?? "enabled", policies: [], memberOf: [] },
        editor: {
          canToggle: true,
          access:
            !options.conditionalAccess || (pinned && options.conditionalAccess === "lose-on-refresh")
              ? undefined
              : {
                  policiesOnly: options.conditionalAccess === "policies-only",
                  save:
                    options.conditionalAccess === "unavailable"
                      ? undefined
                      : async (change: unknown) => {
                          requests.push({ method: "SetUserAccess", args: [name, change] })
                          if (options.userWriteError) throw options.userWriteError
                        },
                },
          resetSecret:
            options.revokeSessions === undefined || (pinned && options.loseResetOnRefresh)
              ? undefined
              : async () => {
                  requests.push({ method: "resetSecret", args: [name] })
                  if (options.userWriteError) throw options.userWriteError
                  return options.revokeSessions
                },
          async toggleStatus() {
            requests.push({ method: "toggleStatus", args: [name] })
            if (options.userWriteError) throw options.userWriteError
          },
        },
      }
    },
    changeUserStatus: async (...args: unknown[]) => {
      requests.push({ method: "changeUserStatus", args })
    },
    listGroup: async () => (options.initialAccess ? ["operators"] : []),
    getGroupForEdit: async (name: string, pinned: boolean) => {
      reads.push(`${name}:${pinned}`)
      if (options.firstGroupReadError) {
        if (reads.length === 1) throw options.firstGroupReadError
        if (pinned) throw new Error("Group editing is unavailable")
        return undefined
      }
      return { group: { name, status: "disabled", members: ["alice"] }, editor: options.groupEditor }
    },
    updateGroupStatus: async (...args: unknown[]) => {
      requests.push({ method: "updateGroupStatus", args })
    },
    listPolicies: async () => (options.initialAccess ? { reader: {} } : {}),
    prepareIamBatch: async (method: string, items: unknown[]) =>
      options.groupPolicyMode === "legacy"
        ? undefined
        : async () => {
            requests.push({ method, args: items })
            return {
              name: "operations/group-policy",
              check: async () => {
                requests.push({ method: "GetOperation", args: ["operations/group-policy"] })
                if (options.groupOperationConflict)
                  return { done: true, unconfirmed: false, failedIndices: [1], conflictIndices: [1] }
                throw Object.assign(new Error("Operation unavailable"), { status: options.groupOperationError })
              },
            }
          },
    preparePolicyReplacement: async (input: { etag: string }) => {
      if (options.groupPolicyMode === "legacy") return undefined
      if (!input.etag) throw new Error("Missing binding revision")
      return async () => {
        requests.push({ method: "ReplacePolicyBindings", args: [input] })
        if (options.groupPolicyError) throw options.groupPolicyError
      }
    },
    prepareGroupDeletion: async (name: string, _signal: AbortSignal, listed?: { etag: string }) => {
      if (options.groupDelete?.unavailable) return undefined
      return {
        empty: undefined,
        async remove() {
          requests.push({ method: "DeleteGroup", args: [name, listed?.etag] })
          if (options.groupDelete?.populated)
            throw Object.assign(new Error(), { status: 412, reason: "GROUP_NOT_EMPTY" })
        },
      }
    },
    prepareGroupCreation: async () => ({
      createOnly: true,
      submit: async (...args: unknown[]) => {
        requests.push({ method: "createGroup", args })
        if (options.groupCreationError) throw options.groupCreationError
      },
    }),
    updateGroupMembers: async (...args: unknown[]) => {
      requests.push({ method: "updateGroupMembers", args })
    },
    setUserOrGroupPolicy: async (...args: unknown[]) => {
      requests.push({ method: "setUserOrGroupPolicy", args })
      if (options.groupPolicyError) throw options.groupPolicyError
    },
    createTable: async (...args: unknown[]) => {
      requests.push({ method: "createTable", args })
    },
    createNamespace: async (...args: unknown[]) => {
      requests.push({ method: "createNamespace", args })
    },
    getNamespace: async () => ({ properties: {} }),
    updateNamespaceProperties: async (...args: unknown[]) => {
      requests.push({ method: "updateNamespaceProperties", args })
    },
  }
  let activeApi = api
  const passthrough = ({ children }: Props) => React.createElement("div", null, children)
  const mocks = {
    invoke(specifier: string, name: string, ...args: unknown[]) {
      if (name === "usePermissions") return permissions
      if (name === "useAdmin") return activeApi
      if (component === UsersPage) {
        if (name === "useResource") return {}
        if (name === "useDialog") return {}
        if (name === "useDirectoryPage")
          return { server: true, rows: [{ accessKey: "alice", status: "enabled" }], refresh: () => {} }
        if (name === "useDataTable")
          return {
            table: { ...(args[0] as Props), resetRowSelection: () => {} },
            selectedRows: [{ accessKey: "alice", etag: "listed", remove: assert.fail }],
            selectedRowIds: ["alice"],
          }
        if (name === "DataTable") {
          const tableProps = args[0] as Props
          const { data, columns } = tableProps.table as {
            data: unknown[]
            columns: { id?: string; cell: (cell: { row: { original: unknown } }) => React.ReactNode }[]
          }
          return React.createElement(
            "div",
            null,
            tableProps.toolbar as React.ReactNode,
            columns.find((column) => column.id === "actions")!.cell({ row: { original: data[0] } }),
          )
        }
      }
      if (name === "Spinner") return null
      if (name === "useAccountProfile" && options.account) {
        const { password, mfa, enrollment, loadError } = options.account
        return {
          info: {
            mutable: { password },
            mfa: { enabled: mfa, enrollment_available: enrollment },
          },
          loadError,
          loading: false,
        }
      }
      if (name === "useAccount")
        return {
          enrollMfa: async () => {
            requests.push({ method: "enroll", args: [] })
            throw new Error("Enrollment unavailable")
          },
        }
      if (name === "useActionChecks") return
      if (name === "useMessage") return feedback
      if (name === "useFormatBytes") return createByteFormatter(undefined, "en-US")
      if (name === "useTranslation") return { t: translate }
      if (
        ["useGroups", "useTiers", "useTableCatalog", "useUsers", "usePolicies", "useSSE", "useImportExport"].includes(
          name,
        )
      )
        return activeApi
      const value = (args[0] ?? {}) as Props
      if (name === "CommandItem" && options.initialAccess)
        return React.createElement(
          "button",
          { type: "button", onClick: value.onSelect as () => void },
          value.value as string,
        )
      if (name === "Button" || name === "AlertDialogAction") {
        return React.createElement(
          "button",
          {
            type: value.type ?? "button",
            disabled: value.disabled,
            onClick: value.onClick,
            "aria-label": typeof value["aria-label"] === "string" ? value["aria-label"] : undefined,
          },
          value.children,
        )
      }
      if (name === "AlertDialogCancel") {
        return React.createElement(
          "button",
          {
            type: "button",
            disabled: value.disabled,
            "aria-label": typeof value["aria-label"] === "string" ? value["aria-label"] : undefined,
            onClick: () => {
              ;(value.onClick as (() => void) | undefined)?.()
              alertDialogClose?.(false)
            },
          },
          value.children,
        )
      }
      if (name === "Input" || name === "Textarea") {
        const { name: inputName, id, value: inputValue, disabled, onChange } = value
        inputs.set(String(id ?? inputName), onChange as (event: { target: { value: string } }) => void)
        return React.createElement(name === "Input" ? "input" : "textarea", {
          id: String(id),
          value: String(inputValue ?? ""),
          disabled,
          "aria-invalid": value["aria-invalid"],
          "aria-describedby": value["aria-describedby"],
          onChange: () => {},
        })
      }
      if (name === "NativeSelect") {
        return React.createElement(
          "select",
          {
            id: String(value.id),
            name: value.name as string,
            value: String(value.value ?? ""),
            disabled: value.disabled,
            "aria-describedby": value["aria-describedby"],
            onChange: (event: React.ChangeEvent<TestInputElement>) =>
              (value.onChange as ((event: { target: { value: string } }) => void) | undefined)?.(event),
          },
          value.children,
        )
      }
      if (name === "NativeSelectOption")
        return React.createElement("option", { value: value.value as string }, value.children)
      if (name === "Dialog") return value.open ? passthrough(value) : null
      if (name === "AlertDialog") {
        if (value.open) alertDialogClose = value.onOpenChange as ((open: boolean) => void) | undefined
        return value.open ? passthrough(value) : null
      }
      if (name === "DropdownMenuItem")
        return React.createElement(
          "div",
          {
            role: "menuitem",
            "aria-disabled": value.disabled ? "true" : undefined,
            onClick: value.disabled ? undefined : (value.onClick as (() => void) | undefined),
          },
          value.children,
        )
      if (name === "UploadZone") {
        selectUploadFile = value.onChange as (file: File | null) => void
        return React.createElement("div", { "data-upload-disabled": String(Boolean(value.disabled)) }, value.children)
      }
      if (name === "KeyImpactReport") return React.createElement(KeyImpactReport, value as Record<string, unknown>)
      if (name === "FieldDescription")
        return React.createElement(
          "div",
          {
            id: value.id as string | undefined,
            role: value.role as string | undefined,
            className: value.className as string | undefined,
          },
          value.children,
        )
      if (name === "UserGroupMembers") return React.createElement(UserGroupMembers, value)
      if (name === "Alert") return React.createElement("div", { role: "alert" }, value.children)
      if (name === "IamBatchStatus") return React.createElement(IamBatchStatus, value)
      if (component === UserGroupSetPoliciesMultiple) {
        if (name === "useDataTable") return { table: value }
        if (name === "DataTable") {
          const table = value.table as { columns: { cell: (input: unknown) => React.ReactNode }[]; data: unknown[] }
          return table.columns[0].cell({ row: { original: table.data[0] } })
        }
        if (name === "Checkbox")
          return React.createElement(
            "button",
            {
              type: "button",
              disabled: value.disabled,
              onClick: () => (value.onCheckedChange as (next: boolean) => void)(true),
            },
            value["aria-label"] as string,
          )
      }
      if (component === UserGroupsPage || component === PoliciesPage) {
        if (name === "ResourceLookup") return value.label
        if (name === "PageHeader") return value.actions
        if (name === "useDialog")
          return {
            error({ content, onPositiveClick }: { content: string; onPositiveClick: () => Promise<void> }) {
              assert.equal(content, "team")
              confirmGroupDelete = onPositiveClick
              return { destroy: () => {} }
            },
          }
        if (name === "useDirectoryPage")
          return {
            server: true,
            rows: [{ name: "team", etag: options.groupDelete?.etag }],
            refresh: () => reads.push("refresh"),
          }
        if (name === "useDataTable") return { table: { ...value, resetRowSelection: () => {} }, selectedRows: [] }
        if (name === "DataTable") {
          const { data, columns } = value.table as {
            data: unknown[]
            columns: { id: string; cell: (cell: { row: { original: unknown } }) => React.ReactNode }[]
          }
          return columns.find((column) => column.id === "actions")!.cell({ row: { original: data[0] } })
        }
      }
      if (name === "useDataTable") return { table: { getColumn: () => undefined } }
      if (component === UserGroupPolicies && name === "CommandInput")
        return React.createElement("input", { ref: value.ref as React.Ref<TestInputElement>, type: "search" })
      if (component === UserGroupPolicies && name === "CursorPagination")
        return React.createElement("button", { type: "button", onClick: value.next as () => void }, "Next")
      if (name === "useDirectoryPage")
        return {
          next: () => reads.push("next policy page"),
          server: true,
          rows: options.policyPage ? [] : [{ name: "reader" }],
          pending: options.policyPage === "loading",
          error: options.policyPage === "failed",
        }
      if (name === "MultiSelectCommandItem")
        return React.createElement(
          "button",
          { type: "button", onClick: value.onSelect as () => void },
          value.value as string,
        )
      if (name === "UserSelector") {
        selectMembers = value.onChange as (members: string[]) => void
        return null
      }
      if (name === "UserEditSecretKey") {
        inputs.set("edit-user-secret-key", ({ target }) => (value.onChange as (key: string) => void)(target.value))
        return React.createElement("input", { "data-permission-field": "secret", disabled: value.disabled })
      }
      if (name === "UserEditGroups" || name === "UserEditPolicies") {
        const id = name === "UserEditGroups" ? "operators" : "reader"
        return React.createElement(
          "button",
          {
            type: "button",
            disabled: value.disabled,
            onClick: () => (value.onChange as (ids: string[]) => void)([id]),
          },
          id,
        )
      }
      if (name === "Switch")
        return React.createElement("input", {
          id: String(value.id),
          checked: !!value.checked,
          type: "checkbox",
          disabled: value.disabled,
          onChange: (event: React.ChangeEvent<TestInputElement>) =>
            (value.onCheckedChange as ((checked: boolean) => void) | undefined)?.(event.target.checked),
        })
      if (name === "Select")
        return React.createElement(
          "div",
          {
            "data-select-value": String(value.value ?? ""),
            "data-disabled": value.disabled ? "true" : undefined,
          },
          value.children,
        )
      if (name === "SelectItem")
        return React.createElement(
          "div",
          {
            "data-select-item": String(value.value ?? ""),
            "data-disabled": value.disabled ? "true" : undefined,
          },
          value.children,
        )
      if (specifier.startsWith(".")) return null
      if (specifier.startsWith("@/components/")) return passthrough(value)
      throw new Error(`Unexpected mock ${specifier}:${name}`)
    },
  }
  Object.defineProperty(globalThis, mocksKey, { configurable: true, value: mocks })
  const container = browser.document.createElement("div")
  browser.document.body.appendChild(container)
  const root = createRoot(container as unknown as Element)
  let currentProps: Record<string, unknown> = { open: true, onOpenChange: () => {}, onSuccess: () => {}, ...props }
  await React.act(async () => root.render(React.createElement(component, currentProps)))
  const button = (label: string) => {
    const result = Array.from(container.querySelectorAll("button")).find(
      (value) => value.textContent === label || value.getAttribute("aria-label") === label,
    )
    assert.ok(result, `expected button ${label}`)
    return result
  }
  let unmounted = false
  const unmount = async () => {
    if (unmounted) return
    unmounted = true
    await React.act(async () => root.unmount())
  }
  t.after(async () => {
    await unmount()
    await browser.happyDOM.close()
    Reflect.deleteProperty(globalThis, mocksKey)
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  return {
    requests,
    reads,
    container,
    checks,
    errors,
    warnings,
    button,
    unmount,
    confirmGroupDelete: async () => {
      assert.ok(confirmGroupDelete)
      await React.act(async () => confirmGroupDelete!())
    },
    finishPolicyLoad: async () => {
      permissions.hasFetchedPolicy = true
      await React.act(async () => root.render(React.createElement(component, props)))
    },
    rerender: async (nextProps: Record<string, unknown> = {}) => {
      currentProps = {
        open: true,
        onOpenChange: () => {},
        onSuccess: () => {},
        ...props,
        ...nextProps,
      }
      await React.act(async () => root.render(React.createElement(component, currentProps)))
    },
    swapAdmin: async () => {
      activeApi = Object.fromEntries(
        Object.entries(api).map(([key, value]) => [
          key,
          typeof value === "function"
            ? (...callArgs: unknown[]) => (value as (...args: unknown[]) => unknown)(...callArgs)
            : value,
        ]),
      ) as typeof api
      await React.act(async () => root.render(React.createElement(component, currentProps)))
    },
    changeLanguage: async (translations: Record<string, string>) => {
      translate = (value: string) => translations[value] ?? value
      await React.act(async () => root.render(React.createElement(component, props)))
    },
    selectMembers: async (members: string[]) => {
      assert.ok(selectMembers)
      await React.act(async () => selectMembers!(members))
    },
    menuItem: async (label: string) => {
      const item = Array.from(container.querySelectorAll('[role="menuitem"]')).find(
        (element) => element.textContent?.trim() === label,
      )
      assert.ok(item, `expected menu item ${label}`)
      if (item.getAttribute("aria-disabled") === "true") return false
      await React.act(async () => (item as unknown as HTMLElement).click())
      return true
    },
    change: async (id: string, value: string) => {
      assert.ok(inputs.has(id))
      await React.act(async () => inputs.get(id)!({ target: { value } }))
    },
    changeSelect: async (id: string, value: string) => {
      const select = container.querySelector(`select#${id}`)
      assert.ok(select)
      await React.act(async () => {
        ;(select as unknown as { value: string }).value = value
        select.dispatchEvent(new browser.Event("change", { bubbles: true }))
      })
    },
    chooseFile: async (file: File | null) => {
      assert.ok(selectUploadFile)
      await React.act(async () => selectUploadFile!(file))
    },
    click: async (label: string, twice = false) => {
      const target = button(label)
      await React.act(async () => {
        target.click()
        if (twice) target.click()
      })
    },
  }
}

const setupMethods = ["EnrollAccountMfa", "ActivateAccountMfa"]
const mutableAccount = { password: true, mfa: false, enrollment: true }
for (const [scenario, account, methods, expected] of [
  ["read-only cluster", mutableAccount, ["GetAccount", "BeginMfaChallenge", "CheckAccountPermissions"], []],
  ["enroll without activation", mutableAccount, ["ChangeAccountPassword", "EnrollAccountMfa"], ["Change Password"]],
  [
    "root enrollment",
    { ...mutableAccount, password: false },
    ["ChangeAccountPassword", ...setupMethods],
    ["Enable 2FA"],
  ],
  ["blocked enrollment", { ...mutableAccount, enrollment: false }, setupMethods, []],
  ["disable only", { ...mutableAccount, mfa: true }, ["DisableAccountMfa"], ["Turn off"]],
  ["recovery only", { ...mutableAccount, mfa: true }, ["RegenerateMfaRecoveryCodes"], ["Generate new recovery codes"]],
  ["replace authenticator", { ...mutableAccount, mfa: true }, setupMethods, ["Reconfigure authenticator"]],
  ["stale profile", { ...mutableAccount, loadError: "Refresh failed" }, ["ChangeAccountPassword", ...setupMethods], []],
] as const) {
  test("account security actions reflect the current account and advertised methods: " + scenario, async (t) => {
    const ui = await mount(t, AccountSecurityPage, {}, { account, iamMethods: [...methods] })
    const enabled = Array.from(ui.container.querySelectorAll("button"))
      .filter((button) => button.closest("section") && !button.disabled)
      .map((button) => button.textContent)
    assert.deepEqual(enabled, expected)
  })
}

test("account security actions stay disabled until discovery succeeds on retry", async (t) => {
  let attempts = 0
  const ui = await mount(
    t,
    AccountSecurityPage,
    {},
    {
      account: mutableAccount,
      getIamActions: async () => {
        if (++attempts === 1) throw new Error("Discovery failed")
        return (method) => method === "ChangeAccountPassword"
      },
    },
  )
  assert.equal(ui.button("Change Password").disabled, true)
  assert.equal(ui.button("Enable 2FA").disabled, true)
  await ui.click("Retry")
  assert.equal(ui.button("Change Password").disabled, false)
  assert.equal(ui.button("Enable 2FA").disabled, true)
})

test("MFA reset requires both the name and a valid V5 reason, cleared on cancel and success", async (t) => {
  const ui = await mount(t, UserDetails, { name: "alice" }, { mfaView: "reset" })
  await ui.click("Reset MFA")
  await ui.change("confirm-reset-mfa", "alice")
  for (const invalid of ["", "  ", "bad\tinput", "é".repeat(257)]) {
    await ui.change("reset-mfa-reason", invalid)
    assert.equal(ui.button("Reset MFA").disabled, true)
  }
  await ui.click("Cancel")
  await ui.click("Reset MFA")
  assert.equal(ui.container.querySelector("input#reset-mfa-reason")?.getAttribute("value"), "")
  const reason = "é".repeat(256)
  await ui.change("reset-mfa-reason", reason)
  assert.equal(ui.button("Reset MFA").disabled, true)
  await ui.change("confirm-reset-mfa", "alice")
  await ui.click("Reset MFA")
  assert.deepEqual(ui.requests, [{ method: "ResetUserMfa", args: ["alice", reason] }])
  assert.deepEqual(
    ui.checks.map((x) => x.action),
    ["admin:GetUser", "admin:EnableUser"],
  )
  await ui.click("Reset MFA")
  assert.equal(ui.container.querySelector("input#reset-mfa-reason")?.getAttribute("value"), "")
})

test("a rejected conditional MFA reset never falls through to legacy", async (t) => {
  const ui = await mount(t, UserDetails, { name: "alice" }, { mfaView: "reset", userWriteError: new Error("stale") })
  await ui.click("Reset MFA")
  await ui.change("reset-mfa-reason", "device lost")
  await ui.change("confirm-reset-mfa", "alice")
  await ui.click("Reset MFA")
  assert.deepEqual(ui.requests, [{ method: "ResetUserMfa", args: ["alice", "device lost"] }])
  assert.deepEqual(ui.errors, ["Failed to reset MFA"])
  assert.equal(ui.container.querySelector("#reset-mfa-reason"), null)
  assert.doesNotMatch(ui.container.textContent ?? "", /Reset MFA/)
  await ui.click("Retry")
  assert.equal(ui.requests.length, 1)
  assert.ok(ui.button("Reset MFA"))
})

test("MFA reset rechecks permissions after confirmation", async (t) => {
  const ui = await mount(
    t,
    UserDetails,
    { name: "alice" },
    {
      mfaView: "reset",
      freshAllowed: (action) => action !== "admin:EnableUser",
    },
  )
  await ui.click("Reset MFA")
  await ui.change("reset-mfa-reason", "device lost")
  await ui.change("confirm-reset-mfa", "alice")
  await ui.click("Reset MFA")
  assert.deepEqual(ui.requests, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("a missing V5 user detail cannot authorize an unversioned MFA reset", async (t) => {
  const ui = await mount(t, UserDetails, { name: "alice" }, { mfaView: "legacy" })
  assert.doesNotMatch(ui.container.textContent ?? "", /Reset MFA/)
  assert.match(ui.container.textContent ?? "", /Failed to get data/)
  assert.deepEqual(ui.requests, [])
})

for (const [name, mfaView, denied] of [
  ["operator", "reset", ""],
  ["alice", "read", ""],
  ["alice", "legacy", "admin:GetUser"],
  ["alice", "reset", "admin:EnableUser"],
] as const) {
  test("MFA reset is hidden for " + [name, mfaView, denied].join("/"), async (t) => {
    const ui = await mount(t, UserDetails, { name }, { mfaView, allowed: (action) => action !== denied })
    assert.doesNotMatch(ui.container.textContent ?? "", /Reset MFA/)
  })
}

const editGroup = { row: { name: "team", readOnly: false } }
const groupEditor: GroupEditor = {
  batchModifyMembers: undefined,
  canToggle: true,
  canAdd: true,
  canRemove: true,
  toggleStatus: async () => assert.fail("Unexpected status write"),
  changeMembers: async () => assert.fail("Unexpected membership write"),
}

test("conditional group edits keep mixed drafts local and never send two membership writes", async (t) => {
  const changes: string[][][] = []
  const ui = await mount(t, UserGroupEditForm, editGroup, {
    groupEditor: {
      ...groupEditor,
      changeMembers: async (...args) => {
        changes.push(args)
      },
    },
  })
  await ui.click("Edit User")
  assert.equal(ui.container.querySelector<TestInputElement>("#user-group-status")?.disabled, true)
  await ui.selectMembers(["bob"])
  assert.equal(ui.button("Save").disabled, true)
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /Adding and removing/)
  await ui.click("Save")
  assert.deepEqual(changes, [])
  await ui.selectMembers(["alice", "bob"])
  await ui.click("Save")
  assert.deepEqual(changes, [[["bob"], []]])
  assert.deepEqual(
    ui.checks.map(({ action }) => action),
    ["admin:AddUserToGroup"],
  )
  assert.deepEqual(ui.reads, ["team:false", "team:true"])
  assert.deepEqual(ui.requests, [])
})

test("without a conditional editor the group detail is read-only", async (t) => {
  const ui = await mount(t, UserGroupEditForm, editGroup)
  assert.equal(ui.button("Edit User").disabled, true)
  assert.equal(ui.container.querySelector<TestInputElement>("#user-group-status")?.disabled, true)
  assert.deepEqual(ui.requests, [])
})

test("a mixed draft keeps its operation after a status failure and refreshes without another mutation", async (t) => {
  const changes: string[][][] = []
  let lookups = 0
  const ui = await mount(t, UserGroupEditForm, editGroup, {
    groupEditor: {
      ...groupEditor,
      canAdd: false,
      canRemove: false,
      batchModifyMembers: async (...args) => {
        changes.push(args)
        return {
          name: "operations/group-edit",
          async check() {
            if (++lookups === 1) throw new Error("Offline")
            return { done: true }
          },
        }
      },
    },
  })
  await ui.click("Edit User")
  await ui.selectMembers(["alice", "bob"])
  assert.equal(ui.button("Save").disabled, true)
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /Add and remove members together/)
  await ui.selectMembers(["bob"])
  await ui.click("Save", true)
  assert.deepEqual(changes, [[["bob"], ["alice"]]])
  assert.match(
    ui.container.querySelector('[role="alert"]')?.textContent ?? "",
    /Failed to refresh status.*operations\/group-edit/,
  )
  assert.match(ui.container.textContent, /bob/)
  assert.equal(ui.button("Cancel").disabled, true)
  assert.deepEqual(ui.reads, ["team:false"])
  await ui.click("Refresh Status", true)
  assert.equal(lookups, 2)
  assert.equal(changes.length, 1)
  assert.deepEqual(
    ui.checks.map(({ action }) => action),
    ["admin:AddUserToGroup", "admin:RemoveUserFromGroup"],
  )
  assert.deepEqual(ui.reads, ["team:false", "team:true"])
  assert.deepEqual(ui.requests, [])
})

test("mixed edits reject oversized drafts locally and recheck both permissions before submission", async (t) => {
  const ui = await mount(t, UserGroupEditForm, editGroup, {
    groupEditor: { ...groupEditor, batchModifyMembers: async () => assert.fail("Unexpected membership write") },
    freshAllowed: (action) => action !== "admin:RemoveUserFromGroup",
  })
  await ui.click("Edit User")
  await ui.selectMembers(Array.from({ length: 100 }, (_, index) => "new-" + index))
  assert.equal(ui.button("Save").disabled, true)
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /at most 100/)
  await ui.selectMembers(["bob"])
  await ui.click("Save")
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /Access Denied/)
  assert.deepEqual(
    ui.checks.map(({ action }) => action),
    ["admin:AddUserToGroup", "admin:RemoveUserFromGroup"],
  )
  assert.deepEqual(ui.requests, [])
})

for (const [code, message, key] of [
  [10, "Group changed. Refresh before retrying.", "Configuration changed. Refresh and try again."],
  [7, "Permission denied.", "Access Denied"],
] as const) {
  test(`group RPC ${code} uses the localized edit alert and keeps the draft locked`, async (t) => {
    const zh = JSON.parse(readFileSync(new URL("../../i18n/locales/zh-CN.json", import.meta.url), "utf8"))
    const name = "operations/group-edit"
    const error = { code, message, details: [] }
    const ui = await mount(t, UserGroupEditForm, editGroup, {
      translations: { [key]: zh[key] },
      groupEditor: {
        ...groupEditor,
        batchModifyMembers: async () => ({
          name,
          check: async () =>
            groupMemberOperation(name, {
              name,
              done: true,
              error,
              metadata: {
                target: "groups",
                state: "FAILED",
                resultsAvailable: true,
                cancelable: false,
                totalCount: 1,
                succeededCount: 0,
                failedRequests: { 0: error },
              },
            }),
        }),
      },
    })
    await ui.click("Edit User")
    await ui.selectMembers(["bob"])
    await ui.click("Save")
    assert.equal(ui.container.querySelector('[role="alert"] p')?.textContent, zh[key])
    assert.equal(ui.container.querySelectorAll('[role="alert"]').length, 1)
    assert.match(ui.container.textContent, /bob/)
    assert.equal(ui.button("Save").disabled, true)
    assert.deepEqual(ui.reads, ["team:false"])
    assert.deepEqual(ui.requests, [])
  })
}

test("a lost membership receipt preserves the draft and only an explicit refresh reads the group", async (t) => {
  const key = "The membership change may have taken effect. Refresh to verify."
  const zh = JSON.parse(readFileSync(new URL("../../i18n/locales/zh-CN.json", import.meta.url), "utf8"))
  let submissions = 0
  const ui = await mount(t, UserGroupEditForm, editGroup, {
    translations: { [key]: zh[key] },
    groupEditor: {
      ...groupEditor,
      batchModifyMembers: async () => {
        submissions++
        throw Object.assign(new TypeError("Failed to fetch"), { reason: "GROUP_CHANGE_UNCONFIRMED" })
      },
    },
  })
  await ui.click("Edit User")
  await ui.selectMembers(["bob"])
  await ui.click("Save", true)
  assert.equal(ui.container.querySelector('[role="alert"] p')?.textContent, "成员变更可能已生效，请刷新核对。")
  assert.match(ui.container.textContent, /bob/)
  assert.equal(ui.button("Save").disabled, true)
  assert.deepEqual(ui.reads, ["team:false"])
  await ui.click("Refresh")
  assert.deepEqual(ui.reads, ["team:false", "team:true"])
  assert.equal(submissions, 1)
  assert.deepEqual(ui.requests, [])
})

test("a terminal operation failure preserves the draft until an explicit group reload", async (t) => {
  const ui = await mount(t, UserGroupEditForm, editGroup, {
    groupEditor: {
      ...groupEditor,
      batchModifyMembers: async () => ({
        name: "operations/group-edit",
        check: async () => ({ done: true, error: new Error("Group changed") }),
      }),
    },
  })
  await ui.click("Edit User")
  await ui.selectMembers(["bob"])
  await ui.click("Save")
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /Group changed/)
  assert.equal(ui.button("Save").disabled, true)
  assert.deepEqual(ui.reads, ["team:false"])
  await ui.click("Refresh")
  assert.deepEqual(ui.reads, ["team:false", "team:true"])
  assert.deepEqual(ui.requests, [])
})

test("a failed first conditional read never allows Refresh to reopen a legacy editor", async (t) => {
  const ui = await mount(t, UserGroupEditForm, editGroup, { firstGroupReadError: new Error("Missing group revision") })
  assert.match(ui.container.textContent, /Missing group revision/)
  await ui.click("Refresh")
  assert.deepEqual(ui.reads, ["team:false", "team:true"])
  assert.match(ui.container.textContent, /Group editing is unavailable/)
  assert.equal(ui.container.querySelector("#user-group-status"), null)
  assert.deepEqual(ui.requests, [])
})

test("a conflicting membership write preserves the draft until explicit refresh", async (t) => {
  const changes: string[][][] = []
  const ui = await mount(t, UserGroupEditForm, editGroup, {
    groupEditor: {
      ...groupEditor,
      canAdd: false,
      changeMembers: async (...args) => {
        changes.push(args)
        throw Object.assign(new Error("Group changed"), { status: 409, reason: "ETAG_MISMATCH" })
      },
    },
    allowed: (action) => action !== "admin:ListUsers",
  })
  await ui.click("Edit User")
  await ui.selectMembers([])
  await ui.click("Save")
  assert.deepEqual(changes, [[[], ["alice"]]])
  assert.deepEqual(
    ui.checks.map(({ action }) => action),
    ["admin:RemoveUserFromGroup"],
  )
  assert.equal(ui.button("Save").disabled, true)
  assert.match(
    ui.container.querySelector('[role="alert"]')?.textContent ?? "",
    /Configuration changed. Refresh and try again./,
  )
  assert.deepEqual(ui.reads, ["team:false"])
  await ui.click("Refresh")
  assert.deepEqual(ui.reads, ["team:false", "team:true"])
  assert.deepEqual(ui.requests, [])
})

test("group controls enforce the advertised method and recheck permissions before submitting", async (t) => {
  const ui = await mount(t, UserGroupEditForm, editGroup, {
    groupEditor: { ...groupEditor, canToggle: false },
    freshAllowed: () => false,
  })
  assert.equal(ui.container.querySelector<TestInputElement>("#user-group-status")?.disabled, true)
  await ui.click("Edit User")
  await ui.selectMembers(["alice", "bob"])
  await ui.click("Save")
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /Access Denied/)
  assert.deepEqual(ui.requests, [])
  assert.deepEqual(ui.reads, ["team:false"])
})

test("a status change uses its own permission and refreshes the bound group", async (t) => {
  let toggled = 0
  const ui = await mount(t, UserGroupEditForm, editGroup, {
    groupEditor: {
      ...groupEditor,
      toggleStatus: async () => {
        toggled++
      },
    },
    allowed: (action) => action === "admin:EnableGroup",
  })
  const toggle = ui.container.querySelector<TestInputElement>("#user-group-status")
  assert.ok(toggle && !toggle.disabled)
  await React.act(async () => toggle.click())
  assert.equal(toggled, 1)
  assert.deepEqual(
    ui.checks.map(({ action }) => action),
    ["admin:EnableGroup"],
  )
  assert.deepEqual(ui.reads, ["team:false", "team:true"])
  assert.deepEqual(ui.requests, [])
})

const groupPolicies = {
  group: { name: "team", policies: ["off-page"], bindingEtag: '"' + "a".repeat(64) + '"' },
  onSavingChange: () => {},
  onSearch: () => {},
}

for (const status of [403, 404]) {
  test(
    "persistent operation lookup " + status + " permits closing and refreshing the groups without replay",
    async (t) => {
      const events: string[] = []
      const ui = await mount(
        t,
        UserGroupSetPoliciesMultiple,
        {
          groups: [groupPolicies.group, { ...groupPolicies.group, name: "other" }],
          onClose: () => events.push("close"),
          onChangePoliciesSuccess: () => events.push("refresh"),
        },
        { groupOperationError: status },
      )
      await ui.click("Select reader")
      await ui.click("Submit", true)
      assert.equal(ui.button("Submit").disabled, true)
      await ui.click("Refresh Status")
      assert.equal(ui.button("Submit").disabled, true)
      assert.equal(ui.button("Cancel").disabled, false)
      await ui.click("Cancel")
      assert.deepEqual(events, ["close", "refresh"])
      assert.deepEqual(
        ui.requests.map(({ method }) => method),
        ["BatchReplacePolicyBindings", "GetOperation", "GetOperation"],
      )
    },
  )
}

for (const status of [409, 412, 10]) {
  test("group toolbar requires reloading the selected groups after revision conflict " + status, async (t) => {
    const events: string[] = []
    const batch = status === 10
    const ui = await mount(
      t,
      UserGroupSetPoliciesMultiple,
      {
        groups: batch ? [groupPolicies.group, { ...groupPolicies.group, name: "other" }] : [groupPolicies.group],
        onClose: () => events.push("close"),
        onChangePoliciesSuccess: () => events.push("refresh"),
      },
      batch
        ? { groupOperationConflict: true }
        : { groupPolicyError: Object.assign(new Error("stale binding"), { status }) },
    )
    await ui.click("Select reader")
    await ui.click("Submit", true)
    assert.match(ui.container.textContent, /Configuration changed. Refresh and try again./)
    if (batch) {
      assert.match(ui.container.textContent, /other/)
      assert.doesNotMatch(ui.container.textContent, /team/)
    }
    assert.equal(ui.button("Retry").disabled, true)
    assert.equal(ui.button("Cancel").disabled, false)
    await ui.click("Refresh")
    assert.deepEqual(events, ["close", "refresh"])
    assert.deepEqual(
      ui.requests.map(({ method }) => method),
      batch ? ["BatchReplacePolicyBindings", "GetOperation"] : ["ReplacePolicyBindings"],
    )
  })
}

test("a lost policy capability cannot send an unconditional assignment", async (t) => {
  const ui = await mount(
    t,
    UserGroupSetPoliciesMultiple,
    { groups: [groupPolicies.group], onClose: () => {}, onChangePoliciesSuccess: () => {} },
    { groupPolicyMode: "legacy", groupPolicyError: Object.assign(new Error("rejected"), { status: 409 }) },
  )
  await ui.click("Select reader")
  await ui.click("Submit", true)
  assert.deepEqual(ui.requests, [])
  assert.deepEqual(ui.errors, ["Edit Failed"])
})

for (const populated of [false, true]) {
  test(
    "group deletion with a private member count lets the server enforce emptiness, populated=" + populated,
    async (t) => {
      const etag = '"' + "b".repeat(64) + '"'
      const allowed = (action: string) => ["admin:ListGroups", "admin:RemoveUserFromGroup"].includes(action)
      const ui = await mount(
        t,
        UserGroupsPage,
        {},
        { groupDelete: { etag, populated }, allowed, freshAllowed: allowed },
      )
      assert.equal(ui.button("View").disabled, true)
      assert.equal(ui.button("Delete").disabled, false)
      await ui.click("Delete")
      assert.deepEqual(ui.requests, [])
      await ui.confirmGroupDelete()
      assert.deepEqual(
        ui.checks.map(({ action }) => action),
        ["admin:RemoveUserFromGroup"],
      )
      assert.deepEqual(ui.requests, [{ method: "DeleteGroup", args: ["team", etag] }])
      assert.deepEqual(ui.errors, populated ? ["Please remove members first"] : [])
      assert.deepEqual(ui.reads, ["refresh"])
    },
  )
}

test("group deletion without a revision or detail permission cannot submit or fall back to legacy", async (t) => {
  const ui = await mount(t, UserGroupsPage, {}, { groupDelete: {}, allowed: (action) => action !== "admin:GetGroup" })
  assert.equal(ui.button("Delete").disabled, true)
  await ui.click("Delete")
  assert.deepEqual(ui.requests, [])
})

test("missing DeleteGroup capability never grants legacy group detail access", async (t) => {
  const ui = await mount(
    t,
    UserGroupsPage,
    {},
    {
      groupDelete: { etag: '"' + "b".repeat(64) + '"', unavailable: true },
      allowed: (action) => action !== "admin:GetGroup",
    },
  )
  await ui.click("Delete")
  assert.deepEqual(ui.errors, ["Access Denied"])
  assert.deepEqual(ui.requests, [])
})

test("paging group policies keeps focus inside the selector when the page button becomes disabled", async (t) => {
  const ui = await mount(t, UserGroupPolicies, groupPolicies)
  await ui.click("Edit Policy")
  await ui.click("reader")
  ui.button("Next").focus()
  await ui.click("Next")
  assert.deepEqual(ui.reads, ["next policy page"])
  assert.equal(ui.container.ownerDocument.activeElement, ui.container.querySelector('input[type="search"]'))
  assert.equal(ui.button("Save").disabled, false)
})

test("a group edit keeps off-page policies, rechecks permissions and sends the binding revision once", async (t) => {
  const ui = await mount(t, UserGroupPolicies, groupPolicies, { groupPolicyMode: "conditional" })
  await ui.click("Edit Policy")
  assert.equal(ui.button("Save").disabled, true)
  await ui.click("reader")
  await ui.click("Save", true)
  assert.deepEqual(
    ui.checks.map(({ action }) => action),
    ["admin:AttachUserOrGroupPolicy", "admin:ListUserPolicies"],
  )
  assert.deepEqual(ui.requests, [
    {
      method: "ReplacePolicyBindings",
      args: [
        {
          principal: "groups/team",
          policies: ["policies/off-page", "policies/reader"],
          etag: groupPolicies.group.bindingEtag,
        },
      ],
    },
  ])
})

test("an explicit last policy removal sends an empty conditional binding", async (t) => {
  const group = { ...groupPolicies.group, policies: ["reader"] }
  const ui = await mount(t, UserGroupPolicies, { ...groupPolicies, group })
  await ui.click("Edit Policy")
  await ui.click("reader")
  await ui.click("Save", true)
  assert.deepEqual(ui.requests, [
    {
      method: "ReplacePolicyBindings",
      args: [{ principal: "groups/team", policies: [], etag: groupPolicies.group.bindingEtag }],
    },
  ])
})

test("a missing group binding revision cannot be replaced by an unconditional edit", async (t) => {
  const ui = await mount(t, UserGroupPolicies, { ...groupPolicies, group: { name: "team", policies: ["reader"] } })
  assert.equal(ui.button("Edit Policy").disabled, true)
  assert.deepEqual(ui.requests, [])
})

for (const policyPage of ["loading", "failed"] as const) {
  test("a " + policyPage + " group policy page cannot turn existing assignments into an empty write", async (t) => {
    const ui = await mount(t, UserGroupPolicies, groupPolicies, { policyPage })
    await ui.click("Edit Policy")
    assert.equal(ui.button("Save").disabled, true)
    assert.deepEqual(ui.requests, [])
  })
}

test("a revoked group policy listing permission blocks both write protocols", async (t) => {
  const ui = await mount(t, UserGroupPolicies, groupPolicies, {
    freshAllowed: (action) => action !== "admin:ListUserPolicies",
  })
  await ui.click("Edit Policy")
  await ui.click("reader")
  await ui.click("Save")
  assert.deepEqual(ui.requests, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

for (const [status, message] of [
  [403, "Access Denied"],
  [412, "Configuration changed. Refresh and try again."],
  [503, "Unconfirmed"],
] as const) {
  test("group policy error " + status + " preserves the draft and permits only a refresh", async (t) => {
    let refreshed = 0
    const ui = await mount(
      t,
      UserGroupPolicies,
      { ...groupPolicies, onSearch: () => refreshed++ },
      {
        groupPolicyMode: "conditional",
        groupPolicyError: Object.assign(new Error("write failed"), { status }),
      },
    )
    await ui.click("Edit Policy")
    await ui.click("reader")
    await ui.click("Save")
    assert.ok(ui.container.textContent?.includes(message))
    assert.equal(ui.button("Save").disabled, true)
    await ui.click("Refresh")
    assert.equal(refreshed, 1)
    assert.deepEqual(
      ui.requests.map(({ method }) => method),
      ["ReplacePolicyBindings"],
    )
  })
}

test("query-only group permissions disable adding a group", async (t) => {
  const ui = await mount(t, UserGroupNewForm, {}, { allowed: (action) => action === "admin:GetGroup" })
  assert.equal(ui.button("Submit").disabled, true)
  await ui.click("Submit")
  assert.deepEqual(ui.requests, [])
})

test("group creation rechecks the membership endpoint action before mutation", async (t) => {
  const ui = await mount(t, UserGroupNewForm, {}, { freshAllowed: () => false })
  await ui.change("user-group-name", "restricted")
  await ui.click("Submit")
  assert.deepEqual(ui.checks, [{ action: "admin:AddUserToGroup", context: undefined }])
  assert.deepEqual(ui.requests, [])
})

test("group creation submits once and retains the draft on conflict", async (t) => {
  const ui = await mount(t, UserGroupNewForm, {}, { groupCreationError: new Error("The group already exists.") })
  await ui.change("user-group-name", "team")
  await ui.click("Submit", true)
  assert.deepEqual(ui.requests, [{ method: "createGroup", args: ["team", []] }])
  assert.deepEqual(ui.errors, ["The group already exists."])
  assert.equal(ui.container.querySelector<TestInputElement>("#user-group-name")?.value, "team")
  assert.equal(ui.button("Submit").disabled, false)
})

test("revoked tier credentials write permission prevents the update request", async (t) => {
  const writes: unknown[] = []
  const editor = {
    name: "ARCHIVE",
    json: false,
    save: async (value: unknown) => {
      writes.push(value)
    },
  }
  const ui = await mount(t, TiersChangeKey, { editor, onClose: () => {} }, { freshAllowed: () => false })
  await ui.change("tier-change-access-key", "fixture-key")
  await ui.change("tier-change-secret-key", "fixture-secret")
  await ui.click("Submit")
  assert.deepEqual(writes, [])
  assert.deepEqual(ui.requests, [])
  assert.equal(ui.checks[0]?.action, "admin:SetTier")
})

test("tier credential changes submit GCS JSON alone and block resubmission without a receipt", async (t) => {
  const writes: unknown[] = []
  const editor = {
    name: "ARCHIVE",
    json: true,
    async save(value: unknown) {
      writes.push(value)
      throw new TierChangeError(tierWriteUnconfirmed)
    },
  }
  const ui = await mount(t, TiersChangeKey, { editor, onClose: () => assert.fail("unconfirmed update closed") })
  assert.equal(ui.container.querySelector("#tier-change-access-key"), null)
  assert.equal(ui.container.querySelector("#tier-change-secret-key"), null)
  const creds = '{"project_id":"fixture"}'
  await ui.change("tier-change-credentials", creds)
  await ui.click("Submit")
  assert.deepEqual(writes, [{ creds }])
  assert.equal(ui.checks[0]?.action, "admin:SetTier")
  assert.equal(ui.button("Submit").disabled, true)
  assert.equal(ui.container.querySelector('[role="alert"]')?.textContent, tierWriteUnconfirmed)
})

test("a namespace-scoped create grant authorizes table creation on its actual parent resource", async (t) => {
  const context = { bucket: "warehouse", objectKey: "namespaces/sales/quarter" }
  const ui = await mount(
    t,
    TableDialog,
    { bucket: "warehouse", namespace: ["sales", "quarter"], canCreate: true },
    {
      allowed: (action, target) => action === "admin:CreateTable" && target?.objectKey === context.objectKey,
    },
  )
  await ui.change("table-catalog-table-name", "orders")
  assert.equal(ui.button("Create table").disabled, false)
  await ui.click("Create table")
  assert.deepEqual(ui.checks[0], { action: "admin:CreateTable", context })
  assert.equal(ui.requests[0]?.method, "createTable")
})

test("a fresh table denial prevents an allowed cached create button from calling the API", async (t) => {
  const ui = await mount(
    t,
    TableDialog,
    { bucket: "warehouse", namespace: ["sales"], canCreate: true },
    { freshAllowed: () => false },
  )
  await ui.change("table-catalog-table-name", "allowed")
  await ui.click("Create table")
  assert.deepEqual(ui.requests, [])
  assert.equal(ui.errors[0], "Access Denied")
})

test("namespace creation authorizes the warehouse root rather than the new namespace name", async (t) => {
  const ui = await mount(t, NamespaceDialog, { bucket: "warehouse", canCreate: true })
  await ui.change("table-catalog-namespace", "sales.quarter")
  await ui.click("Create namespace")
  assert.deepEqual(ui.checks[0], {
    action: "admin:SetTableNamespace",
    context: { bucket: "warehouse", objectKey: "" },
  })
  assert.equal(ui.requests[0]?.method, "createNamespace")
})

const accessEditor = {
  allowed: (action: string) =>
    [
      "admin:GetUser",
      "admin:ListGroups",
      "admin:AddUserToGroup",
      "admin:AttachUserOrGroupPolicy",
      "admin:ListUserPolicies",
    ].includes(action),
  conditionalUser: true,
  conditionalAccess: "ready" as const,
  initialAccess: true,
}

test("a policies-only editor loads once and never submits group changes", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" } },
    { ...accessEditor, conditionalAccess: "policies-only" },
  )
  assert.deepEqual(ui.reads, ["alice:false"])
  assert.doesNotMatch(ui.container.textContent, /Groups|operators/)
  await ui.click("reader")
  await ui.click("Submit")
  assert.deepEqual(ui.requests, [
    { method: "SetUserAccess", args: ["alice", { policies: ["reader"], addGroups: [], removeGroups: [] }] },
  ])
})

test("an access-only operator saves group and policy changes in one conditional call", async (t) => {
  const ui = await mount(t, UserEditForm, { row: { accessKey: "alice" } }, accessEditor)
  await ui.click("operators")
  await ui.click("reader")
  await ui.click("Submit")
  assert.deepEqual(ui.requests, [
    { method: "SetUserAccess", args: ["alice", { policies: ["reader"], addGroups: ["operators"], removeGroups: [] }] },
  ])
})

test("an unreadable access partition disables assignment controls", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" } },
    { ...accessEditor, conditionalAccess: "unavailable" },
  )
  assert.match(ui.container.textContent ?? "", /Failed to get data/)
  assert.equal(ui.button("operators").disabled, true)
  assert.equal(ui.button("reader").disabled, true)
  assert.deepEqual(ui.requests, [])
})

test("access conflicts pin the V5 editor on refresh without replaying legacy changes", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" } },
    {
      ...accessEditor,
      conditionalAccess: "lose-on-refresh",
      userWriteError: Object.assign(new Error("stale"), { status: 409, reason: "ETAG_MISMATCH" }),
    },
  )
  await ui.click("operators")
  await ui.click("Submit")
  assert.match(ui.container.textContent ?? "", /Configuration changed/)
  assert.equal(ui.button("Submit").disabled, true)
  await ui.click("Refresh")
  assert.match(ui.container.textContent ?? "", /Failed to get data/)
  assert.deepEqual(ui.requests, [
    { method: "SetUserAccess", args: ["alice", { addGroups: ["operators"], removeGroups: [] }] },
  ])
})

test("user activation permission enables status but leaves credential editing read-only", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice", status: "disabled" } },
    {
      conditionalUser: true,
      userStatus: "disabled",
      allowed: (action) => ["admin:GetUser", "admin:EnableUser"].includes(action),
    },
  )
  const secret = ui.container.querySelector<TestInputElement>('[data-permission-field="secret"]')
  const status = ui.container.querySelector<TestInputElement>("#edit-user-status")
  assert.ok(secret)
  assert.ok(status)
  assert.equal(secret.disabled, true)
  assert.equal(status.disabled, false)
})

test("an enable-only operator cannot disable an active user", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" }, canDisable: true },
    {
      allowed: (action) => ["admin:GetUser", "admin:EnableUser"].includes(action),
      conditionalUser: true,
    },
  )
  assert.equal(ui.container.querySelector<TestInputElement>("#edit-user-status")?.disabled, true)
  assert.deepEqual(ui.requests, [])
})

test("a user status change confirms only its direction and does not send a password change", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" }, canDisable: true },
    {
      allowed: (action) => ["admin:GetUser", "admin:CreateUser", "admin:DisableUser"].includes(action),
      conditionalUser: true,
      revokeSessions: true,
    },
  )
  const control = ui.container.querySelector<TestInputElement>("#edit-user-status")!
  const secret = ui.container.querySelector<TestInputElement>('[data-permission-field="secret"]')!
  assert.equal(secret.disabled, false)
  await React.act(async () => control.click())
  assert.equal(secret.disabled, true)
  assert.deepEqual(ui.requests, [])
  await ui.click("Disable")
  assert.deepEqual(
    ui.checks.map((check) => check.action),
    ["admin:DisableUser"],
  )
  assert.deepEqual(ui.requests, [{ method: "toggleStatus", args: ["alice"] }])
})

test("revoking DisableUser before confirmation blocks both v5 and legacy calls", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" }, canDisable: true },
    {
      allowed: (action) => ["admin:GetUser", "admin:DisableUser"].includes(action),
      freshAllowed: (action) => action !== "admin:DisableUser",
      conditionalUser: true,
    },
  )
  await React.act(async () => ui.container.querySelector<TestInputElement>("#edit-user-status")!.click())
  await ui.click("Disable")
  assert.match(ui.container.textContent ?? "", /Access Denied/)
  assert.deepEqual(ui.requests, [])
})

test("opening MFA setup makes only one enrollment attempt across Strict Mode and translation changes", async (t) => {
  const ui = await mount(
    t,
    (props) => React.createElement(React.StrictMode, null, React.createElement(MfaSetupDialog, props)),
    { open: true, replacing: false },
  )
  assert.match(ui.container.textContent ?? "", /Enrollment unavailable/)
  await ui.changeLanguage({ "Two-factor authentication": "Second factor" })
  assert.match(ui.container.textContent ?? "", /Second factor/)
  assert.deepEqual(ui.requests, [{ method: "enroll", args: [] }])
})

test("replacing a factor does not start enrollment before proof", async (t) => {
  const ui = await mount(t, MfaSetupDialog, { open: true, replacing: true })
  await ui.changeLanguage({})
  assert.ok(ui.container.querySelector("#mfa-rebind-password"))
  assert.deepEqual(ui.requests, [])
})

test("the native creation form allows no partial initial assignment and no legacy retry on failure", async (t) => {
  const ui = await mount(t, UserNewForm, {}, { createUserV5: true, userWriteError: new Error("private value") })
  assert.match(ui.container.textContent ?? "", /Assign groups and policies after creating this user/)
  assert.doesNotMatch(ui.container.textContent ?? "", /Access Control/)
  await ui.change("new-user-access-key", "alice")
  await ui.change("new-user-password", "private value")
  await ui.click("Submit")
  assert.deepEqual(ui.requests, [{ method: "CreateUser", args: ["alice"] }])
  assert.deepEqual(ui.errors, ["Add Failed"])
  assert.equal(ui.button("Submit").disabled, true)
  assert.doesNotMatch(ui.container.textContent ?? "", /private value/)
})

test("initial access restores authorized choices and submits them in a single creation", async (t) => {
  const ui = await mount(t, UserNewForm, {}, { createUserV5: true, initialAccess: true })
  assert.doesNotMatch(ui.container.textContent ?? "", /Assign groups and policies after creating this user/)
  await ui.change("new-user-access-key", "alice")
  await ui.change("new-user-password", "test secret")
  await ui.click("operators")
  await ui.click("reader")
  await ui.click("Submit")
  assert.deepEqual(ui.requests, [
    { method: "CreateUser", args: ["alice", { groups: ["operators"], policies: ["reader"] }] },
  ])
  assert.deepEqual(
    ui.checks.map((row) => row.action),
    ["admin:CreateUser", "admin:AddUserToGroup", "admin:AttachUserOrGroupPolicy"],
  )
})

test("initial access only offers authorized lookups and refuses a revoked selection before creating the user", async (t) => {
  const ui = await mount(
    t,
    UserNewForm,
    {},
    {
      createUserV5: true,
      initialAccess: true,
      allowed: (action) =>
        ["admin:CreateUser", "admin:ListGroups", "admin:AddUserToGroup", "admin:ListUserPolicies"].includes(action),
      freshAllowed: (action) => action !== "admin:AddUserToGroup",
    },
  )
  assert.doesNotMatch(ui.container.textContent ?? "", /reader/)
  await ui.change("new-user-access-key", "alice")
  await ui.change("new-user-password", "test secret")
  await ui.click("operators")
  await ui.click("Submit")
  assert.deepEqual(ui.requests, [])
  assert.deepEqual(ui.errors, ["Access Denied"])
})

test("user creation discovery failure does not fall back to legacy creation", async (t) => {
  const ui = await mount(t, UserNewForm, {}, { userDiscoveryError: new Error("offline") })
  assert.equal(ui.button("Submit").disabled, true)
  assert.deepEqual(ui.requests, [])
})

test("a missing user creation capability disables submission without calling a retired route", async (t) => {
  const ui = await mount(t, UserNewForm, {}, { allowed: (action) => action === "admin:CreateUser" })
  await ui.change("new-user-access-key", "alice")
  await ui.change("new-user-password", "private value")
  await ui.click("Submit")
  assert.equal(ui.button("Submit").disabled, true)
  assert.deepEqual(ui.requests, [])
})

test("password rotation blocks a status change and warns about unconfirmed session revocation", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" }, canDisable: true },
    {
      allowed: (action) => ["admin:GetUser", "admin:CreateUser", "admin:DisableUser"].includes(action),
      conditionalUser: true,
      revokeSessions: false,
    },
  )
  await ui.change("edit-user-secret-key", "private value")
  assert.equal(ui.container.querySelector<TestInputElement>("#edit-user-status")!.disabled, true)
  await ui.click("Submit")
  assert.deepEqual(ui.requests, [{ method: "resetSecret", args: ["alice"] }])
  assert.deepEqual(ui.warnings, ["Password changed. Session revocation could not be confirmed."])
})

test("a failed reset hides backend text and requires a refresh, never a legacy upsert", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" } },
    {
      allowed: (action) => ["admin:GetUser", "admin:CreateUser"].includes(action),
      conditionalUser: true,
      revokeSessions: true,
      loseResetOnRefresh: true,
      userWriteError: new Error("private value"),
    },
  )
  await ui.change("edit-user-secret-key", "private value")
  await ui.click("Submit")
  assert.deepEqual(ui.requests, [{ method: "resetSecret", args: ["alice"] }])
  assert.doesNotMatch(ui.container.textContent ?? "", /private value/)
  assert.equal(ui.button("Submit").disabled, true)
  await ui.click("Refresh")
  assert.deepEqual(ui.reads, ["alice:false", "alice:true"])
  assert.match(ui.container.textContent ?? "", /Failed to get data/)
  assert.deepEqual(ui.requests, [{ method: "resetSecret", args: ["alice"] }])
})

test("conditional user conflicts keep the intended status until an explicit pinned refresh", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" }, canDisable: true },
    {
      allowed: (action) => ["admin:GetUser", "admin:DisableUser"].includes(action),
      conditionalUser: true,
      userWriteError: Object.assign(new Error("conflict"), { status: 409, reason: "ETAG_MISMATCH" }),
    },
  )
  await React.act(async () => ui.container.querySelector<TestInputElement>("#edit-user-status")!.click())
  await ui.click("Disable")
  assert.match(ui.container.textContent ?? "", /Configuration changed/)
  assert.equal(ui.button("Disable").disabled, true)
  assert.deepEqual(ui.reads, ["alice:false"])
  await ui.click("Refresh")
  assert.deepEqual(ui.reads, ["alice:false", "alice:true"])
  assert.deepEqual(ui.requests, [{ method: "toggleStatus", args: ["alice"] }])
})

test("a lost user mutation capability cannot authorize a status write", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" } },
    {
      allowed: (action) => ["admin:GetUser", "admin:EnableUser"].includes(action),
    },
  )
  const toggle = ui.container.querySelector<TestInputElement>("#edit-user-status")
  assert.ok(!toggle || toggle.disabled)
  assert.deepEqual(ui.requests, [])
})

test("key access does not require service control and omits unauthorized status requests", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      allowed: (action) => ["kms:ListKeys", "kms:EnableKey"].includes(action),
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Disabled" }] },
    },
  )
  assert.deepEqual(ui.reads, ["keys"])
  assert.doesNotMatch(ui.container.textContent ?? "", /KMS Status Overview|KMS Configuration/)
  await ui.click("Enable")
  await ui.click("Enable Key")
  assert.deepEqual(ui.requests, [{ method: "enableKey", args: ["key-1"] }])
})

test("a conditional key action submits only the version prepared before confirmation", async (t) => {
  const events: string[] = []
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Disabled" }] },
      prepareKeyAction: async (action, key) => {
        events.push(action + " " + key.key_id)
        return async () => {
          events.push("conditional write")
          throw new Error("stale revision")
        }
      },
    },
  )
  await ui.click("Enable")
  assert.deepEqual(events, ["enable key-1"])
  await ui.click("Enable Key")
  assert.deepEqual(events, ["enable key-1", "conditional write"])
  assert.deepEqual(ui.requests, [])
  assert.ok(ui.errors.includes("stale revision"))
})

test("a pending KMS detail keeps confirmation locked and cannot overwrite a newer selection", async (t) => {
  const older = deferred<undefined>()
  let reads = 0
  let commits = 0
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Disabled" }] },
      prepareKeyAction: async () => {
        if (++reads === 1) return older.promise
        return async () => {
          commits++
          return { state: "SUCCEEDED" }
        }
      },
    },
  )
  await ui.click("Enable")
  assert.equal(ui.button("Enable Key").disabled, true)
  await ui.click("Cancel")
  await ui.click("Enable")
  await React.act(async () => older.resolve(undefined))
  await ui.click("Enable Key", true)
  assert.equal(commits, 1)
  assert.deepEqual(ui.requests, [])
})

test("a key detail error does not leave a usable legacy confirmation", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Disabled" }] },
      prepareKeyAction: async () => {
        throw new Error("not allowed")
      },
    },
  )
  await ui.click("Enable")
  assert.deepEqual(ui.requests, [])
  assert.ok(ui.errors.includes("Failed to load key details"))
  assert.doesNotMatch(ui.container.textContent ?? "", /Enable Key/)
})

test("unmounting SSEPage while key action preparation is in flight suppresses stale error toasts", async (t) => {
  await t.test("rejected preparation after unmount", async (sub) => {
    const pending = deferred<undefined>()
    const ui = await mount(
      sub,
      SsePage,
      {},
      {
        kmsKeyList: { keys: [{ key_id: "key-1", status: "Disabled" }] },
        prepareKeyAction: () => pending.promise,
      },
    )
    await ui.click("Enable")
    assert.equal(ui.button("Enable Key").disabled, true)
    await ui.unmount()
    await React.act(async () => {
      pending.reject(new Error("request aborted"))
      await Promise.resolve()
    })
    assert.deepEqual(ui.errors, [])
  })

  await t.test("unavailable preparation result after unmount", async (sub) => {
    const pending = deferred<undefined>()
    const ui = await mount(
      sub,
      SsePage,
      {},
      {
        kmsKeyList: { keys: [{ key_id: "key-1", status: "Disabled" }] },
        prepareKeyAction: () => pending.promise,
      },
    )
    await ui.click("Enable")
    assert.equal(ui.button("Enable Key").disabled, true)
    await ui.unmount()
    await React.act(async () => {
      pending.resolve(undefined)
      await Promise.resolve()
    })
    assert.deepEqual(ui.errors, [])
  })
})

test("permission refreshes do not cancel or duplicate an in-flight key action preparation", async (t) => {
  const pending = deferred<() => Promise<{ state: "SUCCEEDED" }>>()
  let decision: "allowed" | "pending" = "allowed"
  let prepares = 0
  let commits = 0
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      capabilityState: (capability) => (capability === "kms.describe" ? decision : "allowed"),
      prepareKeyAction: () => {
        prepares++
        return pending.promise
      },
    },
  )
  await ui.click("Schedule Deletion")
  assert.equal(prepares, 1)
  assert.equal(ui.button("Schedule Key Deletion").disabled, true)

  decision = "pending"
  await ui.rerender({})
  decision = "allowed"
  await ui.rerender({})
  assert.equal(prepares, 1)

  await React.act(async () => {
    pending.resolve(async () => {
      commits++
      return { state: "SUCCEEDED" }
    })
  })
  assert.equal(ui.button("Schedule Key Deletion").disabled, false)
  await ui.click("Schedule Key Deletion")
  assert.equal(commits, 1)
  assert.deepEqual(ui.errors, [])
})

test("service status failure preserves the list but keeps default-key deletion locked", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsStatusError: new Error("Access Denied") })
  assert.match(ui.container.textContent ?? "", /key-1/)
  assert.equal(ui.button("Schedule Deletion").disabled, true)
})

test("service control alone never requests the key list", async (t) => {
  const ui = await mount(t, SsePage, {}, { allowed: (action) => action === "kms:ServiceControl" })
  assert.deepEqual(ui.reads, ["status"])
  assert.doesNotMatch(ui.container.textContent ?? "", /key-1/)
})

test("physical deletion is blocked for a backend without that capability", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "PendingDeletion" }] },
      kmsDetailedStatus: { capabilities: { schedule_deletion: true, physical_delete: false } },
    },
  )
  assert.equal(ui.button("Delete Immediately").disabled, true)
  assert.equal(ui.button("Cancel Deletion").disabled, false)
})

test("KMS key deletion is disabled when the selected key has an explicit denial", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    { allowed: (action, context) => action !== "kms:DeleteKey" || context?.keyId !== "key-1" },
  )
  assert.equal(ui.button("Schedule Deletion").disabled, true)
  assert.deepEqual(ui.requests, [])
})

test("KMS deletion confirmation rechecks the real key ID before mutation", async (t) => {
  const ui = await mount(t, SsePage, {}, { freshAllowed: (action) => action !== "kms:DeleteKey" })
  assert.equal(ui.button("Schedule Deletion").disabled, false)
  await ui.click("Schedule Deletion")
  await ui.click("Schedule Key Deletion")
  assert.deepEqual(
    ui.checks.find(({ action }) => action === "kms:DeleteKey"),
    { action: "kms:DeleteKey", context: { keyId: "key-1" } },
  )
  assert.equal(
    ui.requests.some(({ method }) => method === "deleteKey"),
    false,
  )
})

test("KMS waits for the initial policy before reading and a locale change does not repeat a failure", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      allowed: (action) => action === "kms:ServiceControl",
      kmsStatusError: new Error("Unavailable"),
      hasFetchedPolicy: false,
    },
  )
  assert.deepEqual(ui.reads, [])
  await ui.finishPolicyLoad()
  assert.deepEqual(ui.reads, ["status"])
  await ui.changeLanguage({ "KMS Status Overview": "KMS 状态概览" })
  assert.match(ui.container.textContent ?? "", /KMS 状态概览/)
  assert.deepEqual(ui.reads, ["status"])
  assert.deepEqual(ui.requests, [])
})

test("a redacted KMS configuration never becomes a new default form or an editable key baseline", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsStatus: { status: "Running", backend_type: "AWS", healthy: true, config_summary: null },
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
    },
  )
  const text = ui.container.textContent ?? ""
  assert.match(text, /KMS Status Overview/)
  assert.match(text, /Default SSE KeyUnknown/)
  assert.doesNotMatch(text, /AWS KMS configuration|KMS Configuration/)
  assert.equal(ui.container.querySelector("#kmsAwsRegion"), null)
  assert.equal(ui.button("Disable").disabled, false)
  assert.equal(ui.button("Schedule Deletion").disabled, true)
  assert.deepEqual(ui.requests, [])
})

test("confirmed unconfigured KMS can still open a new configuration", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsStatus: { status: "NotConfigured", backend_type: null, healthy: null, config_summary: null },
    },
  )
  assert.match(ui.container.textContent ?? "", /KMS Configuration/)
  assert.deepEqual(ui.requests, [])
})

test("an AWS KMS backend renders its own configuration section instead of the unsupported fallback", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsStatus: {
        status: "Running",
        backend_type: "AWS",
        healthy: true,
        config_summary: {
          backend_type: "AWS",
          default_key_id: "alias/rustfs",
          backend_summary: { region: "eu-west-1", endpoint_url: "https://kms.eu-west-1.amazonaws.com" },
        },
      },
    },
  )
  const text = ui.container.textContent ?? ""
  assert.match(text, /AWS KMS configuration/)
  assert.doesNotMatch(text, /Unsupported KMS backend/)
  assert.ok(ui.container.querySelector("#kmsAwsRegion"))
  assert.ok(ui.container.querySelector("#kmsAwsEndpointUrl"))
})

test("a missing capability matrix renders as unknown instead of an unsupported backend", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsStatus: {
        status: "Running",
        backend_type: "AWS",
        healthy: true,
        config_summary: { backend_type: "AWS", backend_summary: { region: "us-east-1" } },
      },
      kmsDetailedStatus: { backend_type: "AWS" },
    },
  )
  const text = ui.container.textContent ?? ""
  assert.doesNotMatch(text, /Development \/ testing backend/)
  assert.doesNotMatch(text, /Unsupported KMS backend/)
})

test("disabling an enabled KMS key rechecks kms:DisableKey before it mutates", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] } })
  await ui.click("Disable")
  await ui.click("Disable Key")
  assert.deepEqual(
    ui.checks.find(({ action }) => action === "kms:DisableKey"),
    { action: "kms:DisableKey", context: { keyId: "key-1" } },
  )
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "disableKey"),
    [{ method: "disableKey", args: ["key-1"] }],
  )
})

test("enabling a disabled KMS key asks for kms:EnableKey and never for kms:DeleteKey", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsKeyList: { keys: [{ key_id: "key-1", status: "Disabled" }] } })
  await ui.click("Enable")
  await ui.click("Enable Key")
  const actions = ui.checks.map(({ action }) => action)
  assert.equal(actions.includes("kms:EnableKey"), true)
  assert.equal(actions.includes("kms:DeleteKey"), false)
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "enableKey"),
    [{ method: "enableKey", args: ["key-1"] }],
  )
})

test("backend capabilities hide key lifecycle actions the KMS backend cannot perform", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      kmsDetailedStatus: {
        backend_type: "Static",
        capabilities: { enable_disable: false, rotate: false },
      },
    },
  )
  const labels = Array.from(ui.container.querySelectorAll("button")).map((node) => node.textContent?.trim())
  assert.equal(labels.includes("Disable"), false)
  assert.equal(labels.includes("Rotate"), false)
})

test("an absent capability matrix keeps lifecycle actions available instead of disabling them", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      kmsDetailedStatus: { backend_type: "Local" },
    },
  )
  const labels = Array.from(ui.container.querySelectorAll("button")).map((node) => node.textContent?.trim())
  assert.equal(labels.includes("Disable"), true)
  assert.equal(labels.includes("Rotate"), true)
})

test("a usable key reported as Active still offers Disable", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsKeyList: { keys: [{ key_id: "key-1", status: "Active" }] } })
  const labels = Array.from(ui.container.querySelectorAll("button")).map((node) => node.textContent?.trim())
  assert.equal(labels.includes("Disable"), true)
  assert.equal(labels.includes("Enable"), false)
})

test("rotating a key that is pending deletion is not offered", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsKeyList: { keys: [{ key_id: "key-1", status: "PendingDeletion" }] } })
  const labels = Array.from(ui.container.querySelectorAll("button")).map((node) => node.textContent?.trim())
  assert.equal(labels.includes("Rotate"), false)
  assert.equal(labels.includes("Cancel Deletion"), true)
})

test("table commits recheck the actual namespace and table before changing metadata", async (t) => {
  const identifier = { namespace: ["sales", "quarter"], name: "orders" }
  const ui = await mount(
    t,
    TableCommitDialog,
    { bucket: "warehouse", identifier, canCommit: true },
    { freshAllowed: () => false },
  )
  await ui.click("Commit table")
  assert.deepEqual(ui.checks[0], {
    action: "admin:CommitTable",
    context: { bucket: "warehouse", objectKey: "namespaces/sales/quarter/tables/orders" },
  })
  assert.equal(
    ui.requests.some(({ method }) => method === "commitTable"),
    false,
  )
})

test("view creation uses the same parent namespace authorization as table creation", async (t) => {
  const ui = await mount(
    t,
    ViewDialog,
    { bucket: "warehouse", namespace: ["sales"], mode: "create", canSubmit: true },
    { freshAllowed: () => false },
  )
  await ui.change("table-catalog-view-name", "revenue")
  await ui.click("Create view")
  assert.deepEqual(ui.checks[0], {
    action: "admin:CreateTable",
    context: { bucket: "warehouse", objectKey: "namespaces/sales" },
  })
  assert.equal(
    ui.requests.some(({ method }) => method === "createView"),
    false,
  )
})

test("a denied rekey action disables the sweep entry", async (t) => {
  const ui = await mount(t, RekeyCard, { rewrapSupported: true }, { allowed: (action) => action !== "kms:Rekey" })
  assert.equal(ui.button("Start Rekey Sweep").disabled, true)
  assert.deepEqual(ui.reads, [])
})

test("rekey confirmation rechecks permission before starting the sweep", async (t) => {
  const ui = await mount(t, RekeyCard, { rewrapSupported: true }, { freshAllowed: (action) => action !== "kms:Rekey" })
  const buttons = () =>
    Array.from(ui.container.querySelectorAll("button")).filter((button) => button.textContent === "Start Rekey Sweep")
  await React.act(async () => buttons()[0]!.click())
  await React.act(async () => buttons().at(-1)!.click())
  assert.equal(ui.checks[0]?.action, "kms:Rekey")
  assert.equal(
    ui.requests.some(({ method }) => method === "startRekey"),
    false,
  )
})

test("rekey cancellation rechecks the cluster rekey action before mutation", async (t) => {
  const ui = await mount(
    t,
    RekeyCard,
    { rewrapSupported: true },
    { rekeyState: "running", freshAllowed: (action) => action !== "kms:Rekey" },
  )
  await ui.click("Cancel Sweep")
  assert.equal(ui.checks[0]?.action, "kms:Rekey")
  assert.equal(
    ui.requests.some(({ method }) => method === "cancelRekey"),
    false,
  )
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

test("conditional IAM import confirms the current file once, rechecks permission and reports partial results", async (t) => {
  const calls: string[] = []
  const ui = await mount(
    t,
    ImportExportPage,
    {},
    {
      previewIamConfig: async (file) => {
        calls.push("preview " + file.name)
        return {
          name: "operations/preview-" + file.name,
          counts: { applied: 0, skipped: 1, failed: 0, unconfirmed: 0 },
          async apply() {
            calls.push("apply " + file.name)
            return {
              name: "operations/apply-" + file.name,
              counts: { applied: 0, skipped: 0, failed: 0, unconfirmed: 1 },
            }
          },
        }
      },
    },
  )
  await ui.chooseFile(new File(["one"], "one.zip"))
  await ui.click("Preview", true)
  assert.ok(ui.container.textContent.includes("Validated"))
  await ui.chooseFile(new File(["two"], "two.zip"))
  assert.equal(ui.container.textContent.includes("Validated"), false)
  await ui.click("Preview")
  await ui.click("Import Now", true)
  assert.deepEqual(calls, ["preview one.zip", "preview two.zip", "apply two.zip"])
  assert.deepEqual(
    ui.checks.map(({ action }) => action),
    Array(3).fill("admin:ImportIAM"),
  )
  assert.ok(ui.container.textContent.includes("Review the incomplete IAM import"))
  assert.ok(ui.container.textContent.includes("Unconfirmed"))
  assert.equal(
    ui.requests.some(({ method }) => method === "importIamConfig"),
    false,
  )
  assert.equal(ui.button("Preview").disabled, true)
})

test("a rejected IAM preview or withdrawn permission never applies or switches protocols", async (t) => {
  let attempts = 0
  const ui = await mount(
    t,
    ImportExportPage,
    {},
    {
      freshAllowed: () => ++attempts < 3,
      previewIamConfig: async (file) =>
        file.name === "invalid.zip"
          ? { name: "operations/invalid", counts: { applied: 0, skipped: 0, failed: 1, unconfirmed: 0 } }
          : {
              name: "operations/valid",
              counts: { applied: 0, skipped: 1, failed: 0, unconfirmed: 0 },
              async apply() {
                attempts++
                throw new Error("unexpected apply")
              },
            },
    },
  )
  await ui.chooseFile(new File(["one"], "invalid.zip"))
  await ui.click("Preview")
  assert.ok(ui.container.textContent.includes("Validation failed"))
  assert.equal(ui.button("Preview").disabled, true)
  await ui.chooseFile(new File(["two"], "valid.zip"))
  await ui.click("Preview")
  await ui.click("Import Now")
  assert.equal(attempts, 3)
  assert.equal(ui.button("Preview").disabled, false)
  assert.equal(
    ui.requests.some(({ method }) => method === "importIamConfig"),
    false,
  )
})

test("IAM results are read only when expanded, recheck permission and clear old rows on denial", async (t) => {
  const calls: string[] = []
  let granted = true
  let forbidden = false
  const ui = await mount(
    t,
    ImportExportPage,
    {},
    {
      freshAllowed: () => granted,
      previewIamConfig: async () => ({
        name: "operations/preview",
        counts: { applied: 0, skipped: 2, failed: 0, unconfirmed: 0 },
        async apply() {
          throw new Error("not submitted while reviewing results")
        },
        async results() {
          calls.push("first")
          return {
            items: [{ name: "operations/preview/results/0", sequence: "1", kind: "Group policies", state: "skipped" }],
            async next() {
              calls.push("second")
              if (forbidden) throw Object.assign(new Error("undisclosed"), { status: 403 })
              return {
                items: [
                  { name: "operations/preview/results/1", sequence: "2", kind: "User policies", state: "skipped" },
                ],
              }
            },
          }
        },
      }),
    },
  )
  await ui.chooseFile(new File(["one"], "one.zip"))
  await ui.click("Preview")
  assert.deepEqual(calls, [])
  await ui.click("Details", true)
  assert.match(ui.container.textContent, /1 Group policies/)
  await ui.click("Next", true)
  assert.match(ui.container.textContent, /2 User policies/)
  await ui.click("Previous")
  assert.match(ui.container.textContent, /1 Group policies/)
  assert.deepEqual(calls, ["first", "second"])
  granted = false
  await ui.click("Next")
  assert.match(ui.container.textContent, /Access Denied/)
  assert.equal(ui.button("Import Now").disabled, true)
  assert.doesNotMatch(ui.container.textContent, /1 Group policies|2 User policies/)
  granted = true
  await ui.click("Refresh")
  assert.equal(ui.button("Import Now").disabled, false)
  forbidden = true
  await ui.click("Next")
  assert.match(ui.container.textContent, /Access Denied/)
  assert.equal(ui.button("Import Now").disabled, true)
  assert.doesNotMatch(ui.container.textContent, /1 Group policies|undisclosed/)
  await ui.click("Refresh")
  assert.equal(ui.button("Import Now").disabled, false)
  assert.match(ui.container.textContent, /1 Group policies/)
  assert.deepEqual(calls, ["first", "second", "first", "second", "first"])
  assert.ok(ui.checks.every(({ action }) => action === "admin:ImportIAM"))
  assert.equal(ui.requests.length, 0)
})

test("IAM operation receipt loss exposes only status refresh, even when the first lookup fails", async (t) => {
  const calls: string[] = []
  const ui = await mount(
    t,
    ImportExportPage,
    {},
    {
      previewIamConfig: async () => ({
        name: "operations/preview",
        counts: { applied: 0, skipped: 1, failed: 0, unconfirmed: 0 },
        async apply() {
          calls.push("apply")
          throw new IamImportLookup("operations/apply", async () => {
            calls.push("read")
            if (calls.length === 2) throw new Error("not ready")
            return { name: "operations/apply", counts: { applied: 1, skipped: 0, failed: 0, unconfirmed: 0 } }
          })
        },
      }),
    },
  )
  await ui.chooseFile(new File(["one"], "one.zip"))
  await ui.click("Preview")
  await ui.click("Import Now", true)
  assert.match(ui.container.textContent, /operations\/apply/)
  assert.doesNotMatch(ui.container.textContent, /operations\/preview/)
  assert.equal(ui.button("Preview").disabled, true)
  await ui.click("Refresh Status", true)
  assert.equal(ui.button("Preview").disabled, true)
  await ui.click("Refresh Status")
  assert.match(ui.container.textContent, /IAM import results/)
  assert.deepEqual(calls, ["apply", "read", "read"])
  assert.equal(ui.requests.length, 0)
})

test("IAM import synchronously locks permission checks and freezes the selected file", async (t) => {
  const permission = deferred<boolean>()
  const ui = await mount(t, ImportExportPage, {}, { freshAllowed: () => permission.promise })
  const original = new File(["original"], "first.zip")
  const replacement = new File(["replacement"], "replacement.zip")
  await ui.chooseFile(original)
  await ui.click("Preview", true)
  assert.equal(ui.checks.length, 1)
  assert.equal(ui.button("Importing…").disabled, true)
  assert.equal(ui.button("Remove").disabled, true)
  assert.equal(ui.container.querySelector('[data-upload-disabled="true"]') !== null, true)
  await ui.chooseFile(replacement)
  assert.ok(ui.container.textContent.includes("first.zip"))
  assert.equal(ui.container.textContent.includes("replacement.zip"), false)
  await React.act(async () => permission.resolve(true))
  const imports = ui.requests.filter(({ method }) => method === "previewIamConfig")
  assert.equal(imports.length, 1)
  assert.equal(imports[0]?.args[0], original)
  assert.equal(ui.button("Preview").disabled, true)
})

test("denied import authorization releases the lock and preserves the file for retry", async (t) => {
  const permission = deferred<boolean>()
  let attempts = 0
  const ui = await mount(t, ImportExportPage, {}, { freshAllowed: () => (attempts++ ? true : permission.promise) })
  const file = new File(["fixture"], "retry.zip")
  await ui.chooseFile(file)
  await ui.click("Preview", true)
  await React.act(async () => permission.resolve(false))
  assert.equal(
    ui.requests.some(({ method }) => method === "previewIamConfig"),
    false,
  )
  assert.equal(ui.button("Preview").disabled, false)
  assert.ok(ui.container.textContent.includes("retry.zip"))
  await ui.click("Preview")
  assert.equal(ui.requests.filter(({ method }) => method === "previewIamConfig").length, 1)
  assert.equal(ui.checks.length, 2)
})

test("a failed IAM import releases the pending state without losing the selected file", async (t) => {
  const imported = deferred<unknown>()
  const ui = await mount(t, ImportExportPage, {}, { importWait: imported.promise })
  const original = new File(["fixture"], "failed.zip")
  await ui.chooseFile(original)
  await ui.click("Preview", true)
  assert.equal(ui.requests.filter(({ method }) => method === "previewIamConfig").length, 1)
  assert.equal(ui.button("Importing…").disabled, true)
  await React.act(async () => imported.reject(new Error("import failed")))
  assert.equal(ui.button("Preview").disabled, false)
  assert.ok(ui.container.textContent.includes("failed.zip"))
  assert.equal(ui.button("Remove").disabled, false)
})

test("namespace creation retains normalized segments while querying the warehouse authorization root", async (t) => {
  const expected = { bucket: "warehouse", objectKey: "" }
  const ui = await mount(
    t,
    NamespaceDialog,
    { bucket: "warehouse", canCreate: true },
    {
      allowed: (action, context) => action === "admin:SetTableNamespace" && context?.objectKey === expected.objectKey,
    },
  )
  await ui.change("table-catalog-namespace", " sales. quarter ")
  assert.equal(ui.button("Create namespace").disabled, false)
  await ui.click("Create namespace")
  assert.deepEqual(ui.checks[0], { action: "admin:SetTableNamespace", context: expected })
  assert.deepEqual(ui.requests.find(({ method }) => method === "createNamespace")?.args.slice(0, 2), [
    "warehouse",
    ["sales", "quarter"],
  ])
})

test("namespace updates keep their exact namespace resource rather than inheriting creation root access", async (t) => {
  const expected = { bucket: "warehouse", objectKey: "namespaces/sales/quarter" }
  const ui = await mount(
    t,
    NamespaceDialog,
    { bucket: "warehouse", initialNamespace: { namespace: ["sales", "quarter"] }, canUpdate: true },
    {
      allowed: (action, context) =>
        action === "admin:UpdateTableNamespaceProperties" && context?.objectKey === expected.objectKey,
    },
  )
  assert.equal(ui.button("Save changes").disabled, false)
  await ui.click("Save changes")
  assert.deepEqual(ui.checks[0], { action: "admin:UpdateTableNamespaceProperties", context: expected })
  assert.equal(ui.requests[0]?.method, "updateNamespaceProperties")
})

test("table creation outside the granted parent namespace stays unavailable", async (t) => {
  const ui = await mount(
    t,
    TableDialog,
    { bucket: "warehouse", namespace: ["private"], canCreate: true },
    {
      allowed: (action, context) => action === "admin:CreateTable" && context?.objectKey === "namespaces/sales",
    },
  )
  await ui.change("table-catalog-table-name", "orders")
  assert.equal(ui.button("Create table").disabled, true)
  assert.equal(ui.requests.length, 0)
})

test("an explicit custom table location requires its separate claim permission", async (t) => {
  const ui = await mount(
    t,
    TableDialog,
    { bucket: "warehouse", namespace: ["sales"], canCreate: true },
    {
      allowed: (action) => action !== "admin:ClaimTableLocation",
    },
  )
  await ui.change("table-catalog-table-name", "orders")
  assert.equal(ui.button("Create table").disabled, false)
  await ui.change("table-catalog-table-location", "s3://warehouse/custom/data/")
  assert.equal(ui.button("Create table").disabled, true)
})

test("a revoked custom location claim prevents table creation after parent authorization succeeds", async (t) => {
  const ui = await mount(
    t,
    TableDialog,
    { bucket: "warehouse", namespace: ["sales"], canCreate: true },
    {
      freshAllowed: (action) => action !== "admin:ClaimTableLocation",
    },
  )
  await ui.change("table-catalog-table-name", "orders")
  await ui.change("table-catalog-table-location", "s3://warehouse/custom%2Fraw/data/")
  await ui.click("Create table")
  assert.deepEqual(ui.checks, [
    { action: "admin:CreateTable", context: { bucket: "warehouse", objectKey: "namespaces/sales" } },
    { action: "admin:ClaimTableLocation", context: { bucket: "warehouse", objectKey: "custom%2Fraw/data" } },
  ])
  assert.equal(
    ui.requests.some(({ method }) => method === "createTable"),
    false,
  )
})

test("custom table locations authorize the raw prefix and preserve the original location in the payload", async (t) => {
  const ui = await mount(t, TableDialog, { bucket: "warehouse", namespace: ["sales"], canCreate: true })
  await ui.change("table-catalog-table-name", "orders")
  await ui.change("table-catalog-table-location", " s3://warehouse/custom%2Fraw/data/ ")
  await ui.click("Create table")
  assert.deepEqual(ui.checks[1], {
    action: "admin:ClaimTableLocation",
    context: { bucket: "warehouse", objectKey: "custom%2Fraw/data" },
  })
  const payload = ui.requests.find(({ method }) => method === "createTable")?.args[2] as
    | { location?: string }
    | undefined
  assert.equal(payload?.location, "s3://warehouse/custom%2Fraw/data/")
})

for (const [methods, offered] of [
  [["ListUsers", "GetGroup"], false],
  [["ListUsers", "ListGroups", "AddGroupMembers"], true],
  [["ListUsers", "ListGroups", "BatchModifyGroupMembers"], false],
  [["ListUsers", "ListGroups", "BatchModifyGroupMembers", "GetOperation"], true],
] as const) {
  test("Add to Group requires a complete V5 capability set: " + methods.join(", "), async (t) => {
    const ui = await mount(t, UsersPage, {}, { iamMethods: [...methods] })
    const button = Array.from(ui.container.querySelectorAll("button")).find(
      (item) => item.textContent === "Add to Group",
    )
    assert.equal(!!button && !button.disabled, offered)
    assert.deepEqual(ui.requests, [])
  })
}

test("a distributed group lookup does not expose unsupported group creation", async (t) => {
  const ui = await mount(t, UserGroupsPage, {}, { iamMethods: ["GetGroup"] })
  const button = Array.from(ui.container.querySelectorAll("button")).find(
    (item) => item.textContent === "Add User Group",
  )
  assert.ok(!button || button.disabled)
  assert.match(ui.container.textContent ?? "", /Group Name/)
  assert.doesNotMatch(ui.container.textContent ?? "", /Failed to get data|Retry/)
  assert.deepEqual(ui.requests, [])
})

test("distributed policy controls keep conditional create and edit without offering unsupported deletion", async (t) => {
  const ui = await mount(
    t,
    PoliciesPage,
    {},
    { iamMethods: ["GetPolicy", "ListPolicies", "UpdatePolicy", "CreatePolicy"] },
  )
  assert.match(ui.container.textContent ?? "", /Edit/)
  assert.match(ui.container.textContent ?? "", /New Policy/)
  assert.doesNotMatch(ui.container.textContent ?? "", /Delete/)
  assert.deepEqual(ui.requests, [])
})

test("a 503 from IAM discovery keeps group actions disabled until an explicit retry succeeds", async (t) => {
  let attempts = 0
  let respond!: (has: (method: string) => boolean) => void
  const ui = await mount(
    t,
    UserGroupsPage,
    {},
    {
      getIamActions: async () => {
        if (++attempts === 1) throw Object.assign(new Error("private probe details"), { status: 503 })
        return new Promise((resolve) => {
          respond = resolve
        })
      },
    },
  )
  assert.equal(attempts, 1)
  assert.match(ui.container.querySelector('[role="alert"]')?.textContent ?? "", /Failed to get data/)
  assert.doesNotMatch(ui.container.textContent ?? "", /private probe details|Group Name|View/)
  assert.equal(ui.button("Add User Group").disabled, true)
  await ui.click("Retry")
  assert.equal(attempts, 2)
  assert.equal(ui.button("Add User Group").disabled, true)
  assert.doesNotMatch(ui.container.textContent ?? "", /Retry|Group Name|View/)
  await React.act(async () => respond((method) => ["ListGroups", "GetGroup", "CreateGroup"].includes(method)))
  assert.equal(ui.button("Add User Group").disabled, false)
  assert.equal(ui.button("View").disabled, false)
  assert.doesNotMatch(ui.container.textContent ?? "", /Failed to get data|Retry/)
  assert.deepEqual(ui.requests, [])
})

test("a failed IAM probe blocks user creation and retry preserves the unsaved credentials", async (t) => {
  let attempts = 0
  const ui = await mount(
    t,
    UserNewForm,
    {},
    {
      createUserV5: true,
      getIamActions: async () => {
        if (++attempts === 1) throw Object.assign(new Error("private probe details"), { status: 503 })
        return (method) => method === "CreateUser"
      },
    },
  )
  await ui.change("new-user-access-key", "draft-user")
  await ui.change("new-user-password", "draft password")
  assert.equal(ui.button("Submit").disabled, true)
  assert.equal(ui.button("Retry").type, "button")
  await ui.click("Retry")
  assert.equal(attempts, 2)
  assert.equal(ui.button("Submit").disabled, false)
  assert.equal(ui.container.querySelector<TestInputElement>("#new-user-access-key")?.value, "draft-user")
  assert.equal(ui.container.querySelector<TestInputElement>("#new-user-password")?.value, "draft password")
  assert.deepEqual(ui.requests, [])
  assert.deepEqual(ui.checks, [])
})

test("a selected user with a conditional delete cannot be removed until IAM discovery recovers", async (t) => {
  let attempts = 0
  const ui = await mount(
    t,
    UsersPage,
    {},
    {
      getIamActions: async () => {
        if (++attempts < 3) throw Object.assign(new Error("unavailable"), { status: 503 })
        return (method) => method === "DeleteUser"
      },
    },
  )
  assert.equal(ui.button("Delete Selected").disabled, true)
  await ui.click("Retry")
  assert.equal(attempts, 2)
  assert.equal(ui.button("Delete Selected").disabled, true)
  await ui.click("Retry")
  assert.equal(attempts, 3)
  assert.equal(ui.button("Delete Selected").disabled, false)
  assert.doesNotMatch(ui.container.textContent ?? "", /Failed to get data|Retry/)
  assert.deepEqual(ui.requests, [])
  assert.deepEqual(ui.checks, [])
})

test("UsersPage hides Edit for group-only admins when USER_ACCESS_POLICIES_ONLY is advertised", async (t) => {
  const iamMethods = ["ListUsers", "GetUser", "SetUserAccess", "ListGroups", "ListPolicies"]
  const hasEdit = (ui: Awaited<ReturnType<typeof mount>>) =>
    Array.from(ui.container.querySelectorAll("button")).some((node) => node.textContent?.trim() === "Edit")

  for (const groupAction of ["admin:AddUserToGroup", "admin:RemoveUserFromGroup"] as const) {
    const groupOnly = {
      iamMethods,
      allowed: (action: string) =>
        ["admin:ListUsers", "admin:GetUser", "admin:ListGroups", groupAction].includes(action),
      canCapability: (capability: string) =>
        groupAction === "admin:AddUserToGroup" && capability === "users.assignGroups",
    }

    await t.test(`${groupAction} is hidden under USER_ACCESS_POLICIES_ONLY`, async (subtest) => {
      const ui = await mount(subtest, UsersPage, {}, { ...groupOnly, iamFeatures: ["USER_ACCESS_POLICIES_ONLY"] })
      assert.equal(hasEdit(ui), false)
    })

    await t.test(`${groupAction} stays editable without USER_ACCESS_POLICIES_ONLY`, async (subtest) => {
      const ui = await mount(subtest, UsersPage, {}, { ...groupOnly, iamFeatures: [] })
      assert.equal(hasEdit(ui), true)
    })
  }

  await t.test("policy editors stay editable under USER_ACCESS_POLICIES_ONLY", async (subtest) => {
    const ui = await mount(
      subtest,
      UsersPage,
      {},
      {
        iamMethods,
        iamFeatures: ["USER_ACCESS_POLICIES_ONLY"],
        allowed: (action) =>
          ["admin:ListUsers", "admin:GetUser", "admin:ListUserPolicies", "admin:AttachUserOrGroupPolicy"].includes(
            action,
          ),
        canCapability: (capability) => capability === "users.policy.edit",
      },
    )
    assert.equal(hasEdit(ui), true)
  })
})

test("UserEditForm skips loading user details for group-plus-key-only admins under USER_ACCESS_POLICIES_ONLY", async (t) => {
  const ui = await mount(
    t,
    UserEditForm,
    { row: { accessKey: "alice" } },
    {
      iamMethods: ["GetUser", "SetUserAccess", "ListGroups", "ListServiceAccounts"],
      iamFeatures: ["USER_ACCESS_POLICIES_ONLY"],
      allowed: (action) =>
        ["admin:GetUser", "admin:ListGroups", "admin:AddUserToGroup", "admin:ListServiceAccounts"].includes(action),
      conditionalUser: true,
      conditionalAccess: "policies-only",
    },
  )
  assert.deepEqual(ui.reads, [])
  assert.match(ui.container.textContent ?? "", /Access Keys/)
  assert.doesNotMatch(ui.container.textContent ?? "", /Groups/)
})

test("SSE KMS backend picker omits Static when configurable and keeps pre-existing Static read-only", async (t) => {
  await t.test("not configured omits Static and defaults to a supported backend", async (subtest) => {
    const ui = await mount(
      subtest,
      SsePage,
      {},
      {
        kmsStatus: {
          status: "NotConfigured",
          backend_type: null,
          healthy: null,
          config_summary: null,
        },
      },
    )
    assert.equal(ui.container.querySelector('[data-select-item="static"]'), null)
    for (const backend of ["local", "vault-kv2", "vault-transit", "aws"]) {
      const item = ui.container.querySelector(`[data-select-item="${backend}"]`)
      assert.ok(item, `expected selectable KMS backend ${backend}`)
      assert.equal(item.getAttribute("data-disabled"), null)
    }
    const select = ui.container.querySelector("[data-select-value]")
    assert.equal(select?.getAttribute("data-select-value"), "vault-transit")
    assert.equal(select?.getAttribute("data-disabled"), null)
  })

  await t.test("pre-existing Static status stays read-only and non-selectable", async (subtest) => {
    const ui = await mount(
      subtest,
      SsePage,
      {},
      {
        kmsStatus: {
          status: "Running",
          backend_type: "Static",
          healthy: true,
          config_summary: {
            backend_type: "Static",
            default_key_id: "static-key",
            backend_summary: { backend_type: "static", key_id: "static-key" },
          },
        },
        kmsDetailedStatus: {
          backend_type: "Static",
          capabilities: { enable_disable: false, rotate: false },
        },
      },
    )
    assert.match(ui.container.textContent ?? "", /Backend: Static/)
    assert.match(ui.container.textContent ?? "", /Static single-key \(built-in, dev\/testing only\)/)
    const select = ui.container.querySelector("[data-select-value]")
    assert.equal(select?.getAttribute("data-select-value"), "static")
    assert.equal(select?.getAttribute("data-disabled"), "true")
    const staticItem = ui.container.querySelector('[data-select-item="static"]')
    assert.equal(staticItem?.getAttribute("data-disabled"), "true")
    assert.equal(ui.button("Reconfigure KMS").disabled, true)
  })
})

test("KMS deletion-only preparation waits for the scoped decision and rechecks the default key", async (t) => {
  let decision: "pending" | "denied" = "pending"
  const status = {
    status: "Running",
    backend_type: "Local",
    healthy: true,
    config_summary: {
      backend_type: "Local",
      default_key_id: "other",
      backend_summary: { key_dir: "/fixture/keys", file_permissions: 384 },
    },
  }
  const prepared: string[] = []
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsStatus: status,
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      allowed: (action) => action !== "kms:DescribeKey",
      capabilityState: (capability) => (capability === "kms.describe" ? decision : "allowed"),
      prepareKeyAction: async (action, key, _days, source) => {
        prepared.push([action, key.key_id, source].join("/"))
        return async () => {
          prepared.push("write")
          return { state: "SUCCEEDED" as const }
        }
      },
    },
  )
  await ui.click("Schedule Deletion")
  assert.deepEqual(prepared, [])
  assert.equal(ui.button("Schedule Key Deletion").disabled, true)
  decision = "denied"
  await ui.rerender({})
  await React.act(async () => {})
  assert.equal(ui.button("Schedule Key Deletion").disabled, false)
  const reads = ui.reads.filter((item) => item === "status").length
  status.config_summary.default_key_id = "key-1"
  await ui.click("Schedule Key Deletion")
  assert.equal(ui.reads.filter((item) => item === "status").length, reads + 1)
  assert.deepEqual(prepared, ["scheduleDelete/key-1/deleteRevision"])
  assert.ok(ui.errors.includes("Cannot delete the default SSE key. Choose another default key first."))
  assert.equal(ui.button("Schedule Key Deletion").disabled, true)
})

for (const describeState of ["pending", "unknown"] as const) {
  test(`KMS deletion impact gate fails closed while DescribeKey is ${describeState}`, async (t) => {
    let prepares = 0
    const ui = await mount(
      t,
      SsePage,
      {},
      {
        kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
        allowed: (action) => action !== "kms:DescribeKey",
        prepareKeyAction: async () => {
          prepares++
          return async () => ({ state: "SUCCEEDED" as const })
        },
        capabilityState: (capability) => (capability === "kms.describe" ? describeState : "allowed"),
      },
    )
    await React.act(async () => {})
    await ui.click("Schedule Deletion")
    await React.act(async () => {})
    assert.equal(
      ui.requests.some(({ method }) => method === "getKeyDetails"),
      false,
    )
    assert.equal(prepares, 0)
    assert.match(ui.container.textContent ?? "", /Checking configuration references/)
    assert.equal(ui.button("Schedule Key Deletion").disabled, true)
  })
}

const stoppedBackupStatus = {
  service_status: "Configured",
  backend: "local",
  responsibility: "full-material",
  export_supported: true,
  deployment_identity: "deployment-a",
  backup_root: "/backup",
  backup_kek_configured: true,
  backup_kek_id: "kek-1",
  backup_kek_version: 1,
  target_key_dir: "/keys",
  unavailable_reason: null,
}

test("KMS local backup status renders readiness and creating a backup rechecks kms:Backup", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {})
  await React.act(async () => {})
  const text = () => ui.container.textContent ?? ""
  assert.match(text(), /KMS Backup & Restore/)
  assert.match(text(), /Full material/)
  assert.match(text(), /kek-1/)
  assert.match(text(), /\/keys/)

  await ui.change("kms-backup-id", ".hidden")
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.match(text(), /Use 1–128 letters/)

  await ui.change("kms-backup-id", "backup-custom")
  assert.equal(ui.button("Create Backup").disabled, false)
  await ui.click("Create Backup")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "createKmsLocalBackup"),
    [{ method: "createKmsLocalBackup", args: ["backup-custom"] }],
  )
  assert.ok(ui.checks.some(({ action }) => action === "kms:Backup"))
  assert.match(text(), /Backup Created/)
  assert.match(text(), /abc123/)
})

test("KMS local backup controls stay hidden without kms:Backup", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { allowed: (action) => action === "kms:Restore" })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore from Backup/)
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Create Backup",
    ),
    false,
  )
})

test("KMS local restore controls stay hidden without kms:Restore", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { allowed: (action) => action === "kms:Backup" })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Create Backup/)
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Preview Restore",
    ),
    false,
  )
})

test("KMS local restore previews are zero-write and execution requires both explicit confirmations", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { kmsBackupStatus: stoppedBackupStatus })
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-generation", "42")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "dryRunKmsLocalRestore"),
    [{ method: "dryRunKmsLocalRestore", args: [{ bundle: "backup-1", observed_generation: "42" }] }],
  )
  assert.ok(ui.checks.some(({ action }) => action === "kms:Restore"))
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(
    ui.requests.some(({ method }) => method === "restoreLocalKms"),
    false,
  )

  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  await ui.click("Restore from Bundle")
  assert.ok(ui.container.querySelector("#kms-restore-confirm-backup-id"))
  assert.equal(ui.button("Restore KMS").disabled, true)
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  assert.equal(ui.button("Restore KMS").disabled, true)
  await ui.change("kms-restore-confirm-backup-id", "wrong")
  await ui.changeSelect("kms-restore-conflict-policy", "restore-into-empty-target")
  assert.equal(ui.button("Restore KMS").disabled, true)
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  assert.equal(ui.button("Restore KMS").disabled, false)
  await ui.click("Restore KMS")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "restoreLocalKms"),
    [
      {
        method: "restoreLocalKms",
        args: [
          {
            bundle: "backup-1",
            observed_generation: "42",
            plan_id: "a".repeat(64),
            confirm_backup_id: "backup-1",
            confirm_conflict_policy: "restore-into-empty-target",
          },
        ],
      },
    ],
  )
  const restoredText = ui.container.textContent ?? ""
  assert.match(restoredText, /Restore Completed/)
  assert.match(restoredText, /backup-1/)
  assert.match(restoredText, /42/)
  assert.match(restoredText, /key-1/)
  assert.match(restoredText, /Salt restored/)
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
})

test("KMS local restore rejects a stale plan and requires a fresh preview and confirmation", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    {
      kmsBackupStatus: stoppedBackupStatus,
      kmsRestoreError: Object.assign(new Error("Preview again"), { status: 412 }),
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-generation", "18446744073709551615")
  await ui.click("Preview Restore")
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "restore-into-empty-target")
  await ui.click("Restore KMS")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "restoreLocalKms").map(({ args }) => args[0]),
    [
      {
        bundle: "backup-1",
        plan_id: "a".repeat(64),
        observed_generation: "18446744073709551615",
        confirm_backup_id: "backup-1",
        confirm_conflict_policy: "restore-into-empty-target",
      },
    ],
  )
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.match(ui.container.textContent ?? "", /Preview again/)
  await ui.click("Preview Restore")
  await ui.click("Restore from Bundle")
  assert.equal(ui.button("Restore KMS").disabled, true)
  assert.equal(ui.requests.filter(({ method }) => method === "restoreLocalKms").length, 1)
})

test("KMS local restore preview rechecks permission before any dry-run request", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { freshAllowed: (action) => action !== "kms:Restore" })
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.ok(ui.checks.some(({ action }) => action === "kms:Restore"))
  assert.equal(
    ui.requests.some(({ method }) => method === "dryRunKmsLocalRestore"),
    false,
  )
  assert.ok(ui.errors.includes("Access Denied"))
})

test("KMS local running service allows previews but blocks abort until stopped", async (t) => {
  let status = { ...stoppedBackupStatus, service_status: "Running" }
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Running:first" },
    { kmsBackupStatus: () => status },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.equal(ui.button("Preview Restore").disabled, false)
  assert.equal(ui.button("Abort Restore").disabled, true)
  assert.equal(
    ui.requests.some(({ method }) => method === "abortKmsLocalRestore"),
    false,
  )
  status = stoppedBackupStatus
  await ui.rerender({ statusKey: "Configured:second" })
  await React.act(async () => {})
  assert.equal(ui.button("Abort Restore").disabled, false)
  await ui.click("Abort Restore")
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "abortKmsLocalRestore"),
    [{ method: "abortKmsLocalRestore", args: ["/keys"] }],
  )
})

for (const [state, directory] of [
  ["Error", null],
  ["Configured", "/keys"],
] as const) {
  test(`KMS local abort still checks the directory when local export is unavailable in ${state}`, async (t) => {
    const ui = await mount(
      t,
      KmsLocalBackupRestoreCard,
      {},
      {
        kmsBackupStatus: {
          ...stoppedBackupStatus,
          service_status: state,
          target_key_dir: directory,
          export_supported: false,
          backup_kek_configured: false,
          unavailable_reason: "Local backup configuration is unavailable",
        },
      },
    )
    await React.act(async () => {})
    await ui.change("kms-restore-bundle", "backup-1")
    await ui.change("kms-restore-confirm-target-dir", directory ? "/other" : "   ")
    assert.equal(ui.button("Create Backup").disabled, true)
    assert.equal(ui.button("Preview Restore").disabled, true)
    assert.equal(ui.button("Abort Restore").disabled, true)
    await ui.change("kms-restore-confirm-target-dir", "/keys")
    assert.equal(ui.button("Abort Restore").disabled, false)
    await ui.click("Abort Restore")
    assert.ok(ui.checks.some(({ action }) => action === "kms:Restore"))
    assert.deepEqual(
      ui.requests.filter(({ method }) => method === "abortKmsLocalRestore"),
      [{ method: "abortKmsLocalRestore", args: ["/keys"] }],
    )
  })
}

test("KMS local restore abort requires the configured target key directory and rechecks kms:Restore", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    { kmsBackupStatus: stoppedBackupStatus, freshAllowed: (action) => action !== "kms:Restore" },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-confirm-target-dir", "/wrong")
  assert.equal(ui.button("Abort Restore").disabled, true)
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.equal(ui.button("Abort Restore").disabled, false)
  await ui.click("Abort Restore")
  await React.act(async () => {})
  assert.ok(ui.checks.some(({ action }) => action === "kms:Restore"))
  assert.equal(
    ui.requests.some(({ method }) => method === "abortKmsLocalRestore"),
    false,
  )
  assert.ok(ui.errors.includes("Access Denied"))
})

test("KMS local restore abort sends the confirmed target key directory", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { kmsBackupStatus: stoppedBackupStatus })
  await React.act(async () => {})
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  await ui.click("Abort Restore")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "abortKmsLocalRestore"),
    [{ method: "abortKmsLocalRestore", args: ["/keys"] }],
  )
})

test("KMS local backup creation rechecks kms:Backup before mutation", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { freshAllowed: (action) => action !== "kms:Backup" })
  await React.act(async () => {})
  await ui.click("Create Backup")
  await React.act(async () => {})
  assert.ok(ui.checks.some(({ action }) => action === "kms:Backup"))
  assert.equal(
    ui.requests.some(({ method }) => method === "createKmsLocalBackup"),
    false,
  )
  assert.ok(ui.errors.includes("Access Denied"))
})

test("KMS local backup status unavailability disables backup and restore actions", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    {
      kmsBackupStatus: {
        service_status: "Running",
        backend: "local",
        responsibility: "full-material",
        export_supported: true,
        deployment_identity: "deployment-a",
        backup_root: "/backup",
        backup_kek_configured: true,
        backup_kek_id: "kek-1",
        backup_kek_version: 1,
        target_key_dir: "/keys",
        unavailable_reason: "RUSTFS_KMS_BACKUP_KEK is not set; KMS backup and restore are disabled until it is",
      },
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.match(ui.container.textContent ?? "", /RUSTFS_KMS_BACKUP_KEK is not set/)
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
})

test("KMS local backup actions wait for backup status before enabling", async (t) => {
  const pendingStatus = deferred<Record<string, unknown>>()
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { kmsBackupStatus: pendingStatus.promise })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Loading backup status…/)
  assert.ok(ui.container.querySelector('[role="status"]'))
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
  await React.act(async () => {
    pendingStatus.resolve({
      service_status: "Running",
      backend: "local",
      responsibility: "full-material",
      export_supported: true,
      deployment_identity: "deployment-a",
      backup_root: "/backup",
      backup_kek_configured: true,
      backup_kek_id: "kek-1",
      backup_kek_version: 1,
      target_key_dir: "/keys",
      unavailable_reason: null,
    })
  })
  assert.equal(ui.button("Create Backup").disabled, false)
  assert.equal(ui.button("Preview Restore").disabled, false)
  assert.equal(ui.button("Abort Restore").disabled, true)
})

test("KMS local restore input validation blocks invalid bundle and generation values", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {})
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", ".hidden")
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.match(ui.container.textContent ?? "", /Use 1–128 letters/)
  assert.equal(
    ui.container.querySelector<TestInputElement>("#kms-restore-bundle")?.getAttribute("aria-invalid"),
    "true",
  )
  assert.equal(
    ui.container.querySelector<TestInputElement>("#kms-restore-bundle")?.getAttribute("aria-describedby"),
    "kms-restore-bundle-help",
  )
  assert.equal(ui.container.querySelector("#kms-restore-bundle-help")?.getAttribute("role"), "alert")
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-generation", "not-a-number")
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.match(ui.container.textContent ?? "", /Enter a non-negative snapshot generation/)
  assert.equal(
    ui.container.querySelector<TestInputElement>("#kms-restore-generation")?.getAttribute("aria-invalid"),
    "true",
  )
})

test("KMS local restore preview renders blockers, conflicts, dependency mismatches and full configuration differences", async (t) => {
  const baseConfig = {
    format_version: 1,
    backend: "local",
    default_key_id: "key-1",
    allow_insecure_dev_defaults: false,
    timeout_secs: 30,
    retry_attempts: 3,
    enable_cache: true,
    backend_reference: { kind: "local", key_dir: "/bundle-keys" },
  }
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    {
      kmsRestoreDryRun: {
        report: {
          backup_id: "backup-1",
          target_deployment_identity: "deployment-a",
          blockers: [{ code: "deployment-mismatch", detail: "bundle came from deployment-b" }],
          conflicts: [{ key_id: "key-1", kind: "key-already-exists", detail: "target already has key-1" }],
          external_mismatches: [{ dependency: "vault transit key", expected: "v1", observed: "v2" }],
        },
        config_comparison: {
          bundle: baseConfig,
          current: { ...baseConfig, backend_reference: { kind: "local", key_dir: "/running-keys" } },
          identical: false,
        },
      },
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  const text = ui.container.textContent ?? ""
  assert.match(text, /Restore preflight found issues/)
  assert.match(text, /deployment-mismatch/)
  assert.match(text, /key-already-exists/)
  assert.match(text, /vault transit key/)
  assert.match(text, /Configuration Comparison/)
  assert.match(text, /Format version/)
  assert.match(text, /Backend reference/)
  assert.match(text, /bundle-keys/)
  assert.match(text, /running-keys/)
  assert.equal(ui.button("Restore from Bundle").disabled, true)
})

test("KMS local restore execution rechecks kms:Restore after the preview", async (t) => {
  let restoreChecks = 0
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    {
      kmsBackupStatus: stoppedBackupStatus,
      freshAllowed: (action) => {
        if (action !== "kms:Restore") return true
        restoreChecks += 1
        return restoreChecks < 2
      },
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "restore-into-empty-target")
  await ui.click("Restore KMS")
  await React.act(async () => {})
  assert.equal(restoreChecks, 2)
  assert.equal(
    ui.requests.some(({ method }) => method === "restoreLocalKms"),
    false,
  )
  assert.ok(ui.errors.includes("Access Denied"))
})

test("KMS local backup rejects unavailable_reason even when export_supported is true", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    {
      kmsBackupStatus: {
        ...stoppedBackupStatus,
        service_status: "Running",
        unavailable_reason: "RUSTFS_KMS_BACKUP_KEK is not set; KMS backup and restore are disabled until it is",
      },
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.match(ui.container.textContent ?? "", /RUSTFS_KMS_BACKUP_KEK is not set/)
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
})

test("KMS local backup status reports unsupported export", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    {
      kmsBackupStatus: {
        ...stoppedBackupStatus,
        service_status: "Running",
        export_supported: false,
        backup_kek_configured: false,
        backup_kek_id: null,
        backup_kek_version: null,
        unavailable_reason: null,
      },
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.match(ui.container.textContent ?? "", /This backend or configuration cannot export a RustFS backup bundle/)
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
})

test("KMS local backup status reports stopped service distinctly", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { kmsBackupStatus: stoppedBackupStatus })
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.match(ui.container.textContent ?? "", /Start KMS to make SSE and key management available/)
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, false)
  assert.equal(ui.button("Abort Restore").disabled, false)
})

test("KMS local backup status error exposes retry and blocks all operations", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { kmsBackupStatus: new Error("status down") })
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.match(ui.container.textContent ?? "", /Failed to load KMS backup status/)
  assert.match(ui.container.textContent ?? "", /status down/)
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
  assert.equal(ui.button("Refresh").disabled, false)
  const statusReads = ui.requests.filter(({ method }) => method === "getKmsLocalBackupStatus").length
  await ui.click("Refresh")
  await React.act(async () => {})
  assert.equal(ui.requests.filter(({ method }) => method === "getKmsLocalBackupStatus").length, statusReads + 1)
})

test("KMS local backup card renders nothing and reads no status without permission", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { allowed: () => false })
  await React.act(async () => {})
  assert.equal((ui.container.textContent ?? "").trim(), "")
  assert.equal(
    ui.requests.some(({ method }) => method === "getKmsLocalBackupStatus"),
    false,
  )
})

test("KMS local restore-only users don't fetch backup status and retain restore and abort controls", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { allowed: (action) => action === "kms:Restore" })
  await React.act(async () => {})
  assert.equal(
    ui.requests.some(({ method }) => method === "getKmsLocalBackupStatus"),
    false,
  )
  assert.match(ui.container.textContent ?? "", /Type the configured target key directory to confirm/)
  assert.doesNotMatch(ui.container.textContent ?? "", /reported by the backup status/)
  assert.equal(ui.button("Abort Restore").disabled, true)
  await ui.change("kms-restore-confirm-target-dir", "/custom/keys")
  assert.equal(ui.button("Abort Restore").disabled, false)
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "dryRunKmsLocalRestore"),
    [{ method: "dryRunKmsLocalRestore", args: [{ bundle: "backup-1" }] }],
  )
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(ui.button("Restore from Bundle").disabled, false)
  await ui.click("Restore from Bundle")
  assert.ok(ui.container.querySelector("#kms-restore-confirm-backup-id"))
})

test("KMS local backup status waits for policy loading", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { hasFetchedPolicy: false })
  await React.act(async () => {})
  assert.equal(
    ui.requests.some(({ method }) => method === "getKmsLocalBackupStatus"),
    false,
  )
  await ui.finishPolicyLoad()
  await React.act(async () => {})
  assert.equal(ui.requests.filter(({ method }) => method === "getKmsLocalBackupStatus").length, 1)
})

test("KMS local restore execution is blocked while KMS is running even after a clean preflight", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {})
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.match(ui.container.textContent ?? "", /Stop the KMS service before restoring a backup bundle/)
  assert.equal(ui.button("Restore from Bundle").disabled, true)
})

test("KMS local restore dialog resets on cancel and input changes clear stale preflight state", async (t) => {
  const ui = await mount(t, KmsLocalBackupRestoreCard, {}, { kmsBackupStatus: stoppedBackupStatus })
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "restore-into-empty-target")
  assert.equal(ui.button("Restore KMS").disabled, false)
  await ui.click("Cancel")
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  assert.equal(
    ui.requests.some(({ method }) => method === "restoreLocalKms"),
    false,
  )
  await ui.click("Restore from Bundle")
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-restore-confirm-backup-id")?.value ?? "", "")
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-restore-conflict-policy")?.value ?? "", "")
  assert.equal(ui.button("Restore KMS").disabled, true)
  await ui.click("Cancel")
  await ui.change("kms-restore-bundle", "backup-2")
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Restore from Bundle",
    ),
    false,
  )
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
})

test("KMS local backup and restore preview errors stay inline and recover controls", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    {
      kmsBackupError: new Error("backup failed"),
      kmsDryRunError: new Error("dry failed"),
    },
  )
  await React.act(async () => {})
  await ui.click("Create Backup")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to create KMS backup/)
  assert.match(ui.container.textContent ?? "", /backup failed/)
  assert.ok(ui.errors.includes("backup failed"))
  assert.equal(ui.button("Create Backup").disabled, false)

  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to preview KMS restore/)
  assert.match(ui.container.textContent ?? "", /dry failed/)
  assert.ok(ui.errors.includes("dry failed"))
  assert.equal(ui.button("Preview Restore").disabled, false)
})

test("KMS local restore and abort errors preserve input and allow retry", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    {
      kmsBackupStatus: stoppedBackupStatus,
      kmsRestoreError: new Error("restore failed"),
      kmsAbortError: new Error("abort failed"),
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "restore-into-empty-target")
  await ui.click("Restore KMS")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to restore KMS/)
  assert.match(ui.container.textContent ?? "", /restore failed/)
  assert.ok(ui.errors.includes("restore failed"))
  assert.equal(ui.button("Restore KMS").disabled, false)
  await ui.click("Cancel")

  await ui.change("kms-restore-confirm-target-dir", "/keys")
  await ui.click("Abort Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to abort KMS restore/)
  assert.match(ui.container.textContent ?? "", /abort failed/)
  assert.ok(ui.errors.includes("abort failed"))
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-restore-confirm-target-dir")?.value, "/keys")
  assert.equal(ui.button("Abort Restore").disabled, false)
})

test("KMS local abort and restore actions exclude each other and abort success clears confirmation", async (t) => {
  const pendingAbort = deferred<Record<string, unknown>>()
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    {},
    { kmsBackupStatus: stoppedBackupStatus, kmsRestoreAbort: pendingAbort.promise },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  await ui.click("Abort Restore")
  assert.equal(ui.button("Abort Restore").disabled, true)
  assert.equal(ui.button("Restore from Bundle").disabled, true)
  await React.act(async () => {
    pendingAbort.resolve({ target_key_dir: "/keys", aborted: true })
  })
  assert.match(ui.container.textContent ?? "", /Restore aborted/)
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-restore-confirm-target-dir")?.value, "")
  assert.equal(ui.button("Abort Restore").disabled, true)
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore aborted/)
  assert.equal(ui.button("Abort Restore").disabled, false)
})

test("KMS local backup status retries when parent KMS status changes after an error", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Running:first" },
    { kmsBackupStatus: new Error("status down") },
  )
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /status down/)
  const readsBefore = ui.requests.filter(({ method }) => method === "getKmsLocalBackupStatus").length
  await ui.rerender({ statusKey: "Configured:second" })
  await React.act(async () => {})
  assert.ok(ui.requests.filter(({ method }) => method === "getKmsLocalBackupStatus").length > readsBefore)
})

test("KMS local restore preflight is cleared when backup status coordinates change", async (t) => {
  let currentStatus: Record<string, unknown> = stoppedBackupStatus
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Configured:first" },
    { kmsBackupStatus: () => currentStatus },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)

  currentStatus = { ...stoppedBackupStatus, target_key_dir: "/keys-2" }
  await ui.rerender({ statusKey: "Configured:second" })
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Restore from Bundle",
    ),
    false,
  )
})

test("KMS local restore preflight is cleared when backup status reads fail", async (t) => {
  let currentStatus: Record<string, unknown> | Error = stoppedBackupStatus
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Configured:first" },
    { kmsBackupStatus: () => currentStatus as Record<string, unknown> },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)

  currentStatus = new Error("status down")
  await ui.rerender({ statusKey: "Configured:second" })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to load KMS backup status/)
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
})

test("KMS local restore preflight is cleared when abort succeeds and when KMS starts", async (t) => {
  let currentStatus: Record<string, unknown> = stoppedBackupStatus
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Configured:first" },
    { kmsBackupStatus: () => currentStatus },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  await ui.click("Abort Restore")
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Restore from Bundle",
    ),
    false,
  )

  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  currentStatus = { ...stoppedBackupStatus, service_status: "Running" }
  await ui.rerender({ statusKey: "Running:second" })
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
})

test("KMS local restore preflight ignores a stale dry-run response after target coordinates change", async (t) => {
  const pendingDryRun = deferred<Record<string, unknown>>()
  let currentStatus: Record<string, unknown> = stoppedBackupStatus
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Configured:first" },
    { kmsBackupStatus: () => currentStatus, kmsRestoreDryRun: pendingDryRun.promise },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  assert.equal(ui.button("Preview Restore").disabled, true)

  currentStatus = { ...stoppedBackupStatus, target_key_dir: "/keys-2" }
  await ui.rerender({ statusKey: "Configured:second" })
  await React.act(async () => {})
  await React.act(async () => {
    pendingDryRun.resolve({
      report: {
        backup_id: "backup-1",
        target_deployment_identity: "deployment-a",
        blockers: [],
        conflicts: [],
        external_mismatches: [],
      },
    })
  })
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(ui.button("Preview Restore").disabled, false)
})

test("KMS local restore preflight is cleared when sanitized configuration changes for restore-only users", async (t) => {
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Configured:first", configKey: "config-a" },
    { allowed: (action) => action === "kms:Restore" },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)

  await ui.rerender({ statusKey: "Configured:second", configKey: "config-b" })
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Restore from Bundle",
    ),
    false,
  )
})

test("KMS local restore preflight survives Running to Configured with identical sanitized configuration", async (t) => {
  let currentStatus: Record<string, unknown> = {
    ...stoppedBackupStatus,
    service_status: "Running",
  }
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Running:first", configKey: "config-a" },
    { kmsBackupStatus: () => currentStatus },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)

  currentStatus = stoppedBackupStatus
  await ui.rerender({ statusKey: "Configured:second", configKey: "config-a" })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
})

test("KMS local restore rechecks dry-run validity after permission confirmation", async (t) => {
  const pendingRestoreCheck = deferred<boolean>()
  let deferRestoreCheck = false
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Configured:first", configKey: "config-a" },
    {
      kmsBackupStatus: stoppedBackupStatus,
      freshAllowed: (action) => (action === "kms:Restore" && deferRestoreCheck ? pendingRestoreCheck.promise : true),
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "restore-into-empty-target")
  deferRestoreCheck = true
  await ui.click("Restore KMS")
  assert.equal(ui.button("Refresh").disabled, true)

  await ui.rerender({ statusKey: "Configured:second", configKey: "config-b" })
  await React.act(async () => {})
  await React.act(async () => {
    pendingRestoreCheck.resolve(true)
  })
  assert.equal(
    ui.requests.some(({ method }) => method === "restoreLocalKms"),
    false,
  )
  assert.equal(ui.button("Refresh").disabled, false)
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
})

test("KMS local backup creation blocks restore and abort until it settles", async (t) => {
  const pendingBackup = deferred<Record<string, unknown>>()
  let currentStatus: Record<string, unknown> = {
    service_status: "Running",
    backend: "local",
    responsibility: "full-material",
    export_supported: true,
    deployment_identity: "deployment-a",
    backup_root: "/backup",
    backup_kek_configured: true,
    backup_kek_id: "kek-1",
    backup_kek_version: 1,
    target_key_dir: "/keys",
    unavailable_reason: null,
  }
  const ui = await mount(
    t,
    KmsLocalBackupRestoreCard,
    { statusKey: "Running:first" },
    {
      kmsBackupStatus: () => currentStatus,
      kmsBackupCreate: pendingBackup.promise,
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-bundle", "backup-1")
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  await ui.click("Create Backup")
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
  currentStatus = stoppedBackupStatus
  await ui.rerender({ statusKey: "Configured:second" })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Start KMS to make SSE and key management available/)
  assert.equal(ui.button("Restore from Bundle").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
  await React.act(async () => {
    pendingBackup.resolve({
      backup_id: "backup-1",
      snapshot_generation: 42,
      deployment_identity: "deployment-a",
      artifact_count: 3,
      manifest_digest: "abc123",
      backup_kek_id: "kek-1",
      backup_kek_version: 1,
      sanitized_config_included: true,
    })
  })
  await React.act(async () => {})
  assert.equal(ui.button("Restore from Bundle").disabled, false)
  assert.equal(ui.button("Abort Restore").disabled, false)
})

const kmsArchiveFile = new File([new Uint8Array([80, 75, 5, 6])], "kms-backup.zip", { type: "application/zip" })
const restoreId = "550e8400-e29b-41d4-a716-446655440000"
const restoreOperationName = `operations/create-kms-restore-${restoreId}`
const restoreRevision = '"' + "a".repeat(64) + '"'

test("KMS backup status renders V5 readiness and creating a backup rechecks kms:Backup", async (t) => {
  const ui = await mount(t, KmsArchiveBackupRestoreCard, { serviceStatus: "Running", targetKeyDir: "/keys" })
  await React.act(async () => {})
  const text = () => ui.container.textContent ?? ""
  assert.match(text(), /KMS Backup & Restore/)
  assert.match(text(), /Ready/)
  assert.match(text(), /\/keys/)

  await ui.change("kms-backup-id", ".hidden")
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.match(text(), /Use 1–128 letters/)

  await ui.change("kms-backup-id", "backup-custom")
  assert.equal(ui.button("Create Backup").disabled, false)
  await ui.click("Create Backup")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "createKmsBackup"),
    [{ method: "createKmsBackup", args: ["backup-custom"] }],
  )
  assert.ok(ui.checks.some(({ action }) => action === "kms:Backup"))
  assert.match(text(), /Backup Created/)
  assert.match(text(), /a{64}/)
  assert.equal(ui.button("Download").disabled, false)
})

test("KMS backup controls stay hidden without kms:Backup", async (t) => {
  const ui = await mount(t, KmsArchiveBackupRestoreCard, {}, { allowed: (action) => action === "kms:Restore" })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore from Backup/)
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Create Backup",
    ),
    false,
  )
})

test("KMS restore controls stay hidden without kms:Restore", async (t) => {
  const ui = await mount(t, KmsArchiveBackupRestoreCard, {}, { allowed: (action) => action === "kms:Backup" })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Create Backup/)
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Preview Restore",
    ),
    false,
  )
})

test("KMS restore previews upload the archive without writing and execution requires both V5 confirmations", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured", targetKeyDir: "/keys" },
    { kmsBackupStatus: { state: "UNAVAILABLE" } },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.change("kms-restore-generation", "42")
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "validateKmsRestore"),
    [{ method: "validateKmsRestore", args: [kmsArchiveFile, "42"] }],
  )
  assert.ok(ui.checks.some(({ action }) => action === "kms:Restore"))
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(
    ui.requests.some(({ method }) => method === "restoreKms"),
    false,
  )

  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  await ui.click("Restore from Bundle")
  assert.ok(ui.container.querySelector("#kms-restore-confirm-backup-id"))
  assert.equal(ui.button("Restore KMS").disabled, true)
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  assert.equal(ui.button("Restore KMS").disabled, true)
  await ui.change("kms-restore-confirm-backup-id", "wrong")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  assert.equal(ui.button("Restore KMS").disabled, true)
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  assert.equal(ui.button("Restore KMS").disabled, false)
  await ui.click("Restore KMS")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "restoreKms"),
    [
      {
        method: "restoreKms",
        args: [
          {
            upload: `uploads/kms-restore-${restoreId}`,
            plan_id: "c".repeat(64),
            expire_time: "2099-01-01T00:00:00Z",
            observed_generation: "42",
            confirm_backup_id: "backup-1",
            confirm_conflict_policy: "RESTORE_INTO_EMPTY_TARGET",
          },
        ],
      },
    ],
  )
  const restoredText = ui.container.textContent ?? ""
  assert.match(restoredText, /Restore Completed/)
  assert.match(restoredText, new RegExp(restoreOperationName))
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
})

test("KMS restore preview rechecks permission before any upload or validate request", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured" },
    { kmsBackupStatus: { state: "UNAVAILABLE" }, freshAllowed: (action) => action !== "kms:Restore" },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.ok(ui.checks.some(({ action }) => action === "kms:Restore"))
  assert.equal(
    ui.requests.some(({ method }) => method === "validateKmsRestore"),
    false,
  )
  assert.ok(ui.errors.includes("Access Denied"))
})

test("KMS restore abort loads the fresh V5 etag, validates target key dir, and rechecks kms:Restore", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured", targetKeyDir: "/keys" },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      freshAllowed: (action) => action !== "kms:Restore",
    },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-abort-id", restoreOperationName)
  await ui.click("Refresh Status")
  await React.act(async () => {})
  assert.ok(ui.checks.some(({ action }) => action === "kms:Restore"))
  assert.equal(
    ui.requests.some(({ method }) => method === "getKmsRestoreOperation"),
    false,
  )
  assert.ok(ui.errors.includes("Access Denied"))
})

test("KMS restore abort sends restore ID, confirmed target key directory, and V5 etag", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured", targetKeyDir: "/keys" },
    { kmsBackupStatus: { state: "UNAVAILABLE" } },
  )
  await React.act(async () => {})
  await ui.change("kms-restore-abort-id", restoreOperationName)
  await ui.click("Refresh Status")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "getKmsRestoreOperation"),
    [{ method: "getKmsRestoreOperation", args: [restoreId] }],
  )
  await ui.change("kms-restore-confirm-target-dir", "/wrong")
  assert.equal(ui.button("Abort Restore").disabled, true)
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.equal(ui.button("Abort Restore").disabled, false)
  await ui.click("Abort Restore")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "abortKmsRestore"),
    [{ method: "abortKmsRestore", args: [restoreId, "/keys", restoreRevision] }],
  )
  assert.match(ui.container.textContent ?? "", /Restore aborted/)
})

test("KMS key details edit descriptions and tags with per-key permission checks", async (t) => {
  const ui = await mount(t, SsePage, {})
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "getKeyDetails"),
    [{ method: "getKeyDetails", args: ["key-1", undefined] }],
  )

  await ui.change("kms-key-edit-description", "new description")
  await ui.click("Save Description")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "updateKeyDescription"),
    [{ method: "updateKeyDescription", args: ["key-1", "new description", "etag-1"] }],
  )
  assert.deepEqual(
    ui.checks.find(({ action }) => action === "kms:UpdateKeyDescription"),
    { action: "kms:UpdateKeyDescription", context: { keyId: "key-1" } },
  )

  await ui.change("kms-key-edit-description", "a".repeat(8193))
  assert.equal(ui.button("Save Description").disabled, true)
  assert.match(ui.container.textContent ?? "", /Description must be 8192 bytes or fewer/)

  await ui.change("kms-key-tag-key", "name")
  await ui.change("kms-key-tag-value", "other")
  await ui.click("Add Tag")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /The tag key 'name' is reserved/)
  assert.equal(
    ui.requests.some(({ method }) => method === "addKeyTags"),
    false,
  )

  assert.equal(ui.container.querySelector('button[aria-label="Remove tag name"]'), null)
  await ui.change("kms-key-tag-key", "owner")
  await ui.change("kms-key-tag-value", "ops")
  await ui.click("Add Tag")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "addKeyTags"),
    [{ method: "addKeyTags", args: ["key-1", { owner: "ops" }, "etag-1"] }],
  )
  assert.deepEqual(
    ui.checks.find(({ action }) => action === "kms:TagResource"),
    { action: "kms:TagResource", context: { keyId: "key-1" } },
  )

  await ui.click("Remove tag owner")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "removeKeyTags"),
    [{ method: "removeKeyTags", args: ["key-1", ["owner"], "etag-1"] }],
  )
  assert.deepEqual(
    ui.checks.find(({ action }) => action === "kms:UntagResource"),
    { action: "kms:UntagResource", context: { keyId: "key-1" } },
  )
})

test("KMS key metadata editors respect an explicit backend capability denial", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      kmsDetailedStatus: { backend_type: "Local", capabilities: { update_key_metadata: false } },
    },
  )
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  assert.equal(ui.container.querySelector("#kms-key-edit-description"), null)
  assert.equal(ui.container.querySelector("#kms-key-tag-key"), null)
  assert.match(ui.container.textContent ?? "", /owner: ops/)
})

test("KMS key details check configuration impact on demand", async (t) => {
  const ui = await mount(t, SsePage, {})
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  await ui.click("Check Impact")
  await React.act(async () => {})
  assert.ok(
    ui.requests.some(
      ({ method, args }) =>
        method === "getKeyDetails" && (args[1] as { impact?: boolean } | undefined)?.impact === true,
    ),
  )
})

test("KMS configuration impact report preserves completeness and coverage warnings", async (t) => {
  const ui = await mount(t, KeyImpactReport, {
    impact: {
      key_id: "key-1",
      completeness: "unavailable",
      coverage: { scanned: ["bucket-default-encryption"], not_scanned: ["object-envelopes"] },
      references: [
        { kind: "bucket-default-encryption", id: "bucket-a", detail: "uses this key" },
        { kind: "unreadable-source", id: "bucket-c", detail: "access denied" },
      ],
    },
    loading: false,
    error: null,
  })
  const text = ui.container.textContent ?? ""
  assert.match(text, /Configuration Impact/)
  assert.match(text, /Unavailable/)
  assert.match(text, /bucket-a/)
  assert.match(text, /bucket-c/)
  assert.match(text, /Object envelopes/)
  assert.match(text, /An empty or incomplete report never proves a key is unused/)
})

test("KMS deletion confirmation loads configuration impact before enabling the action", async (t) => {
  const impact = deferred<Record<string, unknown>>()
  const reads: string[] = []
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      prepareKeyAction: async (_action, _key, _days, source) => {
        reads.push(String(source))
        return async () => ({ state: "SUCCEEDED" as const })
      },
      kmsKeyDetail: async (keyId, detailOptions) => {
        if (detailOptions?.impact) return impact.promise.then((value) => ({ impact: value }))
        return { key_metadata: { key_id: keyId, key_state: "Enabled" } }
      },
    },
  )
  await React.act(async () => {})
  await ui.click("Schedule Deletion")
  await React.act(async () => {})
  assert.deepEqual(reads, ["detail"])
  assert.equal(ui.button("Schedule Key Deletion").disabled, true)
  await React.act(async () => {
    impact.resolve({
      key_id: "key-1",
      completeness: "exact",
      coverage: { scanned: ["bucket-default-encryption"], not_scanned: ["object-envelopes"] },
      references: [{ kind: "bucket-default-encryption", id: "bucket-a", detail: "uses this key" }],
    })
  })
  assert.equal(ui.button("Schedule Key Deletion").disabled, false)
  assert.ok(
    ui.requests.some(
      ({ method, args }) =>
        method === "getKeyDetails" && (args[1] as { impact?: boolean } | undefined)?.impact === true,
    ),
  )
})

test("KMS deletion explains when DescribeKey denies the impact report", async (t) => {
  const prepared: string[] = []
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      allowed: (action) => action !== "kms:DescribeKey",
      prepareKeyAction: async (action, key, _days, source) => {
        prepared.push([action, key.key_id, source].join("/"))
        return async () => ({ state: "SUCCEEDED" as const })
      },
    },
  )
  await React.act(async () => {})
  await ui.click("Schedule Deletion")
  await React.act(async () => {})
  assert.equal(
    ui.requests.some(({ method }) => method === "getKeyDetails"),
    false,
  )
  assert.deepEqual(prepared, ["scheduleDelete/key-1/deleteRevision"])
  assert.match(ui.container.textContent ?? "", /DescribeKey permission is required/)
  assert.equal(ui.button("Schedule Key Deletion").disabled, false)
})

test("KMS backup creation rechecks kms:Backup before mutation", async (t) => {
  const ui = await mount(t, KmsArchiveBackupRestoreCard, {}, { freshAllowed: (action) => action !== "kms:Backup" })
  await React.act(async () => {})
  await ui.click("Create Backup")
  await React.act(async () => {})
  assert.ok(ui.checks.some(({ action }) => action === "kms:Backup"))
  assert.equal(
    ui.requests.some(({ method }) => method === "createKmsBackup"),
    false,
  )
  assert.ok(ui.errors.includes("Access Denied"))
})

test("KMS backup status unavailability and unsupported capability disable actions fail-closed", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Running", targetKeyDir: "/keys" },
    {
      kmsBackupCapabilities: {
        status: true,
        backup: false,
        validateRestore: false,
        restore: false,
        abortRestore: false,
      },
      kmsBackupStatus: { state: "UNSUPPORTED" },
    },
  )
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /This backend or configuration cannot export a RustFS backup bundle/)
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
})

test("KMS backup actions wait for backup status before enabling", async (t) => {
  const pendingStatus = deferred<Record<string, unknown>>()
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Running", targetKeyDir: "/keys" },
    { kmsBackupStatus: pendingStatus.promise },
  )
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Loading backup status…/)
  assert.ok(ui.container.querySelector('[role="status"]'))
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
  await React.act(async () => {
    pendingStatus.resolve({ state: "READY" })
  })
  assert.equal(ui.button("Create Backup").disabled, false)
})

test("KMS restore input validation blocks invalid archive type and generation values", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured" },
    { kmsBackupStatus: { state: "UNAVAILABLE" } },
  )
  await React.act(async () => {})
  await ui.chooseFile(new File(["not zip"], "backup.txt", { type: "text/plain" }))
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.match(ui.container.textContent ?? "", /Only ZIP files are supported/)
  await ui.chooseFile(kmsArchiveFile)
  await ui.change("kms-restore-generation", "not-a-number")
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.match(ui.container.textContent ?? "", /Enter a non-negative snapshot generation/)
  assert.equal(
    ui.container.querySelector<TestInputElement>("#kms-restore-generation")?.getAttribute("aria-invalid"),
    "true",
  )
})

test("KMS restore preview renders V5 validation issues and blocks restore", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured" },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      kmsRestoreValidation: {
        valid: false,
        upload: `uploads/kms-restore-${restoreId}`,
        issues: [{ field: "upload", reason: "KMS_RESTORE_TARGET_NOT_EMPTY" }],
      },
    },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  const text = ui.container.textContent ?? ""
  assert.match(text, /Restore preflight found issues/)
  assert.match(text, /KMS_RESTORE_TARGET_NOT_EMPTY/)
  assert.equal(ui.button("Restore from Bundle").disabled, true)
})

test("KMS restore execution rechecks kms:Restore after the preview", async (t) => {
  let restoreChecks = 0
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured" },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      freshAllowed: (action) => {
        if (action !== "kms:Restore") return true
        restoreChecks += 1
        return restoreChecks < 2
      },
    },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  await ui.click("Restore KMS")
  await React.act(async () => {})
  assert.equal(restoreChecks, 2)
  assert.equal(
    ui.requests.some(({ method }) => method === "restoreKms"),
    false,
  )
  assert.ok(ui.errors.includes("Access Denied"))
})

test("KMS key metadata mutations recheck their per-key permissions", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      freshAllowed: (action) =>
        !action.startsWith("kms:UpdateKeyDescription") &&
        !action.startsWith("kms:TagResource") &&
        !action.startsWith("kms:UntagResource"),
    },
  )
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  await ui.change("kms-key-edit-description", "changed")
  await ui.click("Save Description")
  await React.act(async () => {})
  assert.equal(ui.container.querySelector('button[aria-label="Remove tag name"]'), null)
  await ui.change("kms-key-tag-key", "owner")
  await ui.change("kms-key-tag-value", "ops")
  await ui.click("Add Tag")
  await React.act(async () => {})
  await ui.click("Remove tag owner")
  await React.act(async () => {})
  const actions = ui.checks.map(({ action }) => action)
  assert.ok(actions.includes("kms:UpdateKeyDescription"))
  assert.ok(actions.includes("kms:TagResource"))
  assert.ok(actions.includes("kms:UntagResource"))
  assert.equal(
    ui.requests.some(({ method }) => ["updateKeyDescription", "addKeyTags", "removeKeyTags"].includes(method)),
    false,
  )
  assert.equal(ui.errors.filter((error) => error === "Access Denied").length, 3)
})

test("KMS configuration impact error state retries in place", async (t) => {
  let retried = false
  const ui = await mount(t, KeyImpactReport, {
    impact: null,
    loading: false,
    error: "permission denied",
    onRetry: () => {
      retried = true
    },
  })
  assert.match(ui.container.textContent ?? "", /Failed to load configuration impact/)
  assert.match(ui.container.textContent ?? "", /permission denied/)
  await ui.click("Retry")
  assert.equal(retried, true)
})

test("KMS backup status reports stopped service distinctly and keeps restore enabled", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured", targetKeyDir: "/keys" },
    { kmsBackupStatus: { state: "UNAVAILABLE" } },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  assert.match(ui.container.textContent ?? "", /Start KMS to make SSE and key management available/)
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, false)
})

test("KMS backup status error exposes retry and blocks all operations", async (t) => {
  const ui = await mount(t, KmsArchiveBackupRestoreCard, {}, { kmsBackupStatus: new Error("status down") })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to load KMS backup status/)
  assert.match(ui.container.textContent ?? "", /status down/)
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.button("Abort Restore").disabled, true)
  assert.equal(ui.button("Refresh").disabled, false)
  const statusReads = ui.requests.filter(({ method }) => method === "getKmsBackupStatus").length
  await ui.click("Refresh")
  await React.act(async () => {})
  assert.equal(ui.requests.filter(({ method }) => method === "getKmsBackupStatus").length, statusReads + 1)
})

test("KMS backup card renders nothing and reads no status without permission", async (t) => {
  const ui = await mount(t, KmsArchiveBackupRestoreCard, {}, { allowed: () => false })
  await React.act(async () => {})
  assert.equal((ui.container.textContent ?? "").trim(), "")
  assert.equal(
    ui.requests.some(({ method }) => method === "getKmsBackupStatus"),
    false,
  )
})

test("KMS restore-only users don't fetch backup status and retain V5 restore and crash-recovery abort controls", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured" },
    { allowed: (action) => action === "kms:Restore" },
  )
  await React.act(async () => {})
  assert.equal(
    ui.requests.some(({ method }) => method === "getKmsBackupStatus"),
    false,
  )
  assert.match(ui.container.textContent ?? "", /Type the configured target key directory to confirm/)
  assert.doesNotMatch(ui.container.textContent ?? "", /reported by the backup status/)
  assert.equal(ui.button("Abort Restore").disabled, true)
  await ui.change("kms-restore-abort-id", restoreId)
  await ui.click("Refresh Status")
  await React.act(async () => {})
  await ui.change("kms-restore-confirm-target-dir", "/custom/keys")
  assert.equal(ui.button("Abort Restore").disabled, false)
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "validateKmsRestore"),
    [{ method: "validateKmsRestore", args: [kmsArchiveFile, undefined] }],
  )
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(ui.button("Restore from Bundle").disabled, false)
  await ui.click("Restore from Bundle")
  assert.ok(ui.container.querySelector("#kms-restore-confirm-backup-id"))
})

test("KMS backup status waits for policy loading", async (t) => {
  const ui = await mount(t, KmsArchiveBackupRestoreCard, {}, { hasFetchedPolicy: false })
  await React.act(async () => {})
  assert.equal(
    ui.requests.some(({ method }) => method === "getKmsBackupStatus"),
    false,
  )
  await ui.finishPolicyLoad()
  await React.act(async () => {})
  assert.equal(ui.requests.filter(({ method }) => method === "getKmsBackupStatus").length, 1)
})

test("KMS restore execution is blocked while KMS is running even after a clean preflight", async (t) => {
  const ui = await mount(t, KmsArchiveBackupRestoreCard, { serviceStatus: "Running" })
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.match(ui.container.textContent ?? "", /Stop the KMS service before restoring a backup bundle/)
  assert.equal(ui.button("Restore from Bundle").disabled, true)
})

test("KMS restore dialog resets on cancel and input changes clear stale preflight state", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured" },
    { kmsBackupStatus: { state: "UNAVAILABLE" } },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  assert.equal(ui.button("Restore KMS").disabled, false)
  await ui.click("Cancel")
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  assert.equal(
    ui.requests.some(({ method }) => method === "restoreKms"),
    false,
  )
  await ui.click("Restore from Bundle")
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-restore-confirm-backup-id")?.value ?? "", "")
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-restore-conflict-policy")?.value ?? "", "")
  assert.equal(ui.button("Restore KMS").disabled, true)
  await ui.click("Cancel")
  await ui.change("kms-restore-generation", "99")
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some(
      (button) => button.textContent?.trim() === "Restore from Bundle",
    ),
    false,
  )
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
})

test("KMS backup and restore preview errors stay inline and recover controls", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Running" },
    {
      kmsBackupError: new Error("backup failed"),
      kmsValidationError: new Error("dry failed"),
    },
  )
  await React.act(async () => {})
  await ui.click("Create Backup")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to create KMS backup/)
  assert.match(ui.container.textContent ?? "", /backup failed/)
  assert.ok(ui.errors.includes("backup failed"))
  assert.equal(ui.button("Create Backup").disabled, false)

  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to preview KMS restore/)
  assert.match(ui.container.textContent ?? "", /dry failed/)
  assert.ok(ui.errors.includes("dry failed"))
  assert.equal(ui.button("Preview Restore").disabled, false)
})

test("KMS partial restore populates abort controls and unconfirmed restore recovers via GetOperation", async (t) => {
  let checked = false
  const unconfirmed = new KmsRestoreUnconfirmed(restoreOperationName, restoreId, async () => {
    checked = true
    return {
      restore_id: restoreId,
      operation: restoreOperationName,
      state: "PARTIAL",
      progress_state: "INCOMPLETE",
      etag: restoreRevision,
    }
  })
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    {
      serviceStatus: "Configured",
      targetKeyDir: "/keys",
      renderWorkflowSelector: (blocked: boolean) =>
        React.createElement("button", { disabled: blocked }, "Switch workflow"),
    },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      kmsRestoreError: unconfirmed,
    },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  await ui.click("Restore KMS")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /This operation may have taken effect/)
  assert.match(ui.container.textContent ?? "", new RegExp(restoreOperationName))
  assert.equal(ui.button("Switch workflow").disabled, true)
  await ui.click("Refresh Status")
  await React.act(async () => {})
  assert.equal(checked, true)
  assert.equal(ui.button("Switch workflow").disabled, true)
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.equal(ui.button("Abort Restore").disabled, false)
  await ui.click("Abort Restore")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "abortKmsRestore"),
    [{ method: "abortKmsRestore", args: [restoreId, "/keys", restoreRevision] }],
  )
})

test("KMS metadata editors follow per-key permissions", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      allowed: (action) => !["kms:UpdateKeyDescription", "kms:TagResource", "kms:UntagResource"].includes(action),
    },
  )
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  assert.equal(ui.container.querySelector("#kms-key-edit-description"), null)
  assert.equal(ui.container.querySelector("#kms-key-tag-key"), null)
  assert.equal(ui.container.querySelector('button[aria-label="Remove tag owner"]'), null)
  assert.match(ui.container.textContent ?? "", /fixture key/)
  assert.match(ui.container.textContent ?? "", /owner: ops/)
})

test("KMS metadata editors hide for Static backends", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsStatus: {
        status: "Running",
        backend_type: "Static",
        healthy: true,
        config_summary: {
          backend_type: "Static",
          default_key_id: "default-key",
          backend_summary: { key_id: "static-key" },
        },
      },
    },
  )
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  assert.equal(ui.container.querySelector("#kms-key-edit-description"), null)
  assert.equal(ui.container.querySelector("#kms-key-tag-key"), null)
})

test("KMS metadata writes refresh the revision for the next mutation", async (t) => {
  let detailCalls = 0
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyDetail: async (keyId) => {
        detailCalls += 1
        return {
          key_metadata: {
            key_id: keyId,
            key_state: "Enabled",
            description: "fixture key",
            tags: { name: "key-1", owner: "ops" },
          },
          etag: detailCalls === 1 ? "etag-1" : "etag-2",
        }
      },
    },
  )
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  await ui.change("kms-key-edit-description", "updated description")
  await ui.click("Save Description")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "updateKeyDescription"),
    [{ method: "updateKeyDescription", args: ["key-1", "updated description", "etag-1"] }],
  )
  await ui.change("kms-key-tag-key", "team")
  await ui.change("kms-key-tag-value", "core")
  await ui.click("Add Tag")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "addKeyTags"),
    [{ method: "addKeyTags", args: ["key-1", { team: "core" }, "etag-2"] }],
  )
})

test("KMS metadata server rejection preserves draft input", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsMetadataResult: { success: false, message: "revision changed" } })
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  await ui.change("kms-key-edit-description", "draft description")
  await ui.click("Save Description")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to update key metadata/)
  assert.match(ui.container.textContent ?? "", /revision changed/)
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-key-edit-description")?.value, "draft description")
})

test("KMS metadata failures keep the draft and refresh clears the stale revision", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsMetadataError: new Error("metadata unavailable") })
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  await ui.change("kms-key-edit-description", "pending description")
  await ui.click("Save Description")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /metadata unavailable/)
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-key-edit-description")?.value, "pending description")
  const refresh = Array.from(ui.container.querySelectorAll("button"))
    .filter((button) => button.textContent?.trim() === "Refresh")
    .at(-1)
  assert.ok(refresh)
  const detailReads = ui.requests.filter(({ method }) => method === "getKeyDetails").length
  await React.act(async () => refresh.click())
  await React.act(async () => {})
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /Failed to update key metadata/)
  assert.ok(ui.requests.filter(({ method }) => method === "getKeyDetails").length > detailReads)
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-key-edit-description")?.value, "pending description")
})

test("KMS key details render impact content on demand", async (t) => {
  const ui = await mount(t, SsePage, {})
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  await ui.click("Check Impact")
  await React.act(async () => {})
  const text = ui.container.textContent ?? ""
  assert.match(text, /Configuration Impact/)
  assert.match(text, /Exact/)
  assert.match(text, /No configuration references found in the scanned sources/)
  assert.match(text, /never proves a key is unused/)
})

test("KMS key details impact errors retry and render the recovered report", async (t) => {
  let impactCalls = 0
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyDetail: async (keyId, detailOptions) => {
        if (detailOptions?.impact) {
          impactCalls += 1
          if (impactCalls === 1) throw new Error("impact unavailable")
          return {
            impact: {
              key_id: keyId,
              completeness: "observed-only",
              coverage: { scanned: ["bucket-default-encryption"], not_scanned: ["object-envelopes"] },
              references: [{ kind: "service-default-key", id: keyId, detail: "used as default" }],
            },
          }
        }
        return { key_metadata: { key_id: keyId, key_state: "Enabled", description: "fixture key" } }
      },
    },
  )
  await React.act(async () => {})
  await ui.click("View Details")
  await React.act(async () => {})
  await ui.click("Check Impact")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /impact unavailable/)
  await ui.click("Retry")
  await React.act(async () => {})
  assert.equal(impactCalls, 2)
  assert.match(ui.container.textContent ?? "", /Observed only/)
  assert.match(ui.container.textContent ?? "", /used as default/)
})

test("KMS deletion impact failures block confirmation until a retry succeeds", async (t) => {
  let impactCalls = 0
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      kmsKeyDetail: async (keyId, detailOptions) => {
        if (detailOptions?.impact) {
          impactCalls += 1
          if (impactCalls === 1) throw new Error("impact down")
          return {
            impact: {
              key_id: keyId,
              completeness: "exact",
              coverage: { scanned: ["bucket-default-encryption"], not_scanned: ["object-envelopes"] },
              references: [],
            },
          }
        }
        return { key_metadata: { key_id: keyId, key_state: "Enabled" } }
      },
    },
  )
  await React.act(async () => {})
  await ui.click("Schedule Deletion")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /impact down/)
  assert.equal(ui.button("Schedule Key Deletion").disabled, true)
  await ui.click("Retry")
  await React.act(async () => {})
  assert.equal(impactCalls, 2)
  assert.equal(ui.button("Schedule Key Deletion").disabled, false)
})

test("KMS reload rechecks kms:ServiceControl before requesting a reload", async (t) => {
  const ui = await mount(t, SsePage, {}, { freshAllowed: (action) => action !== "kms:ServiceControl" })
  await React.act(async () => {})
  assert.equal(await ui.menuItem("Reload Persisted Configuration"), true)
  await React.act(async () => {})
  assert.ok(ui.errors.includes("Access Denied"))
  assert.equal(
    ui.requests.some(({ method }) => method === "reloadKMS"),
    false,
  )
  assert.equal(
    ui.warnings.some((warning) => warning.includes("uncertain")),
    false,
  )
})

test("KMS reload action is not rendered without kms:ServiceControl", async (t) => {
  const ui = await mount(t, SsePage, {}, { allowed: (action) => action !== "kms:ServiceControl" })
  await React.act(async () => {})
  assert.equal(
    Array.from(ui.container.querySelectorAll('[role="menuitem"]')).some(
      (item) => item.textContent?.trim() === "Reload Persisted Configuration",
    ),
    false,
  )
})

test("KMS reload remains available when KMS is NotConfigured and passes the service revision", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsStatus: {
        status: "NotConfigured",
        backend_type: null,
        healthy: null,
        service_etag: restoreRevision,
        config_summary: null,
      },
    },
  )
  await React.act(async () => {})
  assert.equal(await ui.menuItem("Reload Persisted Configuration"), true)
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "reloadKMS"),
    [{ method: "reloadKMS", args: [restoreRevision] }],
  )
})

test("KMS reload stays hidden when ServiceControl is denied on NotConfigured", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsStatus: { status: "NotConfigured", backend_type: null, healthy: null, config_summary: null },
      allowed: (action) => action !== "kms:ServiceControl",
    },
  )
  await React.act(async () => {})
  assert.equal(
    Array.from(ui.container.querySelectorAll('[role="menuitem"]')).some(
      (item) => item.textContent?.trim() === "Reload Persisted Configuration",
    ),
    false,
  )
})

test("KMS reload reports server success:false", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsReloadResult: { success: false, message: "Reload rejected by server" } })
  await React.act(async () => {})
  await ui.menuItem("Reload Persisted Configuration")
  await React.act(async () => {})
  assert.ok(ui.errors.includes("Reload rejected by server"))
  assert.equal(ui.requests.filter(({ method }) => method === "reloadKMS").length, 1)
})

test("KMS reload reports thrown errors", async (t) => {
  const ui = await mount(t, SsePage, {}, { kmsReloadError: new Error("reload exploded") })
  await React.act(async () => {})
  await ui.menuItem("Reload Persisted Configuration")
  await React.act(async () => {})
  assert.ok(ui.errors.includes("reload exploded"))
  assert.ok(ui.warnings.some((warning) => warning.includes("uncertain")))
})

test("KMS reload server denial does not report an uncertain outcome", async (t) => {
  const denied = Object.assign(new Error("Access Denied"), { status: 403 })
  const ui = await mount(t, SsePage, {}, { kmsReloadError: denied })
  await React.act(async () => {})
  await ui.menuItem("Reload Persisted Configuration")
  await React.act(async () => {})
  assert.ok(ui.errors.includes("Access Denied"))
  assert.equal(
    ui.warnings.some((warning) => warning.includes("uncertain")),
    false,
  )
})

test("KMS reload surfaces peer divergence warnings and refreshes status", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsReloadResult: {
        success: true,
        partial: true,
      },
    },
  )
  await React.act(async () => {})
  const readsBefore = ui.reads.filter((value) => value === "status").length
  const keyReadsBefore = ui.reads.filter((value) => value === "keys").length
  await ui.menuItem("Reload Persisted Configuration")
  await React.act(async () => {})
  assert.equal(ui.requests.filter(({ method }) => method === "reloadKMS").length, 1)
  assert.ok(ui.warnings.includes("KMS configuration reloaded locally. Some nodes have not confirmed the reload."))
  assert.ok(ui.reads.filter((value) => value === "status").length > readsBefore)
  assert.ok(ui.reads.filter((value) => value === "keys").length > keyReadsBefore)
})

test("KMS impact report renders loading state", async (t) => {
  const ui = await mount(t, KeyImpactReport, { impact: null, loading: true, error: null })
  assert.match(ui.container.textContent ?? "", /Checking configuration references…/)
  assert.ok(ui.container.querySelector('[role="status"]'))
})

test("KMS impact report renders nothing without impact or error", async (t) => {
  const ui = await mount(t, KeyImpactReport, { impact: null, loading: false, error: null })
  assert.equal((ui.container.textContent ?? "").trim(), "")
})

test("KMS impact report shows observed-only coverage, None placeholders, and optional hidden title", async (t) => {
  const ui = await mount(t, KeyImpactReport, {
    impact: {
      key_id: "key-1",
      completeness: "observed-only",
      coverage: { scanned: [], not_scanned: [] },
      references: [],
    },
    loading: false,
    error: null,
    hideTitle: true,
  })
  const text = ui.container.textContent ?? ""
  assert.match(text, /Observed only/)
  assert.match(text, /not evidence that the key is unused/)
  assert.match(text, /None/)
  assert.equal(ui.container.querySelector("h3"), null)
})

test("KMS impact report error omits retry when no handler is provided", async (t) => {
  const ui = await mount(t, KeyImpactReport, { impact: null, loading: false, error: "unavailable" })
  assert.equal(
    Array.from(ui.container.querySelectorAll("button")).some((button) => button.textContent?.trim() === "Retry"),
    false,
  )
})

test("KMS deletion remains available with an explicit warning when an older server omits impact", async (t) => {
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
      kmsKeyDetail: async (keyId) => ({ key_metadata: { key_id: keyId, key_state: "Enabled" } }),
    },
  )
  await React.act(async () => {})
  await ui.click("Schedule Deletion")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /The server did not return a configuration impact report/)
  assert.equal(ui.button("Schedule Key Deletion").disabled, false)
})

test("KMS metadata responses are ignored after the drawer switches keys", async (t) => {
  const pendingUpdate = deferred<Record<string, unknown>>()
  const ui = await mount(
    t,
    SsePage,
    {},
    {
      kmsKeyList: {
        keys: [
          { key_id: "key-1", status: "Enabled", tags: { name: "first-key" } },
          { key_id: "key-2", status: "Enabled", tags: { name: "second-key" } },
        ],
      },
      kmsMetadataResult: pendingUpdate.promise,
      kmsKeyDetail: async (keyId) => ({
        key_metadata: {
          key_id: keyId,
          key_state: "Enabled",
          description: keyId === "key-1" ? "first description" : "second description",
          tags: { owner: keyId === "key-1" ? "first" : "second" },
        },
        etag: keyId === "key-1" ? "etag-first" : "etag-second",
      }),
    },
  )
  await React.act(async () => {})
  const viewButtons = () =>
    Array.from(ui.container.querySelectorAll("button")).filter(
      (button) => button.textContent?.trim() === "View Details",
    )
  await React.act(async () => (viewButtons()[0] as unknown as HTMLElement).click())
  await React.act(async () => {})
  await ui.change("kms-key-edit-description", "first pending description")
  await ui.click("Save Description")
  await React.act(async () => (viewButtons()[1] as unknown as HTMLElement).click())
  await React.act(async () => {})
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-key-edit-description")?.value, "second description")
  await React.act(async () => {
    pendingUpdate.resolve({
      success: true,
      etag: "etag-first",
      key_metadata: {
        key_id: "key-1",
        key_state: "Enabled",
        description: "first pending description",
        tags: { owner: "first" },
      },
    })
  })
  assert.equal(ui.container.querySelector<TestInputElement>("#kms-key-edit-description")?.value, "second description")
  assert.doesNotMatch(ui.container.textContent ?? "", /first pending description/)
  await ui.change("kms-key-tag-key", "team")
  await ui.change("kms-key-tag-value", "second")
  await ui.click("Add Tag")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "addKeyTags"),
    [{ method: "addKeyTags", args: ["key-2", { team: "second" }, "etag-second"] }],
  )
})

test("KMS backup status retries when parent KMS status changes after an error", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { statusKey: "Running:first", serviceStatus: "Running" },
    { kmsBackupStatus: new Error("status down") },
  )
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /status down/)
  const readsBefore = ui.requests.filter(({ method }) => method === "getKmsBackupStatus").length
  await ui.rerender({ statusKey: "Configured:second", serviceStatus: "Configured" })
  await React.act(async () => {})
  assert.ok(ui.requests.filter(({ method }) => method === "getKmsBackupStatus").length > readsBefore)
})

test("KMS restore preflight is cleared when backup status fails or config changes", async (t) => {
  let currentStatus: Record<string, unknown> | Error = { state: "UNAVAILABLE" }
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { statusKey: "Configured:first", configKey: "config-a", serviceStatus: "Configured" },
    { kmsBackupStatus: () => currentStatus as Record<string, unknown> },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)

  await ui.rerender({ statusKey: "Configured:second", configKey: "config-b", serviceStatus: "Configured" })
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)

  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)
  currentStatus = new Error("status down")
  await ui.rerender({ statusKey: "Configured:third", configKey: "config-b", serviceStatus: "Configured" })
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Failed to load KMS backup status/)
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
})

test("KMS restore preflight clears on service status transitions without duplicate backup status fetches", async (t) => {
  let capabilityReads = 0
  let currentStatus: Record<string, unknown> = { state: "READY" }
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { statusKey: "Running:first", configKey: "config-a", serviceStatus: "Running" },
    {
      kmsBackupCapabilities: () => {
        capabilityReads += 1
        return {
          status: true,
          backup: true,
          validateRestore: true,
          restore: true,
          abortRestore: true,
        }
      },
      kmsBackupStatus: () => currentStatus,
    },
  )
  await React.act(async () => {})
  assert.equal(capabilityReads, 1)
  assert.equal(ui.requests.filter(({ method }) => method === "getKmsBackupStatus").length, 1)

  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)

  currentStatus = { state: "UNAVAILABLE" }
  await ui.rerender({ statusKey: "Configured:second", configKey: "config-a", serviceStatus: "Configured" })
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(capabilityReads, 2)
  assert.equal(ui.requests.filter(({ method }) => method === "getKmsBackupStatus").length, 2)

  await ui.click("Preview Restore")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /Restore preflight found no issues/)

  currentStatus = { state: "READY" }
  await ui.rerender({ statusKey: "Running:third", configKey: "config-a", serviceStatus: "Running" })
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /Restore preflight found no issues/)
  assert.equal(capabilityReads, 3)
  assert.equal(ui.requests.filter(({ method }) => method === "getKmsBackupStatus").length, 3)
})

test("KMS restore rechecks preflight validity after permission confirmation", async (t) => {
  const pendingRestoreCheck = deferred<boolean>()
  let deferRestoreCheck = false
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { statusKey: "Configured:first", configKey: "config-a", serviceStatus: "Configured" },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      freshAllowed: (action) => (action === "kms:Restore" && deferRestoreCheck ? pendingRestoreCheck.promise : true),
    },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  deferRestoreCheck = true
  await ui.click("Restore KMS")
  assert.equal(ui.button("Refresh").disabled, true)

  await ui.rerender({ statusKey: "Configured:second", configKey: "config-b", serviceStatus: "Configured" })
  await React.act(async () => {})
  await React.act(async () => {
    pendingRestoreCheck.resolve(true)
  })
  assert.equal(
    ui.requests.some(({ method }) => method === "restoreKms"),
    false,
  )
  assert.equal(ui.button("Refresh").disabled, false)
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
})

for (const describeState of ["pending", "unknown"] as const) {
  test(`KMS deletion impact gate fails closed while DescribeKey is ${describeState}`, async (t) => {
    const ui = await mount(
      t,
      SsePage,
      {},
      {
        kmsKeyList: { keys: [{ key_id: "key-1", status: "Enabled" }] },
        allowed: (action) => action !== "kms:DescribeKey",
        capabilityState: (capability) => (capability === "kms.describe" ? describeState : "allowed"),
      },
    )
    await React.act(async () => {})
    await ui.click("Schedule Deletion")
    await React.act(async () => {})
    assert.equal(
      ui.requests.some(({ method }) => method === "getKeyDetails"),
      false,
    )
    assert.match(ui.container.textContent ?? "", /Checking configuration references/)
    assert.equal(ui.button("Schedule Key Deletion").disabled, true)
  })
}

test("KMS crash-recovery abort stays available when only AbortKmsRestore capability is advertised", async (t) => {
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Error", targetKeyDir: "/keys" },
    {
      kmsBackupCapabilities: {
        status: false,
        backup: false,
        validateRestore: false,
        restore: false,
        abortRestore: true,
      },
    },
  )
  await React.act(async () => {})
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Preview Restore").disabled, true)
  await ui.change("kms-restore-abort-id", restoreId)
  await ui.click("Refresh Status")
  await React.act(async () => {})
  await ui.change("kms-restore-confirm-target-dir", "/keys")
  assert.equal(ui.button("Abort Restore").disabled, false)
  await ui.click("Abort Restore")
  await React.act(async () => {})
  assert.deepEqual(
    ui.requests.filter(({ method }) => method === "abortKmsRestore"),
    [{ method: "abortKmsRestore", args: [restoreId, "/keys", restoreRevision] }],
  )
})

test("KMS backup card resets backup loading lock on admin swap and ignores stale rejections", async (t) => {
  const pendingBackup = deferred<Record<string, unknown>>()
  let backupAttempt = 0
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Running", targetKeyDir: "/keys" },
    {
      kmsBackupCreate: () => {
        backupAttempt += 1
        return backupAttempt === 1
          ? pendingBackup.promise
          : {
              backup_id: "backup-2",
              snapshot_generation: "43",
              deployment_identity: "deployment-b",
              artifact_count: 2,
              manifest_digest: "d".repeat(64),
              operation: "operations/create-kms-backup-550e8400-e29b-41d4-a716-446655440000",
              artifact: {
                name: "artifacts/kms-backup-550e8400-e29b-41d4-a716-446655440000",
                size_bytes: 256,
                sha256: "e".repeat(64),
                expire_time: "2099-01-01T00:00:00Z",
              },
              archive: new Blob([new Uint8Array([4, 5, 6])], { type: "application/zip" }),
            }
      },
    },
  )
  await React.act(async () => {})
  await ui.click("Create Backup")
  assert.equal(ui.button("Create Backup").disabled, true)
  assert.equal(ui.button("Refresh").disabled, true)

  await ui.swapAdmin()
  await React.act(async () => {})
  assert.equal(ui.button("Create Backup").disabled, false)
  assert.equal(ui.button("Refresh").disabled, false)

  await React.act(async () => {
    pendingBackup.reject(new Error("aborted previous admin session"))
  })
  assert.doesNotMatch(ui.container.textContent ?? "", /aborted previous admin session/)
  assert.deepEqual(ui.errors, [])
  assert.equal(ui.button("Create Backup").disabled, false)
})

test("KMS backup card clears unconfirmed restore state and loading lock on admin swap", async (t) => {
  const pendingCheck = deferred<{
    restore_id: string
    operation: string
    state: "SUCCEEDED"
    progress_state: "COMPLETED"
    etag: string
  }>()
  const unconfirmed = new KmsRestoreUnconfirmed(restoreOperationName, restoreId, () => pendingCheck.promise)
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured", targetKeyDir: "/keys" },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      kmsRestoreError: unconfirmed,
    },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  await ui.click("Restore KMS")
  await React.act(async () => {})
  assert.match(ui.container.textContent ?? "", /This operation may have taken effect/)

  await ui.click("Refresh Status")
  assert.equal(ui.button("Refresh").disabled, true)

  await ui.swapAdmin()
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /This operation may have taken effect/)
  assert.equal(ui.button("Refresh").disabled, false)

  await React.act(async () => {
    pendingCheck.reject(new Error("stale session lookup failure"))
  })
  assert.doesNotMatch(ui.container.textContent ?? "", /stale session lookup failure/)
  assert.deepEqual(ui.errors, [])
  assert.equal(ui.button("Refresh").disabled, false)
})

test("KMS unconfirmed restore check failure renders inline error while confirmation dialog is closed", async (t) => {
  let attempt = 0
  const unconfirmed = new KmsRestoreUnconfirmed(restoreOperationName, restoreId, async () => {
    attempt += 1
    if (attempt === 1) throw new Error("operation status lookup failed")
    return {
      restore_id: restoreId,
      operation: restoreOperationName,
      state: "SUCCEEDED",
      progress_state: "COMPLETED",
      etag: restoreRevision,
    }
  })
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured", targetKeyDir: "/keys" },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      kmsRestoreError: unconfirmed,
    },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  await ui.click("Restore KMS")
  await React.act(async () => {})

  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  await ui.click("Refresh Status")
  await React.act(async () => {})
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  assert.match(ui.container.textContent ?? "", /operation status lookup failed/)
  assert.ok(ui.errors.includes("operation status lookup failed"))

  await ui.click("Refresh Status")
  await React.act(async () => {})
  assert.doesNotMatch(ui.container.textContent ?? "", /operation status lookup failed/)
  assert.match(ui.container.textContent ?? "", /Restore Completed/)
})

test("KMS restore confirmation dialog renders an inline expired alert when the plan expires while open", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() })
  const expireTime = new Date(Date.now() + 40).toISOString()
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    { serviceStatus: "Configured", targetKeyDir: "/keys" },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      kmsRestoreValidation: {
        valid: true,
        upload: "uploads/kms-restore-550e8400-e29b-41d4-a716-446655440000",
        plan_id: "c".repeat(64),
        expire_time: expireTime,
        backup_id: "backup-1",
        observed_generation: "42",
        conflict_policy: "RESTORE_INTO_EMPTY_TARGET",
        issues: [],
      },
    },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  assert.equal(ui.button("Restore KMS").disabled, false)

  await React.act(async () => {
    t.mock.timers.tick(39)
  })
  assert.equal(ui.button("Restore KMS").disabled, false)
  await React.act(async () => {
    t.mock.timers.tick(1)
  })
  const alerts = Array.from(ui.container.querySelectorAll('[role="alert"]')).map((node) => node.textContent ?? "")
  assert.ok(
    alerts.some((text) => text.includes("Expired") && text.includes("Preview a backup bundle before restoring")),
  )
  assert.equal(ui.button("Restore KMS").disabled, true)
})

test("a missing ZIP receipt can be dismissed explicitly without retrying the write or reusing its plan", async (t) => {
  let checks = 0
  const unconfirmed = new KmsRestoreUnconfirmed(restoreOperationName, restoreId, async () => {
    checks++
    if (checks === 2) throw new Error("lookup unavailable")
    return null
  })
  const ui = await mount(
    t,
    KmsArchiveBackupRestoreCard,
    {
      serviceStatus: "Configured",
      targetKeyDir: "/keys",
      renderWorkflowSelector: (blocked: boolean) =>
        React.createElement("button", { disabled: blocked }, "Switch workflow"),
    },
    {
      kmsBackupStatus: { state: "UNAVAILABLE" },
      kmsRestoreError: unconfirmed,
    },
  )
  await React.act(async () => {})
  await ui.chooseFile(kmsArchiveFile)
  await ui.click("Preview Restore")
  await React.act(async () => {})
  await ui.click("Restore from Bundle")
  await ui.change("kms-restore-confirm-backup-id", "backup-1")
  await ui.changeSelect("kms-restore-conflict-policy", "RESTORE_INTO_EMPTY_TARGET")
  await ui.click("Restore KMS")
  await React.act(async () => {})

  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  const canDismiss = () =>
    Array.from(ui.container.querySelectorAll("button")).some((button) => button.textContent === "Dismiss")
  const operation = () => ui.container.querySelector<TestInputElement>("#kms-restore-abort-id")
  assert.equal(canDismiss(), false)
  assert.equal(ui.button("Switch workflow").disabled, true)
  const sent = ui.requests.length
  await ui.click("Refresh Status")
  assert.equal(canDismiss(), true)
  assert.equal(ui.button("Switch workflow").disabled, true)
  assert.match(ui.container.textContent ?? "", /No receipt was found/)
  await ui.click("Refresh Status")
  assert.equal(canDismiss(), false)
  assert.equal(ui.button("Switch workflow").disabled, true)
  await ui.click("Refresh Status")
  assert.equal(checks, 3)
  await ui.click("Dismiss")
  assert.equal(operation()?.value, restoreOperationName)
  assert.equal(operation()?.disabled, false)
  assert.equal(ui.button("Switch workflow").disabled, false)
  assert.equal(ui.button("Preview Restore").disabled, true)
  assert.equal(ui.container.querySelector("#kms-restore-confirm-backup-id"), null)
  await ui.chooseFile(kmsArchiveFile)
  assert.equal(ui.button("Preview Restore").disabled, false)
  assert.ok(
    !Array.from(ui.container.querySelectorAll("button")).some((button) => button.textContent === "Restore from Bundle"),
  )
  assert.equal(ui.requests.length, sent)
  assert.equal(ui.requests.filter(({ method }) => method === "restoreKms").length, 1)
})
