import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"

const read = (file) => fs.readFileSync(file, "utf8")

test("add-to-group dialog exposes loading failures and retries only failed groups", () => {
  const source = read("components/user/add-to-group-form.tsx")

  assert.match(source, /const \[loadError, setLoadError\] = React\.useState\(""\)/)
  assert.match(source, /let cancelled = false/)
  assert.match(source, /Promise\.allSettled/)
  assert.match(source, /setGroups\(failedGroups\)/)
  assert.match(source, /grid-rows-\[auto_minmax\(0,1fr\)_auto\]/)
  assert.match(source, /min-h-0[^\"]*overflow-y-auto overscroll-contain/)
  assert.match(source, /!groups\.length/)
})

test("user selector distinguishes loading, failure, and empty states", () => {
  const selector = read("components/user/selector.tsx")
  const source = read("components/user/edit/groups.tsx")

  assert.match(
    selector,
    /useDirectoryOptions\(admin\.listUsers, \{ enabled: autoLoad && !disabled, known: knownUsers \}\)/,
  )
  assert.match(selector, /<UserSelection/)
  assert.match(source, /if \(disabled\) setOpen\(false\)/)
  assert.match(source, /aria-busy=\{page\?\.pending\}/)
  assert.match(source, /page\?\.pending \? t\("Loading…"\) : t\("No Data"\)/)
  assert.match(source, /page\?\.error && \(/)
  assert.match(source, /onClick=\{page\.refresh\}/)
  assert.match(source, /w-\(--anchor-width\) max-w-\(--available-width\)/)
  assert.match(
    read("components/user-group/members.tsx"),
    /knownUsers=\{canAdd \? undefined : \(group.members \?\? \[\]\)\}/,
  )
})

test("member editor sends one conditional change and locks submission", () => {
  const source = read("components/user-group/members.tsx")

  assert.match(source, /const \[submitting, setSubmitting\] = React\.useState\(false\)/)
  assert.match(source, /const addedMembers =/)
  assert.match(source, /const removedMembers =/)
  assert.match(source, /await editor\.changeMembers\(addedMembers, removedMembers\)/)
  assert.doesNotMatch(source, /updateGroupMembers\(/)
  assert.match(source, /onClick=\{cancelEditing\} disabled=\{submitting \|\| !!operation\}/)
  assert.match(source, /setSearchTerm\(""\)/)
  assert.match(source, /\{!editStatus \? <DataTable table=\{table\} caption=\{t\("Members"\)\} \/> : null\}/)
})

test("policy editor rejects stale group work and exposes policy loading failures", () => {
  const source = read("components/user-group/policies.tsx")

  assert.match(source, /const activeGroupRef = React\.useRef/)
  assert.match(source, /useDirectoryPage\(admin\.listPolicies,/)
  assert.match(source, /const loading = page\.pending/)
  assert.match(source, /const loadError = page\.error/)
  assert.match(source, /activeWrite\.current\?\.abort\(\)/)
  assert.match(source, /if \(signal\.aborted \|\| activeGroupRef\.current !== targetName\) return/)
  assert.match(source, /onClick=\{writeError \? onSearch : page\.refresh\}/)
  assert.match(source, /activeGroupRef\.current !== targetName/)
  assert.match(source, /setSearchTerm\(""\)/)
  assert.match(source, /aria-busy=\{loading \|\| submitting\}/)
  assert.match(source, /\{!editStatus \? <DataTable table=\{table\} caption=\{t\("Policies"\)\} \/> : null\}/)
})
