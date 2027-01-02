import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { inquiryMailto, inquiryText, inquiryWebsite, newInquiry, validateInquiry } from "../../lib/enterprise-inquiry"
import { SERVICE_LABELS, SUPPORT_EMAIL, SUPPORT_SERVICES, type SupportSource } from "../../lib/enterprise-support"

test("a new inquiry contains only the requested service and no earlier contact details", () => {
  const migration = newInquiry("migration")
  migration.services.push("expansion")
  migration.email = "test@example.com"
  const next = newInquiry("expansion")
  assert.deepEqual(next.services, ["expansion"])
  assert.equal(next.email, "")
  assert.deepEqual(newInquiry().services, [])
})

test("missing fields get separate errors and a contact can request multiple services", () => {
  const draft = newInquiry()
  assert.deepEqual(Object.keys(validateInquiry(draft)), ["services", "company", "email"])
  draft.services.push("migration", "capacity")
  draft.company = "Acme"
  draft.email = "ops+plan@example.org"
  assert.deepEqual(validateInquiry(draft), {})
  const text = inquiryText(draft, (key) => key)
  assert.ok(text.includes(SERVICE_LABELS.migration + ", " + SERVICE_LABELS.capacity))
  assert.ok(text.includes(draft.email))
})

test("the localized preview includes disaster recovery, deployment and upgrade support", () => {
  const draft = newInquiry()
  draft.services = [...SUPPORT_SERVICES]
  const labels: Record<string, string> = JSON.parse(
    readFileSync(new URL("../../i18n/locales/zh-CN.json", import.meta.url), "utf8"),
  )
  const text = inquiryText(draft, (key) => labels[key] ?? key)
  assert.ok(text.includes("容灾规划"))
  assert.ok(text.includes("部署指导"))
  assert.ok(text.includes("升级保障"))
})

test("contact fields cannot inject additional lines or contain invalid addresses", () => {
  const draft = newInquiry("architecture")
  for (const company of [" ", "Acme\nOther", "Acme\rOther", "Acme\u2028Other"]) {
    assert.ok(validateInquiry({ ...draft, company }).company)
  }
  for (const email of [
    "abc",
    "a@b",
    "a,b@example.com",
    "a;b@example.com",
    ".ops@example.com",
    "ops..team@example.com",
    "ops.@example.com",
    "a@b@c.org",
    "a@b..org",
    "a@b-.org",
    "a@b.c\r\nBcc:person@example.com",
    "a b@c.org",
  ]) {
    assert.ok(validateInquiry({ ...draft, email }).email)
  }
})

test("a mail draft keeps Unicode, reserved characters and line breaks strictly in the body", () => {
  const body = "研发 & support+plan@example.org?\ncc=other@example.org&bcc=sales@example.org#100%\r\n✅"
  const mailto = inquiryMailto(body)
  assert.ok(mailto)
  const url = new URL(mailto)
  assert.equal(url.protocol, "mailto:")
  assert.equal(url.pathname, SUPPORT_EMAIL)
  assert.deepEqual([...url.searchParams.keys()], ["subject", "body"])
  assert.equal(url.searchParams.get("body"), body.replace(/\r?\n/g, "\r\n"))
})

test("long encoded mail drafts stay available to copy without producing a truncated URL", () => {
  assert.equal(inquiryMailto("存储".repeat(200)), null)
  assert.ok(inquiryMailto("valid".repeat(200)))
  const malformed = inquiryMailto("🗄️text\ud83d")
  assert.ok(malformed)
  assert.equal(new URL(malformed).searchParams.get("body"), "🗄️text\uFFFD")
})

test("the contact page receives only the static attribution and never arbitrary source data", () => {
  const url = new URL(inquiryWebsite("migration"))
  assert.equal(url.origin + url.pathname, "https://rustfs.com/contact-us/")
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    utm_source: "rustfs-console",
    utm_medium: "referral",
    utm_content: "enterprise-migration",
  })
  assert.equal(inquiryWebsite("private-bucket" as SupportSource), inquiryWebsite())
})
