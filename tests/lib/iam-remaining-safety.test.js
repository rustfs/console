import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

const read = (file) => fs.readFileSync(file, "utf8")

test("new user dialog distinguishes assignment loading errors and keeps actions fixed", () => {
  const source = read("components/user/new-form.tsx")

  assert.match(source, /useDirectoryOptions\(admin\.listGroups, \{ enabled: canChooseGroups/)
  assert.match(source, /useDirectoryOptions\(admin\.listPolicies, \{ enabled: canChoosePolicies/)
  assert.doesNotMatch(source, /listGroup\(\)|listPolicies\(\)/)
  const selector = read("components/user/edit/groups.tsx")
  assert.match(selector, /page\?\.pending/)
  assert.match(selector, /page\?\.error/)
  assert.match(selector, /page\.refresh/)
  assert.match(source, /let cancelled = false/)
  assert.match(source, /grid-rows-\[auto_minmax\(0,1fr\)_auto\]/)
  assert.match(source, /<form\s+className="contents"\s+onSubmit=/)
  assert.match(source, /min-h-0[^\"]*overflow-y-auto overscroll-contain/)
  assert.match(selector, /className="min-h-10 w-full min-w-0 justify-between gap-2"/)
  assert.match(source, /<FieldError id="new-user-access-key-error">/)
  assert.doesNotMatch(source, /max-h-\[80vh\]/)
})

test("change password proves knowledge of the current secret before rotating it", () => {
  const source = read("components/account/change-password-dialog.tsx")

  // The request is already signed, but the console signs with a short-lived
  // session: a signature proves the session is live, not that the person at the
  // keyboard knows the password. Dropping this field would let a borrowed tab
  // change the account's credentials.
  assert.match(source, /changePassword\(current, next\)/)
  assert.match(source, /autoComplete="current-password"/)
  assert.match(source, /!isSecretKeyValid\(next\)/)
  assert.match(source, /<form\s+className="contents"\s+onSubmit=/)
  assert.match(source, /type="submit"/)

  // Failures stay next to the form and preserve what was typed.
  assert.match(source, /aria-describedby=\{errors\.current \? "account-password-current-error" : undefined\}/)
  assert.match(source, /setSubmitError/)

  // The old flow re-POSTed the whole user through add-user, which rewrote
  // status and dropped the policy field. It must not come back.
  assert.doesNotMatch(source, /add-user/)
  assert.doesNotMatch(source, /createUser/)
})

test("the self-service password endpoint sends both secrets and nothing else", () => {
  const source = read("hooks/use-account.ts")

  assert.match(source, /"\/account\/password"/)
  assert.match(source, /current_secret_key: currentSecretKey, new_secret_key: newSecretKey/)
  // Self-service only: no target parameter, so this cannot act on another
  // identity even if a caller tried.
  assert.doesNotMatch(source, /accessKey=\$\{/)
})

test("credential result prevents accidental dismissal and names copy actions", () => {
  const notice = read("components/user/notice.tsx")
  const copyInput = read("components/copy-input.tsx")

  assert.match(notice, /showCloseButton=\{false\}/)
  assert.match(notice, /The secret key is shown only once\. Copy or export it before closing\./)
  assert.match(notice, /copyLabel=\{`\$\{t\("Copy"\)\} \$\{t\("Access Key"\)\}`\}/)
  assert.match(notice, /t\("Close"\)/)
  assert.match(notice, /t\("Download"\)/)
  assert.match(copyInput, /copyLabel\?: string/)
  assert.match(copyInput, /const resolvedCopyLabel = copyLabel \?\? t\("Copy"\)/)
})

test("batch policy dialog loads safely and cannot submit an empty selection", () => {
  const source = read("components/user-group/set-policies-multiple.tsx")

  assert.match(source, /useDirectoryPage\(admin\.listPolicies,/)
  assert.match(source, /const loading = page\.pending/)
  assert.match(source, /const loadError = page\.error/)
  assert.match(read("hooks/use-directory-page.ts"), /controller\.abort\(\)/)
  assert.match(source, /grid-rows-\[auto_minmax\(0,1fr\)_auto\]/)
  assert.match(source, /<form\s+className="contents"\s+onSubmit=/)
  assert.match(
    source,
    /const disabled =\s*!canManageAction\s*\|\|\s*!checked\.length\s*\|\|\s*checked\.length > 100\s*\|\|\s*!targets\.length\s*\|\|\s*loading\s*\|\|\s*loadError\s*\|\|\s*locked/,
  )
  assert.match(source, /const locked = busy \|\| batch\.pending \|\| unconfirmed \|\| conflict/)
  assert.match(source, /if \(disabled \|\| active\.current\) return/)
  assert.match(source, /<Button type="submit" disabled=\{disabled\}>/)
  assert.match(source, /<DialogFooter>/)
})
