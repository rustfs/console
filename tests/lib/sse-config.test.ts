import test from "node:test"
import assert from "node:assert/strict"

import {
  INITIAL_FORM_STATE,
  buildFormStateFromStatus,
  getFormSyncDecision,
  isSafeLocalFilePermissions,
  normalizeBackendType,
  type ConfigFormState,
} from "../../lib/sse/config"
import type { KmsServiceStatusResponse } from "../../types/kms"

function statusWithBackend(backendType: string | null): KmsServiceStatusResponse {
  return {
    status: backendType ? "Configured" : "NotConfigured",
    backend_type: backendType as KmsServiceStatusResponse["backend_type"],
    healthy: backendType ? true : null,
    config_summary: backendType
      ? {
          backend_type: backendType as NonNullable<KmsServiceStatusResponse["config_summary"]>["backend_type"],
          default_key_id: "server-default",
          backend_summary: {
            address: "http://vault.example.test:8200",
            mount_path: "transit",
          },
        }
      : null,
  }
}

test("normalizeBackendType keeps absent KMS configuration unselected and fails closed for future backends", () => {
  assert.equal(normalizeBackendType(null), null)
  assert.equal(normalizeBackendType(undefined), null)
  assert.equal(normalizeBackendType("Local"), "local")
  assert.equal(normalizeBackendType("VaultKV2"), "vault-kv2")
  assert.equal(normalizeBackendType("VaultTransit"), "vault-transit")
  assert.equal(normalizeBackendType("Static"), "static")
  assert.equal(normalizeBackendType("FutureBackend"), "unsupported")
})

test("normalizeBackendType recognises the AWS backend on both status routes", () => {
  // /kms/service-status reports "AWS", /kms/status reports "aws", and the
  // configure request also accepts the "AwsKms" alias.
  assert.equal(normalizeBackendType("AWS"), "aws")
  assert.equal(normalizeBackendType("aws"), "aws")
  assert.equal(normalizeBackendType("AwsKms"), "aws")
})

test("buildFormStateFromStatus hydrates AWS region and endpoint without inventing credentials", () => {
  const status: KmsServiceStatusResponse = {
    status: "Configured",
    backend_type: "AWS",
    healthy: true,
    config_summary: {
      backend_type: "AWS",
      default_key_id: "alias/rustfs",
      backend_summary: { region: "eu-west-1", endpoint_url: "https://kms.eu-west-1.amazonaws.com" },
    },
  }

  const formState = buildFormStateFromStatus(status)
  assert.equal(formState.backendType, "aws")
  assert.equal(formState.awsRegion, "eu-west-1")
  assert.equal(formState.awsEndpointUrl, "https://kms.eu-west-1.amazonaws.com")
})

test("buildFormStateFromStatus keeps AWS fields empty when the summary omits them", () => {
  const status: KmsServiceStatusResponse = {
    status: "Configured",
    backend_type: "AWS",
    healthy: true,
    config_summary: { backend_type: "AWS", backend_summary: {} },
  }

  const formState = buildFormStateFromStatus(status)
  assert.equal(formState.backendType, "aws")
  assert.equal(formState.awsRegion, "")
  assert.equal(formState.awsEndpointUrl, "")
})

test("buildFormStateFromStatus does not coerce NotConfigured or future backends to writable Local", () => {
  assert.deepEqual(buildFormStateFromStatus(statusWithBackend(null)), INITIAL_FORM_STATE)
  assert.equal(buildFormStateFromStatus(statusWithBackend("FutureBackend")).backendType, "unsupported")
})

test("buildFormStateFromStatus never refills TLS paths because status only reports booleans", () => {
  const status = statusWithBackend("VaultTransit")
  const backendSummary = status.config_summary?.backend_summary
  assert.ok(backendSummary)
  backendSummary.has_custom_ca = true
  backendSummary.has_client_identity = true

  const formState = buildFormStateFromStatus(status)
  assert.equal(formState.caCertPath, "")
  assert.equal(formState.clientCertPath, "")
  assert.equal(formState.clientKeyPath, "")
})

test("getFormSyncDecision refreshes clean forms when the server baseline changes", () => {
  const nextBaseline = {
    ...INITIAL_FORM_STATE,
    backendType: "local",
    keyDir: "/var/lib/rustfs/kms",
  } satisfies ConfigFormState

  assert.equal(getFormSyncDecision(INITIAL_FORM_STATE, INITIAL_FORM_STATE, nextBaseline), "sync")
})

test("getFormSyncDecision blocks silent overwrite when local edits race server changes", () => {
  const dirtyForm = {
    ...INITIAL_FORM_STATE,
    defaultKeyId: "local-edit",
  } satisfies ConfigFormState
  const changedServerBaseline = {
    ...INITIAL_FORM_STATE,
    defaultKeyId: "server-edit",
  } satisfies ConfigFormState

  assert.equal(getFormSyncDecision(dirtyForm, INITIAL_FORM_STATE, changedServerBaseline), "conflict")
})

test("getFormSyncDecision preserves dirty edits when the server baseline is unchanged", () => {
  const dirtyForm = {
    ...INITIAL_FORM_STATE,
    defaultKeyId: "local-edit",
  } satisfies ConfigFormState

  assert.equal(getFormSyncDecision(dirtyForm, INITIAL_FORM_STATE, INITIAL_FORM_STATE), "keep-dirty")
})

test("isSafeLocalFilePermissions accepts owner-only modes and rejects exposed or special modes", () => {
  assert.equal(isSafeLocalFilePermissions(0o600), true)
  assert.equal(isSafeLocalFilePermissions(0o700), true)
  assert.equal(isSafeLocalFilePermissions(0o666), false)
  assert.equal(isSafeLocalFilePermissions(0o777), false)
  assert.equal(isSafeLocalFilePermissions(0o4755), false)
  assert.equal(isSafeLocalFilePermissions(-1), false)
  assert.equal(isSafeLocalFilePermissions(0.5), false)
})
