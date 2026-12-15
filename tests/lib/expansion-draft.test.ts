import assert from "node:assert/strict"
import test from "node:test"
import {
  createExpansionDraft,
  expansionPayload,
  generatePoolExpression,
  suggestPoolExpression,
  updateExpansionRows,
  type PoolExpressionFields,
} from "../../lib/expansion-draft"

const current = ["https://node{1...4}:9000/data{1...4}", "https://node{5...8}:9000/data{1...4}"]
const next = "https://node{9...12}:9000/data{1...4}"
const draft = createExpansionDraft(current)

test("a blank manual draft cannot silently read a server configuration", () => {
  assert.deepEqual(draft.rows, [""])
  assert.equal(expansionPayload(draft, current), null)
  assert.equal(expansionPayload({ ...draft, mode: "full", full: " \n " }, current), null)
  assert.deepEqual(expansionPayload({ ...draft, mode: "file", rows: [next] }, current), { mode: "expand" })
})

test("append preserves the active prefix in order, followed by each new row", () => {
  const more = "https://node{13...16}:9000/data{1...4}"
  const updated = updateExpansionRows(draft, current, [` ${next} `, more])
  assert.deepEqual(expansionPayload(updated, current), { mode: "expand", volumes: [...current, next, more] })
  assert.deepEqual(expansionPayload({ ...updated, mode: "full" }, current), {
    mode: "expand",
    volumesSpec: [...current, next, more].join("\n"),
  })
})

test("append rejects missing active volumes, incomplete rows, duplicates and multiple expressions per field", () => {
  assert.equal(expansionPayload({ ...draft, rows: [next] }, []), null)
  for (const rows of [[], ["   "], [next, ""], [current[1]], [next, ` ${next}`], [`${next} /other`], [`#comment`]]) {
    assert.equal(expansionPayload({ ...draft, rows }, current), null)
  }
})

test("editing append rows preserves a customized full expression and delegates its parsing to the server", () => {
  const full = `${current.join(" ")} ${next}`
  const updated = updateExpansionRows({ ...draft, full }, current, [""])
  assert.deepEqual(expansionPayload({ ...updated, mode: "full" }, current), { mode: "expand", volumesSpec: full })
})

const fields: PoolExpressionFields = {
  host: "node",
  hostStart: "9",
  hostEnd: "12",
  path: "/data",
  diskStart: "1",
  diskEnd: "4",
  protocol: "https",
  port: "9000",
}

test("the generator previews the node and disk counts without expanding the ranges", () => {
  assert.deepEqual(generatePoolExpression(fields), { expression: next, nodeCount: 4, disksPerNode: 4, errors: {} })
})

test("the generator preserves zero padding and keeps one ellipsis for a single endpoint", () => {
  const single = { ...fields, protocol: "http", hostStart: "05", hostEnd: "5", diskStart: "00", diskEnd: "00" }
  assert.equal(generatePoolExpression(single).expression, "http://node05:9000/data{00...00}")
  assert.equal(generatePoolExpression({ ...single, diskEnd: "3" }).expression, "http://node05:9000/data{00...03}")
  assert.equal(
    generatePoolExpression({ ...fields, hostStart: "009" }).expression,
    "https://node{009...012}:9000/data{1...4}",
  )
  assert.equal(generatePoolExpression({ ...fields, diskEnd: "1" }).expression, "https://node{9...12}:9000/data1")
})

test("invalid generator fields point to the correction and never produce an expression", () => {
  const invalid: Partial<Record<keyof PoolExpressionFields, string[]>> = {
    host: ["", "a b", "a/b", "node{1...2}", "user@host", "-node"],
    path: ["relative", "/", "/../data", "/data{1...2}", "/data something", "/data#"],
    protocol: ["", "ftp"],
    port: ["0", "65536", "1.5", "9e3", ""],
    hostStart: ["-1", "1.1", "10000000000000000", ""],
    hostEnd: ["8", "1033"],
    diskEnd: ["0", "10001", "4097"],
  }
  for (const [field, values] of Object.entries(invalid)) {
    for (const value of values) {
      const result = generatePoolExpression({ ...fields, [field]: value })
      assert.equal(result.expression, null, `${field}=${value}`)
      assert.ok(result.errors[field as keyof PoolExpressionFields], `${field}=${value}`)
    }
  }
})

test("the generator accepts zero-based indices and inclusive port limits", () => {
  for (const port of ["1", "65535"]) {
    assert.equal(
      generatePoolExpression({ ...fields, port, diskStart: "0" }).expression,
      `https://node{9...12}:${port}/data{0...4}`,
    )
  }
})

test("the generator suggests the next range from the last numbered pool and preserves the protocol", () => {
  assert.deepEqual(suggestPoolExpression(current, [""]), fields)
  const row = "http://rack-{009...012}:9090/mnt/data{0...7}"
  assert.equal(
    generatePoolExpression(suggestPoolExpression(current, [row, ""])).expression,
    "http://rack-{013...016}:9090/mnt/data{0...7}",
  )
})
