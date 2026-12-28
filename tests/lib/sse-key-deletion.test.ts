import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import { isImmediateKeyDeletionConfirmed, isKeyPendingDeletion } from "../../lib/sse/key-deletion"

const page = fs.readFileSync("app/(dashboard)/sse/page.tsx", "utf8")
const hook = fs.readFileSync("lib/admin-kms-keys.ts", "utf8")

test("only a key scheduled for deletion counts as pending deletion", () => {
  assert.equal(isKeyPendingDeletion("PendingDeletion"), true)
  assert.equal(isKeyPendingDeletion("pendingdeletion"), true)
  for (const status of ["Active", "Enabled", "Disabled", "Deleted", "", null, undefined]) {
    assert.equal(isKeyPendingDeletion(status), false, String(status))
  }
})

test("immediate deletion is confirmed only by the exact key ID", () => {
  assert.equal(isImmediateKeyDeletionConfirmed("key-a", "key-a"), true)
  for (const typed of ["", "key-A", "key-a ", " key-a", "key-ab"]) {
    assert.equal(isImmediateKeyDeletionConfirmed("key-a", typed), false, JSON.stringify(typed))
  }
  assert.equal(isImmediateKeyDeletionConfirmed("", ""), false)
})

test("immediate deletion binds the typed confirmation and revision in the JSON body", () => {
  assert.match(hook, /JSON.stringify\(\{ etag, confirmKeyId \} satisfies DestroyKmsKeyRequest\)/)
  assert.match(hook, /send\(adminV5.DestroyKmsKey, \{ id, body \}\)/)
})

test("Delete Immediately is offered only for keys pending deletion and needs the typed key ID", () => {
  const offers = [...page.matchAll(/setPendingKeyAction\(\{ type: "forceDelete", key \}\)/g)]
  assert.equal(offers.length, 2)
  assert.match(page, /\{isPendingDeletion \? \(\s*<Button\s+type="button"\s+variant="destructive"/)
  assert.match(
    page,
    /\{isPendingDeletion && \(\s*<>[\s\S]*?type: "cancelDeletion"[\s\S]*?<DropdownMenuSeparator \/>[\s\S]*?type: "forceDelete"[\s\S]*?<\/>\s*\)\}/,
  )
  assert.match(page, /id="confirmKeyId"/)
  assert.match(page, /!isImmediateKeyDeletionConfirmed\(pendingKeyAction\.key\.key_id, confirmKeyId\)/)
  assert.match(page, /pendingKeyAction\.submit\(confirmKeyId\)/)
  assert.match(page, /setConfirmKeyId\(""\)\s+setPendingKeyActionState\(action\)/)
})
