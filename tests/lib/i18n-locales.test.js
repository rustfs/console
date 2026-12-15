import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import i18next from "i18next"

const localeDir = path.resolve("i18n/locales")
const sourceRoots = ["app", "components", "contexts", "hooks", "lib", "config"]
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx"])

function readLocale(file) {
  return JSON.parse(fs.readFileSync(path.join(localeDir, file), "utf8"))
}

function walkSourceFiles(dir, files = []) {
  if (!fs.existsSync(dir)) return files

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const filePath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== "node_modules") walkSourceFiles(filePath, files)
      continue
    }

    if (sourceExtensions.has(path.extname(entry.name))) files.push(filePath)
  }

  return files
}

function extractLiteralTranslationKeys(source) {
  const keys = new Set()
  const translationCall = /\bt\(\s*(["'`])((?:\\.|(?!\1)[\s\S])*?)\1/g
  let match

  while ((match = translationCall.exec(source))) {
    if (!match[2].includes("${")) {
      keys.add(match[2].replace(/\\'/g, "'").replace(/\\"/g, '"'))
    }
  }

  return keys
}

function extractPlaceholders(value) {
  return [...value.matchAll(/\{[^{}]+\}/g)].map(([placeholder]) => placeholder).sort()
}

test("all locale files provide the same keys as en-US", () => {
  const referenceKeys = Object.keys(readLocale("en-US.json")).sort()
  const localeFiles = fs
    .readdirSync(localeDir)
    .filter((file) => file.endsWith(".json"))
    .sort()

  for (const file of localeFiles) {
    assert.deepEqual(Object.keys(readLocale(file)).sort(), referenceKeys, file)
  }
})

test("en-US contains every literal translation key used by the app", () => {
  const enUS = readLocale("en-US.json")
  const usedKeys = new Set()

  for (const file of sourceRoots.flatMap((root) => walkSourceFiles(root))) {
    for (const key of extractLiteralTranslationKeys(fs.readFileSync(file, "utf8"))) {
      usedKeys.add(key)
    }
  }

  const missing = [...usedKeys].filter((key) => !(key in enUS)).sort()
  assert.deepEqual(missing, [])
})

test("translated locale values preserve interpolation placeholders", () => {
  const enUS = readLocale("en-US.json")
  const localeFiles = fs
    .readdirSync(localeDir)
    .filter((file) => file.endsWith(".json") && file !== "en-US.json")
    .sort()

  for (const file of localeFiles) {
    const locale = readLocale(file)

    for (const [key, value] of Object.entries(enUS)) {
      assert.deepEqual(extractPlaceholders(locale[key]), extractPlaceholders(value), `${file}: ${key}`)
    }
  }
})

test("task warnings contain actionable guidance in every locale", () => {
  const expectedEnglish = {
    "Browser Warning": "Refreshing or closing the browser will cancel all current tasks.",
    "Cache Warning":
      "Clearing the browser cache or allowing the session to expire can interrupt tasks or cause them to be lost. Proceed with caution.",
  }
  const localeFiles = fs
    .readdirSync(localeDir)
    .filter((file) => file.endsWith(".json"))
    .sort()

  assert.deepEqual(
    {
      "Browser Warning": readLocale("en-US.json")["Browser Warning"],
      "Cache Warning": readLocale("en-US.json")["Cache Warning"],
    },
    expectedEnglish,
  )

  for (const file of localeFiles) {
    const locale = readLocale(file)

    for (const key of Object.keys(expectedEnglish)) {
      assert.ok(locale[key].length > key.length, `${file}: ${key} should include guidance, not only a label`)
    }
  }
})

test("login hero marketing copy uses the updated English and Chinese wording", () => {
  const enUS = readLocale("en-US.json")
  const zhCN = readLocale("zh-CN.json")

  assert.equal(enUS["Reliable distributed file system"], "Object storage for the AI era")
  assert.equal(enUS["Rust-based"], "Rust-based · Apache 2.0")
  assert.equal(zhCN["Reliable distributed file system"], "高性能分布式对象存储")
  assert.equal(zhCN["Rust-based"], "Rust 语言 · Apache 2.0")
})

test("System Settings uses the Storage Units title without a deployment tagline", () => {
  const enUS = readLocale("en-US.json")

  assert.equal(enUS["Storage Units"], "Storage Units")
  assert.equal(Object.hasOwn(enUS, "Applies to everyone using this deployment."), false)
})

test("default SSE key description is translated for every locale", () => {
  const key = "This key is used as the platform default SSE key for SSE-KMS and SSE-S3."
  const enUS = readLocale("en-US.json")
  const localeFiles = fs
    .readdirSync(localeDir)
    .filter((file) => file.endsWith(".json") && file !== "en-US.json")
    .sort()

  for (const file of localeFiles) {
    assert.ok(readLocale(file)[key], file)
    assert.notEqual(readLocale(file)[key], enUS[key], file)
  }
})

test("no locale file contains double-brace {{ or }} placeholders", () => {
  const localeFiles = fs
    .readdirSync(localeDir)
    .filter((file) => file.endsWith(".json"))
    .sort()

  for (const file of localeFiles) {
    const locale = readLocale(file)
    for (const [key, value] of Object.entries(locale)) {
      assert.equal(key.includes("{{"), false, `${file} key contains {{: ${key}`)
      assert.equal(key.includes("}}"), false, `${file} key contains }}: ${key}`)
      assert.equal(value.includes("{{"), false, `${file} value for "${key}" contains {{: ${value}`)
      assert.equal(value.includes("}}"), false, `${file} value for "${key}" contains }}: ${value}`)
    }
  }
})

test("zh-TW and zh-CN preserve existing status and lifecycle Transition labels", () => {
  const zhTW = readLocale("zh-TW.json")
  const zhCN = readLocale("zh-CN.json")

  assert.equal(zhTW.Offline, "離線")
  assert.equal(zhTW.Online, "線上")
  assert.equal(zhTW.Transition, "轉換")
  assert.equal(zhCN.Transition, "迁移")
})

test("real i18next single-brace interpolation renders pool maintenance values and preserves skipInterpolation literals", async () => {
  const localeFiles = fs
    .readdirSync(localeDir)
    .filter((file) => file.endsWith(".json"))
    .sort()

  const resources = {}
  for (const file of localeFiles) {
    resources[file.replace(/\.json$/, "")] = { translation: readLocale(file) }
  }

  const instance = i18next.createInstance()
  await instance.init({
    lng: "en-US",
    fallbackLng: "en-US",
    resources,
    interpolation: {
      escapeValue: false,
      prefix: "{",
      suffix: "}",
    },
  })

  for (const file of localeFiles) {
    const lng = file.replace(/\.json$/, "")
    const modeLabel = instance.t("Expansion", { lng })
    const decommLabel = instance.t("Decommission", { lng })

    const badge = instance.t("Maintenance Active ({mode})", { lng, mode: modeLabel })
    assert.equal(badge.includes("{mode}"), false, `${lng}: ${badge}`)
    assert.equal(badge.includes("{"), false, `${lng}: ${badge}`)
    assert.equal(badge.includes("}"), false, `${lng}: ${badge}`)
    assert.equal(badge.includes(modeLabel), true, `${lng}: ${badge}`)

    const conflict = instance.t(
      "Cluster maintenance mode is currently locked for {activeMode}. Complete or abort it before starting {requestedMode} maintenance.",
      { lng, activeMode: modeLabel, requestedMode: decommLabel },
    )
    assert.equal(conflict.includes("{"), false, `${lng}: ${conflict}`)
    assert.equal(conflict.includes("}"), false, `${lng}: ${conflict}`)
    assert.equal(conflict.includes(modeLabel), true, `${lng}: ${conflict}`)
    assert.equal(conflict.includes(decommLabel), true, `${lng}: ${conflict}`)

    const confirm = instance.t(
      "Apply the validated pool topology live without restarting the cluster (pools: {from} -> {to}, process PID {pid} preserved)?",
      { lng, from: 1, to: 2, pid: 4242 },
    )
    assert.equal(confirm.includes("{"), false, `${lng}: ${confirm}`)
    assert.equal(confirm.includes("}"), false, `${lng}: ${confirm}`)
    assert.equal(confirm.includes("1 -> 2"), true, `${lng}: ${confirm}`)
    assert.equal(confirm.includes("4242"), true, `${lng}: ${confirm}`)

    const expandExample = instance.t("e.g. Expand cluster with pool node{5...8}", {
      lng,
      skipInterpolation: true,
    })
    const removeExample = instance.t("e.g. Remove drained pool node{1...4}", {
      lng,
      skipInterpolation: true,
    })
    assert.equal(expandExample.includes("node{5...8}"), true, `${lng}: ${expandExample}`)
    assert.equal(removeExample.includes("node{1...4}"), true, `${lng}: ${removeExample}`)
  }
})

test("all non-English locales translate pool expansion and maintenance copy", () => {
  const enUS = readLocale("en-US.json")
  const keysToVerify = [
    "Pool Expansion",
    "Zero-Downtime Maintenance & Hot-Reload",
    "Read-Only View",
    "Hot-Reload Partially Applied — Peer Convergence Required",
    "Retry Unacknowledged Peers",
    "Maintenance Mode Exited (No Topology Changes)",
    "Topology Transition",
  ]
  const localeFiles = fs
    .readdirSync(localeDir)
    .filter((file) => file.endsWith(".json") && file !== "en-US.json")
    .sort()

  for (const file of localeFiles) {
    const locale = readLocale(file)
    for (const key of keysToVerify) {
      assert.ok(locale[key], `${file}: ${key}`)
      assert.notEqual(locale[key], enUS[key], `${file} left untranslated: ${key}`)
    }
  }
})
