import {
  SERVICE_LABELS,
  SUPPORT_EMAIL,
  supportContext,
  type SupportService,
  type SupportSource,
} from "./enterprise-support"
import { withUtm } from "./utm"

export const STORAGE_SIZES = ["Not sure yet", "Under 100 TB", "100 TB – 1 PB", "1 PB – 10 PB", "10 PB or more"] as const

export interface Inquiry {
  services: SupportService[]
  capacity: string
  company: string
  email: string
  details: string
}

export function newInquiry(initialService?: SupportService): Inquiry {
  return {
    services: initialService ? [initialService] : [],
    capacity: STORAGE_SIZES[0],
    company: "",
    email: "",
    details: "",
  }
}

function isWorkEmail(email: string) {
  const [local, domain, extra] = email.split("@")
  if (!local || !domain || extra !== undefined) return false
  const labels = domain.split(".")
  return (
    local.split(".").every((part) => part.length > 0 && !/[\s<>,;:"()[\]\\\p{Cc}]/u.test(part)) &&
    labels.length > 1 &&
    labels.every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))
  )
}

export function validateInquiry({ services, company, email }: Inquiry) {
  const errors: Partial<Record<"services" | "company" | "email", string>> = {}
  if (!services.length) errors.services = "Select at least one service."
  if (!company.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(company)) errors.company = "Enter your company name on one line."
  if (!isWorkEmail(email)) errors.email = "Enter a valid work email address."
  return errors
}

export function inquiryText(draft: Inquiry, t: (key: string) => string) {
  return [
    t("I would like to discuss the following RustFS enterprise support services."),
    "",
    `${t("Services")}: ${draft.services.map((service) => t(SERVICE_LABELS[service])).join(", ")}`,
    `${t("Estimated storage capacity")}: ${t(draft.capacity)}`,
    `${t("Company name")}: ${draft.company.trim()}`,
    `${t("Work email")}: ${draft.email.trim()}`,
    "",
    draft.details.trim(),
  ]
    .join("\n")
    .trimEnd()
}

// Never put contact fields in headers. If a client might truncate the draft, offer the full text for copying instead.
export function inquiryMailto(body: string) {
  // Replace only unpaired surrogates, including in browsers without String.toWellFormed.
  const content = encodeURIComponent(body.replace(/[\uD800-\uDFFF]/gu, "\uFFFD").replace(/\r\n?|\n/g, "\r\n"))
  const url = `mailto:${SUPPORT_EMAIL}?subject=RustFS%20Enterprise%20Support&body=${content}`
  return url.length <= 1800 ? url : null
}

export function inquiryWebsite(source?: SupportSource) {
  const placement = supportContext(source ?? null)?.source
  return withUtm("https://rustfs.com/contact-us/", placement ? `enterprise-${placement}` : "enterprise-support")
}
