import assert from "node:assert/strict"
import test from "node:test"
import { diagnosisReport, diagnosisText, encodeQuery, hitState, parseDiagnosis } from "../../lib/kv-cache/diagnosis"

test("KV diagnosis preserves whitespace, order and duplicate positions across paste and JSON import", () => {
  const keys = [" a ", "b", " a ", " ", "中文🔑"]
  const parsed = { keys, bytes: Buffer.byteLength(JSON.stringify({ keys })) }
  assert.deepEqual(parseDiagnosis(keys.join("\r\n") + "\r\n"), parsed)
  assert.deepEqual(parseDiagnosis(JSON.stringify(keys)), parsed)
  assert.deepEqual(parseDiagnosis(JSON.stringify({ keys, ignored: 3 }), true), parsed)
  assert.deepEqual(parseDiagnosis(keys.join("\n"), true), { error: "invalidJson" })
  assert.equal(encodeQuery(keys), JSON.stringify({ keys }))
})

test("KV diagnosis never splits a JSON key containing a line break or reinterprets a literal JSON prefix", () => {
  for (const keys of [
    [" [x", "{y}"],
    ["  ", "{x"],
    ["one\rtwo", "x\ny", "b\0c", "  "],
  ]) {
    const parsed = parseDiagnosis(diagnosisText(keys))
    assert.deepEqual("keys" in parsed && parsed.keys, keys)
  }
})

test("KV diagnosis rejects empty positions, non-strings, malformed JSON and unpaired surrogates", () => {
  for (const text of ["", "[]", '{"keys":[]}']) assert.deepEqual(parseDiagnosis(text), { error: "empty" })
  for (const text of ["[a", "{}", '{"keys":1}']) assert.deepEqual(parseDiagnosis(text), { error: "invalidJson" })
  for (const text of ["a\n\nb", '["a",""]', '["a",null]', '["a",6]', '["a","\\ud800"]'])
    assert.deepEqual(parseDiagnosis(text), { error: "invalidKey", position: 2 })
})

test("KV diagnosis allows 4096 duplicate keys and rejects more even with a trailing newline", () => {
  const keys = Array(4096).fill("x")
  const parsed = parseDiagnosis(keys.join("\n") + "\n")
  assert.equal("keys" in parsed && parsed.keys.length, 4096)
  assert.deepEqual(parseDiagnosis("x\n".repeat(4097)), { error: "tooMany" })
  assert.deepEqual(parseDiagnosis(JSON.stringify([...keys, "y"])), { error: "tooMany" })
})

test("KV diagnosis limits the UTF-8 request with JSON escaping rather than input file size", () => {
  const special = '🔑"\\'
  const key = special + "a".repeat(1048576 - Buffer.byteLength(JSON.stringify({ keys: [special] })))
  const parsed = parseDiagnosis(JSON.stringify([key], null, 2), true)
  assert.equal("bytes" in parsed && parsed.bytes, 1048576)
  assert.deepEqual(parseDiagnosis(key + "a"), { error: "tooLarge" })
})

test("KV diagnosis distinguishes the first missing position, later misses, later hits and complete hits", () => {
  const result = {
    keys: ["a", "b", "c", "d", "b", "c"],
    present: [true, true, true, false, true, true],
    hits: 3,
    time: 100,
  }
  assert.deepEqual(
    result.keys.map((_, i) => hitState(result, i)),
    ["prefixHit", "prefixHit", "prefixHit", "firstMiss", "laterHit", "laterHit"],
  )
  const report = diagnosisReport("kv", result, new Map())
  assert.equal(report.firstMissPosition, 4)
  assert.equal(report.totalPresent, 5)
  const all = { ...result, hits: 6, present: result.keys.map(() => true) }
  assert.equal(diagnosisReport("kv", all, new Map()).firstMissPosition, null)
  const none = { ...result, hits: 0, present: result.keys.map(() => false) }
  assert.equal(hitState(none, 0), "firstMiss")
  assert.equal(hitState(none, 1), "miss")
})

test("KV diagnosis copies completed reads by position without unrelated values or stale read results", () => {
  const result = { keys: ["a", "b", "b", "c"], present: [true, false, false, true], hits: 1, time: 100 }
  const readings = new Map([
    ["a", { state: "readable", time: 99 }],
    ["b", { state: "missing", time: 105, value: "private" }],
    ["c", { state: "reading", time: 106 }],
    ["other", { state: "failed", time: 123 }],
  ])
  const report = diagnosisReport("my-kv", result, readings)
  assert.deepEqual(
    report.checks,
    [2, 3].map((position) => ({
      position,
      status: "missing",
      verifiedAt: new Date(105).toISOString(),
    })),
  )
  assert.equal(report.bucket, "my-kv")
  assert.equal(report.queriedAt, new Date(100).toISOString())
})
