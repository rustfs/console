import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

const source = fs.readFileSync("app/(dashboard)/sse/page.tsx", "utf8")

test("SSE status and key reads fail closed with persistent recovery states", () => {
  assert.match(source, /statusError/)
  assert.match(source, /setStatusError\(description\)/)
  assert.match(source, /keysError/)
  assert.match(source, /Failed to fetch KMS keys/)
  assert.match(source, /keyDetailsError/)
  assert.match(source, /statusRequestRef/)
  assert.match(source, /keysRequestRef/)
  assert.match(source, /const keysSynced = await loadKeys\(currentMarker, false\)/)
  assert.match(source, /if \(!keysSynced\)/)
  assert.match(source, /keys\.length > 0 && !keysError/)
  assert.match(source, /statusError \|\| keysError \|\| loadingKeys \|\| loadingStatus/)
  assert.match(
    source,
    /disabled=\{\s*!canConfigureKms \|\|\s*Boolean\(activeMutation\) \|\|\s*loadingKeys \|\|\s*loadingStatus \|\|\s*Boolean\(keysError\)/,
  )
})

test("SSE mutations use one synchronous lock and block unresolved configuration writes", () => {
  assert.match(source, /mutationRef = React\.useRef<string \| null>\(null\)/)
  assert.match(source, /beginMutation/)
  assert.match(source, /if \(mutationRef\.current\) return false/)
  assert.match(source, /if \(statusError \|\| loadingStatus\)/)
  assert.match(source, /const mutationLocked = Boolean\(activeMutation \|\| statusError \|\| loadingStatus\)/)
  assert.match(source, /const formDisabled =\s+!canConfigureKms \|\|\s+mutationLocked/)
  assert.match(source, /Boolean\(configBaselineConflict\)/)
  assert.match(source, /disabled=\{formDisabled\}/)
})

test("default key protection rechecks current status before destructive actions", () => {
  assert.match(source, /const latestStatus = await loadStatus\(false\)/)
  assert.match(
    source,
    /!latestStatus\?\.config_summary\s*\|\|\s*latestStatus\.config_summary\.default_key_id === pendingKeyAction\.key\.key_id/,
  )
  assert.match(source, /Cannot delete the default SSE key\. Choose another default key first\./)
  assert.match(source, /isPendingDefaultKey/)
})

test("default-key creation uses a safe status baseline and clears secrets after status sync", () => {
  assert.match(source, /setCreateKeySetAsDefault\(checked === true \? \{ etag: status\?\.config_etag \}/)
  assert.match(source, /current\.config_etag === result\.configEtag/)
  assert.match(source, /const nextFormState = buildFormStateFromStatus\(nextStatus\)/)
  assert.match(source, /setFormState\(nextFormState\)/)
  assert.match(source, /setFormState\(\(current\) => \(\{ \.\.\.current, vaultToken: "" \}\)\)/)
  assert.doesNotMatch(source, /if \(current\.vaultToken && next\.backendType !== "local"\)/)
})

test("Local KMS remains evaluation-only while safe fields can be reconfigured", () => {
  assert.match(source, /INITIAL_FORM_STATE/)
  assert.match(source, /const localKmsConfigured = hasConfiguration && status\?\.backend_type === "Local"/)
  assert.match(source, /backend_type: "Local"/)
  assert.match(source, /allow_insecure_dev_defaults: !hasStoredLocalMasterKey/)
  assert.match(source, /localKmsConfigured && !hasStoredLocalFilePermissions \? undefined/)
  assert.match(source, /isSafeLocalFilePermissions\(filePermissions\)/)
  assert.match(source, /Local KMS key files must use owner-only permissions such as 384 for 0o600\./)
  assert.match(source, /disabled=\{formDisabled \|\| localKmsConfigured\}/)
  assert.match(
    source,
    /Local KMS is intended for evaluation only\. Keys created without a server-managed master key are stored using plaintext development mode\. Do not use this backend for production data\./,
  )
  assert.match(source, /<SelectItem value="local">/)
  assert.doesNotMatch(source, /const localKmsReadOnly/)
  assert.doesNotMatch(source, /master_key: values\./)
  assert.doesNotMatch(source, /id="localMasterKey"/)
})

test("created default-key recovery keeps the key id visible after reconfigure failure", () => {
  assert.match(source, /keyRecovery\.state === "FAILED"/)
  assert.match(source, /\{keyRecovery\.keyId\}/)
  assert.match(source, /keyRecovery\.assign\(status\.config_etag\)/)
  assert.match(source, /keyRecovery\.check\(\)/)
})

test("unsupported KMS backends fail closed and require a current baseline before saving", () => {
  assert.match(source, /formState\.backendType === "unsupported"/)
  assert.match(source, /<SelectItem value="unsupported" disabled>/)
  assert.match(source, /This KMS backend is not supported by this Console version/)
  assert.match(source, /getFormSyncDecision/)
  assert.match(source, /KMS configuration changed on the server\. Reset the form to the current status before saving\./)
  assert.match(source, /setConfigBaselineConflict\(null\)/)
})

test("KMS backend select renders translated labels before its popup opens", () => {
  assert.match(source, /"vault-transit": t\("HashiCorp Vault Transit Engine"\)/)
  assert.match(source, /static: t\("Static single-key \(built-in, dev\/testing only\)"\)/)
  assert.match(
    source,
    /<SelectValue placeholder=\{t\("Select backend type"\)\}>\s*\{backendTypeLabels\[formState\.backendType\] \?\? null\}\s*<\/SelectValue>/,
  )
  assert.match(source, /<SelectContent>\s*<SelectGroup>[\s\S]*<SelectItem value="vault-transit">/)
  assert.doesNotMatch(source, /<SelectItem value="static">/)
  assert.match(source, /formState\.backendType === "static" \? \(\s*<SelectItem value="static" disabled>/)
  assert.doesNotMatch(source, /backend_type:\s*"Static"/)
})

test("SSE form and dialogs stay reachable on narrow screens", () => {
  assert.match(source, /<form\s+className="space-y-6"\s+noValidate/)
  assert.match(source, /<fieldset className="space-y-4 border-t pt-4">/)
  assert.match(source, /grid-rows-\[auto_minmax\(0,1fr\)_auto\]/)
  assert.match(source, /md:hidden/)
  assert.match(source, /Schedule Deletion/)
  assert.match(source, /Cancel Deletion/)
  assert.match(source, /required\n\s+aria-required="true"/)
  assert.match(source, /aria-invalid=\{configFormErrorField === "keyDir"\}/)
  assert.match(source, /role="alert"/)
})

test("SSE advanced settings use progressive disclosure and reopen for relevant errors", () => {
  assert.match(source, /ADVANCED_CONFIG_FIELDS/)
  assert.match(source, /advancedSettingsRef = React\.useRef<HTMLDetailsElement>\(null\)/)
  assert.match(source, /advancedSettingsRef\.current\?\.setAttribute\("open", ""\)/)
  assert.match(source, /<details ref=\{advancedSettingsRef\}/)
  assert.match(source, /<details ref=\{advancedSettingsRef\} className="space-y-4 border-t pt-4">/)
  assert.doesNotMatch(source, /<fieldset className="space-y-4 border p-4">/)
  assert.match(source, /\{t\("Advanced Settings"\)\}/)
  assert.match(source, /id="timeoutSeconds"/)
  assert.match(source, /id="maxCachedKeys"/)
})

test("SSE detail surfaces use semantic rows instead of nested bordered cards", () => {
  assert.match(source, /<dl className="grid gap-x-6 sm:grid-cols-2">/)
  assert.match(source, /<dt className="text-xs text-muted-foreground">/)
  assert.match(source, /<dd className="break-all text-sm font-medium">/)
  assert.doesNotMatch(source, /<div className="border p-3">/)
})

test("SSE confirmations name the risk and cannot close while an action is processing", () => {
  assert.match(source, /pendingServiceAction/)
  assert.match(source, /Changing KMS service state may briefly interrupt SSE requests\./)
  assert.match(source, /disablePointerDismissal=\{creatingKey\}/)
  assert.match(source, /if \(!open && creatingKey\) return/)
  assert.match(source, /if \(!open && !processingKeyAction\) setPendingKeyAction\(null\)/)
  assert.match(source, /pendingKeyAction\?\.type === "forceDelete"\n\s+\? t\("Delete Key Immediately"\)/)
  assert.match(source, /DANGER_BUTTON_CLASS/)
  assert.match(source, /KMS will be stopped\. SSE and key management will be unavailable until you start KMS again\./)
  assert.match(source, /pendingServiceAction === "stop" \? t\("Stop KMS"\) : t\("Confirm"\)/)
})

test("KMS configuration keeps an explicit baseline and intercepts accidental navigation", () => {
  assert.match(source, /baselineFormState/)
  assert.match(source, /const isConfigDirty = React\.useMemo/)
  assert.match(source, /window\.addEventListener\("beforeunload", handleBeforeUnload\)/)
  assert.match(source, /window\.addEventListener\("popstate", handlePopState\)/)
  assert.match(source, /allowNavigationRef\.current = true/)
  assert.match(source, /document\.addEventListener\("click", handleDocumentNavigation, true\)/)
  assert.match(source, /pendingNavigation/)
  assert.match(source, /setPendingKeyAction\(null\)\s*await reconcileMutationState\(true\)/)
})
